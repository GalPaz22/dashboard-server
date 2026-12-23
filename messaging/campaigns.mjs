// Newsletters: one e-mail (or SMS) to the store's whole consented list, or to a segment, the way Flashy sends them.
//
// marketing_campaigns (per store DB), one document per campaign:
//   name, channel: "email" | "sms", subject, preheader, blocks (see campaignEmail in templates.mjs), sms_text, sms_url,
//   utm_campaign, audience: {type: "all"} | {type: "contacts", contact_ids: [hex], label}
//   status: draft → scheduled → sending → sent   (scheduled → draft by unschedule; scheduled | sending → cancelled)
//   send_at, started_at, finished_at, frozen: {products, links} (what everyone gets, fixed when sending starts),
//   progress: {last_id, round, sent, failed, noConsent, suppressed, alreadySent}, lease: {owner, until}
// Every message is a marketing_messages document (flow "campaign", campaign_id, contact_id). Its unique claim_key
// campaign:<campaign>:<contact>:<attempt> is what keeps the server's two instances (and a resumed pass) from sending a
// contact the same campaign twice. The lease keeps one instance at a time on a campaign, so the rate limit holds.
//
// Admin API (header X-Semantix-Admin: $SEMANTIX_ADMIN_TOKEN; anything else gets 404). :store is a MESSAGING_STORES db.
//   GET  /m/admin/:store/campaigns                    → {campaigns: [{_id, name, channel, status, send_at, ...}]}
//   POST /m/admin/:store/campaigns                    body: campaign fields → 201 {campaign, unmatched}
//   GET  /m/admin/:store/campaigns/:id                → {campaign, stats}
//   PUT  /m/admin/:store/campaigns/:id                body: fields to change (draft only, else 409) → {campaign, unmatched}
//   GET  /m/admin/:store/campaigns/:id/preview        → {counts (who would get it now), subject, html, text, missing}
//   POST /m/admin/:store/campaigns/:id/preview        body: {email} → the message as this customer would get it: {subject, html, text, segment, known}
//   POST /m/admin/:store/campaigns/:id/test           body: {to: e-mail or phone} → {ok, dry, error?, subject?}
//   POST /m/admin/:store/campaigns/:id/schedule       body: {send_at?: ISO, default now} → {campaign, live, missing}
//   POST /m/admin/:store/campaigns/:id/unschedule     → {campaign}  (scheduled → draft)
//   POST /m/admin/:store/campaigns/:id/cancel         → {campaign}  (scheduled | sending → cancelled; sent stays sent)
// Campaign fields: {name, channel, subject, preheader, blocks: [{type:"heading"|"text", text} | {type:"image", src, url?, alt?}
//   | {type:"products", title?, ids: [product id]} | {type:"button", text, url}
//   | {type:"personal_text", default, variants: {cart|lapsed|returning|customer|lead: text}} | {type:"personal_products", title?, count}],
//   (personal blocks and {first_name|fallback} fields: personal.mjs), sms_text ("{link}" marks the link),
//   sms_url, utm_campaign, audience: {type:"all"} | {type:"contacts", contact_ids?, emails?, phones?, label?}}
//   (emails / phones are matched to contacts when saved; the ones without a contact come back in `unmatched`).
// Stats: {recipients, sent, failed, unknown (claimed, never confirmed), dry, bounces (permanent), complaints, clicks, clickers, unsubscribes,
//   orders, revenue, ordersAfterClick, revenueAfterClick, skipped: {noConsent, suppressed}} — orders are by the
//   contact's e-mail / phone within 7 days of their message: bought after it, not necessarily because of it.
import crypto from "node:crypto";
import os from "node:os";
import { ObjectId } from "mongodb";
import { CONTACTS, findContact, mayMarket, normalizeEmail, normalizePhone, unsubscribeToken } from "./consent.mjs";
import { MESSAGES, currentItems, ensureMessageIndexes, unsubscribeLink } from "./abandoned-cart.mjs";
import { inSendWindow } from "./stores.mjs";
import { campaignEmail, campaignSms, trackedUrl } from "./templates.mjs";
import { PERSONAL, SEGMENTS, isPersonal, loadPeople, loadShop, personalize } from "./personal.mjs";

export const CAMPAIGNS = "marketing_campaigns";
export const CAMPAIGN_FLOW = "campaign";
export const CAMPAIGN_RULES = {
  batchSize: 200,
  rate: { email: 14, sms: 5 }, // per second: SES's starting quota; SMS gateways are slower
  leaseMs: 2 * 60e3,
  maxAttempts: 3,              // a failure that may pass is tried again in a later round, at most this many times in all
  orderWindowMs: 7 * 864e5,
  maxProducts: 24,
};

const HEX = /^[0-9a-f]{24}$/;
const OWNER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString("hex")}`;
const clockOf = (now) => (typeof now === "function" ? now : () => (now ? new Date(now) : new Date()));
const time = (value) => { const t = value instanceof Date ? +value : Date.parse(value); return Number.isFinite(t) ? t : null; };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- the campaign document ----
const str = (value, max) => String(value ?? "").trim().slice(0, max);
const httpUrl = (value) => { try { const u = new URL(String(value)); return /^https?:$/.test(u.protocol) ? u.toString() : null; } catch { return null; } };

/** Campaign fields from a request body: only what is given, cleaned. Throws {status: 400} with what is wrong. */
export function cleanCampaign(input = {}) {
  const out = {}, errors = [];
  if ("name" in input) out.name = str(input.name, 120);
  if ("channel" in input) { if (["email", "sms"].includes(input.channel)) out.channel = input.channel; else errors.push("channel must be email or sms"); }
  if ("subject" in input) out.subject = str(input.subject, 200);
  if ("preheader" in input) out.preheader = str(input.preheader, 200);
  if ("sms_text" in input) out.sms_text = str(input.sms_text, 600);
  if ("sms_url" in input) { out.sms_url = input.sms_url ? httpUrl(input.sms_url) : null; if (input.sms_url && !out.sms_url) errors.push("sms_url must be an http(s) address"); }
  if ("utm_campaign" in input) { if (/^[\w-]{1,60}$/.test(String(input.utm_campaign ?? ""))) out.utm_campaign = input.utm_campaign; else errors.push("utm_campaign: letters, digits, - and _ only"); }
  if ("blocks" in input) {
    if (!Array.isArray(input.blocks) || input.blocks.length > 40) errors.push("blocks must be a list of at most 40");
    else out.blocks = input.blocks.map((b, i) => {
      const where = `blocks[${i}]`;
      if (b?.type === "heading" || b?.type === "text") return { type: b.type, text: str(b.text, b.type === "heading" ? 200 : 4000) };
      if (b?.type === "image") {
        const src = httpUrl(b.src), url = b.url ? httpUrl(b.url) : null;
        if (!src) errors.push(`${where}: src must be an http(s) address`);
        if (b.url && !url) errors.push(`${where}: url must be an http(s) address`);
        return { type: "image", src, url, alt: str(b.alt, 200) };
      }
      if (b?.type === "products") {
        const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map((id) => str(id, 80)).filter(Boolean))].slice(0, CAMPAIGN_RULES.maxProducts) : [];
        if (!ids.length) errors.push(`${where}: ids is required`);
        return { type: "products", title: str(b.title, 200), ids };
      }
      if (b?.type === "button") {
        const url = httpUrl(b.url);
        if (!url) errors.push(`${where}: url must be an http(s) address`);
        if (!str(b.text, 80)) errors.push(`${where}: text is required`);
        return { type: "button", text: str(b.text, 80), url };
      }
      if (b?.type === "personal_text") {
        const variants = Object.fromEntries(SEGMENTS.map((k) => [k, str(b.variants?.[k], 4000)]).filter(([, v]) => v));
        if (!str(b.default, 4000)) errors.push(`${where}: default is required`);
        return { type: "personal_text", default: str(b.default, 4000), variants };
      }
      if (b?.type === "personal_products") return { type: "personal_products", title: str(b.title, 200), count: Math.min(PERSONAL.maxCount, Math.max(1, Math.round(Number(b.count)) || 4)) };
      errors.push(`${where}: unknown type`);
      return null;
    });
  }
  if ("audience" in input) {
    const a = input.audience || {};
    if (a.type === "all") out.audience = { type: "all" };
    else if (a.type === "contacts") {
      const ids = (Array.isArray(a.contact_ids) ? a.contact_ids : []).map(String);
      if (ids.some((id) => !HEX.test(id))) errors.push("audience.contact_ids must be contact ids");
      if (ids.length > 200000) errors.push("audience: at most 200,000 contacts");
      out.audience = { type: "contacts", contact_ids: [...new Set(ids)], label: str(a.label, 120),
        emails: Array.isArray(a.emails) ? a.emails : [], phones: Array.isArray(a.phones) ? a.phones : [] };
    } else errors.push("audience.type must be all or contacts");
  }
  if (errors.length) throw Object.assign(new Error(errors.join("; ")), { status: 400 });
  return out;
}

/** Contacts for the e-mails / phones of a segment. → {audience (contact ids only), unmatched} */
export async function resolveAudience(db, audience) {
  if (audience?.type !== "contacts") return { audience, unmatched: 0 };
  const ids = new Set(audience.contact_ids);
  let unmatched = 0;
  for (const [key, normalize] of [["emails", normalizeEmail], ["phones", normalizePhone]]) {
    for (const value of audience[key] || []) {
      const contact = normalize(value) && await findContact(db, { [key === "emails" ? "email" : "phone"]: value });
      if (contact) ids.add(String(contact._id)); else unmatched++;
    }
  }
  return { audience: { type: "contacts", contact_ids: [...ids], label: audience.label || "" }, unmatched };
}

/** What still keeps the campaign from being scheduled. */
export function missingForSchedule(campaign) {
  const missing = [];
  if (campaign.channel === "email") {
    if (!campaign.subject) missing.push("subject");
    if (!campaign.blocks?.length) missing.push("blocks");
  } else if (!campaign.sms_text) missing.push("sms_text");
  if (!campaign.audience) missing.push("audience");
  else if (campaign.audience.type === "contacts" && !campaign.audience.contact_ids?.length) missing.push("audience.contact_ids");
  return missing;
}

// ---- rendering ----
/** Product cards as they can be bought now: id → item (sold-out, hidden and unknown products are left out). */
export async function campaignProducts(db, campaign, { productsCollection = "products" } = {}) {
  const ids = [...new Set((campaign.blocks || []).filter((b) => b.type === "products").flatMap((b) => b.ids))];
  if (!ids.length) return [];
  return currentItems(db, ids.map((id) => ({ product_id: id, quantity: 1 })), { productsCollection, maxItems: ids.length });
}

/** Every link in the message, in order: a tracked link names its target by its place in this list. */
export function campaignLinks(store, campaign, products) {
  if (campaign.channel === "sms") return campaign.sms_url ? [campaign.sms_url] : [];
  const links = [];
  campaignEmail({ store, campaign, products: new Map(products.map((p) => [p.product_id, p])),
    href: (url) => { if (!links.includes(url)) links.push(url); return url; }, unsubscribeUrl: "" });
  return links;
}

/** This contact's own version of a personal campaign: {campaign, products, links}; a plain campaign comes back as it is. */
export function forContact({ store, campaign, products, links, person = null, shop = null }) {
  if (!shop) return { campaign, products, links, personal: false };
  const own = personalize(campaign, person, shop, new Map(products.map((p) => [p.product_id, p])));
  const items = [...own.products.values()];
  return { campaign: own.campaign, products: items, links: campaignLinks(store, own.campaign, items), personal: true };
}

export const linkUrl = (base, store, messageId, n) => `${base}/m/l/${store}/${messageId}/${n}`;

/** The message for one contact (or a test address): {subject, html, text} for e-mail, {text} for SMS. */
export function renderCampaign({ store, campaign, products, links, contact, messageId, baseUrl, secret, test = false }) {
  const unsubscribeUrl = contact
    ? `${unsubscribeLink(baseUrl, store.dbName, unsubscribeToken(secret, contact._id, campaign.channel))}?m=${messageId}`
    : `${baseUrl}/m/u/${store.dbName}/test`;
  const href = (url) => { const n = links.indexOf(url); return n >= 0 ? linkUrl(baseUrl, store.dbName, messageId, n) : url; };
  if (campaign.channel === "sms") {
    return { unsubscribeUrl, text: campaignSms({ store, campaign, link: campaign.sms_url ? href(campaign.sms_url) : null, unsubscribeUrl, test }) };
  }
  return { unsubscribeUrl, ...campaignEmail({ store, campaign, products: new Map(products.map((p) => [p.product_id, p])), href, unsubscribeUrl, test }) };
}

// ---- audience ----
const CONTACT_FIELDS = { email: 1, phone: 1, first_name: 1, consent: 1, suppressed: 1 };

function audienceFilter(campaign, afterId) {
  const filter = campaign.audience?.type === "contacts"
    ? { _id: { $in: campaign.audience.contact_ids.map((id) => new ObjectId(id)) } }
    : { [`consent.${campaign.channel}.status`]: "granted" };
  if (afterId) filter._id = { ...(filter._id || {}), $gt: new ObjectId(String(afterId)) };
  return filter;
}

const readBatch = (db, campaign, afterId, size) =>
  db.collection(CONTACTS).find(audienceFilter(campaign, afterId), { projection: CONTACT_FIELDS }).sort({ _id: 1 }).limit(size).toArray();

/** This campaign's messages for these contacts, by contact. */
async function messagesFor(db, campaignId, contactIds) {
  const rows = await db.collection(MESSAGES).find({ campaign_id: campaignId, test: { $ne: true }, contact_id: { $in: contactIds } },
    { projection: { contact_id: 1, status: 1, permanent: 1 } }).toArray();
  const by = new Map();
  for (const r of rows) { const k = String(r.contact_id); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  return by;
}

/** Whether a contact is done with this campaign, else the attempt number of the next try. */
function nextAttempt(rows = [], maxAttempts) {
  if (rows.some((m) => m.status === "sent" || m.status === "sending")) return { done: "alreadySent" };
  if (rows.some((m) => m.status === "failed" && m.permanent)) return { done: "failed" };
  const failed = rows.filter((m) => m.status === "failed").length;
  if (failed >= maxAttempts) return { done: "failed" };
  return { attempt: failed };
}

/** Who would get the campaign now, counted (dry run: reads only). */
export async function countAudience(db, campaign, { rules = CAMPAIGN_RULES } = {}) {
  const counts = { contacts: 0, eligible: 0, noConsent: 0, suppressed: 0, alreadySent: 0 };
  const campaignId = campaign._id ? new ObjectId(String(campaign._id)) : null;
  let last = null;
  for (;;) {
    const batch = await readBatch(db, campaign, last, 1000);
    if (!batch.length) break;
    last = batch[batch.length - 1]._id;
    const sent = campaignId ? await messagesFor(db, campaignId, batch.map((c) => c._id)) : new Map();
    for (const contact of batch) {
      counts.contacts++;
      if (contact.suppressed?.[campaign.channel]) counts.suppressed++;
      else if (!mayMarket(contact, campaign.channel)) counts.noConsent++;
      else if (nextAttempt(sent.get(String(contact._id)), rules.maxAttempts).done) counts.alreadySent++;
      else counts.eligible++;
    }
    if (batch.length < 1000) break;
  }
  return counts;
}

// ---- sending ----
/**
 * One pass for one store. Live: due campaigns start (their products and links are fixed for everyone), and every
 * campaign that is sending goes on from where it stopped, batch by batch at the channel's rate, until it is done, the
 * quiet hours begin, it is cancelled or `shouldStop()` says so. Not live: nothing is written or sent; the summary
 * counts who each due campaign would reach.
 */
export async function runCampaigns(db, { store, senders, secret, baseUrl, live = false, now, productsCollection = "products",
  rules = CAMPAIGN_RULES, log = null, sleep = wait, shouldStop = () => false, owner = OWNER } = {}) {
  const clock = clockOf(now);
  const campaigns = db.collection(CAMPAIGNS);
  const summary = { live, due: 0, started: 0, worked: 0, finished: 0, quiet: 0, sent: 0, failed: 0, wouldSend: [] };
  const due = await campaigns.find({ status: "scheduled", send_at: { $lte: clock() } }).toArray();
  summary.due = due.length;
  if (!live) {
    for (const c of due) summary.wouldSend.push({ campaign: String(c._id), name: c.name, channel: c.channel, ...await countAudience(db, c, { rules }) });
    return summary;
  }
  await ensureCampaignIndexes(db);
  for (const c of due) {
    const products = await campaignProducts(db, c, { productsCollection });
    const started = await campaigns.findOneAndUpdate({ _id: c._id, status: "scheduled" }, { $set: {
      status: "sending", started_at: clock(), frozen: { products, links: campaignLinks(store, c, products) },
      progress: { last_id: null, round: 0, sent: 0, failed: 0, noConsent: 0, suppressed: 0, alreadySent: 0 }, lease: null } });
    if (started) summary.started++;
  }
  for (const c of await campaigns.find({ status: "sending" }, { projection: { _id: 1 } }).toArray()) {
    if (shouldStop()) break;
    const result = await workCampaign(db, c._id, { store, senders, secret, baseUrl, clock, rules, log, sleep, shouldStop, owner, productsCollection });
    if (!result) continue;
    summary.worked++;
    summary.sent += result.sent;
    summary.failed += result.failed;
    if (result.quiet) summary.quiet++;
    if (result.finished) summary.finished++;
  }
  return summary;
}

async function workCampaign(db, campaignId, { store, senders, secret, baseUrl, clock, rules, log, sleep, shouldStop, owner, productsCollection }) {
  const campaigns = db.collection(CAMPAIGNS), messages = db.collection(MESSAGES);
  const t0 = clock();
  const leased = await campaigns.findOneAndUpdate(
    { _id: campaignId, status: "sending", $or: [{ lease: null }, { "lease.until": { $lt: t0 } }, { "lease.owner": owner }] },
    { $set: { lease: { owner, until: new Date(+t0 + rules.leaseMs) } } });
  if (!leased) return null; // the other instance is on it
  const result = { sent: 0, failed: 0, quiet: false, finished: false };
  const channel = leased.channel;
  let shop = null; // personal campaigns: the catalogue and what is bought with what, read once per pass
  const rate = Math.max(1, rules.rate[channel] || 1);
  let groupAt = 0; // when the last group of `rate` messages began, across batches
  for (;;) {
    if (shouldStop()) break;
    const t = clock();
    if (!inSendWindow(store, channel, t)) { result.quiet = true; break; }
    // Renewing the lease also notices a cancel.
    const campaign = await campaigns.findOneAndUpdate({ _id: campaignId, status: "sending", "lease.owner": owner },
      { $set: { "lease.until": new Date(+t + rules.leaseMs) } });
    if (!campaign) break;
    const progress = campaign.progress || {};
    const batch = await readBatch(db, campaign, progress.last_id, rules.batchSize);
    if (!batch.length) {
      // End of the list. Failures that may pass get another round; then the campaign is done.
      if ((progress.round || 0) + 1 < rules.maxAttempts && await hasRetryable(db, campaignId, rules)) {
        await campaigns.updateOne({ _id: campaignId }, { $set: { "progress.last_id": null }, $inc: { "progress.round": 1 } });
        continue;
      }
      await campaigns.updateOne({ _id: campaignId, status: "sending" }, { $set: { status: "sent", finished_at: clock(), lease: null } });
      result.finished = true;
      break;
    }
    const existing = await messagesFor(db, campaignId, batch.map((c) => c._id));
    const inc = { noConsent: 0, suppressed: 0, alreadySent: 0, sent: 0, failed: 0 };
    const todo = [];
    for (const contact of batch) {
      if (contact.suppressed?.[channel]) { inc.suppressed++; continue; }
      if (!mayMarket(contact, channel)) { inc.noConsent++; continue; }
      const next = nextAttempt(existing.get(String(contact._id)), rules.maxAttempts);
      if (next.done) { if (next.done === "alreadySent" && !progress.round) inc.alreadySent++; continue; }
      todo.push({ contact, attempt: next.attempt });
    }
    if (todo.length && isPersonal(campaign)) shop ||= await loadShop(db, { productsCollection, rules: store.personal, now: t });
    const people = shop ? await loadPeople(db, todo.map((x) => x.contact), { now: t }) : new Map();
    // `rate` messages at a time, each group taking at least a second.
    for (let k = 0; k < todo.length; k += rate) {
      const left = 1000 - (Date.now() - groupAt);
      if (left > 0) await sleep(left);
      groupAt = Date.now();
      await Promise.all(todo.slice(k, k + rate).map(async ({ contact, attempt }) => {
        const ok = await sendOne(db, { campaign, contact, attempt, store, senders, secret, baseUrl, clock, log, shop, person: people.get(String(contact._id)) });
        if (ok === true) inc.sent++; else if (ok === false) inc.failed++;
      }));
    }
    result.sent += inc.sent;
    result.failed += inc.failed;
    await campaigns.updateOne({ _id: campaignId }, { $set: { "progress.last_id": batch[batch.length - 1]._id },
      $inc: Object.fromEntries(Object.entries(inc).map(([k, v]) => [`progress.${k}`, v])) });
  }
  return result;
}

/** true sent, false failed, null not ours (another instance claimed this contact first). */
async function sendOne(db, { campaign, contact, attempt, store, senders, secret, baseUrl, clock, log, shop, person }) {
  const messages = db.collection(MESSAGES);
  const messageId = new ObjectId();
  const own = forContact({ store, campaign, products: campaign.frozen?.products || [], links: campaign.frozen?.links || [], person, shop });
  try {
    // A personal message keeps its own links: the campaign's frozen list is not what this contact got.
    await messages.insertOne({ _id: messageId, flow: CAMPAIGN_FLOW, campaign_id: campaign._id, channel: campaign.channel,
      ...(own.personal ? { links: own.links, segment: person?.segment || "unknown" } : {}),
      contact_id: contact._id, status: "sending", attempts: 0, created_at: clock(),
      claim_key: `${CAMPAIGN_FLOW}:${campaign._id}:${contact._id}:${attempt}` });
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
  const content = renderCampaign({ store, campaign: own.campaign, products: own.products, links: own.links,
    contact, messageId: messageId.toHexString(), baseUrl, secret });
  const result = await deliver(senders, { store, campaign, contact: { email: contact.email, phone: contact.phone }, content, ref: messageId.toHexString() });
  if (result.ok) {
    await messages.updateOne({ _id: messageId }, { $set: { status: "sent", sent_at: clock(), provider_id: result.id, dry: !!result.dry } });
    return true;
  }
  log?.error(`[MESSAGING] ${store.dbName} campaign ${campaign._id} ${campaign.channel}: ${result.error}`);
  await messages.updateOne({ _id: messageId }, { $set: { status: "failed", error: result.error, permanent: !!result.permanent }, $inc: { attempts: 1 } });
  return false;
}

function deliver(senders, { store, campaign, contact, content, ref }) {
  return campaign.channel === "email"
    ? senders.email({ to: contact.email, subject: content.subject, html: content.html, text: content.text, unsubscribeUrl: content.unsubscribeUrl,
      tags: { flow: CAMPAIGN_FLOW, store: store.dbName, campaign: String(campaign._id) } })
    : senders.sms({ to: contact.phone, text: content.text, source: store.smsSource, campaign: `${store.dbName} ${campaign.name || CAMPAIGN_FLOW}`, ref });
}

async function hasRetryable(db, campaignId, rules) {
  const failed = await db.collection(MESSAGES).find({ campaign_id: campaignId, status: "failed", permanent: { $ne: true }, test: { $ne: true } },
    { projection: { contact_id: 1 } }).toArray();
  if (!failed.length) return false;
  const by = await messagesFor(db, campaignId, [...new Map(failed.map((m) => [String(m.contact_id), m.contact_id])).values()]);
  return [...by.values()].some((rows) => !nextAttempt(rows, rules.maxAttempts).done);
}

/** The campaign as the customer with this e-mail would get it now (e-mail null: someone we know nothing about). */
export async function campaignFor(db, { store, campaign, email = null, productsCollection = "products", now = new Date() }) {
  const products = await campaignProducts(db, campaign, { productsCollection });
  const links = campaignLinks(store, campaign, products);
  if (!isPersonal(campaign)) return { ...forContact({ store, campaign, products, links }), person: null };
  const shop = await loadShop(db, { productsCollection, rules: store.personal, now });
  const person = email ? (await loadPeople(db, [{ _id: "one", email }], { now })).get("one") : null;
  return { ...forContact({ store, campaign, products, links, person, shop }), person };
}

/** A test message to one address, outside the audience and the counts. */
export async function sendTest(db, { campaign, to, store, senders, secret, baseUrl, productsCollection = "products", now }) {
  const clock = clockOf(now);
  const address = campaign.channel === "email" ? normalizeEmail(to) : normalizePhone(to);
  if (!address) return { ok: false, error: campaign.channel === "email" ? "not an e-mail address" : "not a phone number" };
  const contact = await findContact(db, campaign.channel === "email" ? { email: address } : { phone: address });
  const { campaign: own, products, links } = await campaignFor(db, { store, campaign, email: address, productsCollection, now: clock() });
  const messageId = new ObjectId();
  await db.collection(MESSAGES).insertOne({ _id: messageId, flow: CAMPAIGN_FLOW, campaign_id: campaign._id, channel: campaign.channel,
    test: true, links, status: "sending", created_at: clock(), claim_key: `${CAMPAIGN_FLOW}-test:${messageId}` });
  const content = renderCampaign({ store, campaign: own, products, links, contact, messageId: messageId.toHexString(), baseUrl, secret, test: true });
  const result = await deliver(senders, { store, campaign, contact: { email: address, phone: address }, content, ref: messageId.toHexString() });
  await db.collection(MESSAGES).updateOne({ _id: messageId }, { $set: result.ok
    ? { status: "sent", sent_at: clock(), provider_id: result.id, dry: !!result.dry } : { status: "failed", error: result.error } });
  return { ok: result.ok, dry: !!result.dry, ...(result.ok ? {} : { error: result.error }), subject: content.subject || null };
}

// ---- counts ----
/** Sent, failed, clicks, unsubscribes and orders within the window after each contact's message. */
export async function campaignStats(db, campaignId, { windowMs = CAMPAIGN_RULES.orderWindowMs } = {}) {
  const id = new ObjectId(String(campaignId));
  const campaign = await db.collection(CAMPAIGNS).findOne({ _id: id }, { projection: { channel: 1, progress: 1 } });
  const rows = await db.collection(MESSAGES).find({ campaign_id: id, test: { $ne: true } },
    { projection: { contact_id: 1, status: 1, clicks: 1, clicked_at: 1, sent_at: 1, dry: 1, bounce: 1, complaint: 1, _id: 1 } }).toArray();
  const byContact = new Map();
  for (const r of rows) { const k = String(r.contact_id); if (!byContact.has(k)) byContact.set(k, []); byContact.get(k).push(r); }
  const stats = { recipients: byContact.size, sent: 0, failed: 0, unknown: 0, dry: 0, bounces: 0, complaints: 0, clicks: 0, clickers: 0, unsubscribes: 0,
    orders: 0, revenue: 0, ordersAfterClick: 0, revenueAfterClick: 0,
    skipped: { noConsent: campaign?.progress?.noConsent || 0, suppressed: campaign?.progress?.suppressed || 0 } };
  const delivered = new Map(); // contact → its sent message
  for (const [k, list] of byContact) {
    const sent = list.find((m) => m.status === "sent");
    if (sent?.dry) stats.dry++;
    else if (sent) { stats.sent++; delivered.set(k, sent); }
    else if (list.some((m) => m.status === "sending")) stats.unknown++;
    else stats.failed++;
    if (list.some((m) => m.bounce?.permanent)) stats.bounces++;
    if (list.some((m) => m.complaint)) stats.complaints++;
    const clicks = list.reduce((s, m) => s + (m.clicks || 0), 0);
    stats.clicks += clicks;
    if (clicks) stats.clickers++;
  }
  if (!rows.length) return stats;
  const messageIds = new Set(rows.map((m) => String(m._id)));
  const contacts = await db.collection(CONTACTS).find({ _id: { $in: [...byContact.keys()].map((k) => new ObjectId(k)) } },
    { projection: { email: 1, phone: 1, consent: 1 } }).toArray();
  for (const c of contacts) {
    if (Object.values(c.consent || {}).some((v) => v?.status === "revoked" && messageIds.has(String(v.message_id)))) stats.unsubscribes++;
  }
  if (!delivered.size) return stats;
  const first = Math.min(...[...delivered.values()].map((m) => +m.sent_at));
  const orders = await db.collection("checkout_events").find({ event_type: "checkout_completed", timestamp: { $gte: new Date(first).toISOString() } },
    { projection: { customer: 1, total: 1, total_price: 1, timestamp: 1 } }).toArray();
  const byEmail = new Map(), byPhone = new Map();
  for (const o of orders) {
    for (const [map, key] of [[byEmail, normalizeEmail(o.customer?.email)], [byPhone, normalizePhone(o.customer?.phone)]]) {
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(o);
    }
  }
  const counted = new Set();
  for (const c of contacts) {
    const m = delivered.get(String(c._id));
    if (!m) continue;
    const mine = [...(c.email && byEmail.get(c.email) || []), ...(c.phone && byPhone.get(c.phone) || [])];
    for (const o of mine) {
      const at = time(o.timestamp);
      if (counted.has(String(o._id)) || at < +m.sent_at || at - +m.sent_at > windowMs) continue;
      counted.add(String(o._id));
      const total = Number(o.total ?? o.total_price) || 0;
      stats.orders++;
      stats.revenue += total;
      if (m.clicked_at && at >= +new Date(m.clicked_at)) { stats.ordersAfterClick++; stats.revenueAfterClick += total; }
    }
  }
  stats.revenue = Math.round(stats.revenue);
  stats.revenueAfterClick = Math.round(stats.revenueAfterClick);
  return stats;
}

const indexed = new Set();
export async function ensureCampaignIndexes(db) {
  if (indexed.has(db.databaseName)) return;
  await ensureMessageIndexes(db);
  await db.collection(MESSAGES).createIndex({ campaign_id: 1, contact_id: 1 }, { partialFilterExpression: { campaign_id: { $exists: true } } });
  await db.collection(CAMPAIGNS).createIndex({ status: 1, send_at: 1 });
  indexed.add(db.databaseName);
}

// ---- routes ----
const safeEqual = (a, b) => { const x = Buffer.from(String(a ?? "")), y = Buffer.from(String(b ?? "")); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const PUBLIC_FIELDS = { frozen: 0, lease: 0 };

/**
 * Public tracked links (GET /m/l/:store/:message/:n) and the admin API described at the top of this file.
 * options.senders(store, {test}) → {email, sms}; options.isLive(name) → whether the store really sends.
 */
export function registerCampaignRoutes(app, { getDb, env = process.env, log = console, productsCollection = async () => "products",
  senders, isLive = () => false, known, now } = {}) {
  const clock = clockOf(now);
  const baseUrl = () => env.MESSAGING_BASE_URL || "https://api.semantix-ai.com";
  const secret = () => env.MESSAGING_SECRET || "dry-run";

  app.get("/m/l/:store/:id/:n", async (req, res) => {
    const store = known(req.params.store);
    if (!store) return res.status(404).end();
    let target = store.site;
    try {
      if (HEX.test(req.params.id) && /^\d{1,3}$/.test(req.params.n)) {
        const db = await getDb(store.dbName);
        const message = await db.collection(MESSAGES).findOneAndUpdate({ _id: new ObjectId(req.params.id), flow: CAMPAIGN_FLOW },
          { $inc: { clicks: 1 }, $min: { clicked_at: clock() } }, { projection: { campaign_id: 1, channel: 1, links: 1 } });
        if (message) {
          const campaign = await db.collection(CAMPAIGNS).findOne({ _id: message.campaign_id }, { projection: { frozen: 1, utm_campaign: 1 } });
          const url = (message.links || campaign?.frozen?.links || [])[Number(req.params.n)];
          if (url) target = trackedUrl(url, { channel: message.channel, flow: campaign?.utm_campaign || `campaign-${message.campaign_id}`, messageId: req.params.id });
        }
      }
    } catch (error) {
      log.error(`[MESSAGING] campaign link: ${error.message}`);
    }
    res.set("Cache-Control", "no-store").redirect(302, target);
  });

  const admin = (handler) => async (req, res) => {
    const token = env.SEMANTIX_ADMIN_TOKEN;
    const store = known(req.params.store);
    if (!token || !safeEqual(req.get?.("X-Semantix-Admin"), token) || !store) return res.status(404).end();
    try {
      const db = await getDb(store.dbName);
      let campaign = null;
      if (req.params.id) {
        if (!HEX.test(req.params.id)) return res.status(404).json({ error: "no such campaign" });
        campaign = await db.collection(CAMPAIGNS).findOne({ _id: new ObjectId(req.params.id) });
        if (!campaign) return res.status(404).json({ error: "no such campaign" });
      }
      res.set("Cache-Control", "no-store");
      await handler({ req, res, store, db, campaign });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      log.error(`[MESSAGING] campaigns admin: ${error.message}`);
      res.status(500).json({ error: error.message });
    }
  };
  const visible = ({ frozen, lease, ...campaign }) => campaign;
  const transition = async (db, campaign, from, set) => {
    const updated = await db.collection(CAMPAIGNS).findOneAndUpdate({ _id: campaign._id, status: { $in: from } },
      { $set: { ...set, updated_at: clock() } }, { returnDocument: "after", projection: PUBLIC_FIELDS });
    if (!updated) throw Object.assign(new Error(`campaign is ${campaign.status}`), { status: 409 });
    return updated;
  };

  app.get("/m/admin/:store/campaigns", admin(async ({ res, db }) => {
    const campaigns = await db.collection(CAMPAIGNS).find({}, { projection: { blocks: 0, frozen: 0, lease: 0, "audience.contact_ids": 0 } })
      .sort({ created_at: -1 }).limit(200).toArray();
    res.json({ campaigns });
  }));

  app.post("/m/admin/:store/campaigns", admin(async ({ req, res, db }) => {
    const fields = cleanCampaign(req.body);
    const { audience, unmatched } = await resolveAudience(db, fields.audience || { type: "all" });
    const doc = { name: "", channel: "email", subject: "", preheader: "", blocks: [], sms_text: "", sms_url: null, ...fields, audience,
      status: "draft", created_at: clock(), updated_at: clock() };
    const { insertedId } = await db.collection(CAMPAIGNS).insertOne(doc);
    if (!doc.utm_campaign) await db.collection(CAMPAIGNS).updateOne({ _id: insertedId }, { $set: { utm_campaign: `campaign-${insertedId}` } });
    res.status(201).json({ campaign: visible(await db.collection(CAMPAIGNS).findOne({ _id: insertedId })), unmatched });
  }));

  app.get("/m/admin/:store/campaigns/:id", admin(async ({ res, db, campaign }) => {
    res.json({ campaign: visible(campaign), stats: await campaignStats(db, campaign._id) });
  }));

  app.put("/m/admin/:store/campaigns/:id", admin(async ({ req, res, db, campaign }) => {
    if (campaign.status !== "draft") throw Object.assign(new Error(`only a draft can be edited (this one is ${campaign.status}${campaign.status === "scheduled" ? ": unschedule it first" : ""})`), { status: 409 });
    const fields = cleanCampaign(req.body);
    let unmatched = 0;
    if (fields.audience) ({ audience: fields.audience, unmatched } = await resolveAudience(db, fields.audience));
    res.json({ campaign: visible(await transition(db, campaign, ["draft"], fields)), unmatched });
  }));

  app.get("/m/admin/:store/campaigns/:id/preview", admin(async ({ res, store, db, campaign }) => {
    const { campaign: own, products } = await campaignFor(db, { store, campaign, productsCollection: await productsCollection(store.dbName), now: clock() });
    const content = renderCampaign({ store, campaign: own, products, links: [], contact: null, messageId: "preview", baseUrl: baseUrl(), secret: secret() });
    const missingProducts = [...new Set((campaign.blocks || []).filter((b) => b.type === "products").flatMap((b) => b.ids))]
      .filter((id) => !products.some((p) => p.product_id === String(id)));
    res.json({ counts: await countAudience(db, campaign), subject: content.subject || null, html: content.html || null, text: content.text,
      missing: missingForSchedule(campaign), missingProducts });
  }));

  app.post("/m/admin/:store/campaigns/:id/preview", admin(async ({ req, res, store, db, campaign }) => {
    const email = normalizeEmail(req.body?.email);
    if (!email) return res.status(400).json({ error: "email is required" });
    const { campaign: own, products, person } = await campaignFor(db, { store, campaign, email, productsCollection: await productsCollection(store.dbName), now: clock() });
    const content = renderCampaign({ store, campaign: own, products, links: [], contact: null, messageId: "preview", baseUrl: baseUrl(), secret: secret() });
    res.json({ subject: content.subject || null, html: content.html || null, text: content.text, segment: person?.segment || null,
      known: !!person && (person.purchases > 0 || person.viewed.length > 0 || person.cart.length > 0) });
  }));

  app.post("/m/admin/:store/campaigns/:id/test", admin(async ({ req, res, store, db, campaign }) => {
    if (!req.body?.to) return res.status(400).json({ error: "to is required" });
    const result = await sendTest(db, { campaign, to: req.body.to, store, senders: senders(store, { test: true }), secret: secret(), baseUrl: baseUrl(),
      productsCollection: await productsCollection(store.dbName), now: clock });
    log.log(`[MESSAGING] ${store.dbName}: campaign ${campaign._id} test ${campaign.channel} ${result.ok ? (result.dry ? "dry" : "sent") : "failed"}`);
    res.status(result.ok ? 200 : 400).json(result);
  }));

  app.post("/m/admin/:store/campaigns/:id/schedule", admin(async ({ req, res, store, campaign }) => {
    const missing = missingForSchedule(campaign);
    if (missing.length) return res.status(400).json({ error: `missing ${missing.join(", ")}`, missing });
    const sendAt = req.body?.send_at ? new Date(req.body.send_at) : clock();
    if (!Number.isFinite(+sendAt)) return res.status(400).json({ error: "send_at must be a date" });
    const updated = await transition(await getDb(store.dbName), campaign, ["draft"], { status: "scheduled", send_at: sendAt });
    log.log(`[MESSAGING] ${store.dbName}: campaign ${campaign._id} scheduled for ${sendAt.toISOString()}`);
    res.json({ campaign: updated, live: isLive(store.dbName), missing: store.missing });
  }));

  app.post("/m/admin/:store/campaigns/:id/unschedule", admin(async ({ res, db, campaign }) => {
    res.json({ campaign: await transition(db, campaign, ["scheduled"], { status: "draft", send_at: null }) });
  }));

  app.post("/m/admin/:store/campaigns/:id/cancel", admin(async ({ res, store, db, campaign }) => {
    const updated = await transition(db, campaign, ["scheduled", "sending"], { status: "cancelled", cancelled_at: clock(), lease: null });
    log.log(`[MESSAGING] ${store.dbName}: campaign ${campaign._id} cancelled`);
    res.json({ campaign: updated });
  }));
}
