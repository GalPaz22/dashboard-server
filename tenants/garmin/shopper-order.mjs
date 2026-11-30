// Order of a Garmin result list before it is paged (30.11.2026 review of 30 days of searches):
// - 25% of first results were sold out, often while another colour or size of the same model was in stock
//   (Forerunner 970 Amp Yellow, Instinct 3 Solar 45mm, fēnix 8 Pro 51mm). A sold-out product now goes right after the
//   last in-stock product of the same model and kind; a model with nothing in stock keeps its place.
// - Sale first (19.11) now lifts only sale products that can be bought: sold-out sale watches led "swim" and "970".
// - Broad watch searches ("שעון ספורט", 24% of all searches) listed tactix 8 and fēnix 7 first; they now open with one
//   in-stock watch per best-selling model, then the rest in the engine's order.
import { modelKey } from './specs.mjs';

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
const BROAD = /^(שעון|שעונים|שעוני|שעון ספורט|שעוני ספורט|שעונים ספורט|שעון ספורט חכם|שעון חכם|שעונים חכמים|שעוני ספורט חכמים|watch|watches|smartwatch|sport watch|smart watch)$/;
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

export function orderForShoppers(matches, { query, isOnSale }) {
  let list = buyableSaleFirst(matches, isOnSale);
  if (isBroadWatchQuery(query)) list = bestSellersFirst(list);
  return soldOutAfterSiblings(list);
}
