import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { signV4, sesSender, sms019Sender, flashySmsSender, sendersFromEnv, smsNumber, logSender } from "./providers.mjs";
import { upsertContact, mayMarket, unsubscribeToken, readUnsubscribeToken, revoke, findContact } from "./consent.mjs";
import { runAbandonedCart, recoveredOrders, syncCheckoutConsent, MESSAGES } from "./abandoned-cart.mjs";
import { abandonedCartEmail, abandonedCartSms } from "./templates.mjs";
import { storeProfile, inSendWindow } from "./stores.mjs";
import { registerMessagingRoutes } from "./index.mjs";

// ---- just enough of MongoDB ----
const same = (a, b) => (a instanceof ObjectId || b instanceof ObjectId ? String(a) === String(b) : a === b || (a instanceof Date && +a === +b));
const ord = (v) => (v instanceof ObjectId ? String(v) : v instanceof Date ? +v : v);
const get = (doc, path) => path.split(".").reduce((d, k) => (d == null ? d : d[k]), doc);
const matches = (doc, filter = {}) => Object.entries(filter).every(([key, want]) => {
  if (key === "$or") return want.some((f) => matches(doc, f));
  const have = get(doc, key);
  if (want && typeof want === "object" && !(want instanceof Date) && !(want instanceof ObjectId)) {
    return Object.entries(want).every(([op, value]) => {
      if (op === "$in") return value.some((v) => same(have, v));
      if (op === "$ne") return value === null ? have != null : !same(have, value);
      if (op === "$type") return value === "string" ? typeof have === "string" : typeof have === value;
      if (op === "$gte") return have != null && ord(have) >= ord(value);
      if (op === "$gt") return have != null && ord(have) > ord(value);
      if (op === "$lte") return have != null && ord(have) <= ord(value);
      if (op === "$lt") return have != null && ord(have) < ord(value);
      if (op === "$exists") return (have !== undefined) === value;
      throw new Error("unsupported " + op);
    });
  }
  return want === null ? have == null : same(have, want);
});
const setPath = (doc, path, value) => { const keys = path.split("."); const last = keys.pop(); let d = doc; for (const k of keys) d = d[k] ||= {}; d[last] = value; };
const apply = (doc, u) => {
  for (const [k, v] of Object.entries(u.$set || {})) setPath(doc, k, v);
  for (const [k, v] of Object.entries(u.$inc || {})) setPath(doc, k, (get(doc, k) || 0) + v);
  for (const [k, v] of Object.entries(u.$min || {})) if (get(doc, k) === undefined || v < get(doc, k)) setPath(doc, k, v);
};
const clone = (v) => (v instanceof ObjectId || v instanceof Date ? v : Array.isArray(v) ? v.map(clone)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) : v);
function fakeDb(seed = {}) {
  const data = Object.fromEntries(Object.entries(seed).map(([k, rows]) => [k, rows.map((r) => ({ _id: new ObjectId(), ...r }))]));
  const collection = (name) => {
    const rows = (data[name] ||= []);
    return {
      find(filter) {
        let out = rows.filter((r) => matches(r, filter));
        const cursor = { sort(spec) { const [[k, dir]] = Object.entries(spec); out = [...out].sort((a, b) => (ord(get(a, k)) > ord(get(b, k)) ? dir : -dir)); return cursor; }, limit(n) { out = out.slice(0, n); return cursor; }, toArray: async () => out.map((r) => clone(r)) };
        return cursor;
      },
      findOne: async (filter) => { const r = rows.find((x) => matches(x, filter)); return r ? clone(r) : null; },
      findOneAndUpdate: async (filter, update) => { const r = rows.find((x) => matches(x, filter)); if (r) apply(r, update); return r ? clone(r) : null; },
      insertOne: async (doc) => {
        if (name === MESSAGES && rows.some((r) => r.claim_key === doc.claim_key)) throw Object.assign(new Error("dup"), { code: 11000 });
        const row = { _id: new ObjectId(), ...clone(doc) };
        rows.push(row);
        return { insertedId: row._id };
      },
      updateOne: async (filter, update) => { const r = rows.find((x) => matches(x, filter)); if (r) apply(r, update); return { matchedCount: r ? 1 : 0 }; },
      countDocuments: async (filter) => rows.filter((r) => matches(r, filter)).length,
      createIndex: async () => {},
    };
  };
  return { databaseName: "shop" + Math.random(), collection, data };
}

// ---- fixtures ----
// Tuesday 15.12.2026 10:00 Israel time (08:00 UTC).
const START = new Date("2026-12-15T08:00:00Z");
const at = (minutes) => new Date(+START + minutes * 60e3);
const iso = (minutes) => at(minutes).toISOString();
const store = { ...storeProfile("manoVino"), address: "שדרות דוגמה 1, תל אביב" };
const SECRET = "test-secret";
const BASE = "https://api.example.com";

const cartEvent = (minutes, session = "s1", extra = {}) => ({
  event_type: "checkout_contact", session_id: session, timestamp: iso(minutes),
  customer: { email: "dana@example.com", phone: "054-1234567", first_name: "דנה" },
  products: [{ product_id: "48318", product_name: "פסקווא Zin", quantity: 2, price: 59 }, { product_id: "99", product_name: "אזל", quantity: 1, price: 80 }],
  ...extra,
});
const products = [
  { ItemID: 48318, name: "פסקווא Zin פרימיטיבו | המלצה של מנו", price: 59, image: "https://img/1.jpg", url: "https://www.manovino.co.il/shop/wines/italy/?ItemID=48318", stockStatus: "instock" },
  { ItemID: 99, name: "יין שאזל", price: 80, url: "https://www.manovino.co.il/?ItemID=99", stockStatus: "outofstock" },
];

async function shop({ consent = { email: true, sms: true }, events = [cartEvent(-90)], orders = [] } = {}) {
  const db = fakeDb({ tracking_events: events, checkout_events: orders, products, session_identities: [] });
  await upsertContact(db, { email: "dana@example.com", phone: "0541234567", first_name: "דנה" }, { consent, source: "flashy-import", now: at(-10000) });
  return db;
}
const senders = () => ({ email: logSender("email"), sms: logSender("sms") });
const run = (db, s, minutes, extra = {}) => runAbandonedCart(db, { store, senders: s, secret: SECRET, baseUrl: BASE, live: true, now: at(minutes), ...extra });

// ---- providers ----
test("Signature V4 matches AWS's published get-vanilla example", () => {
  const headers = signV4({ method: "GET", url: "https://example.amazonaws.com/", region: "us-east-1", service: "service",
    accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", date: new Date("2015-08-30T12:36:00Z") });
  assert.equal(headers.authorization, "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
});

test("SES sender posts a signed v2 request with one-click unsubscribe headers", async () => {
  let seen;
  const send = sesSender({ region: "eu-west-1", accessKeyId: "AK", secretAccessKey: "SK", from: "מנו וינו <shop@mail.example.com>" },
    { fetchImpl: async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ MessageId: "m-1" }) }; } });
  const result = await send({ to: "a@example.com", subject: "s", html: "<p>h</p>", text: "t", unsubscribeUrl: "https://u/1" });
  assert.deepEqual(result, { ok: true, id: "m-1" });
  assert.equal(seen.url, "https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails");
  assert.match(seen.init.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/eu-west-1\/ses\/aws4_request/);
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.Content.Simple.Headers.map((h) => h.Name), ["List-Unsubscribe", "List-Unsubscribe-Post"]);
  const bad = sesSender({ region: "r", accessKeyId: "a", secretAccessKey: "b", from: "f" },
    { fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ message: "Email address is not verified." }) }) });
  assert.deepEqual(await bad({ to: "x@y.co", subject: "s", html: "h", text: "t" }), { ok: false, permanent: true, error: "SES 400: Email address is not verified." });
});

test("019 sender sends 05 numbers with a bearer token and reads status 0 as sent", async () => {
  let seen;
  const send = sms019Sender({ username: "mano", token: "T", source: "ManoVino" },
    { fetchImpl: async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ status: 0, shipment_id: "777" }) }; } });
  assert.deepEqual(await send({ to: "+972 54-123-4567", text: "hi", ref: "r1" }), { ok: true, id: "777" });
  assert.equal(seen.url, "https://019sms.co.il/api");
  assert.equal(seen.init.headers.authorization, "Bearer T");
  const sms = JSON.parse(seen.init.body).sms;
  assert.equal(sms.destinations.phone[0]._, "0541234567");
  assert.equal(sms.source, "ManoVino");
  assert.equal((await send({ to: "03-1234567", text: "x" })).permanent, true);
  assert.equal(smsNumber("972501112233"), "0501112233");
  assert.throws(() => sms019Sender({ username: "u", token: "t", source: "מנו וינו" }), /11 English/);
  // One account, many stores: the message's own sender wins.
  const shared = sms019Sender({ username: "semantix", token: "T" },
    { fetchImpl: async (url, init) => { seen = { init }; return { ok: true, status: 200, json: async () => ({ status: 0, shipment_id: "1" }) }; } });
  await shared({ to: "0541234567", text: "x", source: "Garmin" });
  assert.equal(JSON.parse(seen.init.body).sms.source, "Garmin");
  assert.equal((await shared({ to: "0541234567", text: "x" })).permanent, true);
});

test("Flashy sender posts the store's sender, a 972 number and our text with the API key", async () => {
  let seen;
  const send = flashySmsSender({ apiKey: "K" },
    { fetchImpl: async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ success: true, data: null }) }; } });
  assert.deepEqual(await send({ to: "054-123-4567", text: "פרסומת: שלום", source: "ManoVino" }), { ok: true, id: null });
  assert.equal(seen.url, "https://api.flashy.app/messages/sms");
  assert.equal(seen.init.headers["x-api-key"], "K");
  assert.deepEqual(JSON.parse(seen.init.body), { message: { from: "ManoVino", to: "972541234567", message: "פרסומת: שלום", transactional: false } });
  const broke = flashySmsSender({ apiKey: "K" }, { fetchImpl: async () => ({ ok: false, status: 402, json: async () => ({ success: false, message: "Not enough credits" }) }) });
  assert.deepEqual(await broke({ to: "0541234567", text: "x", source: "ManoVino" }), { ok: false, permanent: true, error: "Flashy 402: Not enough credits" });
  assert.equal((await send({ to: "0541234567", text: "x" })).permanent, true);
  assert.equal((await send({ to: "03-1234567", text: "x", source: "ManoVino" })).permanent, true);
});

test("the SMS gateway comes from the environment, and dry runs never reach one", () => {
  const quiet = { log() {} };
  assert.equal(sendersFromEnv({ FLASHY_API_KEY: "K" }, { live: false, log: quiet }).sms.sent.length, 0);
  assert.equal(sendersFromEnv({ FLASHY_API_KEY: "K" }, { live: true, log: quiet }).sms.name, "sendSms");
  assert.ok(sendersFromEnv({ SMS_PROVIDER: "019" , FLASHY_API_KEY: "K" }, { live: true, log: quiet }).sms.sent);
});

// ---- consent ----
test("consent: granted per channel, revoke is final until the person signs up again", async () => {
  const db = fakeDb();
  const c = await upsertContact(db, { email: "A@Example.com", phone: "+972-54-1234567" }, { consent: { email: true }, source: "import" });
  assert.equal(c.email, "a@example.com");
  assert.equal(c.phone, "0541234567");
  assert.equal(mayMarket(c, "email"), true);
  assert.equal(mayMarket(c, "sms"), false);
  await revoke(db, c._id, ["email"]);
  await upsertContact(db, { email: "a@example.com" }, { consent: { email: true }, source: "import" });
  assert.equal(mayMarket(await findContact(db, { email: "a@example.com" }), "email"), false);
  await upsertContact(db, { email: "a@example.com" }, { consent: { email: true }, source: "popup", resubscribe: true });
  assert.equal(mayMarket(await findContact(db, { email: "a@example.com" }), "email"), true);
});

test("unsubscribe tokens are short, signed and name their channel", () => {
  const id = new ObjectId();
  const token = unsubscribeToken(SECRET, id, "sms");
  assert.ok(token.length <= 40);
  assert.deepEqual(readUnsubscribeToken(SECRET, token), { contactId: String(id), channel: "sms" });
  assert.equal(readUnsubscribeToken(SECRET, token.slice(0, -1) + (token.endsWith("A") ? "B" : "A")), null);
  assert.equal(readUnsubscribeToken("other", token), null);
});

test("send window: no SMS on Shabbat or at night; e-mail keeps its own hours", () => {
  assert.equal(inSendWindow(store, "sms", new Date("2026-12-15T08:00:00Z")), true);   // Tue 10:00
  assert.equal(inSendWindow(store, "sms", new Date("2026-12-15T19:30:00Z")), false);  // Tue 21:30
  assert.equal(inSendWindow(store, "sms", new Date("2026-12-18T13:00:00Z")), false);  // Fri 15:00
  assert.equal(inSendWindow(store, "sms", new Date("2026-12-19T10:00:00Z")), false);  // Sat 12:00
  assert.equal(inSendWindow(store, "email", new Date("2026-12-18T13:00:00Z")), true); // Fri 15:00
});

// ---- the flow ----
test("an abandoned cart gets the e-mail after an hour, with live prices, sold-out lines left out, and a way out", async () => {
  const db = await shop();
  const s = senders();
  const early = await run(db, s, -60);
  assert.equal(early.sent.email, 0);
  const result = await run(db, s, 0);
  assert.equal(result.sent.email, 1);
  const [mail] = s.email.sent;
  assert.equal(mail.to, "dana@example.com");
  assert.match(mail.subject, /^פרסומת:/);
  assert.match(mail.html, /היי דנה/);
  assert.match(mail.html, /פסקווא Zin פרימיטיבו/);
  assert.doesNotMatch(mail.html, /שאזל/);
  assert.match(mail.html, /utm_campaign=abandoned_cart/);
  assert.match(mail.html, /שדרות דוגמה 1/);
  assert.ok(mail.unsubscribeUrl.startsWith(`${BASE}/m/u/manoVino/`));
  const [doc] = db.data[MESSAGES];
  assert.equal(doc.status, "sent");
  assert.deepEqual(doc.items.map((i) => i.product_id), ["48318"]);
  // Nothing is sent twice.
  assert.equal((await run(db, s, 5)).sent.email, 0);
  assert.equal(s.email.sent.length, 1);
});

test("the next day the SMS follows, and nothing after that", async () => {
  const db = await shop();
  const s = senders();
  await run(db, s, 0);
  assert.equal((await run(db, s, 600)).sent.sms, 0);           // too early
  const next = await run(db, s, 23 * 60);
  assert.equal(next.sent.sms, 1);
  assert.match(s.sms.sent[0].text, /^פרסומת: דנה, /);
  assert.equal(s.sms.sent[0].source, "ManoVino");
  assert.match(s.sms.sent[0].text, /להסרה: https:\/\/api\.example\.com\/m\/u\/manoVino\//);
  assert.equal((await run(db, s, 30 * 60)).sent.sms, 0);
});

test("no message to someone who bought, by session or by e-mail on another device", async () => {
  const bought = await shop({ orders: [{ event_type: "checkout_completed", session_id: "s1", timestamp: iso(-30) }] });
  assert.equal((await run(bought, senders(), 0)).bought, 1);
  const elsewhere = await shop({ orders: [{ event_type: "checkout_completed", session_id: "phone", timestamp: iso(-20), customer: { email: "DANA@example.com" } }] });
  assert.equal((await run(elsewhere, senders(), 0)).bought, 1);
});

test("without consent nothing is sent; e-mail refused still lets the SMS come", async () => {
  const none = await shop({ consent: {} });
  const s = senders();
  const r = await run(none, s, 0);
  assert.equal(r.noConsent.email, 1);
  assert.equal(s.email.sent.length + s.sms.sent.length, 0);
  const smsOnly = await shop({ consent: { sms: true } });
  const s2 = senders();
  await run(smsOnly, s2, 0);
  await run(smsOnly, s2, 23 * 60);
  assert.equal(s2.email.sent.length, 0);
  assert.equal(s2.sms.sent.length, 1);
  const unknown = fakeDb({ tracking_events: [cartEvent(-90)], checkout_events: [], products });
  assert.equal((await run(unknown, senders(), 0)).noContact, 1);
});

test("one abandoned cart per person a week, even with two carts in the same run", async () => {
  const db = await shop({ events: [cartEvent(-90, "s1"), cartEvent(-80, "s2", { products: [{ product_id: "48318", quantity: 6, price: 59 }] })] });
  const s = senders();
  const r = await run(db, s, 0);
  assert.equal(r.sent.email, 1);
  assert.equal(r.capped, 1);
});

test("two server instances running at once send one message", async () => {
  const db = await shop();
  const s = senders();
  await Promise.all([run(db, s, 0), run(db, s, 0)]);
  assert.equal(s.email.sent.length, 1);
});

test("a failure that may pass is tried again; a permanent one is not", async () => {
  const db = await shop();
  let calls = 0;
  const flaky = { email: async () => (++calls === 1 ? { ok: false, permanent: false, error: "SES 503" } : { ok: true, id: "x" }), sms: logSender("sms") };
  assert.equal((await run(db, flaky, 0)).failed, 1);
  assert.equal((await run(db, flaky, 10)).sent.email, 1);
  const db2 = await shop();
  let calls2 = 0;
  const dead = { email: async () => { calls2++; return { ok: false, permanent: true, error: "SES 400" }; }, sms: logSender("sms") };
  await run(db2, dead, 0);
  await run(db2, dead, 10);
  assert.equal(calls2, 1);
});

test("a cart found too late for the e-mail gets only the SMS, and a two-day-old cart nothing", async () => {
  const db = await shop();
  const s = senders();
  const r = await run(db, s, 25 * 60);
  assert.equal(r.sent.email, 0);
  assert.equal(r.tooLate, 1);
  assert.equal((await run(db, s, 25 * 60 + 10)).sent.sms, 1);
  const old = await shop();
  const s2 = senders();
  await run(old, s2, 49 * 60);
  await run(old, s2, 49 * 60 + 10);
  assert.equal(s2.email.sent.length + s2.sms.sent.length, 0);
});

test("dry run writes nothing and reports what would go out", async () => {
  const db = await shop();
  const s = senders();
  const r = await runAbandonedCart(db, { store, senders: s, secret: SECRET, baseUrl: BASE, live: false, now: at(0) });
  assert.equal(r.wouldSendCount, 1);
  assert.equal(r.wouldSend[0].value, 118);
  assert.equal((db.data[MESSAGES] || []).length, 0);
  assert.equal(s.email.sent.length, 0);
});

test("an order after the message counts as recovered", async () => {
  const db = await shop();
  await run(db, senders(), 0);
  db.data[MESSAGES][0].dry = false;
  db.data.checkout_events.push({ _id: new ObjectId(), event_type: "checkout_completed", session_id: "other", timestamp: iso(120), total: 118, customer: { email: "dana@example.com" } });
  assert.deepEqual(await recoveredOrders(db, { from: at(-1000) }), { sent: 1, carts: 1, recovered: 1, revenue: 118 });
});

// ---- public pages ----
function fakeApp() {
  const routes = {};
  const app = { get: (p, ...h) => { routes["GET " + p] = h; }, post: (p, ...h) => { routes["POST " + p] = h; }, put: (p, ...h) => { routes["PUT " + p] = h; } };
  const call = async (method, path, params, body, { headers = {}, query = {} } = {}) => {
    const handlers = routes[`${method} ${path}`];
    const res = { headers: {}, statusCode: 200, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.statusCode = c; return this; },
      send(b) { this.body = b; return this; }, json(b) { this.body = b; return this; }, end() { return this; }, redirect(c, u) { this.statusCode = c; this.location = u; return this; } };
    const req = { params, body, method, query, get: (k) => headers[k] ?? headers[k.toLowerCase()] };
    for (const h of handlers) await new Promise((resolve) => { const r = h(req, res, resolve); if (r?.then) r.then(resolve); else if (h.length < 3) resolve(); });
    return res;
  };
  return { app, call };
}

test("cart link counts the click and sends the cart to restore to the site", async () => {
  const db = await shop();
  await run(db, senders(), 0);
  const { app, call } = fakeApp();
  registerMessagingRoutes(app, { getDb: async () => db, env: { MESSAGING_STORES: "manoVino", MESSAGING_SECRET: SECRET }, log: { log() {}, error() {} } });
  const id = String(db.data[MESSAGES][0]._id);
  const res = await call("GET", "/m/c/:store/:id", { store: "manoVino", id });
  assert.equal(res.statusCode, 302);
  const url = new URL(res.location);
  assert.equal(url.pathname, "/");
  assert.equal(url.searchParams.get("smx_cart"), "48318x2");
  assert.equal(url.searchParams.get("smx_m"), id);
  assert.equal(db.data[MESSAGES][0].clicks, 1);
  assert.equal((await call("GET", "/m/c/:store/:id", { store: "garmin", id })).statusCode, 404);
});

test("unsubscribe page asks first, then revokes the channel (or both)", async () => {
  const db = await shop();
  const contact = db.data.marketing_contacts[0];
  const { app, call } = fakeApp();
  registerMessagingRoutes(app, { getDb: async () => db, env: { MESSAGING_STORES: "manoVino", MESSAGING_SECRET: SECRET }, log: { log() {}, error() {} } });
  const token = unsubscribeToken(SECRET, contact._id, "email");
  const page = await call("GET", "/m/u/:store/:token", { store: "manoVino", token });
  assert.match(page.body, /<form method="post">/);
  assert.equal(mayMarket(db.data.marketing_contacts[0], "email"), true);
  await call("POST", "/m/u/:store/:token", { store: "manoVino", token }, {});
  assert.equal(mayMarket(db.data.marketing_contacts[0], "email"), false);
  assert.equal(mayMarket(db.data.marketing_contacts[0], "sms"), true);
  await call("POST", "/m/u/:store/:token", { store: "manoVino", token }, { all: "1" });
  assert.equal(mayMarket(db.data.marketing_contacts[0], "sms"), false);
  assert.equal((await call("GET", "/m/u/:store/:token", { store: "manoVino", token: token + "x" })).statusCode, 404);
});

// ---- Beautics: carts and consent from the WooCommerce plugin ----
const BT = "woo-beautics-shop-co-il";
const btStore = { ...storeProfile(BT), contactEmail: "service@example.com", address: "רחוב דוגמה 2, חיפה" };
const btProducts = [
  { id: "woo_product_196125", name: "מכונת שיוף Strong 207B", price: 349, image: "https://img/m.jpg", url: "https://www.beautics-shop.co.il/product/m/", stockStatus: "instock" },
  { id: "woo_product_500", name: "לק ג'ל 15 מ\"ל", price: 39, url: "https://www.beautics-shop.co.il/product/g/", stockStatus: "instock" },
];
const btCart = (minutes, consent, extra = {}) => ({
  event_type: "checkout_contact", session_id: "vis-bt-1", timestamp: iso(minutes), event_id: "contact-1",
  customer: { email: "Noa@Example.com", phone: "0521112233", first_name: "נועה" },
  products: [{ product_id: "woo_product_196125", cart_id: "196125", quantity: 1, price: 349 }, { product_id: "woo_product_500", cart_id: "501", quantity: 2, price: 39 }],
  ...(consent ? { marketing_consent: { email: true, sms: consent === "both", text: "אני מאשר/ת קבלת דיוור", at: iso(minutes) } } : {}),
  ...extra,
});
const btDb = (events, orders = []) => fakeDb({ tracking_events: events, checkout_events: orders, products: btProducts, session_identities: [] });
const btRun = (db, minutes, extra = {}) => runAbandonedCart(db, { store: btStore, senders: senders(), secret: SECRET, baseUrl: BASE, now: at(minutes), ...extra });

test("Beautics profile is not live until the store's contact address and legal address are in", () => {
  const p = storeProfile(BT);
  assert.equal(p.readyForLive, false);
  assert.deepEqual(p.missing, ["contactEmail", "address"]);
});

test("Beautics e-mail: own wording, black text on the pink, no alcohol warning", () => {
  const items = [{ product_id: "woo_product_500", name: "לק ג'ל", price: 39, quantity: 2, url: "https://www.beautics-shop.co.il/product/g/" }];
  const mail = abandonedCartEmail({ store: btStore, firstName: "נועה", items, cartUrl: "https://c", unsubscribeUrl: "https://u" });
  assert.equal(mail.subject, "פרסומת: המוצרים שבחרת עוד מחכים לך בביוטיקס");
  assert.doesNotMatch(mail.html, /אלכוהול|יין/);
  assert.match(mail.html, /background:#ffbacc;padding:20px 24px;color:#000000/);
  assert.match(mail.html, /רחוב דוגמה 2, חיפה/);
  const manoMail = abandonedCartEmail({ store, firstName: null, items, cartUrl: "https://c", unsubscribeUrl: "https://u" });
  assert.match(manoMail.html, /אלכוהול/);
  assert.match(abandonedCartSms({ store: btStore, firstName: "נועה", items, cartUrl: "https://c", unsubscribeUrl: "https://u" }), /^פרסומת: נועה, לק ג'ל עוד מחכים לך בעגלה בביוטיקס/);
});

test("Beautics: consent ticked at the checkout counts in a dry run (nothing written), no consent means nothing, e-mail-only consent gets no SMS", async () => {
  const withConsent = btDb([btCart(-90, "email")]);
  const r = await btRun(withConsent, 0);
  assert.equal(r.wouldSendCount, 1);
  assert.deepEqual(r.wouldSend[0], { step: 1, channel: "email", items: 2, value: 427, minutesSinceCart: 90 });
  assert.equal((withConsent.data.marketing_contacts || []).length, 0);
  assert.equal((withConsent.data[MESSAGES] || []).length, 0);

  const without = await btRun(btDb([btCart(-90, null)]), 0);
  assert.equal(without.wouldSendCount, 0);
  assert.equal(without.noContact, 1);

  // E-mail consent only: after the e-mail went out, the next-day SMS step is passed over.
  const emailOnly = btDb([btCart(-23 * 60, "email")]);
  const s = { email: async () => ({ ok: true, id: "e" }), sms: async () => { throw new Error("no SMS without consent"); } };
  assert.equal((await btRun(emailOnly, -22 * 60, { live: true, senders: s })).sent.email, 1);
  const next = await btRun(emailOnly, 0, { live: true, senders: s });
  assert.equal(next.noConsent.sms, 1);
});

test("Beautics live: checkout consent is recorded with its evidence, the cart link refills by Woo id, a buyer gets nothing", async () => {
  const db = btDb([btCart(-90, "both")]);
  const sent = [];
  const s = { email: async (m) => { sent.push(m); return { ok: true, id: "e1" }; }, sms: async () => ({ ok: true }) };
  const r = await btRun(db, 0, { live: true, senders: s });
  assert.equal(r.sent.email, 1);
  assert.deepEqual(r.consent, { events: 1, recorded: 1 });
  const contact = db.data.marketing_contacts[0];
  assert.equal(contact.email, "noa@example.com");
  assert.equal(contact.consent.sms.status, "granted");
  assert.deepEqual(contact.consent.email.evidence, { event: "checkout_contact", session_id: "vis-bt-1", order_id: null, text: "אני מאשר/ת קבלת דיוור" });
  const message = db.data[MESSAGES].find((m) => m.status === "sent");
  assert.deepEqual(message.items.map((i) => i.cart_id), ["196125", "501"]);

  // The link: /m/c/<store>/<message> → home with smx_cart of Woo ids (variation 501, not the parent).
  const routes = {};
  const app = { get: (path, fn) => { routes["GET " + path] = fn; }, post: () => {}, put: () => {} };
  registerMessagingRoutes(app, { getDb: async () => db, env: { MESSAGING_STORES: BT, MESSAGING_SECRET: SECRET } });
  let location;
  await routes["GET /m/c/:store/:id"]({ params: { store: BT, id: String(message._id) } },
    { set() { return this; }, redirect: (code, url) => { location = url; }, status() { return this; }, end() {} });
  const url = new URL(location);
  assert.equal(url.origin + url.pathname, "https://www.beautics-shop.co.il/");
  assert.equal(url.searchParams.get("smx_cart"), "196125x1,501x2");
  assert.equal(url.searchParams.get("utm_source"), "semantix");

  // A revoke stays revoked even when the shopper ticks the box again on a later checkout event.
  await revoke(db, contact._id, ["email"]);
  await syncCheckoutConsent(db, { from: at(-200) });
  assert.equal(db.data.marketing_contacts[0].consent.email.status, "revoked");

  const bought = btDb([btCart(-90, "both")], [{ event_type: "checkout_completed", session_id: "vis-bt-1", timestamp: iso(-30), customer: { email: "noa@example.com" } }]);
  const rb = await btRun(bought, 0, { live: true, senders: s });
  assert.equal(rb.bought, 1);
  assert.equal(rb.sent.email, 0);
});

test("Consent on the order itself is recorded too", async () => {
  const db = btDb([], [{ event_type: "checkout_completed", order_id: "9001", session_id: "vis-bt-2", timestamp: iso(-10),
    customer: { email: "yael@example.com", phone: "0501234567", first_name: "יעל" }, marketing_consent: { email: true, sms: true, text: "t" } }]);
  assert.deepEqual(await syncCheckoutConsent(db, { from: at(-60) }), { events: 1, recorded: 1 });
  const c = db.data.marketing_contacts[0];
  assert.ok(mayMarket(c, "email") && mayMarket(c, "sms"));
  assert.equal(c.consent.sms.evidence.order_id, "9001");
});

// ---- importing contacts from Flashy's CSV exports ----
import { parseCsv, mapColumns, readStatus, planFile, applyPlan } from "./import-contacts.mjs";

test("CSV: BOM, quotes, semicolons and Hebrew headers", () => {
  const rows = parseCsv('﻿Email;שם פרטי;"Phone"\r\n"a@x.co";"נועה ""הגדולה""";054-1234567\r\n\r\nb@x.co;;\n');
  assert.deepEqual(rows, [{ Email: "a@x.co", "שם פרטי": 'נועה "הגדולה"', Phone: "054-1234567" }, { Email: "b@x.co", "שם פרטי": "", Phone: "" }]);
  assert.deepEqual(mapColumns(["Email", "Phone", "First Name", "SMS Status", "Email Status", "Created At", "Source"]),
    { sms: "SMS Status", emailStatus: "Email Status", email: "Email", phone: "Phone", first_name: "First Name", subscribed_at: "Created At", source: "Source" });
  assert.equal(mapColumns(["Email", "Phone"], { sms: "Phone" }).phone, undefined, "a column given by --map is not reused");
  assert.equal(readStatus("Subscribed"), "granted");
  assert.equal(readStatus("unsubscribed"), "revoked");
  assert.equal(readStatus("pending"), null);
});

test("Import: e-mail consent from the list, SMS only when its column says so, unsubscribers revoke both and win", async () => {
  const subs = parseCsv("Email,Phone,First Name,SMS Status,Email Status,Created At\n" +
    "dana@example.com,0541234567,דנה,subscribed,subscribed,2025-03-01\n" +
    "noa@example.com,0521112233,נועה,,subscribed,\n" +
    "gone@example.com,0501112233,,unsubscribed,unsubscribed,\n" +
    "late@example.com,,,,,\n" +
    "not-an-email,12,,,,\n");
  const plan = planFile(subs, { kind: "subscribers", file: "subs.csv", mapping: mapColumns(Object.keys(subs[0])) });
  assert.deepEqual(plan.counts, { rows: 5, invalid: 1, grantEmail: 3, grantSms: 1, revoke: 0, emailStatusNo: 1, smsUnknown: 1 });
  const unsubs = parseCsv("Email\nlate@example.com\n");
  const out = planFile(unsubs, { kind: "unsubscribers", file: "out.csv", mapping: mapColumns(["Email"]) });

  const db = fakeDb({});
  // Dana unsubscribed through our own link earlier: the import does not bring her back.
  const dana = await upsertContact(db, { email: "dana@example.com" }, { consent: { email: true }, source: "checkout" });
  await revoke(db, dana._id, ["email"]);
  const result = await applyPlan(db, [...plan.entries, ...out.entries], { now: at(0) });
  assert.equal(result.keptRevoked, 1);
  const byEmail = (e) => db.data.marketing_contacts.find((c) => c.email === e);
  assert.equal(byEmail("dana@example.com").consent.email.status, "revoked");
  assert.equal(byEmail("dana@example.com").consent.sms.status, "granted");
  assert.equal(byEmail("noa@example.com").consent.email.status, "granted");
  assert.equal(byEmail("noa@example.com").consent.sms, undefined, "no SMS status → no SMS consent");
  assert.equal(byEmail("noa@example.com").consent.email.evidence.file, "subs.csv");
  assert.equal(byEmail("gone@example.com").consent.email.status, "revoked");
  assert.equal(byEmail("late@example.com").consent.email.status, "revoked", "unsubscribers file wins over the list");
  assert.ok(!mayMarket(byEmail("late@example.com"), "email"));
});

// ---- campaigns ----
import { CAMPAIGNS, cleanCampaign, resolveAudience, runCampaigns, campaignStats, CAMPAIGN_RULES } from "./campaigns.mjs";
import { adSubject, campaignSms } from "./templates.mjs";

const quiet = { log() {}, error() {} };
const noSleep = async () => {};
async function listShop() {
  const db = fakeDb({ products, checkout_events: [] });
  const add = (email, phone, consent, extra = {}) => upsertContact(db, { email, phone, first_name: "x" }, { consent, source: "flashy-import", now: at(-10000) })
    .then(async (c) => { if (extra.suppressed) await db.collection("marketing_contacts").updateOne({ _id: c._id }, { $set: { "suppressed.email": { reason: "bounce" } } }); return c; });
  const people = {
    a: await add("a@example.com", "0501111111", { email: true, sms: true }),
    b: await add("b@example.com", null, { email: true }),
    c: await add("c@example.com", null, { email: true }, { suppressed: true }),
    d: await add(null, "0502222222", { sms: true }),
    e: await add("e@example.com", null, { email: true }),
  };
  await revoke(db, people.e._id, ["email"]);
  return { db, people };
}
const newsletter = (extra = {}) => ({
  _id: new ObjectId(), name: "חנוכה", channel: "email", subject: "מבצע חנוכה", preheader: "רק השבוע", status: "scheduled", send_at: at(-5),
  audience: { type: "all" }, utm_campaign: "hanukkah",
  blocks: [{ type: "heading", text: "מבצע חנוכה" }, { type: "text", text: "שורה ראשונה\n\nשורה שנייה" },
    { type: "products", title: "מומלצים", ids: ["48318", "99"] }, { type: "button", text: "לכל המבצעים", url: "https://www.manovino.co.il/sale" }],
  ...extra,
});
const sendCampaigns = (db, s, minutes, extra = {}) => runCampaigns(db, { store, senders: s, secret: SECRET, baseUrl: BASE, live: true, now: at(minutes),
  sleep: noSleep, log: quiet, ...extra });

test("campaign fields: links must be web addresses, unknown blocks refused, 'פרסומת' always opens the subject", () => {
  assert.throws(() => cleanCampaign({ blocks: [{ type: "button", text: "x", url: "javascript:alert(1)" }] }), /url must be an http/);
  assert.throws(() => cleanCampaign({ blocks: [{ type: "video" }] }), /unknown type/);
  assert.throws(() => cleanCampaign({ audience: { type: "contacts", contact_ids: ["nope"] } }), /contact ids/);
  assert.deepEqual(cleanCampaign({ name: " a ", channel: "sms" }), { name: "a", channel: "sms" });
  assert.equal(adSubject("מבצע"), "פרסומת: מבצע");
  assert.equal(adSubject("פרסומת: מבצע"), "פרסומת: מבצע");
});

test("a newsletter goes once to everyone with e-mail consent, at the rate, with tracked links and their own way out", async () => {
  const { db } = await listShop();
  db.data[CAMPAIGNS] = [newsletter()];
  const s = senders();
  let sleeps = 0;
  const result = await sendCampaigns(db, s, 0, { rules: { ...CAMPAIGN_RULES, rate: { email: 1, sms: 1 } }, sleep: async () => { sleeps++; } });
  assert.equal(result.started, 1);
  assert.equal(result.finished, 1);
  assert.deepEqual(s.email.sent.map((m) => m.to).sort(), ["a@example.com", "b@example.com"]); // c suppressed, d no e-mail, e revoked
  assert.equal(sleeps, 1); // one a second: two messages, one wait between
  const campaign = db.data[CAMPAIGNS][0];
  assert.equal(campaign.status, "sent");
  assert.deepEqual(campaign.frozen.products.map((p) => p.product_id), ["48318"]); // sold out left out
  assert.deepEqual(campaign.frozen.links, ["https://www.manovino.co.il/shop/wines/italy/?ItemID=48318", "https://www.manovino.co.il/sale", "https://www.manovino.co.il"]);
  const mail = s.email.sent[0];
  assert.equal(mail.subject, "פרסומת: מבצע חנוכה");
  assert.match(mail.html, /\/m\/l\/manoVino\/[0-9a-f]{24}\/2"/);
  assert.match(mail.html, /רק השבוע/);
  assert.match(mail.html, /שדרות דוגמה 1/);
  assert.match(mail.html, /שתייה מופרזת/); // the store's legal line
  assert.doesNotMatch(mail.html, /יין שאזל/);
  assert.match(mail.unsubscribeUrl, /^https:\/\/api\.example\.com\/m\/u\/manoVino\/[0-9a-f]{24}e[\w-]{12}\?m=[0-9a-f]{24}$/);
  // Run again: nobody gets it twice.
  await sendCampaigns(db, s, 5);
  assert.equal(s.email.sent.length, 2);
});

test("two instances on the same campaign: one holds the lease, each contact gets one message", async () => {
  const { db } = await listShop();
  db.data[CAMPAIGNS] = [newsletter()];
  const s = senders();
  await Promise.all([sendCampaigns(db, s, 0, { owner: "one" }), sendCampaigns(db, s, 0, { owner: "two" })]);
  assert.equal(s.email.sent.length, 2);
  assert.equal(db.data[MESSAGES].length, 2);
});

test("a resumed campaign skips who already has it, even with no progress saved", async () => {
  const { db, people } = await listShop();
  const c = newsletter({ status: "sending", frozen: { products: [], links: [] }, progress: { last_id: null, round: 0 }, lease: null });
  db.data[CAMPAIGNS] = [c];
  db.data[MESSAGES] = [{ _id: new ObjectId(), flow: "campaign", campaign_id: c._id, contact_id: people.a._id, status: "sending", claim_key: `campaign:${c._id}:${people.a._id}:0` }];
  const s = senders();
  await sendCampaigns(db, s, 0);
  assert.deepEqual(s.email.sent.map((m) => m.to), ["b@example.com"]);
  assert.equal(db.data[CAMPAIGNS][0].progress.alreadySent, 1);
});

test("quiet hours hold a campaign that is sending; it goes on in the morning", async () => {
  const { db } = await listShop();
  db.data[CAMPAIGNS] = [newsletter({ send_at: at(12 * 60) })];
  const s = senders();
  await sendCampaigns(db, s, 13 * 60); // 23:00 in Israel
  assert.equal(db.data[CAMPAIGNS][0].status, "sending");
  assert.equal(s.email.sent.length, 0);
  await sendCampaigns(db, s, 23 * 60); // 09:00 the next day (lease long expired)
  assert.equal(db.data[CAMPAIGNS][0].status, "sent");
  assert.equal(s.email.sent.length, 2);
});

test("a failure that may pass is retried in another round; a permanent one is not", async () => {
  const { db } = await listShop();
  db.data[CAMPAIGNS] = [newsletter()];
  const tries = {};
  const email = async (m) => {
    tries[m.to] = (tries[m.to] || 0) + 1;
    if (m.to === "a@example.com" && tries[m.to] === 1) return { ok: false, permanent: false, error: "SES 429" };
    if (m.to === "b@example.com") return { ok: false, permanent: true, error: "SES 400" };
    return { ok: true, id: "x" };
  };
  await sendCampaigns(db, { email, sms: logSender("sms") }, 0);
  assert.deepEqual(tries, { "a@example.com": 2, "b@example.com": 1 });
  assert.equal(db.data[CAMPAIGNS][0].status, "sent");
  const stats = await campaignStats(db, db.data[CAMPAIGNS][0]._id);
  assert.equal(stats.sent, 1);
  assert.equal(stats.failed, 1);
});

test("cancelling stops a campaign between batches", async () => {
  const { db } = await listShop();
  db.data[CAMPAIGNS] = [newsletter()];
  const s = senders();
  const email = async (m) => { db.data[CAMPAIGNS][0].status = "cancelled"; return s.email(m); };
  await sendCampaigns(db, { email, sms: s.sms }, 0, { rules: { ...CAMPAIGN_RULES, batchSize: 1 } });
  assert.equal(s.email.sent.length, 1);
  assert.equal(db.data[CAMPAIGNS][0].status, "cancelled");
});

test("dry run writes nothing and counts who would get each due campaign", async () => {
  const { db } = await listShop();
  db.data[CAMPAIGNS] = [newsletter(), newsletter({ send_at: at(60) })];
  const s = senders();
  const result = await runCampaigns(db, { store, senders: s, secret: SECRET, baseUrl: BASE, live: false, now: at(0) });
  assert.equal(result.due, 1);
  assert.deepEqual(result.wouldSend.map(({ campaign, ...w }) => w), [{ name: "חנוכה", channel: "email", contacts: 3, eligible: 2, noConsent: 0, suppressed: 1, alreadySent: 0 }]);
  assert.equal(s.email.sent.length, 0);
  assert.equal(db.data[MESSAGES]?.length ?? 0, 0);
  assert.equal(db.data[CAMPAIGNS][0].status, "scheduled");
});

test("a segment: contact ids and e-mails matched to contacts; still only those with consent", async () => {
  const { db, people } = await listShop();
  const { audience, unmatched } = await resolveAudience(db, { type: "contacts", contact_ids: [String(people.b._id)], emails: ["A@Example.com", "e@example.com", "nobody@example.com"], label: "VIP" });
  assert.equal(unmatched, 1);
  assert.equal(audience.contact_ids.length, 3);
  db.data[CAMPAIGNS] = [newsletter({ audience })];
  const s = senders();
  await sendCampaigns(db, s, 0);
  assert.deepEqual(s.email.sent.map((m) => m.to).sort(), ["a@example.com", "b@example.com"]); // e unsubscribed
});

test("SMS newsletter: 'פרסומת' and the store first, tracked link, removal link; never on Shabbat", async () => {
  const { db } = await listShop();
  db.data[CAMPAIGNS] = [newsletter({ channel: "sms", sms_text: "פרסומת: 20% הנחה על כל היינות האדומים {link}", sms_url: "https://www.manovino.co.il/red", send_at: at(0) })];
  const s = senders();
  const friday = (+new Date("2026-12-18T13:00:00Z") - +START) / 60e3; // Friday 15:00 in Israel
  await sendCampaigns(db, s, friday);
  assert.equal(s.sms.sent.length, 0);
  await sendCampaigns(db, s, friday + 3 * 24 * 60 - 3 * 60); // Monday 12:00
  assert.deepEqual(s.sms.sent.map((m) => m.to).sort(), ["0501111111", "0502222222"]);
  assert.match(s.sms.sent[0].text, /^פרסומת: מנו וינו: 20% הנחה על כל היינות האדומים https:\/\/api\.example\.com\/m\/l\/manoVino\/[0-9a-f]{24}\/0\nלהסרה: https:\/\/api\.example\.com\/m\/u\/manoVino\/[0-9a-f]{24}s/);
  assert.equal(s.sms.sent[0].source, "ManoVino");
  assert.equal(campaignSms({ store, campaign: { sms_text: "מבצע {link}" }, unsubscribeUrl: "U" }), "פרסומת: מנו וינו: מבצע\nלהסרה: U");
});

test("campaign counts: clicks through the tracked link, unsubscribes from its link, orders within 7 days", async () => {
  const { db, people } = await listShop();
  db.data[CAMPAIGNS] = [newsletter()];
  const s = senders();
  await sendCampaigns(db, s, 0);
  db.data[MESSAGES].forEach((m) => { m.dry = false; }); // as if SES had sent them
  const { app, call } = fakeApp();
  registerMessagingRoutes(app, { getDb: async () => db, env: { MESSAGING_STORES: "manoVino", MESSAGING_SECRET: SECRET }, log: quiet, now: () => at(30) });
  const toA = db.data[MESSAGES].find((m) => String(m.contact_id) === String(people.a._id));
  const click = await call("GET", "/m/l/:store/:id/:n", { store: "manoVino", id: String(toA._id), n: "1" });
  assert.equal(click.statusCode, 302);
  const url = new URL(click.location);
  assert.equal(url.origin + url.pathname, "https://www.manovino.co.il/sale");
  assert.equal(url.searchParams.get("utm_campaign"), "hanukkah");
  assert.equal(url.searchParams.get("smx_m"), String(toA._id));
  assert.equal(new URL((await call("GET", "/m/l/:store/:id/:n", { store: "manoVino", id: String(toA._id), n: "9" })).location).href, "https://www.manovino.co.il/");
  const toB = db.data[MESSAGES].find((m) => String(m.contact_id) === String(people.b._id));
  const token = unsubscribeToken(SECRET, people.b._id, "email");
  await call("POST", "/m/u/:store/:token", { store: "manoVino", token }, {}, { query: { m: String(toB._id) } });
  db.data.checkout_events.push(
    { _id: new ObjectId(), event_type: "checkout_completed", timestamp: iso(120), total: 300, customer: { email: "A@example.com" } },
    { _id: new ObjectId(), event_type: "checkout_completed", timestamp: iso(8 * 24 * 60), total: 999, customer: { email: "a@example.com" } },
    { _id: new ObjectId(), event_type: "checkout_completed", timestamp: iso(60), total: 50, customer: { phone: "0502222222" } });
  const stats = await campaignStats(db, db.data[CAMPAIGNS][0]._id);
  assert.deepEqual(stats, { recipients: 2, sent: 2, failed: 0, unknown: 0, dry: 0, bounces: 0, complaints: 0, clicks: 2, clickers: 1, unsubscribes: 1,
    orders: 1, revenue: 300, ordersAfterClick: 1, revenueAfterClick: 300, skipped: { noConsent: 0, suppressed: 1 } });
});

test("campaigns admin API: hidden without the token; create, preview, test, schedule, edit refused once scheduled, cancel", async () => {
  const { db, people } = await listShop();
  const { app, call } = fakeApp();
  const testSender = senders();
  registerMessagingRoutes(app, { getDb: async () => db, env: { MESSAGING_STORES: "manoVino", MESSAGING_SECRET: SECRET, SEMANTIX_ADMIN_TOKEN: "adm" },
    log: quiet, senders: () => testSender });
  const auth = { headers: { "X-Semantix-Admin": "adm" } };
  assert.equal((await call("GET", "/m/admin/:store/campaigns", { store: "manoVino" })).statusCode, 404);
  assert.equal((await call("GET", "/m/admin/:store/campaigns", { store: "manoVino" }, null, { headers: { "X-Semantix-Admin": "nope" } })).statusCode, 404);
  assert.equal((await call("GET", "/m/admin/:store/campaigns", { store: "garmin" }, null, auth)).statusCode, 404);

  const bad = await call("POST", "/m/admin/:store/campaigns", { store: "manoVino" }, { blocks: [{ type: "button", url: "ftp://x" }] }, auth);
  assert.equal(bad.statusCode, 400);
  const created = await call("POST", "/m/admin/:store/campaigns", { store: "manoVino" }, { name: "חנוכה", subject: "מבצע",
    audience: { type: "contacts", emails: ["a@example.com", "zz@example.com"] } }, auth);
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.unmatched, 1);
  assert.deepEqual(created.body.campaign.audience.contact_ids, [String(people.a._id)]);
  const id = String(created.body.campaign._id);
  assert.equal(created.body.campaign.utm_campaign, `campaign-${id}`);

  const early = await call("POST", "/m/admin/:store/campaigns/:id/schedule", { store: "manoVino", id }, {}, auth);
  assert.equal(early.statusCode, 400);
  assert.deepEqual(early.body.missing, ["blocks"]);
  const edited = await call("PUT", "/m/admin/:store/campaigns/:id", { store: "manoVino", id }, { audience: { type: "all" },
    blocks: [{ type: "text", text: "שלום" }, { type: "products", ids: ["48318", "404"] }] }, auth);
  assert.equal(edited.statusCode, 200);
  assert.deepEqual(edited.body.campaign.audience, { type: "all" });

  const preview = await call("GET", "/m/admin/:store/campaigns/:id/preview", { store: "manoVino", id }, null, auth);
  assert.equal(preview.body.counts.eligible, 2);
  assert.deepEqual(preview.body.missingProducts, ["404"]);
  assert.match(preview.body.html, /פסקווא Zin/);

  const tested = await call("POST", "/m/admin/:store/campaigns/:id/test", { store: "manoVino", id }, { to: "me@example.com" }, auth);
  assert.equal(tested.body.ok, true);
  assert.equal(tested.body.subject, "[בדיקה] פרסומת: מבצע");
  assert.equal(testSender.email.sent[0].to, "me@example.com");
  assert.equal((await call("POST", "/m/admin/:store/campaigns/:id/test", { store: "manoVino", id }, { to: "not an address" }, auth)).statusCode, 400);

  const scheduled = await call("POST", "/m/admin/:store/campaigns/:id/schedule", { store: "manoVino", id }, { send_at: iso(60) }, auth);
  assert.equal(scheduled.body.campaign.status, "scheduled");
  assert.equal(scheduled.body.live, false);
  assert.equal((await call("PUT", "/m/admin/:store/campaigns/:id", { store: "manoVino", id }, { subject: "x" }, auth)).statusCode, 409);
  const shown = await call("GET", "/m/admin/:store/campaigns/:id", { store: "manoVino", id }, null, auth);
  assert.equal(shown.body.stats.recipients, 0); // the test message is not counted
  assert.equal(shown.body.campaign.frozen, undefined);
  assert.equal((await call("POST", "/m/admin/:store/campaigns/:id/cancel", { store: "manoVino", id }, {}, auth)).body.campaign.status, "cancelled");
  assert.equal((await call("POST", "/m/admin/:store/campaigns/:id/unschedule", { store: "manoVino", id }, {}, auth)).statusCode, 409);
  const listed = await call("GET", "/m/admin/:store/campaigns", { store: "manoVino" }, null, auth);
  assert.equal(listed.body.campaigns.length, 1);
});

// ---- SES bounces and complaints (through SNS) ----
import crypto from "node:crypto";
import { snsStringToSign, verifySns } from "./ses-feedback.mjs";

const snsKeys = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SNS_PEM = snsKeys.publicKey.export({ type: "spki", format: "pem" });
const TOPIC = "arn:aws:sns:eu-west-1:123456789012:ses-feedback";
function snsMessage(fields, { version = "2", key = snsKeys.privateKey } = {}) {
  const m = { MessageId: "sns-1", Timestamp: iso(0), TopicArn: TOPIC, SignatureVersion: version,
    SigningCertURL: "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-abc.pem", ...fields };
  m.Signature = crypto.sign(version === "2" ? "sha256" : "sha1", Buffer.from(snsStringToSign(m)), key).toString("base64");
  return m;
}
const sesEvent = (event) => snsMessage({ Type: "Notification", Message: JSON.stringify(event) });
const bounce = (email, bounceType, extra = {}) => ({ eventType: "Bounce", mail: { messageId: "ses-1", tags: { store: ["manoVino"] } },
  bounce: { bounceType, bounceSubType: bounceType === "Permanent" ? "General" : "MailboxFull", bouncedRecipients: [{ emailAddress: email }] }, ...extra });
function sesApp(db, extra = {}) {
  const { app, call } = fakeApp();
  const fetched = [];
  registerMessagingRoutes(app, { getDb: async () => db, log: quiet, fetchCert: async () => SNS_PEM,
    env: { MESSAGING_STORES: "manoVino", MESSAGING_SECRET: SECRET, SES_SNS_TOPICS: TOPIC, ...extra } });
  return { post: (body) => call("POST", "/m/ses", {}, typeof body === "string" ? body : JSON.stringify(body)), fetched };
}

test("SNS signatures: version 1 and 2 verify; a changed message, another key or a non-Amazon certificate do not", async () => {
  const fetchCert = async () => SNS_PEM;
  assert.equal(await verifySns(sesEvent(bounce("a@example.com", "Permanent")), { fetchCert }), true);
  assert.equal(await verifySns(snsMessage({ Type: "Notification", Message: "{}" }, { version: "1" }), { fetchCert }), true);
  const changed = { ...sesEvent(bounce("a@example.com", "Permanent")), Message: "{}" };
  assert.equal(await verifySns(changed, { fetchCert }), false);
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  assert.equal(await verifySns(snsMessage({ Type: "Notification", Message: "{}" }, { key: other }), { fetchCert }), false);
  let asked = false;
  const evil = snsMessage({ Type: "Notification", Message: "{}", SigningCertURL: "https://evil.example.com/x.pem" });
  assert.equal(await verifySns(evil, { fetchCert: async () => { asked = true; return SNS_PEM; } }), false);
  assert.equal(asked, false);
});

test("a permanent bounce suppresses the address and marks the message; campaigns pass it over", async () => {
  const { db, people } = await listShop();
  db.data[CAMPAIGNS] = [newsletter()];
  await sendCampaigns(db, senders(), 0);
  const toA = db.data[MESSAGES].find((m) => String(m.contact_id) === String(people.a._id));
  const res = await sesApp(db).post(sesEvent(bounce("A@example.com", "Permanent", { mail: { messageId: toA.provider_id, tags: { store: ["manoVino"] } } })));
  assert.equal(res.statusCode, 200);
  const a = db.data.marketing_contacts.find((c) => c.email === "a@example.com");
  assert.equal(a.suppressed.email.reason, "bounce");
  assert.equal(mayMarket(a, "email"), false);
  assert.equal(mayMarket(a, "sms"), true); // the phone still may get SMS
  assert.equal(db.data[MESSAGES].find((m) => m._id.equals(toA._id)).bounce.permanent, true);
  assert.equal((await campaignStats(db, db.data[CAMPAIGNS][0]._id)).bounces, 1);
  db.data[CAMPAIGNS].push(newsletter({ _id: new ObjectId() }));
  const s = senders();
  await sendCampaigns(db, s, 10);
  assert.deepEqual(s.email.sent.map((m) => m.to), ["b@example.com"]);
});

test("a complaint suppresses and revokes e-mail consent; a temporary bounce changes nothing", async () => {
  const { db } = await listShop();
  const { post } = sesApp(db);
  await post(sesEvent(bounce("b@example.com", "Transient")));
  assert.equal(mayMarket(db.data.marketing_contacts.find((c) => c.email === "b@example.com"), "email"), true);
  await post(sesEvent({ notificationType: "Complaint", mail: { messageId: "ses-9" },
    complaint: { complaintFeedbackType: "abuse", complainedRecipients: [{ emailAddress: "b@example.com" }] } }));
  const b = db.data.marketing_contacts.find((c) => c.email === "b@example.com");
  assert.equal(b.suppressed.email.reason, "complaint");
  assert.equal(b.consent.email.status, "revoked");
  assert.equal(b.consent.email.source, "complaint");
});

test("SES feedback refuses unknown topics and bad signatures, and confirms its subscription only at an Amazon address", async () => {
  const { db } = await listShop();
  const { post } = sesApp(db);
  const forged = { ...sesEvent(bounce("a@example.com", "Permanent")), Signature: Buffer.from("nope").toString("base64") };
  assert.equal((await post(forged)).statusCode, 403);
  assert.equal((await post({ ...sesEvent(bounce("a@example.com", "Permanent")), TopicArn: "arn:aws:sns:eu-west-1:1:other" })).statusCode, 403);
  assert.equal((await post("not json")).statusCode, 400);
  assert.equal(mayMarket(db.data.marketing_contacts.find((c) => c.email === "a@example.com"), "email"), true);

  const realFetch = globalThis.fetch;
  const visited = [];
  globalThis.fetch = async (url) => { visited.push(String(url)); return { ok: true, status: 200 }; };
  try {
    const confirm = snsMessage({ Type: "SubscriptionConfirmation", Message: "confirm", Token: "t",
      SubscribeURL: "https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=t" });
    assert.equal((await post(confirm)).statusCode, 200);
    const evil = snsMessage({ Type: "SubscriptionConfirmation", Message: "confirm", Token: "t", SubscribeURL: "https://evil.example.com/?x" });
    assert.equal((await post(evil)).statusCode, 400);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(visited, ["https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=t"]);
});

// ---- personal newsletters ----
import { fillFields, greetingName, isPersonal, loadShop, loadPeople, pickProducts } from "./personal.mjs";
import { emailSender } from "./stores.mjs";
import { fromHeader } from "./providers.mjs";
import { sendTest } from "./campaigns.mjs";

const wood = storeProfile("yashas-wood");
function woodShop() {
  const product = (id, name, price, categories, extra = {}) => ({ id, name, price, categories, image: `https://yashas-wood.co.il/${id}.jpg`, url: `https://yashas-wood.co.il/product/${id}`, stockStatus: "instock", ...extra });
  const order = (n, ids, extra = {}) => ({ event_type: "checkout_completed", order_id: String(n), session_id: `s${n}`, created_at: at(-6000 - n), line_items: ids.map((product_id) => ({ product_id })), ...extra });
  const buyer = (email, products, extra = {}) => ({ email, first_name: "דנה", purchases: { total: 1, products, first_at: at(-90000), last_at: at(-90000) }, ...extra });
  return fakeDb({
    products: [product(1, "מיטת קומותיים", 3000, ["מיטות"]), product(2, "מיטת מעבר", 1500, ["מיטות"]), product(3, "מזרן", 500, ["מזרנים"]),
      product(4, "פאזל", 60, ["פאזלים"]), product(5, "מגדל למידה", 600, ["מגדלים"]), product(6, "אזל", 90, ["פאזלים"], { stockStatus: "outofstock" }), product(7, "תוספת משלוח 69", 69, [])],
    checkout_events: [order(1, [5]), order(2, [5, 7]), order(3, [4])],
    crm_contacts: [buyer("bed@example.com", ["1"]), buyer("x@example.com", ["1", "3"]), buyer("y@example.com", ["1", "3"]), buyer("z@example.com", ["1", "2"]), buyer("w@example.com", ["1", "2"])],
    session_identities: [], visitor_profiles: [], marketing_contacts: [],
  });
}

test("personal fields: a name when it is one, the fallback or nothing otherwise", () => {
  assert.equal(greetingName(" דנה כהן "), "דנה");
  assert.equal(greetingName("test123"), null);
  assert.equal(greetingName("050-1234567"), null);
  assert.equal(fillFields("היי {first_name},", { first_name: "דנה" }), "היי דנה,");
  assert.equal(fillFields("היי {first_name},", {}), "היי,");
  assert.equal(fillFields("{first_name|היי}, בחרנו", {}), "היי, בחרנו");
  assert.equal(isPersonal(newsletter()), false);
  assert.equal(isPersonal(newsletter({ subject: "{first_name|היי}" })), true);
});

test("personal products: what goes with their purchase; no second bed, nothing owned, sold out or a shipping line", async () => {
  const db = woodShop();
  const shop = await loadShop(db, { rules: wood.personal, now: at(0) });
  const people = await loadPeople(db, [{ _id: "p", email: "bed@example.com" }, { _id: "q", email: "new@example.com" }], { now: at(0) });
  assert.equal(people.get("p").segment, "customer");
  assert.equal(people.get("q").segment, "lead");
  const picks = pickProducts(shop, people.get("p"), 4);
  assert.deepEqual(picks.map((x) => x.product_id), ["3", "5", "4"]);
  assert.equal(picks[0].reason, "הולך טוב עם מה שקנית");
  assert.deepEqual(pickProducts(shop, people.get("q"), 2).map((x) => x.product_id), ["5", "4"]); // the store's best sellers
});

test("a personal newsletter: each contact gets their own products, links and opening; clicks lead to their own product", async () => {
  const db = woodShop();
  for (const email of ["bed@example.com", "new@example.com"]) await upsertContact(db, { email }, { consent: { email: true }, source: "test", now: at(-100) });
  db.data[CAMPAIGNS] = [newsletter({ subject: "{first_name|היי}, בחרנו לך", blocks: [{ type: "personal_text", default: "כללי", variants: { customer: "תודה שקנית" } }, { type: "personal_products", title: "בשבילך", count: 1 }] })];
  const s = senders();
  const result = await sendCampaigns(db, s, 0, { store: wood });
  assert.equal(result.sent, 2);
  const [bed, fresh] = ["bed@example.com", "new@example.com"].map((to) => s.email.sent.find((m) => m.to === to));
  assert.equal(bed.subject, "פרסומת: דנה, בחרנו לך");
  assert.equal(fresh.subject, "פרסומת: היי, בחרנו לך");
  assert.match(bed.html, /תודה שקנית/); assert.match(bed.html, />מזרן</);
  assert.match(fresh.html, /כללי/); assert.match(fresh.html, />מגדל למידה</);
  const links = db.data[MESSAGES].map((m) => m.links.find((l) => l.includes("/product/"))).sort();
  assert.deepEqual(links, ["https://yashas-wood.co.il/product/3", "https://yashas-wood.co.il/product/5"]);
});

test("a personal test message works and stays marked as a test", async () => {
  const db = woodShop(), s = senders();
  const campaign = newsletter({ blocks: [{ type: "personal_products", count: 2 }] });
  assert.equal((await sendTest(db, { campaign, to: "bed@example.com", store: wood, senders: s, secret: SECRET, baseUrl: BASE, now: at(0) })).ok, true);
  assert.match(s.email.sent[0].subject, /^\[בדיקה\]/);
  assert.match(s.email.sent[0].html, />מזרן</);
});

test("each store sends only from its own domain", () => {
  assert.equal(emailSender(wood, { MESSAGING_EMAIL_FROM: "shop@manovino.co.il" }).from, "shop@yashas-wood.co.il");
  assert.equal(emailSender(storeProfile("manoVino"), { MESSAGING_EMAIL_FROM: "מנו <shop@manovino.co.il>" }).from, "מנו <shop@manovino.co.il>");
  assert.equal(emailSender(storeProfile("woo-beautics-shop-co-il"), { MESSAGING_EMAIL_FROM: "shop@manovino.co.il" }), null);
  assert.equal(fromHeader("a@b.co", "העץ"), `=?UTF-8?B?${Buffer.from("העץ").toString("base64")}?= <a@b.co>`);
});

test("Yasha: the plugin's checkout_contact becomes one abandoned-cart e-mail, no SMS step, from the store's own words", async () => {
  const line = { product_id: "8652", cart_id: "8653", product_name: "מגדל למידה", quantity: 1, price: 590 };
  const contact = (extra = {}) => ({ event_type: "checkout_contact", session_id: "vis-yasha-0001", timestamp: iso(0), products: [line],
    customer: { email: "dana@example.com", phone: "0521112233", first_name: "דנה" }, ...extra });
  const products = [{ id: 8652, name: "מגדל למידה", price: 590, image: "https://yashas-wood.co.il/a.jpg", url: "https://yashas-wood.co.il/product/a", stockStatus: "instock" }];
  const go = (db, s, minutes, live = true) => runAbandonedCart(db, { store: wood, senders: s, secret: SECRET, baseUrl: BASE, live, now: at(minutes) });
  const consent = { email: true, sms: true, text: "אני מאשרת קבלת דיוור במייל/sms", at: iso(0) };

  const db = fakeDb({ tracking_events: [contact({ marketing_consent: consent })], products });
  const mails = [], texts = [];
  const s = { email: async (m) => { mails.push(m); return { ok: true, id: "1" }; }, sms: async (m) => { texts.push(m); return { ok: true, id: "2" }; } };
  await go(db, s, 70);
  await go(db, s, 24 * 60);
  assert.equal(mails.length, 1);
  assert.equal(texts.length, 0);
  assert.match(mails[0].subject, /^פרסומת: .*העץ של יאשה/);
  assert.equal(db.data[MESSAGES].length, 1);
  assert.equal(db.data[MESSAGES][0].items[0].cart_id, "8653");

  // No box ticked: nothing goes out.
  const none = fakeDb({ tracking_events: [contact()], products });
  const before = mails.length;
  await go(none, s, 70);
  assert.equal(mails.length, before);
  // Dry run: counted, not sent or written.
  const dry = fakeDb({ tracking_events: [contact({ marketing_consent: consent })], products });
  const r = await go(dry, s, 70, false);
  assert.equal(r.wouldSendCount, 1);
  assert.equal(mails.length, before);
});
