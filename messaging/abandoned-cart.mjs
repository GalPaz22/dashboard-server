// Abandoned cart: a shopper reached the checkout, left details (or is known from an earlier order), and did not buy.
// Step 1 is an e-mail an hour after they stopped, step 2 an SMS the next day if they still have not bought.
//
// Sources (per store DB):
//   tracking_events  checkout_contact: who is at the checkout and their cart (the site script, while they type)
//   checkout_events  checkout_initiated: the cart of a session already known from session_identities
//                    checkout_completed: an order, by session or by the customer's e-mail / phone
// Consent: a store whose checkout asks for it (the Beautics plugin) sends marketing_consent {email, sms, text, at} on
// checkout_contact and on the order; syncCheckoutConsent turns those into marketing_contacts.
// Writes marketing_messages: one document per (flow, contact, cart, step). Its unique key is the claim that keeps
// the server's two instances from sending the same message twice.
import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { CONTACTS, findContact, mayMarket, normalizeEmail, normalizePhone, unsubscribeToken, upsertContact } from "./consent.mjs";
import { inSendWindow } from "./stores.mjs";
import { abandonedCartEmail, abandonedCartSms, trackedUrl } from "./templates.mjs";

export const MESSAGES = "marketing_messages";
export const FLOW = "abandoned_cart";
export const RULES = {
  steps: [
    // tooLateMs: past this a step is passed over (a reminder two days late reads as spam).
    { step: 1, channel: "email", afterMs: 60 * 60e3, tooLateMs: 24 * 60 * 60e3 },
    { step: 2, channel: "sms", afterMs: 22 * 60 * 60e3, tooLateMs: 48 * 60 * 60e3 },
  ],
  maxAgeMs: 72 * 60 * 60e3,   // a cart older than this gets nothing more
  capMs: 7 * 864e5,           // at most one abandoned cart per contact in this time
  maxItems: 6,
  maxAttempts: 3,
};

const time = (value) => {
  const t = value instanceof Date ? +value : Date.parse(value);
  return Number.isFinite(t) ? t : null;
};

const cartKey = (session, products) => crypto.createHash("sha1")
  .update(session + "|" + products.map((p) => `${p.product_id}x${p.quantity}`).sort().join(",")).digest("hex").slice(0, 16);

/** The newest cart per session since `from`, with who it belongs to when known. */
export async function readCarts(db, { from }) {
  const since = new Date(from).toISOString();
  const contacts = await db.collection("tracking_events").find(
    { event_type: "checkout_contact", timestamp: { $gte: since } },
    { projection: { session_id: 1, customer: 1, products: 1, cart_value: 1, timestamp: 1, marketing_consent: 1 } }).toArray();
  const initiated = await db.collection("checkout_events").find(
    { event_type: "checkout_initiated", timestamp: { $gte: since } },
    { projection: { session_id: 1, products: 1, cart_value: 1, timestamp: 1 } }).toArray();
  const bySession = new Map();
  for (const row of [...initiated, ...contacts].sort((a, b) => time(a.timestamp) - time(b.timestamp))) {
    if (!row.session_id) continue;
    const prev = bySession.get(row.session_id) || {};
    bySession.set(row.session_id, {
      session_id: row.session_id,
      at: time(row.timestamp),
      products: Array.isArray(row.products) && row.products.length ? row.products : prev.products || [],
      customer: row.customer || prev.customer || null,
      consent: checkoutConsent(row) || prev.consent || null,
    });
  }
  const unknown = [...bySession.values()].filter((c) => !c.customer).map((c) => c.session_id);
  if (unknown.length) {
    const ids = await db.collection("session_identities").find({ session_id: { $in: unknown } },
      { projection: { session_id: 1, email: 1, phone: 1, first_name: 1 } }).toArray();
    for (const id of ids) bySession.get(id.session_id).customer = { email: id.email, phone: id.phone, first_name: id.first_name };
  }
  return [...bySession.values()];
}

/** {email, sms, text, at} when the shopper ticked a marketing checkbox at the checkout, else null. */
export function checkoutConsent(row) {
  const c = row?.marketing_consent;
  if (!c || typeof c !== "object" || !(c.email === true || c.sms === true)) return null;
  return { email: c.email === true, sms: c.sms === true, text: String(c.text ?? "").slice(0, 500) || null, at: c.at || row.timestamp };
}

/**
 * Checkout consent → marketing_contacts, for events since `from`: the checkbox ticked while typing (checkout_contact)
 * or on the order. A revoke (unsubscribe link, import) stays: upsertContact never overrides it without resubscribe.
 */
export async function syncCheckoutConsent(db, { from, now = new Date() } = {}) {
  const since = new Date(from).toISOString();
  const filter = { timestamp: { $gte: since }, "marketing_consent": { $exists: true } };
  const projection = { session_id: 1, customer: 1, timestamp: 1, marketing_consent: 1, order_id: 1, event_type: 1 };
  const rows = [
    ...await db.collection("tracking_events").find({ ...filter, event_type: "checkout_contact" }, { projection }).toArray(),
    ...await db.collection("checkout_events").find({ ...filter, event_type: "checkout_completed" }, { projection }).toArray(),
  ];
  let recorded = 0;
  for (const row of rows) {
    const consent = checkoutConsent(row);
    if (!consent || !row.customer) continue;
    const contact = await upsertContact(db, { ...row.customer, consented_at: consent.at },
      { consent: { email: consent.email, sms: consent.sms }, source: "checkout", now,
        evidence: { event: row.event_type, session_id: row.session_id || null, order_id: row.order_id || null, text: consent.text } });
    if (contact) recorded++;
  }
  return { events: rows.length, recorded };
}

/** Who bought since `from`: by session, e-mail and phone (orders carry the customer the site script saw). */
export async function readOrders(db, { from }) {
  const orders = await db.collection("checkout_events").find(
    { event_type: "checkout_completed", timestamp: { $gte: new Date(from).toISOString() } },
    { projection: { session_id: 1, customer: 1, timestamp: 1 } }).toArray();
  const sessions = new Map(), emails = new Map(), phones = new Map();
  const later = (map, key, at) => key && map.set(key, Math.max(map.get(key) ?? 0, at));
  const sessionIds = [...new Set(orders.map((o) => o.session_id).filter(Boolean))];
  const identities = new Map((await db.collection("session_identities").find({ session_id: { $in: sessionIds } },
    { projection: { session_id: 1, email: 1, phone: 1 } }).toArray()).map((i) => [i.session_id, i]));
  for (const order of orders) {
    const at = time(order.timestamp);
    if (at === null) continue;
    const who = order.customer || identities.get(order.session_id) || {};
    later(sessions, order.session_id, at);
    later(emails, normalizeEmail(who.email), at);
    later(phones, normalizePhone(who.phone), at);
  }
  return { boughtAfter(cart, contact) {
    const after = (map, key) => key && (map.get(key) ?? 0) >= cart.at;
    return after(sessions, cart.session_id)
      || after(emails, normalizeEmail(cart.customer?.email)) || after(phones, normalizePhone(cart.customer?.phone))
      || after(emails, contact?.email) || after(phones, contact?.phone);
  } };
}

/** The cart as it can be bought now: current price, in stock, shown. Sold-out lines are left out. */
export async function currentItems(db, products, { productsCollection = "products", maxItems = RULES.maxItems } = {}) {
  const ids = [...new Set(products.map((p) => String(p.product_id)))];
  const rows = await db.collection(productsCollection).find(
    { $or: [{ ItemID: { $in: ids.map(Number).filter(Number.isFinite) } }, { id: { $in: [...ids, ...ids.map(Number)] } }] },
    { projection: { ItemID: 1, id: 1, name: 1, price: 1, image: 1, url: 1, stockStatus: 1, hidden: 1, notInStore: 1 } }).toArray();
  const byId = new Map(rows.map((r) => [String(r.ItemID ?? r.id), r]));
  return products.map((line) => {
    const row = byId.get(String(line.product_id));
    if (!row || row.hidden === true || row.notInStore === true || row.stockStatus === "outofstock" || !row.url) return null;
    return { product_id: String(line.product_id), cart_id: line.cart_id ? String(line.cart_id) : null, name: row.name || line.product_name, price: Number(row.price ?? line.price) || 0,
      quantity: Math.max(1, Math.min(48, Number(line.quantity) || 1)), image: row.image || null, url: row.url };
  }).filter(Boolean).slice(0, maxItems);
}

/** Link that refills the cart on the site and opens the checkout (handled by the site script), with tracking. */
export const cartLink = (base, store, messageId) => `${base}/m/c/${store}/${messageId}`;
export const unsubscribeLink = (base, store, token) => `${base}/m/u/${store}/${token}`;

/**
 * One pass for one store. With live false nothing is sent or written: the summary says what would have gone out.
 * senders: {email, sms} from providers.mjs.
 */
export async function runAbandonedCart(db, { store, senders, secret, baseUrl, live = false, now = new Date(),
  productsCollection = "products", rules = RULES, log = null, assumeConsent = false } = {}) {
  // assumeConsent: dry runs only, to size the flow before any consent list is imported.
  if (assumeConsent && live) throw new Error("assumeConsent is for dry runs");
  // A store without an SMS sender name gets the e-mail step only.
  if (!store.smsSource) rules = { ...rules, steps: rules.steps.filter((s) => s.channel !== "sms") };
  const nowMs = +now;
  const from = nowMs - rules.maxAgeMs - rules.capMs;
  const carts = (await readCarts(db, { from: nowMs - rules.maxAgeMs }))
    .filter((c) => c.products.length && nowMs - c.at >= rules.steps[0].afterMs);
  const orders = await readOrders(db, { from: nowMs - rules.maxAgeMs });
  const messages = db.collection(MESSAGES);
  const recent = await messages.find({ flow: FLOW, created_at: { $gte: new Date(from) } },
    { projection: { contact_id: 1, cart_key: 1, step: 1, status: 1, created_at: 1, permanent: 1 } }).toArray();
  const summary = { live, carts: carts.length, bought: 0, noContact: 0, noConsent: { email: 0, sms: 0 }, capped: 0,
    soldOut: 0, notDue: 0, quiet: 0, sent: { email: 0, sms: 0 }, failed: 0, wouldSend: [] };

  if (live) {
    await ensureMessageIndexes(db);
    summary.consent = await syncCheckoutConsent(db, { from: nowMs - rules.maxAgeMs, now });
  }
  const touched = new Map(); // contact → cart messaged in this run
  for (const cart of carts) {
    const details = cart.customer || {};
    let found = await findContact(db, details);
    // Dry run: the consent ticked at this checkout counts as recorded (live, syncCheckoutConsent has written it).
    if (!live && cart.consent && (normalizeEmail(details.email) || normalizePhone(details.phone))) {
      const base = found || { _id: `checkout:${normalizeEmail(details.email) || normalizePhone(details.phone)}`,
        email: normalizeEmail(details.email), phone: normalizePhone(details.phone), first_name: details.first_name, consent: {}, suppressed: {} };
      const consent = { ...base.consent };
      for (const ch of ["email", "sms"]) if (cart.consent[ch] && consent[ch]?.status !== "revoked") consent[ch] = { status: "granted", source: "checkout" };
      found = { ...base, consent };
    }
    const contact = found || (assumeConsent && (normalizeEmail(details.email) || normalizePhone(details.phone)) ? {
      _id: `assumed:${normalizeEmail(details.email) || normalizePhone(details.phone)}`, email: normalizeEmail(details.email), phone: normalizePhone(details.phone),
      first_name: details.first_name, consent: { email: { status: "granted" }, sms: { status: "granted" } } } : null);
    if (orders.boughtAfter(cart, contact)) { summary.bought++; continue; }
    if (!contact) { summary.noContact++; continue; }
    const key = cartKey(cart.session_id, cart.products);
    const mine = recent.filter((m) => String(m.contact_id) === String(contact._id));
    // Another cart already got a message this week (or this run): this one gets none.
    if (touched.get(String(contact._id)) && touched.get(String(contact._id)) !== key
      || mine.some((m) => m.cart_key !== key && m.status === "sent" && nowMs - +m.created_at < rules.capMs)) { summary.capped++; continue; }
    const ours = mine.filter((m) => m.cart_key === key);
    const done = new Set(rules.steps.map((s) => s.step).filter((n) => {
      const rows = ours.filter((m) => m.step === n);
      return rows.some((m) => ["sent", "sending", "skipped"].includes(m.status) || (m.status === "failed" && m.permanent))
        || rows.filter((m) => m.status === "failed").length >= rules.maxAttempts;
    }));
    const step = rules.steps.find((s) => !done.has(s.step));
    if (!step) continue;
    if (nowMs - cart.at < step.afterMs) { summary.notDue++; continue; }
    if (step.tooLateMs && nowMs - cart.at > step.tooLateMs) {
      summary.tooLate = (summary.tooLate || 0) + 1;
      if (live) await claim(messages, { contact, key, step, cart, status: "skipped", reason: "too late", now });
      continue;
    }
    if (!mayMarket(contact, step.channel)) {
      summary.noConsent[step.channel]++;
      // No consent on this channel: the step is passed over so the next one can come.
      if (live) await claim(messages, { contact, key, step, cart, status: "skipped", reason: "no consent", now });
      continue;
    }
    if (!inSendWindow(store, step.channel, now)) { summary.quiet++; continue; }
    const items = await currentItems(db, cart.products, { productsCollection, maxItems: rules.maxItems });
    if (!items.length) { summary.soldOut++; if (live) await claim(messages, { contact, key, step, cart, status: "skipped", reason: "sold out", now }); continue; }

    const messageId = new ObjectId();
    const unsubscribeUrl = unsubscribeLink(baseUrl, store.dbName, unsubscribeToken(secret, contact._id, step.channel));
    const link = cartLink(baseUrl, store.dbName, messageId.toHexString());
    const input = { store, firstName: contact.first_name || details.first_name || null, items, cartUrl: link, unsubscribeUrl,
      track: (url) => trackedUrl(url, { channel: step.channel, flow: FLOW, messageId: messageId.toHexString() }) };
    const content = step.channel === "email" ? abandonedCartEmail(input) : { text: abandonedCartSms(input) };

    if (!live) {
      touched.set(String(contact._id), key);
      summary.wouldSend.push({ step: step.step, channel: step.channel, items: items.length,
        value: Math.round(items.reduce((s, i) => s + i.price * i.quantity, 0)), minutesSinceCart: Math.round((nowMs - cart.at) / 60e3) });
      continue;
    }
    const claimed = await claim(messages, { _id: messageId, contact, key, step, cart, items, status: "sending", now });
    if (!claimed) continue;
    touched.set(String(contact._id), key);
    const result = step.channel === "email"
      ? await senders.email({ to: contact.email, subject: content.subject, html: content.html, text: content.text, unsubscribeUrl,
        tags: { flow: FLOW, store: store.dbName } })
      : await senders.sms({ to: contact.phone, text: content.text, source: store.smsSource, campaign: `${store.dbName} ${FLOW}`, ref: messageId.toHexString() });
    if (result.ok) {
      summary.sent[step.channel]++;
      await messages.updateOne({ _id: messageId }, { $set: { status: "sent", sent_at: now, provider_id: result.id, dry: !!result.dry } });
    } else {
      summary.failed++;
      log?.error(`[MESSAGING] ${store.dbName} ${FLOW} step ${step.step} ${step.channel}: ${result.error}`);
      await messages.updateOne({ _id: messageId }, { $set: { status: "failed", error: result.error, permanent: !!result.permanent }, $inc: { attempts: 1 } });
      // A failure that may pass is retried next run under a fresh claim (the unique key is per attempt).
    }
  }
  if (!live) summary.wouldSendCount = summary.wouldSend.length;
  return summary;
}

async function claim(messages, { _id = new ObjectId(), contact, key, step, cart, items = null, status, reason = null, now }) {
  const attempt = await messages.countDocuments({ flow: FLOW, contact_id: contact._id, cart_key: key, step: step.step, status: "failed" });
  try {
    await messages.insertOne({
      _id, flow: FLOW, step: step.step, channel: step.channel, contact_id: contact._id, session_id: cart.session_id,
      cart_key: key, cart_at: new Date(cart.at), items, status, reason, attempts: 0, created_at: now,
      claim_key: `${FLOW}:${contact._id}:${key}:${step.step}:${attempt}`,
    });
    return true;
  } catch (error) {
    if (error.code === 11000) return false; // the other instance has it
    throw error;
  }
}

const indexed = new Set();
export async function ensureMessageIndexes(db) {
  if (indexed.has(db.databaseName)) return;
  await db.collection(MESSAGES).createIndex({ claim_key: 1 }, { unique: true });
  await db.collection(MESSAGES).createIndex({ flow: 1, created_at: -1 });
  await db.collection(MESSAGES).createIndex({ contact_id: 1, created_at: -1 });
  indexed.add(db.databaseName);
}

/** Orders that followed a sent message within `windowMs`: by session or by the contact's e-mail / phone. */
export async function recoveredOrders(db, { from, windowMs = 7 * 864e5 } = {}) {
  const sent = await db.collection(MESSAGES).find({ flow: FLOW, status: "sent", dry: { $ne: true }, sent_at: { $gte: new Date(from) } }).toArray();
  if (!sent.length) return { sent: 0, carts: 0, recovered: 0, revenue: 0 };
  const contacts = new Map((await db.collection(CONTACTS).find({ _id: { $in: [...new Set(sent.map((m) => m.contact_id))] } },
    { projection: { email: 1, phone: 1 } }).toArray()).map((c) => [String(c._id), c]));
  const orders = await db.collection("checkout_events").find({ event_type: "checkout_completed", timestamp: { $gte: new Date(from).toISOString() } },
    { projection: { session_id: 1, customer: 1, total: 1, total_price: 1, timestamp: 1, order_id: 1 } }).toArray();
  const counted = new Set();
  let revenue = 0;
  const carts = new Set();
  for (const m of sent) {
    const c = contacts.get(String(m.contact_id)) || {};
    const order = orders.find((o) => {
      const at = time(o.timestamp);
      return at >= +m.sent_at && at - +m.sent_at <= windowMs && (o.session_id === m.session_id
        || (c.email && normalizeEmail(o.customer?.email) === c.email) || (c.phone && normalizePhone(o.customer?.phone) === c.phone));
    });
    if (!order || counted.has(String(order._id))) continue;
    counted.add(String(order._id));
    carts.add(m.cart_key);
    revenue += Number(order.total ?? order.total_price) || 0;
  }
  return { sent: sent.length, carts: new Set(sent.map((m) => m.cart_key)).size, recovered: carts.size, revenue: Math.round(revenue) };
}
