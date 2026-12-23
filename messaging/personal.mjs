// A newsletter that is different for every customer: their name, an opening for where they stand with the store, and
// products chosen for them. Used by campaigns.mjs for campaigns that hold a personal field or block:
//   {first_name|fallback}, {bought_product|fallback}, {category|fallback}   in subject, preheader, heading, text
//   {type: "personal_text", default, variants: {cart, lapsed, returning, customer, lead}}
//   {type: "personal_products", title?, count}
// Sources (per store DB): crm_contacts (the imported customer: purchases, cart, viewed, favourite category),
// checkout_events (orders since the import), session_identities → visitor_profiles (products they looked at).
// Everything is read by e-mail; a contact we know nothing about gets the fallbacks and the store's best sellers.
import { normalizeEmail } from "./consent.mjs";

const DAY = 864e5;
export const PERSONAL = {
  cartDays: 30,        // an older cart is not mentioned
  viewedDays: 60,      // for products seen in our own browsing data (these have dates)
  lapsedDays: 365,
  popularDays: 90,
  sameKindPrice: 200,  // someone who bought a bed is not offered another bed; toys of one kind are fine
  maxCount: 8,
};
export const SEGMENTS = ["cart", "lapsed", "returning", "customer", "lead"];
const FIELD = /( ?)\{(first_name|bought_product|category)(?:\|([^{}]*))?\}/g;

/** Whether a campaign needs per-contact data. */
export function isPersonal(campaign) {
  if (campaign?.channel !== "email") return false;
  const texts = [campaign.subject, campaign.preheader, ...(campaign.blocks || []).filter((b) => b.type === "heading" || b.type === "text").map((b) => b.text)];
  return (campaign.blocks || []).some((b) => String(b.type).startsWith("personal_")) || texts.some((t) => String(t ?? "").search(FIELD) >= 0);
}

/** A first name that can open a letter, or null: what people type in a popup is often not a name. */
export function greetingName(value) {
  const name = String(value ?? "").replace(/\s+/g, " ").trim().split(" ")[0];
  return /^[\u05d0-\u05ea]{2,12}(?:['׳״"-][\u05d0-\u05ea]{1,8})?$/.test(name) || /^[A-Z][a-z]{1,11}$/.test(name) ? name : null;
}

/** Fills {field|fallback}. Without a value or fallback the field goes, with the space before it ("היי {first_name}," → "היי,"). */
export function fillFields(text, fields = {}) {
  return String(text ?? "").replace(FIELD, (_, space, key, fallback) => {
    const value = fields[key] || fallback?.trim();
    return value ? space + value : "";
  });
}

const list = (v) => (Array.isArray(v) ? v.map(String) : []);
const ms = (v) => { const t = v instanceof Date ? +v : Date.parse(v); return Number.isFinite(t) ? t : 0; };
const add = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
const encoded = (url) => { try { return new URL(url).href; } catch { return null; } };

/**
 * What the store sells and what is bought with what. Loaded once per campaign pass.
 * `rules` is the store profile's `personal`: {skipProducts: RegExp, skipCategories: RegExp, minPrice,
 * oneOf: [RegExp] (names of one kind of thing a home needs once, such as beds)}.
 */
export async function loadShop(db, { productsCollection = "products", rules = {}, now = new Date() } = {}) {
  const rows = await db.collection(productsCollection).find({},
    { projection: { ItemID: 1, id: 1, name: 1, price: 1, image: 1, url: 1, stockStatus: 1, hidden: 1, notInStore: 1, categories: 1 } }).toArray();
  const names = new Map(), products = new Map(), size = new Map();
  for (const r of rows) {
    const id = String(r.ItemID ?? r.id), categories = (Array.isArray(r.categories) ? r.categories : []).filter((c) => typeof c === "string" && !rules.skipCategories?.test(c));
    const name = String(r.name || "").trim();
    names.set(id, { name, categories, noun: rules.oneOf?.findIndex((re) => re.test(name)) >= 0 ? `group ${rules.oneOf.findIndex((re) => re.test(name))}` : name.split(/\s+/)[0] }); // hidden products too: they are in people's history
    for (const c of categories) add(size, c, 1);
    if (r.hidden === true || r.stockStatus === "outofstock" || r.notInStore === true || !r.url || !r.image || !(Number(r.price) >= (rules.minPrice ?? 1)) || rules.skipProducts?.test(r.name)) continue;
    products.set(id, { product_id: id, name: r.name, price: Number(r.price), image: encoded(r.image), url: encoded(r.url) });
  }
  // A product's kind: its narrowest category that still holds a few products.
  for (const p of names.values()) p.kind = p.categories.filter((c) => size.get(c) >= 3).sort((a, b) => size.get(a) - size.get(b))[0] || null;

  const together = new Map(), kinds = new Map();
  const pair = (map, a, b) => { if (!map.has(a)) map.set(a, new Map()); add(map.get(a), b, 1); };
  const baskets = await db.collection("crm_contacts").find({ "purchases.products.1": { $exists: true } }, { projection: { "purchases.products": 1 } }).toArray();
  const bought = new Map();
  for (const b of baskets) {
    const ids = [...new Set(list(b.purchases?.products))].filter((id) => names.has(id)).slice(0, 40);
    const own = [...new Set(ids.map((id) => names.get(id).kind).filter(Boolean))];
    for (const x of ids) { add(bought, x, 1); for (const y of ids) if (x !== y) pair(together, x, y); }
    for (const x of own) for (const y of own) if (x !== y) pair(kinds, x, y);
  }
  const popular = new Map();
  const orders = await db.collection("checkout_events").find({ event_type: "checkout_completed", created_at: { $gte: new Date(+now - PERSONAL.popularDays * DAY) } },
    { projection: { line_items: 1, products: 1 } }).toArray();
  for (const o of orders) for (const id of new Set((o.line_items || o.products || []).map((i) => String(i?.product_id ?? "")))) if (products.has(id)) add(popular, id, 1);
  const best = [...popular].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return { products, names, together, kinds, bought, popular, best, rules, now };
}

/** What we know about these contacts: contact id → {segment, first_name, bought, cart, viewed, category}. Reads by e-mail. */
export async function loadPeople(db, contacts, { now = new Date() } = {}) {
  const emails = [...new Set(contacts.map((c) => normalizeEmail(c.email)).filter(Boolean))];
  const people = new Map();
  if (!emails.length) return people;
  const t = +now;
  const crm = await db.collection("crm_contacts").find({ email: { $in: emails } },
    { projection: { email: 1, first_name: 1, purchases: 1, cart: 1, viewed_products: 1, favorite: 1 } }).toArray();
  const identities = await db.collection("session_identities").find({ email: { $in: emails } }, { projection: { session_id: 1, email: 1, order_ids: 1 } }).toArray();
  const sessions = [...new Set(identities.map((i) => i.session_id))], orderIds = [...new Set(identities.flatMap((i) => list(i.order_ids)))];
  const [profiles, orders] = sessions.length ? await Promise.all([
    db.collection("visitor_profiles").find({ session_id: { $in: sessions } }, { projection: { session_id: 1, products: 1 } }).toArray(),
    db.collection("checkout_events").find({ event_type: "checkout_completed", $or: [{ session_id: { $in: sessions } }, { order_id: { $in: orderIds } }] },
      { projection: { session_id: 1, order_id: 1, line_items: 1, products: 1, created_at: 1 } }).toArray(),
  ]) : [[], []];
  const crmBy = new Map(crm.map((c) => [c.email, c]));
  const emailOfSession = new Map(identities.map((i) => [i.session_id, normalizeEmail(i.email)]));
  const emailOfOrder = new Map(identities.flatMap((i) => list(i.order_ids).map((o) => [o, normalizeEmail(i.email)])));
  const ordersBy = new Map(), viewedBy = new Map();
  for (const o of orders) {
    const email = emailOfOrder.get(String(o.order_id)) || emailOfSession.get(o.session_id);
    if (email) (ordersBy.get(email) || ordersBy.set(email, []).get(email)).push(o);
  }
  for (const p of profiles) {
    const email = emailOfSession.get(p.session_id);
    for (const [id, v] of Object.entries(p.products || {})) {
      const at = ms(v?.last);
      if (email && t - at <= PERSONAL.viewedDays * DAY) (viewedBy.get(email) || viewedBy.set(email, []).get(email)).push({ id, at });
    }
  }
  for (const contact of contacts) {
    const email = normalizeEmail(contact.email);
    const c = crmBy.get(email), own = ordersBy.get(email) || [];
    const crmLast = ms(c?.purchases?.last_at);
    const newer = own.filter((o) => ms(o.created_at) > crmLast + 10 * 60e3); // the import may already hold the rest
    const recent = own.sort((a, b) => ms(b.created_at) - ms(a.created_at)).flatMap((o) => (o.line_items || o.products || []).map((i) => String(i?.product_id ?? ""))).filter(Boolean);
    const bought = [...new Set([...recent, ...list(c?.purchases?.products).reverse()])];
    const last = Math.max(crmLast, ...own.map((o) => ms(o.created_at)));
    const cartFresh = c?.cart?.count && t - ms(c.cart.at) <= PERSONAL.cartDays * DAY && ms(c.cart.at) > last;
    const cart = cartFresh ? list(c.cart.products).filter((id) => !bought.includes(id)) : [];
    const purchases = (Number(c?.purchases?.total) || 0) + new Set(newer.map((o) => String(o.order_id))).size;
    people.set(String(contact._id), {
      first_name: greetingName(contact.first_name) || greetingName(c?.first_name),
      bought, cart, purchases, category: c?.favorite?.category || null,
      viewed: [...new Set([...(viewedBy.get(email) || []).sort((a, b) => b.at - a.at).map((v) => v.id), ...list(c?.viewed_products)])],
      segment: cart.length ? "cart" : !purchases ? "lead" : t - last > PERSONAL.lapsedDays * DAY ? "lapsed" : purchases > 1 ? "returning" : "customer",
    });
  }
  return people;
}

const REASON = { cart: "נשאר לך בעגלה", viewed: "הסתכלת על זה באתר", together: "הולך טוב עם מה שקנית", similar: "לקוחות שקנו כמוך בחרו גם בזה", category: "מתאים למה שאהבת", popular: "מהנמכרים אצלנו" };

/** Products for one person, best first, each with why: [{...item, reason}]. Never something they already bought. */
export function pickProducts(shop, person, count = 4, exclude = []) {
  const p = person || { bought: [], cart: [], viewed: [], category: null };
  const taken = new Set([...p.bought, ...exclude.map(String)]), out = [], perKind = new Map();
  // Someone who bought (or is getting) one big piece does not need a second of the same kind.
  const had = p.bought.map((id) => shop.names.get(id)).filter(Boolean);
  const hadCategories = new Set(had.flatMap((x) => x.categories)), hadNouns = new Set(had.map((x) => x.noun));
  const take = (id, why, { sameKind = false } = {}) => {
    const item = shop.products.get(id);
    if (out.length >= count || !item || taken.has(id)) return;
    const { kind, noun, categories } = shop.names.get(id);
    if (!sameKind && item.price >= PERSONAL.sameKindPrice && (hadNouns.has(noun) || categories.some((c) => hadCategories.has(c)))) return;
    if (why !== "cart" && kind && (perKind.get(kind) || 0) >= 2) return; // variety
    taken.add(id); add(perKind, kind, 1);
    out.push({ ...item, reason: REASON[why] });
  };
  for (const id of p.cart) take(id, "cart", { sameKind: true });
  const room = Math.max(1, Math.ceil((count - out.length) / 2));
  let seen = 0;
  for (const id of p.viewed) { if (seen >= room) break; const before = out.length; take(id, "viewed"); seen += out.length - before; }

  // Bought with what they bought, against how often each is bought at all (cosine), so best sellers do not win everywhere.
  const score = new Map();
  for (const b of p.bought) for (const [id, n] of shop.together.get(b) || []) if (n >= 2) add(score, id, n / Math.sqrt((shop.bought.get(b) || 1) * (shop.bought.get(id) || 1)));
  for (const [id] of [...score].sort((a, b) => b[1] - a[1])) take(id, "together");
  const kindScore = new Map();
  for (const b of new Set(p.bought.map((id) => shop.names.get(id)?.kind).filter(Boolean))) for (const [k, n] of shop.kinds.get(b) || []) add(kindScore, k, n);
  const topKinds = new Set([...kindScore].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k));
  for (const id of shop.best) if (topKinds.has(shop.names.get(id)?.kind)) take(id, "similar");
  if (p.category && !shop.rules.skipCategories?.test(p.category)) for (const id of shop.best) if (shop.names.get(id)?.categories.includes(p.category)) take(id, "category");
  for (const id of shop.best) take(id, "popular");
  return out;
}

/** The campaign as this person gets it: plain blocks and an item map, ready for campaignEmail. */
export function personalize(campaign, person, shop, products = new Map()) {
  const name = (id) => shop.names.get(id)?.name.split(/[|–]/)[0].trim();
  const fields = { first_name: person?.first_name, bought_product: person?.bought.map(name).find(Boolean),
    category: person?.category && !shop.rules.skipCategories?.test(person.category) ? person.category : null };
  const items = new Map(products);
  const used = (campaign.blocks || []).filter((b) => b.type === "products").flatMap((b) => b.ids);
  const blocks = (campaign.blocks || []).map((b) => {
    if (b.type === "heading" || b.type === "text") return { ...b, text: fillFields(b.text, fields) };
    if (b.type === "personal_text") return { type: "text", text: fillFields((person && b.variants?.[person.segment]) || b.default, fields) };
    if (b.type === "personal_products") {
      const picked = pickProducts(shop, person, b.count, used);
      for (const item of picked) { items.set(item.product_id, item); used.push(item.product_id); }
      return { type: "products", title: fillFields(b.title, fields), ids: picked.map((i) => i.product_id) };
    }
    return b;
  }).filter((b) => b.type !== "text" || b.text);
  return { campaign: { ...campaign, subject: fillFields(campaign.subject, fields), preheader: fillFields(campaign.preheader, fields), blocks }, products: items };
}
