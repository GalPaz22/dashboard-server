// A store's full Flashy contacts export → our own customer records, marketing consent, and links to site sessions.
//
//   node messaging/import-flashy-customers.mjs <store> <export.csv> [--apply]     import (re-runnable, upsert by contact_id)
//   node messaging/import-flashy-customers.mjs <store> --link [--apply]            only re-link customers ↔ sessions
//
// Without --apply nothing is written; it prints counts only (never customer details).
//
// Writes (per store DB):
// - crm_contacts: one document per Flashy contact (_id = "flashy:<contact_id>"): normalized email/phone, name, city,
//   birthday, Flashy's consent statuses, RFM, purchases (online + branches), favourites, products bought/viewed/in cart,
//   e-mail engagement, loyalty, signup source. Plus links: session_ids, order_ids, matched_by, last_order_at.
// - session_identities: crm_contact_id + crm (a short summary) on every session whose order e-mail or phone matches.
//   Orders we saved without contact details are first given their customer by purchase time (matchOrders).
// - marketing_contacts (only when the export has consent columns): consent per channel. "subscribed" → granted, "unsubscribed" → revoked, "non-subscribed" →
//   nothing. A revoke already in our DB (our unsubscribe link) is never re-granted. SMS consent goes to one contact
//   per phone number (families share phones; one SMS per number), and any revoke on that number revokes it for all.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseCsv } from "./import-contacts.mjs";
import { CONTACTS, ensureContactIndexes, normalizeEmail, normalizePhone } from "./consent.mjs";

export const CRM = "crm_contacts";

const num = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v));
const when = (v) => {
  if (!v) return undefined;
  const t = Date.parse(String(v).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? "" : "Z"));
  return Number.isFinite(t) ? new Date(t) : undefined;
};
const list = (v) => {
  if (!v) return undefined;
  try { const a = JSON.parse(v); return Array.isArray(a) ? a.map(String).filter(Boolean) : undefined; } catch { return undefined; }
};
const text = (v, max = 200) => {
  const s = String(v ?? "").trim();
  if (!s) return undefined;
  let out = s;
  try { out = decodeURIComponent(s); } catch {}
  return out.slice(0, max);
};
const status = (v) => (/^subscribed$/i.test(v) ? "subscribed" : /^unsubscribed$/i.test(v) ? "unsubscribed" : /non/i.test(v) ? "non-subscribed" : undefined);
const clean = (o) => {
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v === undefined || (Array.isArray(v) && !v.length)) delete o[k];
    else if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)) { clean(v); if (!Object.keys(v).length) delete o[k]; }
  }
  return o;
};

/** One Flashy export row → crm_contacts document (without links), or null without contact_id. */
export function crmDocument(row, { file, now = new Date() } = {}) {
  if (!row.contact_id) return null;
  const email = normalizeEmail(row.email), phone = normalizePhone(row.phone);
  return clean({
    _id: `flashy:${row.contact_id}`,
    source: "flashy",
    flashy_id: row.contact_id,
    email: email || undefined,
    phone: phone || undefined,
    first_name: text(row.first_name, 80),
    last_name: text(row.last_name, 80),
    birthday: when(row.birthday),
    city: text(row.city, 80),
    address: text(row.address),
    consent: { email: status(row.email_marketing_consent), sms: status(row.sms_marketing_consent), whatsapp: status(row.whatsapp_marketing_consent) },
    signup: {
      created_at: when(row.created_at), popup: text(row.popup_signup), lists: text(row.store_location),
      referral: text(row.referral), source: text(row.source), medium: text(row.medium), campaign: text(row.campaign),
      first_page: text(row.first_page_view),
    },
    rfm: row.current_rfm_segment ? { segment: row.current_rfm_segment, score: row.current_rfm_score, previous_segment: text(row.previous_rfm_segment), previous_score: text(row.previous_rfm_score), at: when(row.rfm_updated_at) } : undefined,
    purchases: {
      total: num(row.total_purchases), offline: num(row.total_offline_purchases), spent: num(row.total_spent), aov: num(row.average_order_value),
      first_at: when(row.first_purchase), last_at: when(row.last_purchase), cycle_days: num(row.purchase_cycle), next_at: when(row.next_purchase),
      products: list(row.purchased_products),
    },
    favorite: { branch: text(row.favorite_branch), category: text(row.favorite_category), brand: text(row.favorite_brand) },
    cart: num(row.total_products_in_cart) ? { value: num(row.cart_value), count: num(row.total_products_in_cart), products: list(row.products_in_cart), at: when(row.cart_last_updated) } : undefined,
    viewed_products: list(row.viewed_products),
    site: { first_seen: when(row.first_seen), last_seen: when(row.last_seen), page_views: num(row.total_page_views), last_page: text(row.last_page_view), timezone: text(row.timezone) },
    email_engagement: { opens: num(row.total_emails_opened), clicks: num(row.total_email_clicks), last_open_at: when(row.last_opened_email), last_click_at: when(row.last_clicked_email) },
    loyalty: row.loyalty_membership === "1" ? { member: true, since: when(row.loyalty_membership_created) } : undefined,
    tags: list(row.tags),
    flashy_updated_at: when(row.updated_at),
    file,
    imported_at: now,
  });
}

/** Consent changes for marketing_contacts, merged by person (e-mail, else phone). Pure; `existing` = current docs. */
export function planConsent(docs, existing = []) {
  const byEmail = new Map(), byPhone = new Map();
  const people = [];
  const add = (p) => { people.push(p); if (p.email) byEmail.set(p.email, p); if (p.phone && !byPhone.has(p.phone)) byPhone.set(p.phone, p); return p; };
  for (const c of existing) add({ _id: c._id, email: c.email || null, phone: c.phone || null, first_name: c.first_name || "", consent: structuredClone(c.consent || {}), existing: true, changed: false, flashy: [] });
  for (const d of docs) {
    if (!d.email && !d.phone) continue;
    let p = (d.email && byEmail.get(d.email)) || (!d.email && d.phone && byPhone.get(d.phone)) || null;
    if (!p) p = add({ email: d.email || null, phone: d.phone || null, first_name: d.first_name || "", consent: {}, existing: false, changed: true, flashy: [] });
    if (!p.phone && d.phone) { p.phone = d.phone; p.changed = true; if (!byPhone.has(d.phone)) byPhone.set(d.phone, p); }
    p.flashy.push(d.flashy_id);
    const evidence = { source: "flashy_export", file: d.file, flashy_id: d.flashy_id, flashy_status: null, signed_up_at: d.signup?.created_at || null, popup: d.signup?.popup || null, lists: d.signup?.lists || null };
    const set = (ch, s) => {
      const cur = p.consent[ch];
      if (s === "unsubscribed") {
        if (cur?.status !== "revoked") { p.consent[ch] = { status: "revoked", source: "flashy_import", at: d.flashy_updated_at || d.imported_at, evidence: { ...evidence, flashy_status: s } }; p.changed = true; }
      } else if (s === "subscribed" && !cur) {
        p.consent[ch] = { status: "granted", source: "flashy_import", at: d.signup?.created_at || d.imported_at, evidence: { ...evidence, flashy_status: s } }; p.changed = true;
      }
    };
    if (d.email) set("email", d.consent?.email);
    if (d.phone) set("sms", d.consent?.sms);
  }
  // One SMS per number: a revoke anywhere on the number revokes all; otherwise only the first granted keeps it.
  const phones = new Map();
  for (const p of people) if (p.phone) (phones.get(p.phone) || phones.set(p.phone, []).get(p.phone)).push(p);
  let sharedPhones = 0;
  for (const group of phones.values()) {
    if (group.length < 2) continue;
    sharedPhones++;
    const revoked = group.find((p) => p.consent.sms?.status === "revoked");
    let kept = false;
    for (const p of group) {
      if (revoked && p.consent.sms?.status !== "revoked") { p.consent.sms = { ...revoked.consent.sms, evidence: { ...revoked.consent.sms.evidence, shared_phone: true } }; p.changed = true; }
      else if (!revoked && p.consent.sms?.status === "granted") {
        if (kept && p.consent.sms.source === "flashy_import") { delete p.consent.sms; p.changed = true; } else kept = true;
      }
    }
  }
  const count = (ch, s) => people.filter((p) => p.consent[ch]?.status === s).length;
  return { people, counts: { people: people.length, new: people.filter((p) => !p.existing).length, changed: people.filter((p) => p.changed).length, sharedPhones,
    email: { granted: count("email", "granted"), revoked: count("email", "revoked") }, sms: { granted: count("sms", "granted"), revoked: count("sms", "revoked") } } };
}

const summary = (c) => clean({
  segment: c.rfm?.segment, purchases: c.purchases?.total, offline: c.purchases?.offline, spent: c.purchases?.spent, last_purchase_at: c.purchases?.last_at,
  branch: c.favorite?.branch, category: c.favorite?.category, city: c.city, loyalty: c.loyalty?.member || undefined,
  email_consent: c.consent?.email, sms_consent: c.consent?.sms,
});

/** Links crm_contacts ↔ session_identities by e-mail, then phone. Returns counts. */
export async function linkSessions(db, { apply = false, now = new Date(), crm: given = null } = {}) {
  const crm = given || await db.collection(CRM).find({}, { projection: { email: 1, phone: 1, rfm: 1, purchases: 1, favorite: 1, city: 1, loyalty: 1, consent: 1 } }).toArray();
  const byEmail = new Map(), byPhone = new Map();
  for (const c of crm) { if (c.email) byEmail.set(c.email, c); if (c.phone) (byPhone.get(c.phone) || byPhone.set(c.phone, []).get(c.phone)).push(c); }
  const identities = await db.collection("session_identities").find({}, { projection: { session_id: 1, email: 1, phone: 1, order_ids: 1, updated_at: 1, crm_contact_id: 1 } }).toArray();
  const links = new Map(); // crm _id → {sessions:Set, orders:Set, by:Set, last}
  const idOps = [];
  const counts = { identities: identities.length, matched: 0, byEmail: 0, byPhone: 0, unmatched: 0, crmContacts: crm.length, crmLinked: 0 };
  for (const s of identities) {
    const e = normalizeEmail(s.email), p = normalizePhone(s.phone);
    let c = e && byEmail.get(e), by = "email";
    if (!c && p) { const group = byPhone.get(p) || []; c = group.length === 1 ? group[0] : group.find((g) => !g.email) || group[0]; by = "phone"; }
    if (!c) { counts.unmatched++; continue; }
    counts.matched++; counts[by === "email" ? "byEmail" : "byPhone"]++;
    const l = links.get(c._id) || links.set(c._id, { sessions: new Set(), orders: new Set(), by: new Set(), last: null }).get(c._id);
    l.sessions.add(s.session_id); (s.order_ids || []).forEach((o) => l.orders.add(String(o))); l.by.add(by);
    if (s.updated_at && (!l.last || s.updated_at > l.last)) l.last = s.updated_at;
    idOps.push({ updateOne: { filter: { _id: s._id }, update: { $set: { crm_contact_id: c._id, crm: summary(c), crm_matched_by: by, crm_linked_at: now } } } });
  }
  counts.crmLinked = links.size;
  // Browsing and chats behind the linked sessions.
  const sessionIds = [...links.values()].flatMap((l) => [...l.sessions]);
  counts.withBrowsing = (await db.collection("visitor_profiles").distinct("session_id", { session_id: { $in: sessionIds } })).length;
  counts.withConcierge = (await db.collection("concierge_conversations").distinct("session_id", { session_id: { $in: sessionIds } })).length;
  counts.withSearches = (await db.collection("queries").distinct("session_id", { session_id: { $in: sessionIds } }).catch(() => [])).length;
  if (apply) {
    for (let i = 0; i < idOps.length; i += 1000) await db.collection("session_identities").bulkWrite(idOps.slice(i, i + 1000), { ordered: false });
    const crmOps = [...links].map(([id, l]) => ({ updateOne: { filter: { _id: id }, update: { $set: { session_ids: [...l.sessions], order_ids: [...l.orders], matched_by: [...l.by], last_session_at: l.last, linked_at: now } } } }));
    for (let i = 0; i < crmOps.length; i += 1000) await db.collection(CRM).bulkWrite(crmOps.slice(i, i + 1000), { ordered: false });
    await db.collection("session_identities").createIndex({ crm_contact_id: 1 });
  }
  return counts;
}

const ORDER_WINDOW_MS = 2 * 60e3;
const itemIds = (o) => (o.line_items || o.products || []).map((i) => String(i?.product_id ?? i?.id ?? "")).filter(Boolean);

/**
 * Orders without contact details → the customer whose first or last purchase is that order: same time (±2 min), a
 * product in common, the same total when it is their only purchase, and nobody else fits. Pure.
 */
export function matchOrders(orders, crm) {
  const purchases = [];
  for (const c of crm) {
    const p = c.purchases;
    if (!p?.products?.length || (!c.email && !c.phone)) continue;
    for (const t of new Set([p.first_at, p.last_at].filter(Boolean).map(Number))) purchases.push({ t, c, ids: new Set(p.products.map(String)) });
  }
  purchases.sort((a, b) => a.t - b.t);
  const matches = [];
  for (const o of orders) {
    const at = Number(o.created_at), ids = itemIds(o), found = new Map();
    let lo = 0, hi = purchases.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (purchases[mid].t < at - ORDER_WINDOW_MS) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < purchases.length && purchases[i].t <= at + ORDER_WINDOW_MS; i++) {
      const { c, ids: bought } = purchases[i];
      if (!ids.some((id) => bought.has(id))) continue;
      if (c.purchases.total === 1 && c.purchases.spent != null && o.total_price != null && Math.abs(c.purchases.spent - Number(o.total_price)) > 1.5) continue;
      found.set(c._id, c);
    }
    if (found.size === 1) matches.push({ order: o, contact: [...found.values()][0] });
  }
  return matches;
}

/**
 * Writes matchOrders into session_identities (source "crm_order_match"; undo = delete that source). A session that is
 * already identified keeps its details. Orders carrying their own e-mail or phone are only used to check the matching.
 */
export async function identifyOrders(db, { apply = false, now = new Date(), crm: given = null } = {}) {
  const crm = given || await db.collection(CRM).find({ "purchases.total": { $gt: 0 } }, { projection: { email: 1, phone: 1, first_name: 1, purchases: 1 } }).toArray();
  const orders = (await db.collection("checkout_events").find({ event_type: "checkout_completed" },
    { projection: { session_id: 1, order_id: 1, created_at: 1, total_price: 1, line_items: 1, products: 1, "customer.email": 1, "customer.phone": 1 } }).toArray())
    .filter((o) => o.session_id && o.order_id && o.created_at instanceof Date);
  const known = new Map((await db.collection("session_identities").find({}, { projection: { session_id: 1 } }).toArray()).map((s) => [s.session_id, s]));
  const counts = { orders: orders.length, withContact: 0, matched: 0, checkedRight: 0, checkedWrong: 0, sessionKnown: 0, identified: 0 };
  const ops = [];
  for (const o of orders) if (o.customer?.email || o.customer?.phone) counts.withContact++;
  for (const { order: o, contact: c } of matchOrders(orders, crm)) {
    counts.matched++;
    if (o.customer?.email || o.customer?.phone) {
      const same = (o.customer.email && normalizeEmail(o.customer.email) === c.email) || (o.customer.phone && normalizePhone(o.customer.phone) === c.phone);
      counts[same ? "checkedRight" : "checkedWrong"]++;
      continue;
    }
    if (known.has(o.session_id)) { counts.sessionKnown++; continue; }
    counts.identified++;
    ops.push({ updateOne: { filter: { session_id: o.session_id }, upsert: true, update: {
      $setOnInsert: clean({ session_id: o.session_id, email: c.email, phone: c.phone, first_name: c.first_name, source: "crm_order_match", created_at: o.created_at, updated_at: o.created_at, matched_at: now }),
      $addToSet: { order_ids: String(o.order_id) },
    } } });
  }
  if (apply && counts.checkedWrong > counts.checkedRight * 0.02) throw new Error(`order matching is wrong too often: ${JSON.stringify(counts)}`);
  if (apply) for (let i = 0; i < ops.length; i += 1000) await db.collection("session_identities").bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  return counts;
}

/**
 * Daily: sessions identified since the last link (no crm_contact_id yet) → their customer, by e-mail then phone.
 * Light on memory: reads only the new identities and the customers they name. Idempotent (safe on two instances).
 */
export async function linkNewSessions(db, { now = new Date(), limit = 5000 } = {}) {
  const identities = await db.collection("session_identities").find({ crm_contact_id: { $exists: false } },
    { projection: { session_id: 1, email: 1, phone: 1, order_ids: 1, updated_at: 1 } }).sort({ _id: -1 }).limit(limit).toArray();
  const result = { checked: identities.length, linked: 0 };
  if (!identities.length) return result;
  const emails = [...new Set(identities.map((s) => normalizeEmail(s.email)).filter(Boolean))];
  const phones = [...new Set(identities.map((s) => normalizePhone(s.phone)).filter(Boolean))];
  const docs = await db.collection(CRM).find({ $or: [{ email: { $in: emails } }, { phone: { $in: phones } }] },
    { projection: { email: 1, phone: 1, rfm: 1, "purchases.total": 1, "purchases.offline": 1, "purchases.spent": 1, "purchases.last_at": 1, favorite: 1, city: 1, loyalty: 1, consent: 1 } }).toArray();
  const byEmail = new Map(), byPhone = new Map();
  for (const c of docs) { if (c.email) byEmail.set(c.email, c); if (c.phone && (!byPhone.has(c.phone) || !c.email)) byPhone.set(c.phone, c); }
  const idOps = [], crmOps = [];
  for (const s of identities) {
    const e = normalizeEmail(s.email), p = normalizePhone(s.phone);
    const c = (e && byEmail.get(e)) || (p && byPhone.get(p));
    if (!c) continue;
    const by = e && byEmail.get(e) ? "email" : "phone";
    idOps.push({ updateOne: { filter: { _id: s._id }, update: { $set: { crm_contact_id: c._id, crm: summary(c), crm_matched_by: by, crm_linked_at: now } } } });
    crmOps.push({ updateOne: { filter: { _id: c._id }, update: { $addToSet: { session_ids: s.session_id, order_ids: { $each: (s.order_ids || []).map(String) }, matched_by: by }, $max: { last_session_at: s.updated_at || now }, $set: { linked_at: now } } } });
  }
  if (idOps.length) { await db.collection("session_identities").bulkWrite(idOps, { ordered: false }); await db.collection(CRM).bulkWrite(crmOps, { ordered: false }); }
  result.linked = idOps.length;
  return result;
}

/** Runs linkNewSessions once a day for the stores listed (comma-separated). */
export function startCrmLink({ stores, getDb, intervalMs = 24 * 60 * 60e3, firstDelayMs = 10 * 60e3, log = console } = {}) {
  const list = String(stores || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length) return null;
  let timer, stopped = false;
  const later = (ms) => { if (!stopped) { timer = setTimeout(pass, ms); timer.unref?.(); } };
  async function pass() {
    for (const store of list) {
      try { log.log(`[CRM-LINK] ${store}: ${JSON.stringify(await linkNewSessions(await getDb(store)))}`); }
      catch (error) { log.error(`[CRM-LINK] ${store}: ${error.message}`); }
    }
    later(intervalMs);
  }
  later(firstDelayMs);
  return () => { stopped = true; clearTimeout(timer); };
}

export async function importExport(db, rows, { file, apply = false, now = new Date() } = {}) {
  const docs = rows.map((r) => crmDocument(r, { file, now })).filter(Boolean);
  const counts = { rows: rows.length, docs: docs.length, withEmail: docs.filter((d) => d.email).length, withPhone: docs.filter((d) => d.phone).length,
    noContact: docs.filter((d) => !d.email && !d.phone).length, buyers: docs.filter((d) => d.purchases?.total > 0).length };
  const existing = await db.collection(CONTACTS).find({}).toArray();
  // Without consent columns nobody becomes a marketing contact: being on the list is not permission to mail.
  const hasConsent = docs.some((d) => d.consent);
  const plan = planConsent(hasConsent ? docs : [], existing);
  if (apply) {
    const crm = db.collection(CRM);
    const ops = docs.map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } }));
    // replaceOne drops earlier links; linkSessions below writes them again.
    for (let i = 0; i < ops.length; i += 1000) await crm.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
    await crm.createIndex({ email: 1 });
    await crm.createIndex({ phone: 1 });
    await crm.createIndex({ "rfm.segment": 1 });
    await ensureContactIndexes(db);
    const mops = plan.people.filter((p) => p.changed).map((p) => p.existing
      ? { updateOne: { filter: { _id: p._id }, update: { $set: { email: p.email, phone: p.phone, consent: p.consent, flashy_ids: p.flashy, updated_at: now } } } }
      : { insertOne: { document: { email: p.email || undefined, phone: p.phone || undefined, first_name: p.first_name || undefined, consent: p.consent, suppressed: {}, flashy_ids: p.flashy, created_at: now, updated_at: now } } });
    for (const op of mops) for (const k of ["email", "phone", "first_name"]) if (op.insertOne && op.insertOne.document[k] === undefined) delete op.insertOne.document[k];
    for (let i = 0; i < mops.length; i += 1000) await db.collection(CONTACTS).bulkWrite(mops.slice(i, i + 1000), { ordered: false });
  }
  return { counts, consent: hasConsent ? plan.counts : "no consent columns in the export: marketing_contacts untouched", docs };
}

// ---- CLI ----
const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = process.argv.slice(2);
  const [store, path] = args.filter((a) => !a.startsWith("--"));
  const apply = args.includes("--apply"), linkOnly = args.includes("--link");
  if (!store || (!path && !linkOnly)) {
    console.error("usage: node messaging/import-flashy-customers.mjs <store> <export.csv> [--apply] | <store> --link [--apply]");
    process.exit(1);
  }
  await import("dotenv/config");
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(process.env.MONGODB_URI).connect();
  try {
    const db = client.db(store);
    if (!linkOnly) {
      const rows = parseCsv(readFileSync(path, "utf8"));
      const { docs, ...result } = await importExport(db, rows, { file: basename(path), apply });
      console.log("import", JSON.stringify(result, null, 1));
      console.log("orders without contact", JSON.stringify(await identifyOrders(db, { apply, crm: docs }), null, 1));
      if (!apply) console.log("links (preview)", JSON.stringify(await linkSessions(db, { crm: docs }), null, 1));
    }
    if (apply || linkOnly) console.log("links", JSON.stringify(await linkSessions(db, { apply }), null, 1));
    if (!apply) console.log("\nDry run: nothing written. Add --apply.");
  } finally {
    await client.close();
  }
}
