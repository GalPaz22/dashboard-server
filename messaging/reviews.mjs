// Product reviews from verified buyers only. A buyer gets one e-mail a week after the order, with a signed link to a
// page listing what they bought; each product gets stars and, if they like, a few words. Nobody else can write one:
// the link is the proof of purchase.
//
// Per store DB:
//   product_reviews     one document per (order, product): rating 1-5, text, author (first name), status
//                       "published" | "pending" (text with a link, phone or e-mail waits for a person) | "hidden"
//   marketing_messages  flow "review_request", one per order (claim_key keeps the two server instances apart)
//
// Public routes (registerReviewRoutes):
//   GET  /m/r/:store/:token            the review page for one order
//   POST /m/r/:store/:token            saves it (form: rating_<id>, text_<id>, name); sending again edits the same reviews
//   GET  /m/reviews/:store/p/:id       {product_id, count, average, histogram, reviews: [...]} for the product page
//   GET  /m/reviews/:store/summary?ids=1,2,3   {ratings: {id: {count, average}}} for product cards
// Admin (X-Semantix-Admin):
//   GET  /m/admin/:store/reviews?status=pending|published|hidden   newest first
//   POST /m/admin/:store/reviews/:id   body {status: "published" | "hidden"}
import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { findContact, mayMarket, normalizeEmail, unsubscribeToken } from "./consent.mjs";
import { inSendWindow } from "./stores.mjs";
import { reviewRequestEmail, reviewPage } from "./club-templates.mjs";

export const REVIEWS = "product_reviews";
export const REVIEW_FLOW = "review_request";
const MESSAGES = "marketing_messages";
const HEX = /^[0-9a-f]{24}$/;

export const REVIEW_RULES = {
  afterMs: 7 * 864e5,      // delivery takes a few days; asking before the bottle is opened gets no answer
  tooLateMs: 30 * 864e5,   // an order older than this is not asked about
  capMs: 30 * 864e5,       // at most one request per contact in this time (regular buyers order every week)
  maxItems: 8,
  maxPerRun: 200,
};

const time = (v) => { const t = v instanceof Date ? +v : Date.parse(v); return Number.isFinite(t) ? t : null; };

// ---- signed review links: <order event id><signature> ----
const sign = (secret, data) => crypto.createHmac("sha256", secret).update("review:" + data).digest("base64url").slice(0, 14);
export function reviewToken(secret, orderEventId) {
  if (!secret) throw new Error("MESSAGING_SECRET is not set");
  return String(orderEventId) + sign(secret, String(orderEventId));
}
export function readReviewToken(secret, token) {
  const m = /^([0-9a-f]{24})([\w-]{14})$/.exec(String(token ?? ""));
  if (!m || !secret) return null;
  const want = Buffer.from(sign(secret, m[1])), got = Buffer.from(m[2]);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? m[1] : null;
}

/** Products of an order as they look now (name, image, url), sold-out ones included: they were bought. */
export async function orderProducts(db, order, { productsCollection = "products", maxItems = REVIEW_RULES.maxItems } = {}) {
  const lines = (order.products || []).filter((p) => p?.product_id);
  const ids = [...new Set(lines.map((p) => String(p.product_id)))];
  const rows = await db.collection(productsCollection).find(
    { $or: [{ ItemID: { $in: ids.map(Number).filter(Number.isFinite) } }, { id: { $in: [...ids, ...ids.map(Number)] } }] },
    { projection: { ItemID: 1, id: 1, name: 1, image: 1, url: 1 } }).toArray();
  const byId = new Map(rows.map((r) => [String(r.ItemID ?? r.id), r]));
  return ids.map((id) => {
    const row = byId.get(id), line = lines.find((p) => String(p.product_id) === id);
    const name = row?.name || line?.product_name;
    return name ? { product_id: id, name: String(name).split("|")[0].trim(), image: row?.image || null, url: row?.url || null } : null;
  }).filter(Boolean).slice(0, maxItems);
}

/**
 * One pass: orders between 7 and 30 days old whose buyer may get e-mail from the store and has not been asked about
 * another order this month. With live false nothing is sent or written.
 */
export async function runReviewRequests(db, { store, senders, secret, baseUrl, live = false, now = new Date(), productsCollection = "products",
  rules = REVIEW_RULES, log = null, assumeConsent = false } = {}) {
  if (assumeConsent && live) throw new Error("assumeConsent is for dry runs");
  const nowMs = +now;
  const summary = { live, orders: 0, asked: 0, noEmail: 0, noConsent: 0, capped: 0, quiet: 0, reviewed: 0, sent: 0, failed: 0, wouldSend: [] };
  if (!inSendWindow(store, "email", now)) { summary.quiet = 1; return summary; }
  const orders = await db.collection("checkout_events").find({ event_type: "checkout_completed",
    timestamp: { $gte: new Date(nowMs - rules.tooLateMs).toISOString(), $lte: new Date(nowMs - rules.afterMs).toISOString() } },
  { projection: { session_id: 1, customer: 1, products: 1, order_id: 1, timestamp: 1 } }).sort({ timestamp: 1 }).toArray();
  summary.orders = orders.length;
  const messages = db.collection(MESSAGES);
  const recent = await messages.find({ flow: REVIEW_FLOW, created_at: { $gte: new Date(nowMs - Math.max(rules.capMs, rules.tooLateMs)) } },
    { projection: { contact_id: 1, order_id: 1, status: 1, created_at: 1 } }).toArray();
  const askedOrders = new Set(recent.map((m) => String(m.order_id)));
  const reviewedOrders = new Set((await db.collection(REVIEWS).find({ order_id: { $in: orders.map((o) => String(o.order_id || o._id)) } },
    { projection: { order_id: 1 } }).toArray()).map((r) => r.order_id));
  const touched = new Set();
  for (const order of orders) {
    if (summary.sent + summary.wouldSend.length >= rules.maxPerRun) break;
    const orderId = String(order.order_id || order._id);
    if (askedOrders.has(orderId)) { summary.asked++; continue; }
    if (reviewedOrders.has(orderId)) { summary.reviewed++; continue; }
    const email = normalizeEmail(order.customer?.email);
    if (!email) { summary.noEmail++; continue; }
    let contact = await findContact(db, { email });
    if (!contact && assumeConsent) contact = { _id: `assumed:${email}`, email, consent: { email: { status: "granted" } } };
    if (!mayMarket(contact, "email")) { summary.noConsent++; continue; }
    const id = String(contact._id);
    if (touched.has(id) || recent.some((m) => String(m.contact_id) === id && m.status === "sent" && nowMs - +m.created_at < rules.capMs)) { summary.capped++; continue; }
    const items = await orderProducts(db, order, { productsCollection, maxItems: rules.maxItems });
    if (!items.length) continue;
    touched.add(id);
    const link = `${baseUrl}/m/r/${store.dbName}/${reviewToken(secret, order._id)}`;
    if (!live) { summary.wouldSend.push({ items: items.length, daysSinceOrder: Math.round((nowMs - time(order.timestamp)) / 864e5) }); continue; }
    const messageId = new ObjectId();
    try {
      await messages.insertOne({ _id: messageId, flow: REVIEW_FLOW, channel: "email", contact_id: contact._id, order_id: orderId,
        session_id: order.session_id || null, items: items.map((i) => i.product_id), status: "sending", attempts: 0, created_at: now,
        claim_key: `${REVIEW_FLOW}:${orderId}` });
    } catch (error) {
      if (error.code === 11000) continue;
      throw error;
    }
    const unsubscribeUrl = `${baseUrl}/m/u/${store.dbName}/${unsubscribeToken(secret, contact._id, "email")}`;
    const content = reviewRequestEmail({ store, firstName: contact.first_name || order.customer?.first_name, items, reviewUrl: link, unsubscribeUrl });
    const result = await senders.email({ to: contact.email, subject: content.subject, html: content.html, text: content.text, unsubscribeUrl,
      tags: { flow: REVIEW_FLOW, store: store.dbName } });
    if (result.ok) {
      summary.sent++;
      await messages.updateOne({ _id: messageId }, { $set: { status: "sent", sent_at: now, provider_id: result.id, dry: !!result.dry } });
    } else {
      // No retry: a missed review request is not worth a second claim.
      summary.failed++;
      log?.error(`[MESSAGING] ${store.dbName} ${REVIEW_FLOW}: ${result.error}`);
      await messages.updateOne({ _id: messageId }, { $set: { status: "failed", error: result.error, permanent: !!result.permanent } });
    }
  }
  summary.wouldSendCount = summary.wouldSend.length;
  return summary;
}

// ---- saving ----
const LINKISH = /(https?:\/\/|www\.|\.co\.il|\.com\b|@[\w-]+\.|(?:\d[\s-]?){9,})/i;

/** Text a person should look at before it is shown: links, phone numbers, e-mail addresses, shouting. */
export const needsReview = (text) => LINKISH.test(text) || (text.length > 30 && text === text.toUpperCase() && /[A-Z]/.test(text));

export const cleanText = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/\s+\n/g, "\n").trim().slice(0, max);

/** Saves the form for one order. Returns {saved, pending}. A second send edits the same reviews. */
export async function saveReviews(db, { order, items, body, now = new Date(), moderation = "auto" }) {
  const orderId = String(order.order_id || order._id);
  const author = cleanText(body.name ?? order.customer?.first_name ?? "", 40) || null;
  let saved = 0, pending = 0;
  for (const item of items) {
    const rating = Number(body[`rating_${item.product_id}`]);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) continue;
    const text = cleanText(body[`text_${item.product_id}`], 1500);
    const status = moderation === "manual" && text ? "pending" : text && needsReview(text) ? "pending" : "published";
    if (status === "pending") pending++;
    const existing = await db.collection(REVIEWS).findOne({ order_id: orderId, product_id: item.product_id }, { projection: { status: 1 } });
    // A review a person hid stays hidden when edited.
    const keepHidden = existing?.status === "hidden";
    await db.collection(REVIEWS).updateOne({ order_id: orderId, product_id: item.product_id }, {
      $set: { rating, text: text || null, author, status: keepHidden ? "hidden" : status, verified: true, updated_at: now, product_name: item.name },
      $setOnInsert: { order_id: orderId, product_id: item.product_id, order_event_id: String(order._id), session_id: order.session_id || null,
        email: normalizeEmail(order.customer?.email), ordered_at: order.timestamp ? new Date(order.timestamp) : null, created_at: now },
    }, { upsert: true });
    saved++;
  }
  return { saved, pending };
}

const indexed = new Set();
export async function ensureReviewIndexes(db) {
  if (indexed.has(db.databaseName)) return;
  await db.collection(REVIEWS).createIndex({ order_id: 1, product_id: 1 }, { unique: true });
  await db.collection(REVIEWS).createIndex({ product_id: 1, status: 1, created_at: -1 });
  await db.collection(REVIEWS).createIndex({ status: 1, created_at: -1 });
  indexed.add(db.databaseName);
}

/** Published reviews of one product: summary + the newest with text. */
export async function productReviews(db, productId, { limit = 20 } = {}) {
  const rows = await db.collection(REVIEWS).find({ product_id: String(productId), status: "published" },
    { projection: { rating: 1, text: 1, author: 1, created_at: 1, verified: 1 } }).sort({ created_at: -1 }).toArray();
  const histogram = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const r of rows) histogram[r.rating] = (histogram[r.rating] || 0) + 1;
  const count = rows.length;
  const average = count ? Math.round(rows.reduce((s, r) => s + r.rating, 0) / count * 10) / 10 : null;
  return { product_id: String(productId), count, average, histogram,
    reviews: rows.filter((r) => r.text).slice(0, limit).map((r) => ({ rating: r.rating, text: r.text, author: r.author || null,
      date: r.created_at instanceof Date ? r.created_at.toISOString().slice(0, 10) : null, verified: r.verified === true })) };
}

export async function ratingSummary(db, ids) {
  const want = [...new Set(ids.map(String))].slice(0, 60);
  const rows = await db.collection(REVIEWS).find({ product_id: { $in: want }, status: "published" }, { projection: { product_id: 1, rating: 1 } }).toArray();
  const out = {};
  for (const r of rows) { const s = (out[r.product_id] ||= { count: 0, sum: 0 }); s.count++; s.sum += r.rating; }
  return Object.fromEntries(Object.entries(out).map(([id, s]) => [id, { count: s.count, average: Math.round(s.sum / s.count * 10) / 10 }]));
}

const safeEqual = (a, b) => { const x = Buffer.from(String(a ?? "")), y = Buffer.from(String(b ?? "")); return x.length === y.length && crypto.timingSafeEqual(x, y); };

export function registerReviewRoutes(app, { getDb, env = process.env, log = console, known, formParser = (req, res, next) => next(),
  productsCollection = async () => "products", now = () => new Date() }) {
  const secret = () => env.MESSAGING_SECRET || "dry-run";
  // A dry-run store has no MESSAGING_SECRET only in development; links are signed with the same value they were made with.
  const load = async (req) => {
    const store = known(req.params.store);
    const orderEventId = store && readReviewToken(secret(), req.params.token);
    if (!orderEventId) return { store };
    const db = await getDb(store.dbName);
    const order = await db.collection("checkout_events").findOne({ _id: new ObjectId(orderEventId), event_type: "checkout_completed" },
      { projection: { products: 1, customer: 1, order_id: 1, session_id: 1, timestamp: 1 } });
    if (!order) return { store };
    const items = await orderProducts(db, order, { productsCollection: await productsCollection(store.dbName) });
    return { store, db, order, items };
  };
  const reviewForm = async (req, res) => {
    const { store, db, order, items } = await load(req);
    if (!order) return res.status(404).send(reviewPage({ store, invalid: true }));
    const orderId = String(order.order_id || order._id);
    if (req.method === "POST") {
      await ensureReviewIndexes(db);
      const result = await saveReviews(db, { order, items, body: req.body || {}, now: now(), moderation: store.club?.reviewModeration || "auto" });
      log.log(`[MESSAGING] ${store.dbName}: reviews saved ${JSON.stringify(result)}`);
      return res.set("Cache-Control", "no-store").send(reviewPage({ store, thanks: result }));
    }
    const existing = await db.collection(REVIEWS).find({ order_id: orderId }, { projection: { product_id: 1, rating: 1, text: 1, author: 1 } }).toArray();
    res.set("Cache-Control", "no-store").send(reviewPage({ store, items, firstName: order.customer?.first_name || "",
      existing: new Map(existing.map((r) => [r.product_id, r])) }));
  };
  const guard = (fn) => (req, res) => fn(req, res).catch((e) => { log.error(`[MESSAGING] reviews: ${e.message}`); res.status(500).end(); });
  app.get("/m/r/:store/:token", guard(reviewForm));
  app.post("/m/r/:store/:token", formParser, guard(reviewForm));

  // Read by the store's own site script from the browser: any origin, short cache.
  const publicJson = (res, body) => res.set({ "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" }).json(body);
  app.get("/m/reviews/:store/p/:id", guard(async (req, res) => {
    const store = known(req.params.store);
    if (!store || !/^[\w-]{1,40}$/.test(req.params.id)) return res.status(404).end();
    publicJson(res, await productReviews(await getDb(store.dbName), req.params.id));
  }));
  app.get("/m/reviews/:store/summary", guard(async (req, res) => {
    const store = known(req.params.store);
    if (!store) return res.status(404).end();
    const ids = String(req.query.ids || "").split(",").map((s) => s.trim()).filter((s) => /^[\w-]{1,40}$/.test(s));
    publicJson(res, { ratings: ids.length ? await ratingSummary(await getDb(store.dbName), ids) : {} });
  }));

  const admin = (fn) => guard(async (req, res) => {
    const token = env.SEMANTIX_ADMIN_TOKEN, store = known(req.params.store);
    if (!token || !safeEqual(req.get?.("X-Semantix-Admin"), token) || !store) return res.status(404).end();
    res.set("Cache-Control", "no-store");
    await fn({ req, res, store, db: await getDb(store.dbName) });
  });
  app.get("/m/admin/:store/reviews", admin(async ({ req, res, db }) => {
    const status = ["pending", "published", "hidden"].includes(req.query.status) ? req.query.status : "pending";
    const reviews = (await db.collection(REVIEWS).find({ status }, { projection: { email: 0 } }).sort({ created_at: -1 }).limit(200).toArray())
      .map(({ email, ...review }) => review);
    res.json({ status, reviews });
  }));
  app.post("/m/admin/:store/reviews/:id", admin(async ({ req, res, db, store }) => {
    const status = req.body?.status;
    if (!HEX.test(req.params.id) || !["published", "hidden"].includes(status)) return res.status(400).json({ error: "status must be published or hidden" });
    const r = await db.collection(REVIEWS).updateOne({ _id: new ObjectId(req.params.id) }, { $set: { status, moderated_at: now() } });
    if (!r.matchedCount) return res.status(404).json({ error: "no such review" });
    log.log(`[MESSAGING] ${store.dbName}: review ${req.params.id} → ${status}`);
    res.json({ ok: true, status });
  }));
}

