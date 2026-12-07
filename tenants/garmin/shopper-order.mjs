// Order of a Garmin result list before it is paged (30.11.2026 review of 30 days of searches):
// - 25% of first results were sold out, often while another colour or size of the same model was in stock
//   (Forerunner 970 Amp Yellow, Instinct 3 Solar 45mm, fēnix 8 Pro 51mm). A sold-out product now goes right after the
//   last in-stock product of the same model and kind; a model with nothing in stock keeps its place.
// - Sale first (19.11) now lifts only sale products that can be bought: sold-out sale watches led "swim" and "970".
// - Broad watch searches ("שעון ספורט", 24% of all searches) listed tactix 8 and fēnix 7 first; they now open with one
//   in-stock watch per best-selling model, then the rest in the engine's order.
import { modelKey } from './specs.mjs';
import { queryWords, titleWords, seriesOf } from './query-words.mjs';

export const inStock = (p) => p?.stockStatus === 'instock';
const title = (p) => String(p?.title || p?.name || '');
const kindOf = (p) => {
  const t = title(p);
  if (/neurobrave|תוכנית טיפולים|חבילה טיפולית/i.test(t)) return 'bundle';
  // "…with Black Band" is a watch; "QuickFit 22 Watch Bands", "Lily Bands (14 mm)" and "רצועה …" are bands.
  if (/^(רצועה|רצועת|צמיד|מגן|מטען|כבל|מתקן|תושבת|quickfit|ultrafit)|bands?\s*\(|straps?\s*\(|watch bands|charg|cable|mount/i.test(t)) return 'accessory';
  return 'device';
};
const groupOf = (p) => { const m = modelKey(title(p)); return m ? `${kindOf(p)}:${m}` : null; };

export function soldOutAfterSiblings(matches) {
  const lastInStock = new Map();
  matches.forEach((p, i) => { const g = groupOf(p); if (g && inStock(p)) lastInStock.set(g, i); });
  if (!lastInStock.size) return matches;
  const after = new Map(), moved = new Set();
  matches.forEach((p, i) => {
    const g = groupOf(p), last = g && !inStock(p) ? lastInStock.get(g) : undefined;
    if (last !== undefined && last > i) { (after.get(last) || after.set(last, []).get(last)).push(p); moved.add(i); }
  });
  if (!moved.size) return matches;
  const result = [];
  matches.forEach((p, i) => { if (!moved.has(i)) result.push(p); if (after.has(i)) result.push(...after.get(i)); });
  return result;
}

export function buyableSaleFirst(matches, isOnSale) {
  const sale = [], rest = [];
  for (const p of matches) (isOnSale(p) && inStock(p) ? sale : rest).push(p);
  return sale.length && rest.length ? [...sale, ...rest] : matches;
}

// Best-selling watch models by orders, 31.10–30.11.2026 (NeuroBrave plans left out), most sold first.
export const BEST_SELLERS = ['instinct 3 tactical', 'vivoactive 5', 'forerunner 165 music', 'forerunner 265', 'forerunner 965',
  'vivoactive 6', 'forerunner 265s', 'venu 3s', 'forerunner 970', 'lily 2 active', 'forerunner70', 'forerunner 70',
  'forerunner 165', 'venu 3', 'venu 4', 'forerunner 570', 'instinct 3', 'fenix 8'];
// The brand alone ("גרמין") is a broad watch search too: it opened with sale straps and scales (01.12).
const BROAD = /^(שעון|שעונים|שעוני|שעון ספורט|שעוני ספורט|שעונים ספורט|שעון ספורט חכם|שעון חכם|שעונים חכמים|שעוני ספורט חכמים|watch|watches|smartwatch|sport watch|smart watch|garmin|גרמין|גארמין|גרמן|garmin watch|שעון גרמין|שעוני גרמין|garmin watches)$/;
export const isBroadWatchQuery = (query) => BROAD.test(String(query || '').trim().toLowerCase().replace(/\s+/g, ' '));
const rankOf = (p) => {
  if (kindOf(p) !== 'device') return -1;
  const m = modelKey(title(p)) || '';
  // "instinct 3 tactical edition solar" is an Instinct 3 Tactical; the longest listed name that starts it wins.
  let best = -1, len = 0;
  BEST_SELLERS.forEach((name, i) => { if ((m === name || m.startsWith(name + ' ')) && name.length > len) { best = i; len = name.length; } });
  return best;
};

// One in-stock product of each best-selling model, from the whole catalog.
export function bestSellerPicks(products) {
  const picked = new Map();
  for (const p of products) { const r = rankOf(p); if (r >= 0 && inStock(p) && !picked.has(r)) picked.set(r, p); }
  return [...picked.keys()].sort((a, b) => a - b).map((r) => picked.get(r));
}

export function bestSellersFirst(matches) {
  const picked = new Map();
  for (const p of matches) {
    const r = rankOf(p);
    if (r >= 0 && inStock(p) && !picked.has(r)) picked.set(r, p);
  }
  if (!picked.size) return matches;
  const lead = [...picked.keys()].sort((a, b) => a - b).map((r) => picked.get(r)), led = new Set(lead);
  return [...lead, ...matches.filter((p) => !led.has(p))];
}

// 01.12.2026, 600 most-searched queries: the merchant boost (278 products, applied before this step) put fēnix 8 Pro first
// for "edge", "inreach" and "decent" and Forerunner 265 first for "garmin" and "gps"; sale-first put bands above the
// watch they fit ("epix", "venu 4s"). Results are now ordered by what their title answers first:
//   1. the series the shopper named (Edge for "edge", inReach for "inreach");
//   2. more of the shopper's words in the title ("fēnix 9 Pro 47mm" before "fēnix 8 Pro 47mm" for "fenix 9 pro 47");
//   3. the product before its bands, chargers and covers, unless the search asks for one of those;
//   4. a buyable sale product before the rest.
// Inside each level the order that arrived (merchant boost, pins, engine) is kept.
const ACCESSORY_ASK = /(^| )ו?(רצועה|רצועות|רצועת|רצוע|חגורה|חגורת|strap|straps|band|bands|quickfit|ultrafit|מטען|מטענים|charger|כבל|כבלים|cable|מגן|מגני|cover|case|כיסוי|מתקן|תושבת|mount|ערכה|bundle|באנדל)( |$)/;
// A heart-rate strap is a product in its own right, not an accessory of a watch.
const HEART_STRAP = /^\s*(רצועת דופק|hrm)/i;
const COUNTLESS = /^(שעון|שעונים|שעוני|לשעון|watch|watches|smart|smartwatch|sport|ספורט|חכם|חכמים|garmin|גרמין|גארמין|של|עם|ל|for|the|and|mm|ממ|מ)$/;
const covers = (word, words) => words.some((t) => t === word || (t.length > 3 && /^[לבהו]/.test(t) && t.slice(1) === word)
  // "fenix 7" includes the 7X, "47" the 47mm; "17" is not "170".
  || (/^\d+$/.test(word) && t.startsWith(word) && /^[a-z]+$/.test(t.slice(word.length))));
export function byRelevance(matches, { query, isOnSale = () => false } = {}) {
  const words = queryWords(query || '').filter((w) => !COUNTLESS.test(w)), series = words.filter(seriesOf);
  const asksAccessory = ACCESSORY_ASK.test(String(query || '').toLowerCase());
  const keyed = matches.map((p, index) => {
    const t = titleWords(title(p));
    return { p, index, key: [series.length && !series.some((s) => t.includes(s)) ? 1 : 0, -words.filter((w) => covers(w, t)).length,
      !asksAccessory && kindOf(p) !== 'device' && !HEART_STRAP.test(title(p)) ? 1 : 0, isOnSale(p) && inStock(p) ? 0 : 1] };
  });
  keyed.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2] || a.key[3] - b.key[3] || a.index - b.index);
  return keyed.map((x) => x.p);
}

// 07.12.2026: "נשים" (202 searches in 60 days), "שעון לנשים", "שעון חכם לנשים", "women watch"… opened with Forerunner 265
// (its description mentions women) or vívoactive; the store wants its women's watch, the Lily 2 Active, first.
// Only searches made of a women's word and watch words: "שעון ריצה לנשים" or "רצועת דופק לנשים" keep their own order.
const WOMEN_WORD = /^(נשים|לנשים|הנשים|נשי|נשית|נשיים|אישה|לאישה|אשה|לאשה|women|womens|woman|lady|ladies|female)$/;
const WATCH_WORD = /^(שעון|שעונים|שעוני|לשעון|חכם|חכמים|ספורט|גרמין|גארמין|garmin|watch|watches|smart|smartwatch|sport|של|ל|for|עדין|ועדין|אלגנטי|אלגנט|מתאים|ומתאים|יפה|יפים)$/;
export function isWomenWatchQuery(query) {
  const words = String(query || '').trim().toLowerCase().replace(/['".,!?]/g, ' ').replace(/(^| )ו(?=נשי)/g, '$1').split(/\s+/).filter(Boolean);
  return words.some((w) => WOMEN_WORD.test(w)) && words.every((w) => WOMEN_WORD.test(w) || WATCH_WORD.test(w));
}
export const isLilyWatch = (p) => /^lily.{0,4}2 active/i.test(title(p).trim());
export function lilyFirst(matches) {
  const lily = matches.filter(isLilyWatch);
  if (!lily.length) return matches;
  return [...lily.filter(inStock), ...lily.filter((p) => !inStock(p)), ...matches.filter((p) => !isLilyWatch(p))];
}

// A band, charger or cover goes after the products unless the search asks for one (autocomplete keeps title matches first).
export const accessoryLast = (p, query) => (!ACCESSORY_ASK.test(String(query || '').toLowerCase()) && kindOf(p) !== 'device' && !HEART_STRAP.test(title(p)) ? 1 : 0);

export function orderForShoppers(matches, { query, isOnSale }) {
  let list = byRelevance(matches, { query, isOnSale });
  if (isBroadWatchQuery(query)) list = bestSellersFirst(list);
  list = soldOutAfterSiblings(list);
  return isWomenWatchQuery(query) ? lilyFirst(list) : list;
}

// Typing suggestions show 8 rows: six colours of one Forerunner 265 hid every other model ("265", "forerunner", "fenix").
// At most `per` rows of one model (and kind) come first; the other colours follow the last product of their kind, so
// more watches still come before bands and chargers.
export function fewPerModel(matches, per = 2) {
  const count = new Map(), out = [], later = [];
  for (const p of matches) {
    const g = groupOf(p);
    if (!g) { out.push(p); continue; }
    const n = count.get(g) || 0;
    count.set(g, n + 1);
    (n < per ? out : later).push(p);
  }
  for (const p of later) {
    let at = -1;
    out.forEach((q, i) => { if (kindOf(q) === kindOf(p)) at = i; });
    out.splice(at < 0 ? out.length : at + 1, 0, p);
  }
  return out;
}
