// Browsing profiles: one document per visitor (session_id) in the store's `visitor_profiles`, built from one small
// beacon per page view that the storefront plugin sends when the page is left. Nothing is kept per event: counters
// are added in place, and only the last pages, clicks and visits are kept as short lists. A busy visitor's profile
// stays a few KB.
//
// Beacon (POST /profile/beacon, text/plain JSON so navigator.sendBeacon needs no preflight):
// { key, session_id, pv, first, page: {type, path, title, product?, category?, query?}, ms, scroll,
//   clicks: [{k, t?, id?}], visit?: {id, ref, src, campaign, landing, device} }
// A page sends again when the tab comes back and is left once more: `first` is true only on its first beacon, later
// ones add time to the same trail entry (matched by pv).

export const PROFILE_COLLECTION = 'visitor_profiles';
const TRAIL = 40, CLICKS = 40, VISITS = 20;
const MAX_MS = 30 * 60 * 1000;
export const PAGE_TYPES = new Set(['home', 'product', 'category', 'search', 'cart', 'checkout', 'thankyou', 'account', 'page', 'other']);
export const CLICK_KINDS = new Set(['product', 'add_to_cart', 'variation', 'gallery', 'info', 'nav', 'filter', 'sort', 'stock_check', 'contact', 'outbound', 'compare', 'wishlist', 'coupon']);

const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const id = (value) => { const s = String(value ?? '').trim(); return /^[A-Za-z0-9_-]{1,40}$/.test(s) ? s : ''; };
const num = (value, min, max) => { const n = Number(value); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null; };
// A Mongo field name from a category slug: no dots, no leading $.
const fieldKey = (value) => text(value, 60).replace(/[.$]/g, '_');

/** The beacon, checked and trimmed; null when it is not one. */
export function cleanBeacon(raw) {
  let body = raw;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return null; } }
  if (!body || typeof body !== 'object') return null;
  const session = text(body.session_id, 80);
  const pv = id(body.pv);
  if (!/^sess-[A-Za-z0-9-]{6,70}$/.test(session) || !pv) return null;
  const page = body.page || {};
  const type = PAGE_TYPES.has(page.type) ? page.type : 'other';
  const product = page.product && id(page.product.id) ? {
    id: id(page.product.id), name: text(page.product.name, 120), price: num(page.product.price, 0, 1e6),
    sku: text(page.product.sku, 40), in_stock: typeof page.product.in_stock === 'boolean' ? page.product.in_stock : null,
  } : null;
  const categories = (Array.isArray(page.categories) ? page.categories : []).slice(0, 6)
    .map((c) => ({ slug: fieldKey(c?.slug), name: text(c?.name, 60) })).filter((c) => c.slug);
  const clicks = (Array.isArray(body.clicks) ? body.clicks : []).slice(0, 30)
    .filter((c) => CLICK_KINDS.has(c?.k)).map((c) => ({ k: c.k, ...(text(c.t, 60) ? { t: text(c.t, 60) } : {}), ...(id(c.id) ? { id: id(c.id) } : {}) }));
  const visit = body.visit && id(body.visit.id) ? {
    id: id(body.visit.id), ref: text(body.visit.ref, 80), src: text(body.visit.src, 60), campaign: text(body.visit.campaign, 80),
    landing: text(body.visit.landing, 160), device: ['mobile', 'tablet', 'desktop'].includes(body.visit.device) ? body.visit.device : '',
  } : null;
  return {
    session_id: session, pv, first: body.first === true, type,
    path: text(page.path, 160), title: text(page.title, 120), query: text(page.query, 100),
    product, categories, clicks, visit,
    ms: Math.round(num(body.ms, 0, MAX_MS) || 0), scroll: Math.round(num(body.scroll, 0, 100) || 0),
  };
}

/** The Mongo writes for one beacon: the main upsert, and for a repeat beacon the extra time on its trail entry. */
export function profileWrites(beacon, now = new Date()) {
  const b = beacon;
  const inc = { active_ms: b.ms };
  const set = { last_seen: now };
  const push = {};
  if (b.first) {
    inc.pages = 1;
    inc[`page_types.${b.type}`] = 1;
    push.trail = { $each: [{ pv: b.pv, at: now, t: b.type, p: b.path, n: b.product?.name || b.title || b.query, ...(b.product ? { id: b.product.id } : {}), ms: b.ms, s: b.scroll }], $slice: -TRAIL };
  }
  if (b.product) {
    const p = `products.${b.product.id}`;
    inc[`${p}.ms`] = b.ms;
    set[`${p}.last`] = now;
    if (b.product.name) set[`${p}.name`] = b.product.name;
    if (b.product.price != null) set[`${p}.price`] = b.product.price;
    if (b.first) {
      inc[`${p}.views`] = 1;
      if (b.product.price != null) { inc['price_viewed.sum'] = b.product.price; inc['price_viewed.n'] = 1; }
    }
  }
  for (const c of b.categories) {
    inc[`categories.${c.slug}.ms`] = b.ms;
    if (b.first) inc[`categories.${c.slug}.views`] = 1;
    if (c.name) set[`categories.${c.slug}.name`] = c.name;
  }
  for (const c of b.clicks) inc[`clicks.${c.k}`] = (inc[`clicks.${c.k}`] || 0) + 1;
  if (b.clicks.length) push.recent_clicks = { $each: b.clicks.map((c) => ({ ...c, at: now, p: b.path })), $slice: -CLICKS };
  if (b.visit && b.first) {
    inc.visits = 1;
    set.last_visit = b.visit.id;
    if (b.visit.device) set.device = b.visit.device;
    push.visits_log = { $each: [{ id: b.visit.id, at: now, ref: b.visit.ref, src: b.visit.src, campaign: b.visit.campaign, landing: b.visit.landing, device: b.visit.device }], $slice: -VISITS };
  }
  const update = { $inc: inc, $set: set, $setOnInsert: { session_id: b.session_id, first_seen: now } };
  if (b.product?.price != null && b.first) { update.$min = { 'price_viewed.min': b.product.price }; update.$max = { 'price_viewed.max': b.product.price }; }
  if (Object.keys(push).length) update.$push = push;
  const writes = [{ filter: { _id: b.session_id }, update, upsert: true }];
  if (!b.first && b.ms) writes.push({ filter: { _id: b.session_id }, update: { $inc: { 'trail.$[e].ms': b.ms }, $max: { 'trail.$[e].s': b.scroll } }, arrayFilters: [{ 'e.pv': b.pv }] });
  return writes;
}

/** Stores that keep profiles (env PROFILE_TRACKING_STORES, comma-separated dbNames; default garmin). */
export const profileStores = () => new Set(String(process.env.PROFILE_TRACKING_STORES ?? 'garmin').split(',').map((s) => s.trim()).filter(Boolean));

/** POST /profile/beacon. Write-only: the API key is public, so nothing is ever read back here. */
export function mountVisitorProfiles(app, { express, getStoreConfigByApiKey, getMongoClient }) {
  const indexed = new Set();
  app.post('/profile/beacon', express.text({ type: () => true, limit: '16kb' }), async (req, res) => {
    // A beacon's answer is never read; 204 always, so a bad request costs the page nothing.
    res.status(204).end();
    try {
      const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
      let key = '';
      try { key = JSON.parse(raw)?.key || ''; } catch { return; }
      const store = await getStoreConfigByApiKey(String(key));
      if (!store || !profileStores().has(store.dbName)) return;
      const beacon = cleanBeacon(raw);
      if (!beacon) return;
      const collection = (await getMongoClient()).db(store.dbName).collection(PROFILE_COLLECTION);
      if (!indexed.has(store.dbName)) {
        indexed.add(store.dbName);
        collection.createIndex({ last_seen: -1 }).catch(() => indexed.delete(store.dbName));
      }
      for (const w of profileWrites(beacon)) {
        await collection.updateOne(w.filter, w.update, { upsert: !!w.upsert, ...(w.arrayFilters ? { arrayFilters: w.arrayFilters } : {}) });
      }
    } catch (err) {
      console.warn('[PROFILE] beacon failed:', err.message);
    }
  });
}
