// Order of a Shipi result list after the dashboard's merchandising (19.12.2026 review of 7 days of searches).
//
// - The merchant boost sorts the whole list: 2,913 products carry boost 1 and three carry boost 3, so a product that
//   shares one word with the search jumped over every product that matches all of it ("מטען נייד" opened with a 32"
//   touch screen, cables, a mouse and a doorbell; the power banks came after). Now results are grouped by how many of
//   the search words their title holds, and the boost (and pin) order is kept inside each group only.
//   When no title holds any search word (a spelling the engine corrected, a barcode, another script) the engine's
//   own order is kept.
// - Colour variants are separate products: "כיסוי" opened with five colours of one Miracase case, "חצובה" with three
//   MOFT colours. In the first page-worth of results, a second colour of the same product waits until every product
//   has shown once.

const PREFIX = /^[והבלכמש]/;
const DIGITS = /^\d+$/;
// Words that say nothing about which product is wanted.
const STOP = new Set(['של', 'עם', 'ל', 'את', 'על', 'או', 'גם', 'for', 'the', 'and', 'with', 'to', 'מקורי', 'חדש']);

const norm = (s) => String(s || '').toLowerCase().replace(/[׳']/g, "'").replace(/[״"]/g, '"')
  .replace(/[^\p{L}\p{N}'"]+/gu, ' ').replace(/\s+/g, ' ').trim();

export function queryWords(query) {
  return [...new Set(norm(query).split(' ').filter((w) => w && !STOP.has(w) && (w.length > 1 || DIGITS.test(w))))];
}

const titleTokens = (p) => norm(p?.title || p?.name).split(' ').filter(Boolean);

// A title word holds a search word: the same word, the same word with one Hebrew prefix letter (לאייפון / אייפון,
// either side), or a longer word that starts with it (מגנטי / מגנט); numbers only as themselves ("17" is not "170").
function holds(token, word) {
  if (token === word) return true;
  if (DIGITS.test(word) || DIGITS.test(token)) return false;
  if (PREFIX.test(token) && token.slice(1) === word) return true;
  if (PREFIX.test(word) && word.slice(1) === token) return true;
  return word.length >= 3 && (token.startsWith(word) || (PREFIX.test(token) && token.slice(1).startsWith(word)));
}

export function coverage(p, words) {
  const tokens = titleTokens(p);
  let n = 0;
  for (const w of words) if (tokens.some((t) => holds(t, w))) n += 1;
  return n;
}

// The product a search asks for is its first word ("מסך נייד"). A title that has that word only after "עם" or "כולל" names a
// feature of something else ("מטען נייד 10000mAh עם … ומסך צבעוני"), so it follows the products that are one.
const FEATURE = new Set(['עם', 'כולל', 'הכולל', 'הכוללת']);
export function asFeature(p, words) {
  if (words.length < 2 || !/^[א-ת]/.test(words[0])) return false;
  const tokens = titleTokens(p), cut = tokens.findIndex((t) => FEATURE.has(t));
  const is = (t) => holds(t, words[0]) || (t.startsWith('ו') && holds(t.slice(1), words[0]));
  return cut > 0 && !tokens.slice(0, cut).some(is) && tokens.slice(cut + 1).some(is);
}
// Only when the first word is a product here: some title that holds every search word starts with it. "סינון רעשים" is itself a
// feature, so nothing is lowered.
const namesProduct = (list, words) => words.length > 1 && list.some((p) => {
  const first = titleTokens(p)[0];
  return first && holds(first, words[0]) && coverage(p, words) === words.length;
});
// Search words the title holds, half a step lower when the wanted product is only a feature there.
const levelBy = (list, raw, fixed) => {
  const one = (words) => { const lower = namesProduct(list, words); return (p) => coverage(p, words) - (lower && asFeature(p, words) ? 0.5 : 0); };
  const a = one(raw), b = fixed.length ? one(fixed) : () => 0;
  return (p) => Math.max(a(p), b(p));
};

const idOf = (p) => String(p?.id ?? '').split(':').pop();

/**
 * engine: the list in the engine's order (before merchandising). merchandised: the same products after pins, hidden
 * products and boost. Returns merchandised, regrouped by title coverage of the search (or the engine's correction).
 */
export function orderByRelevance(merchandised, engine, query, correction) {
  if (!Array.isArray(merchandised) || merchandised.length < 2) return merchandised;
  const raw = queryWords(query);
  const fixed = correction ? queryWords(correction) : [];
  const words = raw.length ? raw : fixed;
  if (!words.length) return merchandised;
  const level = levelBy(merchandised, raw, fixed);
  const rows = merchandised.map((p, i) => ({ p, i, level: level(p) }));
  const best = Math.max(...rows.map((r) => r.level));
  if (best === 0) {
    // Nothing to measure relevance by: the engine's order, without the products merchandising took out.
    const kept = new Set(merchandised.map(idOf));
    const ordered = engine.filter((p) => kept.has(idOf(p)));
    const seen = new Set(ordered.map(idOf));
    return [...ordered, ...merchandised.filter((p) => !seen.has(idOf(p)))];
  }
  return rows.sort((a, b) => b.level - a.level || a.i - b.i).map((r) => r.p);
}

// Both steps; variants are spread inside each coverage level, so a full match never drops below a partial one.
export function orderResults(merchandised, engine, query, correction, window = 48) {
  const ordered = orderByRelevance(merchandised, engine, query, correction);
  if (!Array.isArray(ordered) || ordered.length < 2) return ordered;
  const raw = queryWords(query), fixed = correction ? queryWords(correction) : [];
  const levelOf = levelBy(ordered, raw, fixed);
  const head = ordered.slice(0, window), out = [];
  let group = [], level = null;
  const flush = () => { out.push(...spreadVariants(group, group.length)); group = []; };
  for (const p of head) { const l = levelOf(p); if (level !== null && l !== level) flush(); level = l; group.push(p); }
  flush();
  const all = [...out, ...ordered.slice(window)];
  // Staff also see sold-out products: they stay after every product that can be bought.
  const soldOut = all.filter((p) => p?.stockStatus === 'outofstock');
  return soldOut.length && soldOut.length < all.length ? [...all.filter((p) => p?.stockStatus !== 'outofstock'), ...soldOut] : all;
}

// Colour words (Hebrew and English) that tell variants of one product apart.
const COLOURS = new Set(['שחור', 'שחורה', 'לבן', 'לבנה', 'אדום', 'אדומה', 'כחול', 'כחולה', 'ירוק', 'ירוקה', 'צהוב', 'צהובה', 'ורוד', 'ורודה', 'סגול', 'סגולה',
  'כתום', 'כתומה', 'אפור', 'אפורה', 'חום', 'חומה', 'זהב', 'זהוב', 'כסף', 'כסוף', 'כסופה', 'בז\'', 'בז', 'שקוף', 'שקופה', 'תכלת', 'טורקיז', 'נייבי', 'בורדו',
  'מנטה', 'זית', 'קרם', 'חמים', 'בצבע', 'צבע', 'לילך', 'אבן', 'חאקי', 'כהה', 'בהיר', 'מטאלי', 'גרפיט', 'קורל', 'black', 'white', 'red', 'blue', 'green', 'yellow', 'pink', 'purple',
  'orange', 'grey', 'gray', 'brown', 'gold', 'silver', 'clear', 'navy', 'beige', 'mint', 'titanium']);
export const familyOf = (p) => titleTokens(p).filter((t) => !COLOURS.has(t) && !(PREFIX.test(t) && COLOURS.has(t.slice(1)))).join(' ');

export function spreadVariants(list, window = 48) {
  if (!Array.isArray(list) || list.length < 3) return list;
  const head = list.slice(0, window), first = [], later = [], seen = new Set();
  for (const p of head) { const f = familyOf(p); (seen.has(f) ? later : first).push(p); seen.add(f); }
  return later.length ? [...first, ...later, ...list.slice(window)] : list;
}
