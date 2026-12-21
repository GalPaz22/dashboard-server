// Members club, as a layer over the store's own club. Mano Vino's punch card and points stay where they are (getmood,
// shared with the branches' tills); this adds what the store's club does not do: tiers by spend, a personal member
// page, and messages at the right moments (birthday, a new tier, time to restock, a customer drifting away).
//
// Who a member is and what they spent comes from crm_contacts (the Flashy export: purchases online + in the branches,
// birthday, club membership) plus the site orders we tracked since that export. Consent: marketing_contacts.
//
// Flows (e-mail, consent and quiet hours as every marketing message; at most one club message per contact per week,
// birthday first):
//   birthday   on the day, with the store's birthday coupon (no coupon configured → not sent)
//   tier_up    when site orders lift a member to a higher tier (the first pass only records tiers)
//   replenish  a repeat buyer's usual gap since the last purchase has passed: what they bought, if in stock
//   winback    no purchase for 120-365 days
// Writes: marketing_messages (flow per message, claim_key per moment), crm_contacts.club {tier, tier_at}.
import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { CONTACTS, mayMarket, normalizeEmail, normalizePhone, unsubscribeToken } from "./consent.mjs";
import { inSendWindow } from "./stores.mjs";
import { clubEmail } from "./club-templates.mjs";

export const CRM = "crm_contacts";
const MESSAGES = "marketing_messages";
export const CLUB_FLOWS = ["birthday", "tier_up", "replenish", "winback"];
const DAY = 864e5;

export const CLUB_RULES = {
  capMs: 7 * DAY,                          // one club message per contact per week
  winback: { fromDays: 120, toDays: 365, againDays: 180 },
  replenish: { minCycleDays: 14, windowDays: 7, againDays: 45, maxItems: 4 },
  dailyCap: { birthday: 500, tier_up: 300, replenish: 300, winback: 300 }, // spreads the first wave over days
};

export const DEFAULT_TIERS = [
  { id: "friend", name: "חברי מועדון", min: 0 },
  { id: "lover", name: "אוהבי יין", min: 1500 },
  { id: "connoisseur", name: "מביני עניין", min: 5000 },
];

const time = (v) => { if (v == null) return null; const t = v instanceof Date ? +v : Date.parse(v); return Number.isFinite(t) ? t : null; };

/** Month-day in Israel ("12-21"). */
export const israelDay = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", month: "2-digit", day: "2-digit" }).format(date);
export const israelDate = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(date);

export function tierFor(spent, tiers = DEFAULT_TIERS) {
  let index = 0;
  tiers.forEach((t, i) => { if (spent >= t.min) index = i; });
  const next = tiers[index + 1] || null;
  return { ...tiers[index], index, next: next ? { ...next, missing: Math.max(0, Math.ceil(next.min - spent)) } : null };
}

/** Site orders since `from`, by e-mail and phone: {count, spent, last, products}. */
export async function siteOrders(db, { from }) {
  const rows = await db.collection("checkout_events").find({ event_type: "checkout_completed", timestamp: { $gte: new Date(from).toISOString() } },
    { projection: { customer: 1, total: 1, total_price: 1, timestamp: 1, products: 1, session_id: 1 } }).toArray();
  const sessions = [...new Set(rows.filter((r) => !r.customer).map((r) => r.session_id).filter(Boolean))];
  const ids = new Map((await db.collection("session_identities").find({ session_id: { $in: sessions } }, { projection: { session_id: 1, email: 1, phone: 1 } })
    .toArray()).map((i) => [i.session_id, i]));
  const byEmail = new Map(), byPhone = new Map();
  const add = (map, key, row) => {
    if (!key) return;
    const s = map.get(key) || { count: 0, spent: 0, last: 0, products: [], orders: new Set() };
    s.count++; s.spent += Number(row.total ?? row.total_price) || 0; s.last = Math.max(s.last, time(row.timestamp) || 0);
    for (const p of row.products || []) if (p?.product_id) s.products.push(String(p.product_id));
    s.orders.add(String(row._id));
    map.set(key, s);
  };
  for (const row of rows) {
    const who = row.customer || ids.get(row.session_id) || {};
    add(byEmail, normalizeEmail(who.email), row);
    add(byPhone, normalizePhone(who.phone), row);
  }
  return {
    count: rows.length,
    of(person) {
      // The same order can match by e-mail and by phone: counted once.
      const parts = [byEmail.get(normalizeEmail(person.email)), byPhone.get(normalizePhone(person.phone))].filter(Boolean);
      if (!parts.length) return null;
      const seen = new Set(); const out = { count: 0, spent: 0, last: 0, products: [] };
      for (const p of parts) {
        if ([...p.orders].every((o) => seen.has(o))) continue;
        [...p.orders].forEach((o) => seen.add(o));
        out.count = Math.max(out.count, p.count); out.spent = Math.max(out.spent, p.spent); out.last = Math.max(out.last, p.last); out.products.push(...p.products);
      }
      return out;
    },
  };
}

/** A member as the club sees them: spend, tier, last purchase, usual gap, what they buy. */
export function memberState(crm, site, tiers = DEFAULT_TIERS) {
  const p = crm.purchases || {};
  const importedAt = time(crm.imported_at) || 0;
  // Only site orders after the export add to it: earlier ones are already in Flashy's numbers.
  const extra = site && site.last > importedAt ? site : null;
  const spent = (Number(p.spent) || 0) + (extra?.spent || 0);
  const count = (Number(p.total) || 0) + (extra?.count || 0);
  const lastAt = Math.max(time(p.last_at) || 0, extra?.last || 0) || null;
  const cycleDays = Number(p.cycle_days) || null;
  const products = [...new Set([...(extra?.products || []).reverse(), ...(p.products || []).map(String)])];
  return { spent: Math.round(spent), count, lastAt, cycleDays, products, member: crm.loyalty?.member === true, tier: tierFor(spent, tiers) };
}

/** In-stock, shown products among these ids, in this order. */
export async function inStock(db, ids, { productsCollection = "products", max = 4 } = {}) {
  if (!ids.length) return [];
  const want = ids.slice(0, 40);
  const rows = await db.collection(productsCollection).find({ ItemID: { $in: want.map(Number).filter(Number.isFinite) } },
    { projection: { ItemID: 1, name: 1, price: 1, image: 1, url: 1, stockStatus: 1, hidden: 1, notInStore: 1 } }).toArray();
  const byId = new Map(rows.map((r) => [String(r.ItemID), r]));
  return want.map((id) => byId.get(id)).filter((r) => r && r.url && r.stockStatus !== "outofstock" && r.hidden !== true && r.notInStore !== true)
    .slice(0, max).map((r) => ({ product_id: String(r.ItemID), name: String(r.name || "").split("|")[0].trim(), price: Number(r.price) || 0, image: r.image || null, url: r.url }));
}

/** Which moment (if any) this member is at now, most important first. */
export function dueMoment(state, crm, { now, rules = CLUB_RULES, club = {} }) {
  const nowMs = +now;
  const birthday = crm.club?.birthday || crm.birthday;
  if (birthday && time(birthday) && israelDay(new Date(time(birthday))) === israelDay(now)) {
    return { flow: "birthday", key: israelDate(now).slice(0, 4) };
  }
  const recorded = crm.club?.tier;
  if (recorded && state.tier.index > (club.tiers || DEFAULT_TIERS).findIndex((t) => t.id === recorded)) {
    return { flow: "tier_up", key: state.tier.id };
  }
  if (state.lastAt) {
    const days = (nowMs - state.lastAt) / DAY;
    const r = rules.replenish;
    if (state.count >= 2 && state.cycleDays >= r.minCycleDays && days >= state.cycleDays && days < state.cycleDays + r.windowDays) {
      return { flow: "replenish", key: israelDate(new Date(state.lastAt)) };
    }
    if (days >= rules.winback.fromDays && days <= rules.winback.toDays) return { flow: "winback", key: israelDate(new Date(state.lastAt)) };
  }
  return null;
}

// ---- member page links: <marketing contact id><signature> ----
const sign = (secret, data) => crypto.createHmac("sha256", secret).update("club:" + data).digest("base64url").slice(0, 14);
export const memberToken = (secret, contactId) => String(contactId) + sign(secret, String(contactId));
export function readMemberToken(secret, token) {
  const m = /^([0-9a-f]{24})([\w-]{14})$/.exec(String(token ?? ""));
  if (!m || !secret) return null;
  const want = Buffer.from(sign(secret, m[1])), got = Buffer.from(m[2]);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? m[1] : null;
}

/** marketing_contacts by e-mail and by phone, read once per pass. */
async function contactIndex(db) {
  const rows = await db.collection(CONTACTS).find({}, { projection: { email: 1, phone: 1, first_name: 1, consent: 1, suppressed: 1 } }).toArray();
  const byEmail = new Map(), byPhone = new Map();
  for (const c of rows) { if (c.email) byEmail.set(c.email, c); if (c.phone && !byPhone.has(c.phone)) byPhone.set(c.phone, c); }
  return (person) => byEmail.get(normalizeEmail(person.email)) || byPhone.get(normalizePhone(person.phone)) || null;
}

/**
 * One pass over the members. With live false nothing is sent or written. A store's club must be marked approved
 * (its tiers and perks agreed with the store) before anything is sent; until then the pass is a dry run.
 */
export async function runClub(db, { store, senders, secret, baseUrl, live = false, now = new Date(), productsCollection = "products",
  rules = CLUB_RULES, log = null, assumeConsent = false, limit = 0 } = {}) {
  if (assumeConsent && live) throw new Error("assumeConsent is for dry runs");
  const club = store.club || {};
  const tiers = club.tiers || DEFAULT_TIERS;
  live = live && club.approved === true;
  const summary = { live, members: 0, tiers: {}, due: {}, noConsent: 0, capped: 0, noItems: 0, noCoupon: 0, dailyCap: 0, recorded: 0, sent: 0, failed: 0, quiet: false, wouldSend: {} };
  const nowMs = +now;
  const crmRows = await db.collection(CRM).find({}, { projection: { email: 1, phone: 1, first_name: 1, purchases: 1, loyalty: 1, birthday: 1, imported_at: 1, club: 1 } }).toArray();
  const oldestImport = Math.min(...crmRows.map((c) => time(c.imported_at) || nowMs), nowMs);
  const site = await siteOrders(db, { from: oldestImport });
  const contactOf = await contactIndex(db);
  const messages = db.collection(MESSAGES);
  const recent = await messages.find({ flow: { $in: CLUB_FLOWS }, created_at: { $gte: new Date(nowMs - 400 * DAY) } },
    { projection: { contact_id: 1, flow: 1, claim_key: 1, status: 1, created_at: 1 } }).toArray();
  const claimed = new Set(recent.map((m) => m.claim_key));
  const lastByContact = new Map();
  for (const m of recent) if (m.status === "sent") lastByContact.set(String(m.contact_id), Math.max(lastByContact.get(String(m.contact_id)) || 0, +m.created_at));
  const today = israelDate(now);
  const sentToday = {};
  for (const m of recent) if (m.status === "sent" && israelDate(m.created_at) === today) sentToday[m.flow] = (sentToday[m.flow] || 0) + 1;
  const canSend = inSendWindow(store, "email", now);
  summary.quiet = !canSend;

  for (const crm of crmRows) {
    if (!crm.email && !crm.phone) continue;
    const state = memberState(crm, site.of(crm), tiers);
    if (!state.member && !state.count) continue;
    summary.members++;
    summary.tiers[state.tier.id] = (summary.tiers[state.tier.id] || 0) + 1;
    // Tiers are recorded on the first pass and whenever a member rises; a tier_up message compares against this.
    const recordTier = !crm.club?.tier || state.tier.index > tiers.findIndex((t) => t.id === crm.club.tier);
    const moment = dueMoment(state, crm, { now, rules, club });
    // Recorded at once, so a member who cannot be messaged is not held at tier_up; moment was read before this.
    if (recordTier && live) {
      await db.collection(CRM).updateOne({ _id: crm._id }, { $set: { "club.tier": state.tier.id, "club.tier_at": now } });
      summary.recorded++;
    }
    if (!moment) continue;
    summary.due[moment.flow] = (summary.due[moment.flow] || 0) + 1;
    const contact = contactOf(crm) || (assumeConsent && normalizeEmail(crm.email)
      ? { _id: new ObjectId(), email: normalizeEmail(crm.email), consent: { email: { status: "granted" } } } : null);
    if (!mayMarket(contact, "email")) { summary.noConsent++; continue; }
    const claimKey = `${moment.flow}:${contact._id}:${moment.key}`;
    if (claimed.has(claimKey)) continue;
    const again = moment.flow === "winback" ? rules.winback.againDays * DAY : moment.flow === "replenish" ? rules.replenish.againDays * DAY : 0;
    if (again && recent.some((m) => m.flow === moment.flow && String(m.contact_id) === String(contact._id) && m.status === "sent" && nowMs - +m.created_at < again)) { summary.capped++; continue; }
    if (moment.flow !== "birthday" && nowMs - (lastByContact.get(String(contact._id)) || 0) < rules.capMs) { summary.capped++; continue; }
    const coupon = moment.flow === "birthday" ? (club.coupons?.birthday?.[state.tier.id] ?? club.coupons?.birthday?.all ?? null) : null;
    if (moment.flow === "birthday" && !coupon) { summary.noCoupon++; continue; }
    if (!canSend) continue;
    if ((sentToday[moment.flow] || 0) + (summary.wouldSend[moment.flow] || 0) >= (rules.dailyCap[moment.flow] ?? Infinity)) { summary.dailyCap++; continue; }
    const items = ["replenish", "winback"].includes(moment.flow) ? await inStock(db, state.products, { productsCollection, max: rules.replenish.maxItems }) : [];
    if (moment.flow === "replenish" && !items.length) { summary.noItems++; continue; }
    if (!live) {
      summary.wouldSend[moment.flow] = (summary.wouldSend[moment.flow] || 0) + 1;
      if (limit && Object.values(summary.wouldSend).reduce((a, b) => a + b, 0) >= limit) break;
      continue;
    }
    const messageId = new ObjectId();
    try {
      await messages.insertOne({ _id: messageId, flow: moment.flow, channel: "email", contact_id: contact._id, crm_id: crm._id, tier: state.tier.id,
        items: items.map((i) => i.product_id), status: "sending", attempts: 0, created_at: now, claim_key: claimKey });
    } catch (error) {
      if (error.code === 11000) continue;
      throw error;
    }
    claimed.add(claimKey);
    const unsubscribeUrl = `${baseUrl}/m/u/${store.dbName}/${unsubscribeToken(secret, contact._id, "email")}`;
    const content = clubEmail({ store, flow: moment.flow, firstName: contact.first_name || crm.first_name, state, items, coupon,
      memberUrl: `${baseUrl}/m/club/${store.dbName}/${memberToken(secret, contact._id)}`, unsubscribeUrl, messageId: messageId.toHexString() });
    const result = await senders.email({ to: contact.email, subject: content.subject, html: content.html, text: content.text, unsubscribeUrl,
      tags: { flow: moment.flow, store: store.dbName } });
    if (result.ok) {
      summary.sent++;
      sentToday[moment.flow] = (sentToday[moment.flow] || 0) + 1;
      lastByContact.set(String(contact._id), nowMs);
      await messages.updateOne({ _id: messageId }, { $set: { status: "sent", sent_at: now, provider_id: result.id, dry: !!result.dry } });
    } else {
      summary.failed++;
      log?.error(`[MESSAGING] ${store.dbName} ${moment.flow}: ${result.error}`);
      await messages.updateOne({ _id: messageId }, { $set: { status: "failed", error: result.error, permanent: !!result.permanent } });
    }
  }
  return summary;
}

/** The member behind a member-page token: contact, CRM record (when there is one) and state. */
export async function memberForPage(db, contactId, { store, now = new Date() }) {
  const contact = await db.collection(CONTACTS).findOne({ _id: new ObjectId(contactId) }, { projection: { email: 1, phone: 1, first_name: 1, club: 1 } });
  if (!contact) return null;
  const or = [contact.email && { email: contact.email }, contact.phone && { phone: contact.phone }].filter(Boolean);
  const crm = or.length ? await db.collection(CRM).findOne({ $or: or }, { projection: { first_name: 1, purchases: 1, loyalty: 1, birthday: 1, imported_at: 1, club: 1, favorite: 1 } }) : null;
  const site = await siteOrders(db, { from: time(crm?.imported_at) || +now - 400 * DAY });
  const state = memberState(crm || {}, site.of(contact), store.club?.tiers || DEFAULT_TIERS);
  return { contact, crm, state, birthday: crm?.club?.birthday || crm?.birthday || contact.club?.birthday || null };
}

/** Saves a birthday from the member page (day and month; the year only when given). */
export async function saveBirthday(db, { contact, crm }, { day, month, year }, { now = new Date() } = {}) {
  const d = Number(day), m = Number(month), y = Number(year) || 2000;
  if (!(d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 1900 && y <= new Date(now).getFullYear())) return false;
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  if (date.getUTCDate() !== d) return false;
  await db.collection(CONTACTS).updateOne({ _id: contact._id }, { $set: { "club.birthday": date, "club.birthday_at": now } });
  if (crm) await db.collection(CRM).updateOne({ _id: crm._id }, { $set: { "club.birthday": date, "club.birthday_source": "member_page" } });
  return true;
}
