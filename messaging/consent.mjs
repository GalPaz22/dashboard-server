// Who may be sent marketing, per channel. Israeli law (Communications Law §30A) allows advertising by e-mail or SMS
// only to someone who agreed to it, requires a way out in every message, and requires proof of the agreement.
//
// marketing_contacts (per store DB), one document per person:
//   email, phone, first_name
//   consent.email / consent.sms: { status: "granted" | "revoked", source, at, evidence }
//   suppressed.email / suppressed.sms: { reason: "bounce" | "complaint" | "invalid", at }  (never sent to again)
// A contact without a granted consent on a channel gets nothing on it. Revoking is final until the person signs up again.
import crypto from "node:crypto";
import { ObjectId } from "mongodb";

export const CONTACTS = "marketing_contacts";
const EMAIL = /^[^\s@<>()",;:]{1,64}@[^\s@<>()",;:]{1,190}\.[^\s@<>()",;:]{2,24}$/;

export const normalizeEmail = (value) => {
  const email = String(value ?? "").trim().toLowerCase();
  return EMAIL.test(email) ? email : null;
};

export function normalizePhone(value) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("972") && digits.length >= 11) digits = "0" + digits.slice(3);
  if (/^5\d{8}$/.test(digits)) digits = "0" + digits;
  return /^0\d{8,9}$/.test(digits) ? digits : null;
}

const indexed = new Set();
export async function ensureContactIndexes(db) {
  if (indexed.has(db.databaseName)) return;
  await db.collection(CONTACTS).createIndex({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: "string" } } });
  await db.collection(CONTACTS).createIndex({ phone: 1 }, { partialFilterExpression: { phone: { $type: "string" } } });
  indexed.add(db.databaseName);
}

/** The contact for these details: by e-mail first, then by phone. */
export async function findContact(db, { email, phone }) {
  const e = normalizeEmail(email), p = normalizePhone(phone);
  if (!e && !p) return null;
  const contacts = db.collection(CONTACTS);
  return (e && await contacts.findOne({ email: e })) || (p && await contacts.findOne({ phone: p })) || null;
}

/**
 * Creates or updates a contact. `consent` sets channels to granted (with source and evidence: where and how they
 * agreed). A granted consent never overrides a later revoke from an import: only `resubscribe` does that, for someone
 * who signed up again themselves.
 */
export async function upsertContact(db, details, { consent = {}, source, evidence = null, resubscribe = false, now = new Date() } = {}) {
  await ensureContactIndexes(db);
  const email = normalizeEmail(details.email), phone = normalizePhone(details.phone);
  if (!email && !phone) return null;
  const existing = await findContact(db, { email, phone });
  const set = { updated_at: now };
  if (email && !existing?.email) set.email = email;
  if (phone && !existing?.phone) set.phone = phone;
  const name = String(details.first_name ?? "").trim().slice(0, 80);
  if (name && !existing?.first_name) set.first_name = name;
  for (const channel of ["email", "sms"]) {
    if (!consent[channel]) continue;
    const current = existing?.consent?.[channel];
    if (current?.status === "granted") continue;
    if (current?.status === "revoked" && !resubscribe) continue;
    set[`consent.${channel}`] = { status: "granted", source, at: details.consented_at ? new Date(details.consented_at) : now, evidence };
  }
  if (existing) {
    await db.collection(CONTACTS).updateOne({ _id: existing._id }, { $set: set });
    return { ...existing, ...set, _id: existing._id };
  }
  const doc = { ...set, created_at: now, consent: {}, suppressed: {} };
  for (const [k, v] of Object.entries(set)) if (k.startsWith("consent.")) { doc.consent[k.slice(8)] = v; delete doc[k]; }
  const { insertedId } = await db.collection(CONTACTS).insertOne(doc);
  return { ...doc, _id: insertedId };
}

/** Whether marketing may go to this contact on this channel now. */
export function mayMarket(contact, channel) {
  if (!contact) return false;
  if (channel === "email" && !contact.email) return false;
  if (channel === "sms" && !contact.phone) return false;
  if (contact.suppressed?.[channel]) return false;
  return contact.consent?.[channel]?.status === "granted";
}

/** messageId: the message whose link they used (campaign counts), when known. */
export async function revoke(db, contactId, channels, { source = "link", now = new Date(), messageId = null } = {}) {
  const set = {};
  for (const channel of channels) set[`consent.${channel}`] = { status: "revoked", source, at: now, ...(messageId ? { message_id: messageId } : {}) };
  const result = await db.collection(CONTACTS).updateOne({ _id: new ObjectId(String(contactId)) }, { $set: { ...set, updated_at: now } });
  return result.matchedCount > 0;
}

export async function suppress(db, { email, phone }, channel, reason, { now = new Date() } = {}) {
  const contact = await findContact(db, { email, phone });
  if (!contact) return false;
  await db.collection(CONTACTS).updateOne({ _id: contact._id }, { $set: { [`suppressed.${channel}`]: { reason, at: now }, updated_at: now } });
  return true;
}

// Unsubscribe links: <contact id><channel letter><signature>, short enough for an SMS.
const sign = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("base64url").slice(0, 12);

export function unsubscribeToken(secret, contactId, channel) {
  if (!secret) throw new Error("MESSAGING_SECRET is not set");
  const data = `${String(contactId)}${channel === "sms" ? "s" : "e"}`;
  return data + sign(secret, data);
}

/** {contactId, channel} for a valid token, else null. */
export function readUnsubscribeToken(secret, token) {
  const match = /^([0-9a-f]{24})([se])([\w-]{12})$/.exec(String(token ?? ""));
  if (!match || !secret) return null;
  const expected = sign(secret, match[1] + match[2]);
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(match[3]))) return null;
  return { contactId: match[1], channel: match[2] === "s" ? "sms" : "email" };
}
