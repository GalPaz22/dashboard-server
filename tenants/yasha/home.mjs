// What the advisor's panel shows before a conversation, as on Garmin: questions worth asking, products and searches.
// The base is what the store's shoppers really did (paid orders and searches, never the cart events: crawlers fill
// those); this session's own pages, searches, cart and orders come first when there are any.
const DAY = 864e5, FRESH = 36e5;
const text = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const key = value => text(value).toLocaleLowerCase('he').replace(/["'׳״’”“]/g, '').replace(/יי/g, 'י').replace(/וו/g, 'ו');

// Rows that are sold but are not a product to recommend: shipping surcharges, custom work, gift cards, outlet copies.
const SERVICE = /משלוח|מותאמי?ם? אישית|מתקני עץ מותאמים|תשלום|הצעת מחיר|גיפט|מציאון|בדיקה|תוספת/;
export const sellable = p => Boolean(p) && p.hidden !== true && !SERVICE.test(p.name || '') && Number(p.price) > 0 && Boolean(p.url && (p.image || p.images?.[0]?.src))
  && !/out|onbackorder/i.test(String(p.stock_status || p.stockStatus || '')) && (!p.status || /^(publish|active)$/i.test(p.status));
const card = p => ({ product_id: String(p.id), name: text(p.name), price: p.price, regular_price: p.regular_price > p.price ? p.regular_price : null, image: p.image || p.images[0].src, url: p.url, in_stock: true });

/** "מגדל למידה מתקפל לילדים ופעוטות – דגם נורדי" → words that still read as its name on a small button. */
export function shortName(name, max = 30) {
  const head = text(name).split(/\s+[–—-]\s+|\s*[|(]/)[0].trim();
  if (head.length <= max) return head;
  return head.slice(0, max + 1).replace(/\s+\S*$/, '').replace(/\s+(של|עם|או|ו|את|על)$/, '');
}

/** Searches several different visitors made and that found products. Rare ones may hold something personal: left out. */
export function popularSearches(rows, { limit = 8, minVisitors = 5 } = {}) {
  const out = [];
  for (const row of rows) {
    const q = text(row.query);
    if (row.visitors < minVisitors || row.found < 3 || q.length < 3 || q.length > 24 || /[\d@]|https?:|www\./.test(q) || !/[֐-׿]/.test(q)) continue;
    const k = key(q);
    // "שוודי" says nothing beside "סולם שוודי"; "ספריה" and "ספרייה" are one search.
    if (out.some(o => { const have = key(o); return have === k || have.split(' ').includes(k) || k.split(' ').includes(have); })) continue;
    out.push(q);
    if (out.length >= limit) break;
  }
  return out;
}

const IDEAS = ['איזה מגדל למידה לבחור?', 'מתנה לגיל שנתיים', 'מיטה לחדר קטן', 'מתקן טיפוס לבית', 'שולחן וכיסאות לגיל 3'];
/** Questions about this shopper's own things first, two at most; the rest are the store's usual ones. */
export function ideasFor({ cart = [], viewed = [], bought = [], searched = [] } = {}, limit = 5) {
  const own = [];
  if (viewed.length > 1 && viewed[0].kind && viewed[0].kind === viewed[1].kind && shortName(viewed[0].name) !== shortName(viewed[1].name)) own.push(`מה ההבדל בין ${shortName(viewed[0].name, 24)} ל${shortName(viewed[1].name, 24)}?`);
  else if (viewed.length) own.push(`עזרה בהחלטה על ${shortName(viewed[0].name)}`);
  if (cart.length) own.push(`מה משתלב עם ${shortName(cart[0].name)}?`);
  else if (bought.length) own.push(`מה משתלב עם ${shortName(bought[0].name)}?`);
  if (own.length < 2 && searched.length) own.push(`עזרה בבחירת ${searched[0]}`);
  return [...new Set([...own.slice(0, 2), ...IDEAS])].slice(0, limit);
}

const kindOf = p => key(shortName(p.name)).split(' ').slice(0, 2).join(' ');
/** Best sellers; what this shopper looked at, and best sellers of the same categories, move to the front. */
export function shelfFor(top, { viewed = [], cart = [], bought = [] } = {}, limit = 10) {
  const own = new Set([...cart, ...bought].map(p => String(p.id)));
  const seen = viewed.filter(p => sellable(p) && !own.has(String(p.id))).slice(0, 3);
  // Categories nearly every product carries say nothing about taste.
  const spread = new Map(); for (const p of top) for (const c of p.categories || []) spread.set(c, (spread.get(c) || 0) + 1);
  const taste = new Set([...viewed, ...cart].flatMap(p => p.categories || []).filter(c => (spread.get(c) || 0) <= top.length * .4));
  const rest = top.filter(p => !own.has(String(p.id)) && !seen.some(s => String(s.id) === String(p.id)));
  const near = rest.filter(p => (p.categories || []).some(c => taste.has(c)));
  const list = [...seen, ...near.slice(0, limit - seen.length - 2 > 0 ? limit - seen.length - 2 : 0)];
  for (const p of rest) if (list.length < limit && !list.includes(p)) list.push(p);
  return { personal: seen.length + near.length > 0 && taste.size + seen.length > 0, items: list.slice(0, limit) };
}

const FIELDS = { projection: { id: 1, name: 1, price: 1, regular_price: 1, image: 1, images: { $slice: 1 }, url: 1, hidden: 1, status: 1, stock_status: 1, stockStatus: 1, categories: 1 } };
const byIds = async (db, products, ids) => {
  const list = [...new Set(ids.map(String))].filter(id => /^\d{1,12}$/.test(id));
  if (!list.length) return [];
  const rows = await db.collection(products).find({ id: { $in: list.flatMap(id => [id, Number(id)]) } }, FIELDS).toArray();
  return list.map(id => rows.find(p => String(p.id) === id)).filter(Boolean);
};

async function readPopular(db, products, now) {
  const [sold, asked] = await Promise.all([
    db.collection('checkout_events').aggregate([{ $match: { event_type: 'checkout_completed', created_at: { $gte: new Date(now - 45 * DAY) } } }, { $unwind: '$line_items' }, { $group: { _id: '$line_items.product_id', orders: { $addToSet: '$order_id' } } }, { $project: { n: { $size: '$orders' } } }, { $sort: { n: -1, _id: 1 } }, { $limit: 60 }]).toArray(),
    db.collection('queries').aggregate([{ $match: { timestamp: { $gte: new Date(now - 21 * DAY) } } }, { $group: { _id: '$query', sessions: { $addToSet: '$session_id' }, found: { $max: { $size: { $ifNull: ['$deliveredProducts', []] } } } } }, { $project: { found: 1, n: { $size: '$sessions' } } }, { $sort: { n: -1, _id: 1 } }, { $limit: 80 }]).toArray(),
  ]);
  const rows = (await byIds(db, products, sold.map(r => r._id))).filter(sellable), kinds = new Map();
  // Two of a kind are enough: the store sells its learning tower in a dozen models.
  const top = rows.filter(p => { const k = kindOf(p), n = kinds.get(k) || 0; kinds.set(k, n + 1); return n < 2; });
  return { top, searches: popularSearches(asked.map(r => ({ query: r._id, visitors: r.n, found: r.found }))) };
}
const cache = new Map();
/** One read an hour per process; while it is refreshed, or when it fails, the last one answers. */
export async function popular(db, { products = 'products', now = Date.now(), scope = 'yashas-wood' } = {}) {
  const had = cache.get(scope);
  if (had && now - had.at < FRESH) return had.value;
  if (!had?.running) {
    const running = readPopular(db, products, now).then(value => { cache.set(scope, { value, at: now }); return value; }, error => { if (had?.value) cache.set(scope, { value: had.value, at: now - FRESH + 6e4 }); else cache.delete(scope); throw error; });
    cache.set(scope, { value: had?.value, at: had?.at ?? 0, running });
    if (had?.value) { running.catch(() => {}); return had.value; }
    return running;
  }
  return had.value || had.running;
}

export async function yashaHome(db, session, page = {}, { products = 'products', now = Date.now() } = {}) {
  const ids = list => (Array.isArray(list) ? list : []).slice(0, 12).map(String);
  const known = /^vis-[\w-]{8,180}$/.test(String(session ?? ''));
  const safe = read => read.catch(error => { console.warn('[CONCIERGE] home:', error.message); return null; });
  const [base, profile, asked] = await Promise.all([
    popular(db, { products, now }),
    known ? safe(db.collection('visitor_profiles').findOne({ _id: session }, { projection: { products: 1 } })) : null,
    known ? safe(db.collection('queries').find({ session_id: session }, { projection: { query: 1, deliveredProducts: { $slice: 1 } } }).sort({ timestamp: -1 }).limit(12).toArray()) : null,
  ]);
  const seenIds = Object.entries(profile?.products || {}).sort((a, b) => new Date(b[1]?.last || 0) - new Date(a[1]?.last || 0)).slice(0, 6).map(([id]) => id);
  const [viewed, cart, bought] = await Promise.all([seenIds, ids(page?.cart), ids(page?.bought)].map(list => safe(byIds(db, products, list)).then(rows => (rows || []).filter(p => !SERVICE.test(p.name || '')).map(p => ({ ...p, kind: kindOf(p) })))));
  // Their own searches, as they typed them, when they found something and read as a search.
  const searched = []; for (const row of asked || []) { const q = text(row.query); if (row.deliveredProducts?.length && q.length > 2 && q.length <= 24 && !/[\d@]/.test(q) && !searched.some(s => key(s).startsWith(key(q)) || key(q).startsWith(key(s)))) searched.push(q); }
  const shelf = shelfFor(base.top, { viewed, cart, bought });
  const mine = searched.slice(0, 3);
  return {
    ideas: ideasFor({ cart, viewed: viewed.filter(sellable), bought, searched }),
    products: { personal: shelf.personal, items: shelf.items.map(card) },
    searches: { personal: mine.length > 0, items: [...mine, ...base.searches.filter(q => !mine.some(m => key(m) === key(q)))].slice(0, 8) },
  };
}
