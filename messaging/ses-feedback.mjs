// Bounces and complaints from Amazon SES, so an address that bounced for good or marked us as spam is never mailed
// again. Gmail and Yahoo require this of bulk senders, and SES pauses an account whose bounce or complaint rate climbs.
//
// Setup (AWS): an SNS topic, an HTTPS subscription to POST {MESSAGING_BASE_URL}/m/ses, and SES sending its Bounce and
// Complaint events to the topic (configuration set event destination, or the identity's feedback notifications).
// The subscription confirms itself when the topic is listed in SES_SNS_TOPICS.
//
//   SES_SNS_TOPICS   topic ARNs we accept, comma separated (anything else gets 403)
//
// Every message is checked against Amazon's signature (SNS signature version 1 or 2, certificate from an sns.*.amazonaws.com
// host only) before anything is read from it.
//   Bounce, Permanent  → suppressed.email {reason: "bounce"}   (address does not exist, mailbox closed)
//   Bounce, Transient  → nothing (mailbox full, greylisting: SES already retried)
//   Complaint          → suppressed.email {reason: "complaint"} and the e-mail consent revoked (they said "spam")
// The store comes from the message's `store` tag (we tag every e-mail); without one, every MESSAGING_STORES store that
// has the address is updated. The message itself (by SES message id) gets bounce / complaint, for the campaign counts.
import crypto from "node:crypto";
import { CONTACTS, findContact, normalizeEmail, revoke, suppress } from "./consent.mjs";
import { MESSAGES } from "./abandoned-cart.mjs";

const list = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

const snsUrl = (value) => { try { const u = new URL(String(value)); return u.protocol === "https:" && SNS_HOST.test(u.hostname) ? u : null; } catch { return null; } };

/** The text SNS signs: the message's fields, in this order, as "Name\nvalue\n". */
export function snsStringToSign(m) {
  const keys = m.Type === "Notification"
    ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
    : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => `${k}\n${m[k]}\n`).join("");
}

const certs = new Map();
async function fetchCertDefault(url, fetchImpl = fetch) {
  if (certs.has(url)) return certs.get(url);
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`certificate ${response.status}`);
  const pem = await response.text();
  if (certs.size > 20) certs.clear();
  certs.set(url, pem);
  return pem;
}

/** Whether this SNS message really comes from Amazon. */
export async function verifySns(m, { fetchCert = fetchCertDefault } = {}) {
  if (!m || typeof m !== "object" || !m.Signature || !["1", "2"].includes(String(m.SignatureVersion))) return false;
  const certUrl = snsUrl(m.SigningCertURL);
  if (!certUrl || !certUrl.pathname.endsWith(".pem")) return false;
  try {
    const pem = await fetchCert(certUrl.toString());
    return crypto.verify(String(m.SignatureVersion) === "2" ? "sha256" : "sha1", Buffer.from(snsStringToSign(m), "utf8"),
      crypto.createPublicKey(pem), Buffer.from(m.Signature, "base64"));
  } catch {
    return false;
  }
}

/** What an SES event asks of us: {type, permanent, emails, messageId, store}, or null for other events. */
export function readSesEvent(event) {
  const type = event?.eventType || event?.notificationType;
  if (type !== "Bounce" && type !== "Complaint") return null;
  const recipients = type === "Bounce" ? event.bounce?.bouncedRecipients : event.complaint?.complainedRecipients;
  const tag = event.mail?.tags?.store;
  return {
    type,
    permanent: type === "Complaint" || event.bounce?.bounceType === "Permanent",
    detail: type === "Bounce" ? `${event.bounce?.bounceType || ""}/${event.bounce?.bounceSubType || ""}` : (event.complaint?.complaintFeedbackType || "complaint"),
    emails: [...new Set((recipients || []).map((r) => normalizeEmail(r.emailAddress)).filter(Boolean))],
    messageId: event.mail?.messageId || null,
    store: Array.isArray(tag) ? tag[0] : tag || null,
  };
}

/** Applies one bounce / complaint to a store's DB. → how many contacts it changed. */
export async function applySesEvent(db, e, { now = new Date() } = {}) {
  let changed = 0;
  if (e.messageId) {
    await db.collection(MESSAGES).updateOne({ provider_id: e.messageId },
      { $set: { [e.type === "Bounce" ? "bounce" : "complaint"]: { permanent: e.permanent, detail: e.detail, at: now } } });
  }
  if (!e.permanent) return 0;
  for (const email of e.emails) {
    const contact = await findContact(db, { email });
    if (!contact) continue;
    await suppress(db, { email }, "email", e.type === "Bounce" ? "bounce" : "complaint", { now });
    if (e.type === "Complaint") await revoke(db, contact._id, ["email"], { source: "complaint", now });
    changed++;
  }
  return changed;
}

/** POST /m/ses: SNS notifications from SES. bodyParser: SNS sends JSON as text/plain. */
export function registerSesFeedback(app, { getDb, env = process.env, log = console, bodyParser = (req, res, next) => next(),
  fetchCert, fetchImpl = (...args) => globalThis.fetch(...args), now } = {}) {
  app.post("/m/ses", bodyParser, async (req, res) => {
    let m = req.body;
    try { if (typeof m === "string" || Buffer.isBuffer(m)) m = JSON.parse(String(m)); } catch { return res.status(400).end(); }
    const topics = list(env.SES_SNS_TOPICS);
    if (!m?.TopicArn || !topics.includes(m.TopicArn)) return res.status(403).end();
    if (!await verifySns(m, fetchCert ? { fetchCert } : {})) {
      log.error("[MESSAGING] SES feedback: bad SNS signature");
      return res.status(403).end();
    }
    try {
      if (m.Type === "SubscriptionConfirmation") {
        const url = snsUrl(m.SubscribeURL);
        if (!url) return res.status(400).end();
        const response = await fetchImpl(url.toString());
        log.log(`[MESSAGING] SES feedback: subscription to ${m.TopicArn} ${response.ok ? "confirmed" : `failed ${response.status}`}`);
        return res.status(response.ok ? 200 : 502).end();
      }
      if (m.Type !== "Notification") return res.status(200).end();
      const event = readSesEvent(JSON.parse(m.Message));
      if (!event) return res.status(200).end();
      const stores = list(env.MESSAGING_STORES);
      const targets = event.store && stores.includes(event.store) ? [event.store] : stores;
      let changed = 0;
      for (const name of targets) {
        const db = await getDb(name);
        // Without a store tag, only stores that know the address (or sent the message) are touched.
        if (targets.length > 1 && !(await Promise.all(event.emails.map((email) => db.collection(CONTACTS).findOne({ email })))).some(Boolean)) continue;
        changed += await applySesEvent(db, event, { now: now ? now() : new Date() });
      }
      log.log(`[MESSAGING] SES ${event.type.toLowerCase()} (${event.detail}): ${event.emails.length} address(es), ${changed} contact(s) ${event.permanent ? "suppressed" : "kept"}`);
      res.status(200).end();
    } catch (error) {
      // A 5xx makes SNS try again later.
      log.error(`[MESSAGING] SES feedback: ${error.message}`);
      res.status(500).end();
    }
  });
}
