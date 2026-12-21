import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { runReviewRequests, reviewToken, readReviewToken, saveReviews, productReviews, ratingSummary, needsReview, registerReviewRoutes, REVIEWS } from "./reviews.mjs";
import { runClub, tierFor, memberState, dueMoment, memberToken, readMemberToken, memberForPage, saveBirthday, israelDay, DEFAULT_TIERS } from "./club.mjs";
import { clubEmail, reviewRequestEmail, reviewPage, memberPage } from "./club-templates.mjs";
import { storeProfile } from "./stores.mjs";

// ---- just enough of MongoDB ----
const same = (a, b) => (a instanceof ObjectId || b instanceof ObjectId ? String(a) === String(b) : a === b || (a instanceof Date && b instanceof Date && +a === +b));
const ord = (v) => (v instanceof ObjectId ? String(v) : v instanceof Date ? +v : v);
const get = (doc, path) => path.split(".").reduce((d, k) => (d == null ? d : d[k]), doc);
const matches = (doc, filter = {}) => Object.entries(filter).every(([key, want]) => {
  if (key === "$or") return want.some((f) => matches(doc, f));
  const have = get(doc, key);
  if (want && typeof want === "object" && !(want instanceof Date) && !(want instanceof ObjectId)) {
    return Object.entries(want).every(([op, value]) => {
      if (op === "$in") return value.some((v) => same(have, v));
      if (op === "$ne") return !same(have, value);
      if (op === "$gte") return have != null && ord(have) >= ord(value);
      if (op === "$lte") return have != null && ord(have) <= ord(value);
      if (op === "$exists") return (have !== undefined) === value;
      if (op === "$type") return typeof have === value;
      throw new Error("unsupported " + op);
    });
  }
  return same(have, want);
});
const clone = (v) => (v instanceof ObjectId || v instanceof Date ? v : Array.isArray(v) ? v.map(clone)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) : v);
const setPath = (doc, path, value) => { const keys = path.split("."); const last = keys.pop(); let d = doc; for (const k of keys) d = d[k] ||= {}; d[last] = value; };
function fakeDb(seed = {}) {
  const data = Object.fromEntries(Object.entries(seed).map(([k, rows]) => [k, rows.map((r) => ({ _id: new ObjectId(), ...r }))]));
  const collection = (name) => {
    const rows = (data[name] ||= []);
    return {
      find(filter) {
        let out = rows.filter((r) => matches(r, filter));
        const cursor = { sort(spec) { const [[k, dir]] = Object.entries(spec); out = [...out].sort((a, b) => (ord(get(a, k)) > ord(get(b, k)) ? dir : -dir)); return cursor; },
          limit(n) { out = out.slice(0, n); return cursor; }, toArray: async () => out.map((r) => clone(r)) };
        return cursor;
      },
      findOne: async (filter) => { const r = rows.find((x) => matches(x, filter)); return r ? clone(r) : null; },
      insertOne: async (doc) => {
        if (doc.claim_key && rows.some((r) => r.claim_key === doc.claim_key)) throw Object.assign(new Error("dup"), { code: 11000 });
        const row = { _id: new ObjectId(), ...doc }; rows.push(row); return { insertedId: row._id };
      },
      updateOne: async (filter, update, opts = {}) => {
        let r = rows.find((x) => matches(x, filter));
        if (!r && opts.upsert) { r = { _id: new ObjectId(), ...filter, ...(update.$setOnInsert || {}) }; rows.push(r); }
        if (r) for (const [k, v] of Object.entries(update.$set || {})) setPath(r, k, v);
        return { matchedCount: r ? 1 : 0 };
      },
      countDocuments: async (filter) => rows.filter((r) => matches(r, filter)).length,
      createIndex: async () => {},
    };
  };
  return { databaseName: "shop" + Math.random(), collection, data };
}

const store = { ...storeProfile("manoVino"), address: "שדרות דוגמה 1, תל אביב" };
const approved = { ...store, club: { ...store.club, approved: true, coupons: { birthday: { all: "BDAY15" } } } };
// Monday 21.12.2026, 11:00 Israel time.
const NOW = new Date("2026-12-21T09:00:00Z");
const daysAgo = (n) => new Date(+NOW - n * 864e5);
const SECRET = "s3cret";
const BASE = "https://api.example.com";
const products = [
  { ItemID: 48318, name: "פסקווא Zin | המלצה", price: 59, image: "https://img/1.jpg", url: "https://www.manovino.co.il/?ItemID=48318", stockStatus: "instock" },
  { ItemID: 99, name: "יין שאזל", price: 80, url: "https://www.manovino.co.il/?ItemID=99", stockStatus: "outofstock" },
];
const sentLog = () => { const sent = []; return { sent, email: async (m) => { sent.push(m); return { ok: true, id: "x" }; } }; };
const consented = (email, extra = {}) => ({ email, first_name: "דנה", consent: { email: { status: "granted" } }, suppressed: {}, ...extra });

// ---- reviews ----
const order = (days, email = "dana@example.com", extra = {}) => ({ event_type: "checkout_completed", order_id: "O" + days, session_id: "s" + days,
  timestamp: daysAgo(days).toISOString(), customer: { email, first_name: "דנה" }, products: [{ product_id: "48318", product_name: "פסקווא", quantity: 1 }, { product_id: "99", quantity: 1 }], ...extra });

test("review request: a week after the order, once, only with e-mail consent", async () => {
  const db = fakeDb({ checkout_events: [order(8), order(3), order(40), order(9, "nobody@example.com")], products,
    marketing_contacts: [consented("dana@example.com")] });
  const senders = sentLog();
  const r = await runReviewRequests(db, { store, senders, secret: SECRET, baseUrl: BASE, live: true, now: NOW });
  assert.equal(r.orders, 2); // 8 and 9 days; 3 is too early, 40 too late
  assert.equal(r.sent, 1);
  assert.equal(r.noConsent, 1);
  assert.match(senders.sent[0].subject, /^פרסומת:/);
  assert.match(senders.sent[0].html, /\/m\/r\/manoVino\/[0-9a-f]{24}/);
  assert.match(senders.sent[0].html, /פסקווא Zin/); // both products listed, sold-out one too
  assert.match(senders.sent[0].html, /יין שאזל/);
  const again = await runReviewRequests(db, { store, senders, secret: SECRET, baseUrl: BASE, live: true, now: NOW });
  assert.equal(again.sent, 0);
  assert.equal(again.asked, 1);
});

test("review request: one per contact a month, dry run writes nothing", async () => {
  const db = fakeDb({ checkout_events: [order(8), order(10)], products, marketing_contacts: [consented("dana@example.com")] });
  const dry = await runReviewRequests(db, { store, senders: sentLog(), secret: SECRET, baseUrl: BASE, live: false, now: NOW });
  assert.equal(dry.wouldSendCount, 1);
  assert.equal(dry.capped, 1);
  assert.equal((db.data.marketing_messages || []).length, 0);
});

test("review tokens are signed per order", () => {
  const id = new ObjectId().toHexString();
  const t = reviewToken(SECRET, id);
  assert.equal(readReviewToken(SECRET, t), id);
  assert.equal(readReviewToken("other", t), null);
  assert.equal(readReviewToken(SECRET, new ObjectId().toHexString() + t.slice(24)), null);
});

test("saving reviews: stars publish, links wait, edits replace, hidden stays hidden", async () => {
  const db = fakeDb({ products });
  const o = { _id: new ObjectId(), ...order(8) };
  const items = [{ product_id: "48318", name: "פסקווא" }, { product_id: "99", name: "שאזל" }];
  let r = await saveReviews(db, { order: o, items, body: { rating_48318: "5", text_48318: "מעולה עם פסטה", rating_99: "2", text_99: "קנו ב www.other.co.il", name: "דנה ל." }, now: NOW });
  assert.deepEqual(r, { saved: 2, pending: 1 });
  let summary = await productReviews(db, "48318");
  assert.equal(summary.count, 1);
  assert.equal(summary.average, 5);
  assert.equal(summary.reviews[0].author, "דנה ל.");
  assert.equal(summary.reviews[0].verified, true);
  assert.equal((await productReviews(db, "99")).count, 0);
  r = await saveReviews(db, { order: o, items, body: { rating_48318: "4" }, now: NOW });
  assert.equal(db.data[REVIEWS].length, 2);
  assert.equal((await productReviews(db, "48318")).average, 4);
  db.data[REVIEWS][0].status = "hidden";
  await saveReviews(db, { order: o, items, body: { rating_48318: "5" }, now: NOW });
  assert.equal((await productReviews(db, "48318")).count, 0);
  assert.deepEqual(await ratingSummary(db, ["48318", "99"]), {});
  assert.equal(needsReview("call 054-1234567"), true);
  assert.equal(needsReview("יין נהדר, מאוזן"), false);
});

test("review routes: page, save, public JSON with CORS, admin behind the token", async () => {
  const routes = {};
  const app = { get: (p, ...h) => (routes["GET " + p] = h.at(-1)), post: (p, ...h) => (routes["POST " + p] = h.at(-1)) };
  const o = { _id: new ObjectId(), ...order(8) };
  const db = fakeDb({ products });
  db.data.checkout_events = [o];
  registerReviewRoutes(app, { getDb: async () => db, env: { MESSAGING_SECRET: SECRET, SEMANTIX_ADMIN_TOKEN: "adm" }, log: { log() {}, error() {} },
    known: (n) => (n === "manoVino" ? store : null), now: () => NOW });
  const res = () => { const r = { headers: {}, code: 200, set(h) { Object.assign(r.headers, h); return r; }, status(c) { r.code = c; return r; },
    send(b) { r.body = b; return r; }, json(b) { r.body = b; return r; }, end() { return r; } }; return r; };
  const token = reviewToken(SECRET, o._id);
  let r = res(); await routes["GET /m/r/:store/:token"]({ params: { store: "manoVino", token }, method: "GET" }, r);
  assert.match(r.body, /name="rating_48318"/);
  r = res(); await routes["POST /m/r/:store/:token"]({ params: { store: "manoVino", token }, method: "POST", body: { rating_48318: "5", text_48318: "טעים", name: "דנה" } }, r);
  assert.match(r.body, /תודה/);
  r = res(); await routes["GET /m/reviews/:store/p/:id"]({ params: { store: "manoVino", id: "48318" } }, r);
  assert.equal(r.body.count, 1);
  assert.equal(r.headers["Access-Control-Allow-Origin"], "*");
  r = res(); await routes["GET /m/r/:store/:token"]({ params: { store: "manoVino", token: token.slice(0, -1) + "x" }, method: "GET" }, r);
  assert.equal(r.code, 404);
  r = res(); await routes["GET /m/admin/:store/reviews"]({ params: { store: "manoVino" }, query: { status: "published" }, get: () => "wrong" }, r);
  assert.equal(r.code, 404);
  r = res(); await routes["GET /m/admin/:store/reviews"]({ params: { store: "manoVino" }, query: { status: "published" }, get: () => "adm" }, r);
  assert.equal(r.body.reviews.length, 1);
  assert.equal(r.body.reviews[0].email, undefined);
});

// ---- club ----
const crm = (extra = {}) => ({ email: "dana@example.com", first_name: "דנה", imported_at: new Date("2026-12-20T08:00:00Z"), loyalty: { member: true },
  purchases: { total: 4, spent: 1400, last_at: daysAgo(30), cycle_days: 28, products: ["48318", "99"] }, ...extra });

test("tiers by lifetime spend, site orders after the export added once", () => {
  assert.equal(tierFor(0).id, "friend");
  assert.equal(tierFor(1499).next.missing, 1);
  assert.equal(tierFor(5000).id, "connoisseur");
  assert.equal(tierFor(5000).next, null);
  const site = { count: 1, spent: 200, last: +new Date("2026-12-20T10:00:00Z"), products: ["7"] };
  const s = memberState(crm(), site);
  assert.equal(s.spent, 1600);
  assert.equal(s.tier.id, "lover");
  assert.equal(s.products[0], "7");
  assert.equal(memberState(crm(), { ...site, last: +new Date("2026-12-01") }).spent, 1400); // before the export: already counted
});

test("moments: birthday first, then tier, replenish, winback", () => {
  const bday = new Date("1980-12-20T22:00:00Z"); // midnight 21.12 in Israel
  assert.equal(israelDay(bday), "12-21");
  const state = memberState(crm(), null);
  assert.equal(dueMoment(state, crm({ birthday: bday }), { now: NOW }).flow, "birthday");
  assert.equal(dueMoment(state, crm(), { now: NOW }).flow, "replenish"); // 30 days, cycle 28
  const rose = memberState(crm({ purchases: { ...crm().purchases, spent: 1600 } }), null);
  assert.equal(dueMoment(rose, crm({ club: { tier: "friend" } }), { now: NOW }).flow, "tier_up");
  const old = memberState(crm({ purchases: { total: 1, spent: 300, last_at: daysAgo(200) } }), null);
  assert.equal(dueMoment(old, crm(), { now: NOW }).flow, "winback");
  const recent = memberState(crm({ purchases: { total: 1, spent: 300, last_at: daysAgo(20) } }), null);
  assert.equal(dueMoment(recent, crm(), { now: NOW }), null);
});

test("club pass: records tiers first, sends once, respects consent, approval and coupon", async () => {
  const seed = () => fakeDb({ crm_contacts: [crm(), crm({ email: "old@example.com", purchases: { total: 1, spent: 300, last_at: daysAgo(200), products: ["48318"] } }),
    crm({ email: "bday@example.com", birthday: new Date("1980-12-20T22:00:00Z"), purchases: { total: 1, spent: 100, last_at: daysAgo(10) } }),
    crm({ email: "noconsent@example.com" })],
  marketing_contacts: [consented("dana@example.com", { _id: new ObjectId() }), consented("old@example.com"), consented("bday@example.com")],
  checkout_events: [], products });

  // Not approved: a dry run even when the store is live.
  let db = seed();
  let r = await runClub(db, { store, senders: sentLog(), secret: SECRET, baseUrl: BASE, live: true, now: NOW });
  assert.equal(r.live, false);
  assert.equal(r.wouldSend.replenish, 1);
  assert.equal(r.noConsent, 1);
  assert.equal(r.noCoupon, 1);

  db = seed();
  const senders = sentLog();
  r = await runClub(db, { store: approved, senders, secret: SECRET, baseUrl: BASE, live: true, now: NOW });
  assert.equal(r.sent, 3);
  assert.equal(r.recorded, 4);
  const subjects = senders.sent.map((m) => m.subject).join(" | ");
  assert.match(subjects, /מזל טוב/);
  assert.match(subjects, /מתחיל להיגמר/);
  assert.match(subjects, /מזמן לא/);
  assert.ok(senders.sent.every((m) => /^פרסומת:/.test(m.subject) && /\/m\/club\/manoVino\//.test(m.html)));
  assert.match(senders.sent.find((m) => /מזל טוב/.test(m.subject)).html, /BDAY15/);
  r = await runClub(db, { store: approved, senders, secret: SECRET, baseUrl: BASE, live: true, now: NOW });
  assert.equal(r.sent, 0);
  // A site order lifts dana to the next tier: a tier_up a week later.
  db.data.checkout_events.push({ event_type: "checkout_completed", customer: { email: "dana@example.com" }, total: 300, timestamp: daysAgo(-1).toISOString() });
  const later = new Date(+NOW + 8 * 864e5);
  r = await runClub(db, { store: approved, senders, secret: SECRET, baseUrl: BASE, live: true, now: later });
  assert.equal(r.sent, 1);
  assert.match(senders.sent.at(-1).subject, /עלית דרגה/);
  assert.match(senders.sent.at(-1).html, /גישה מוקדמת למבצעים/);
});

test("member page: signed link, tier progress, birthday saved", async () => {
  const contactId = new ObjectId();
  const db = fakeDb({ marketing_contacts: [consented("dana@example.com", { _id: contactId })], crm_contacts: [crm()], checkout_events: [] });
  const token = memberToken(SECRET, contactId);
  assert.equal(readMemberToken(SECRET, token), contactId.toHexString());
  assert.equal(readMemberToken(SECRET, token.slice(0, -2) + "zz"), null);
  let member = await memberForPage(db, contactId.toHexString(), { store, now: NOW });
  let html = memberPage({ store, member });
  assert.match(html, /חברי מועדון/);
  assert.match(html, /עוד ₪100/);
  assert.match(html, /name="month"/);
  assert.equal(await saveBirthday(db, member, { day: "31", month: "2" }, { now: NOW }), false);
  assert.equal(await saveBirthday(db, member, { day: "7", month: "9" }, { now: NOW }), true);
  member = await memberForPage(db, contactId.toHexString(), { store, now: NOW });
  html = memberPage({ store, member, saved: true });
  assert.match(html, /7 בספטמבר/);
  assert.doesNotMatch(html, /name="month"/);
});

test("templates escape names and carry the legal footer", () => {
  const state = memberState(crm(), null);
  const e = clubEmail({ store, flow: "winback", firstName: "<b>x", state, items: [], memberUrl: "https://m", unsubscribeUrl: "https://u", messageId: "1" });
  assert.doesNotMatch(e.html, /<b>x/);
  assert.match(e.html, /שדרות דוגמה 1/);
  assert.match(e.text, /להסרה מרשימת התפוצה: https:\/\/u/);
  const rq = reviewRequestEmail({ store, firstName: "דנה", items: [{ product_id: "1", name: "יין" }], reviewUrl: "https://r", unsubscribeUrl: "https://u" });
  assert.match(rq.subject, /^פרסומת: איך היה\? ספרו לנו על יין/);
  assert.match(reviewPage({ store, invalid: true }), /אינו תקין/);
});
