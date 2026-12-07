// Garmin taste: what a product, a category page or a search says about the shopper, as values on a few dimensions
// (the For you idea: interests come from the catalog's own attributes, not from product ids). Read from the store's
// Woo categories, the enriched softCategory list, the product attributes and the name.
//   series  — fēnix, Forerunner, Venu…        sport    — ריצה, רכיבה, צלילה…
//   type    — שעון, רצועה, מחשב רכיבה…         colour   — שחור, כחול…
//   material— טיטניום, ספיר, עור…              size     — 47 מ״מ, רצועה 22 מ״מ
//   feature — AMOLED, סולארי, מפות, מוזיקה…    audience — נשים, גברים, ילדים

export const DIMENSIONS = ['sport', 'series', 'type', 'feature', 'colour', 'material', 'size', 'audience'];

const SERIES = [
  ['fēnix', /f[eē]nix|פניקס|פיניקס/i], ['Forerunner', /forerunner|פורראנר|פוראנר|פור ראנר/i], ['Venu', /(?<!\p{L})(venu|ל?ונו|ל?וניו)(?!\p{L})/iu],
  ['vívoactive', /v[ií]voactive|ויוואקטיב|ויוו אקטיב/i], ['Instinct', /instinct|אינסטינקט/i], ['Enduro', /enduro|אנדורו/i],
  ['epix', /\bepix\b|אפיקס/i], ['MARQ', /\bmarq\b|מארק/i], ['Descent', /descent|דיסנט/i], ['tactix', /tactix|טקטיקס/i],
  ['quatix', /quatix|קוואטיקס/i], ['Lily', /\blily\b|לילי/i], ['Approach', /approach|אפרוץ'?/i], ['Edge', /\bedge\b|אדג'/i],
  ['vívomove', /v[ií]vomove/i], ['vívosmart', /v[ií]vosmart/i], ['Index', /\bindex\b/i], ['inReach', /inreach/i],
  ['Varia', /varia/i], ['Tacx', /tacx|טאקס/i], ['CIRQA', /cirqa|סירקה/i], ['D2', /\bd2\b/i], ['Bounce', /bounce/i],
];
const WATCH_SERIES = new Set(['fēnix', 'Forerunner', 'Venu', 'vívoactive', 'Instinct', 'Enduro', 'epix', 'MARQ', 'Descent', 'tactix', 'quatix', 'Lily', 'vívomove', 'D2', 'Bounce']);
const SERIES_SPORT = { Forerunner: 'ריצה', Edge: 'רכיבה', Tacx: 'רכיבה', Varia: 'רכיבה', Descent: 'צלילה', Approach: 'גולף', quatix: 'ימי', tactix: 'שטח וטקטי', Instinct: 'שטח וטקטי', inReach: 'שטח וטקטי', Index: 'בריאות', CIRQA: 'בריאות', vívosmart: 'בריאות' };

// Category slug → [dimension, value]
const CATEGORY = {
  'running-watch': [['sport', 'ריצה'], ['type', 'שעון']], 'triathlon-watches': [['sport', 'טריאתלון'], ['type', 'שעון']], triathlon: [['sport', 'טריאתלון']],
  'diving-watches': [['sport', 'צלילה'], ['type', 'שעון']], golf: [['sport', 'גולף']], rangefinder: [['sport', 'גולף']],
  'marine-equipment': [['sport', 'ימי'], ['type', 'ציוד ימי']], marine_nav: [['sport', 'ימי'], ['type', 'ציוד ימי']], 'marine_jl-audio': [['sport', 'ימי'], ['type', 'סאונד']],
  'car_jl-audio': [['type', 'סאונד']], 'cycling-computer': [['sport', 'רכיבה'], ['type', 'מחשב רכיבה']], 'bicycle-pedals': [['sport', 'רכיבה'], ['type', 'מד וואטים']],
  trainers: [['sport', 'רכיבה'], ['type', 'טריינר']], 'trainers-accessorise': [['sport', 'רכיבה'], ['type', 'אביזר']], tacx: [['sport', 'רכיבה']],
  'bike-accessories': [['sport', 'רכיבה'], ['type', 'אביזר']], varia: [['sport', 'רכיבה'], ['type', 'רדאר ופנסים']], 'bicycle-flashlight': [['sport', 'רכיבה'], ['type', 'רדאר ופנסים']],
  outdoor: [['sport', 'שטח וטקטי']], inreach: [['sport', 'שטח וטקטי'], ['type', 'תקשורת לוויינית']],
  'smart-watch': [['type', 'שעון']], 'premium-watches': [['type', 'שעון'], ['feature', 'פרימיום']],
  'smart-watches-for-woman': [['type', 'שעון'], ['audience', 'נשים']], 'smart-watches-for-man': [['type', 'שעון'], ['audience', 'גברים']], 'smart-watches-for-kid': [['type', 'שעון'], ['audience', 'ילדים']],
  'garmin-bands': [['type', 'רצועה']], cirqa_rplcmnt_bands: [['type', 'רצועה']], 'quickfit-26': [['type', 'רצועה'], ['size', 'רצועה 26 מ״מ']], 'quickfit-22': [['type', 'רצועה'], ['size', 'רצועה 22 מ״מ']],
  'quick-release-20mm': [['type', 'רצועה'], ['size', 'רצועה 20 מ״מ']], 'garmin-hr-bands': [['type', 'חיישן דופק']], cirqa_band: [['type', 'צמיד בריאות'], ['sport', 'בריאות']],
  cirqa: [['sport', 'בריאות']], 'fitness-band': [['type', 'צמיד בריאות'], ['sport', 'בריאות']], index: [['type', 'מוצרי בריאות'], ['sport', 'בריאות']], 'garmin-smart-scale': [['type', 'מוצרי בריאות'], ['sport', 'בריאות']],
  'accessories-for-garmin-watches': [['type', 'אביזר']],
};
const CATEGORY_BY_NAME = [[/צבאי/, [['sport', 'שטח וטקטי'], ['feature', 'תקן צבאי']]], [/מטענים/, [['type', 'מטען']]], [/תקשורת/, [['type', 'תקשורת לוויינית'], ['sport', 'שטח וטקטי']]], [/מד לחץ דם/, [['type', 'מוצרי בריאות'], ['sport', 'בריאות']]]];

// softCategory label → [dimension, value]
const SOFT = [
  [/מפות|ניווט/, ['feature', 'מפות']], [/מוזיקה|spotify/i, ['feature', 'מוזיקה']], [/פנס(?! לאופניים)/, ['feature', 'פנס']], [/ECG/, ['feature', 'ECG']],
  [/סוללה לזמן ארוך/, ['feature', 'סוללה ארוכה']], [/Garmin Pay/, ['feature', 'תשלום Garmin Pay']], [/תקן צבאי/, ['feature', 'תקן צבאי']], [/דק וקל/, ['feature', 'דק וקל']],
  [/מסך קריא באור שמש/, ['feature', 'סולארי']], [/שעון לנשים|קטן לנשים/, ['audience', 'נשים']], [/לילדים/, ['audience', 'ילדים']], [/למתחילים/, ['feature', 'למתחילים']],
  [/שחייה/, ['sport', 'שחייה']], [/גולף/, ['sport', 'גולף']], [/צלילה/, ['sport', 'צלילה']], [/טריאתלון/, ['sport', 'טריאתלון']], [/שטח|טקטי/, ['sport', 'שטח וטקטי']],
  [/כושר/, ['sport', 'כושר']], [/ריצה/, ['sport', 'ריצה']], [/רוכבי|אופניים|רכיבה/, ['sport', 'רכיבה']], [/(?<!\p{L})ימי(?!\p{L})|דייג|סונאר/u, ['sport', 'ימי']], [/טייסים/, ['sport', 'תעופה']],
  [/אופנתי|יוקרה|היברידי/, ['feature', 'עיצובי']],
];

const COLOURS = [
  ['שחור', /שחור|black|slate/i], ['לבן', /לבן|white|שנהב|ivory|whitestone|pearl|פנינה/i], ['כחול', /כחול|blue|navy|נייבי|תכלת|granite/i], ['אפור', /אפור|gr[ae]y|גרפיט|graphite|carbon|קרבון/i],
  ['ירוק', /ירוק|green|moss|olive|זית|מנטה|mint/i], ['כסוף', /כסוף|silver/i], ['אדום', /אדום|red|flame/i], ['צהוב', /צהוב|yellow|citron/i],
  ['ורוד', /ורוד|pink|orchid|rose|רוז/i], ['זהב', /זהב|gold/i], ['כתום', /כתום|\borange\b|\bamp\b/i], ['חום / חול', /חום|(?<!\p{L})חול(?!\p{L})|\b(brown|sand|tan|coyote|chestnut|bronze)\b|ברונזה/iu], ['סגול', /סגול|purple|lilac/i],
];
const MATERIALS = [
  ['טיטניום', /טיטניום|titanium/i], ['ספיר', /ספיר|sapphire/i], ['קרבון', /קרבון מות|carbon fib|DLC/i], ['פלדה', /פלדה|steel|damascus/i],
  ['סיליקון', /סיליקון|silicone/i], ['ניילון', /ניילון|nylon|ultrafit|jacquard/i], ['עור', /עור|leather/i], ['בד', /(?<!\p{L})בד(?!\p{L})|comfortfit|fabric/iu], ['מתכת', /מתכת|metal|bracelet/i],
];
const FEATURE_WORDS = [['AMOLED', /amoled/i], ['סולארי', /solar|סולארי/i], ['LTE', /\blte\b/i], ['מפות', /מפות|maps?\b/i], ['מוזיקה', /music|מוזיקה/i], ['פנס', /פנס|flashlight/i]];
const SPORT_WORDS = [
  ['ריצה', /ריצה|(?<!\p{L})(רץ|רצה|רצים)(?!\p{L})|run|מרתון|ריצת/iu], ['רכיבה', /רכיבה|אופניים|אופנים|bike|cycling|טריינר|רוכב/i], ['שחייה', /שחי[יה]|בריכה|swim/i], ['צלילה', /צלילה|dive|diving/i],
  ['גולף', /גולף|golf/i], ['טריאתלון', /טריאתלון|triathlon/i], ['שטח וטקטי', /שטח|טקטי|צבאי|חייל|לוחם|tactical|outdoor|טיול|הליכ|ניווט/i], ['ימי', /(?<!\p{L})ימי(?!\p{L})|שייט|סירה|דייג|marine|boat/iu],
  ['כושר', /כושר|חדר כושר|gym|fitness/i], ['בריאות', /בריאות|שינה|לחץ דם|משקל חכם|health|sleep/i],
];
const TYPE_WORDS = [['רצועה', /רצוע|band|strap/i], ['מטען', /מטען|כבל|charger/i], ['מגן מסך', /מגן מסך|protector/i], ['מחשב רכיבה', /מחשב רכיבה|מחשבון אופניים/i], ['שעון', /שעון|watch/i]];

const text = (v) => String(v ?? '');
const add = (out, dim, value, w = 1) => { if (value) out[dim][value] = Math.max(out[dim][value] || 0, w); };
const emptyFacets = () => Object.fromEntries(DIMENSIONS.map((d) => [d, {}]));
const attr = (doc, rx) => (doc.attributes || []).filter((a) => rx.test(a.name || '')).flatMap((a) => a.options || []).map(text);
const watchSize = (s) => { const m = text(s).match(/(?<!\d)(3[89]|4[0-9]|5[01])\s*(?:mm|מ["״]?מ)/i); return m ? `${m[1]} מ״מ` : ''; };

/** Category facets from {slug, name} pairs (a product's categories, or the page's own). */
export function categoryFacets(categories = [], out = emptyFacets()) {
  for (const c of categories) {
    const slug = decodeURIComponent(text(c.slug)), name = text(c.name);
    for (const [dim, value] of CATEGORY[slug] || []) add(out, dim, value);
    for (const [rx, pairs] of CATEGORY_BY_NAME) if (rx.test(name)) for (const [dim, value] of pairs) add(out, dim, value);
    for (const [label, rx] of SERIES) if (rx.test(name) || rx.test(slug.replace(/^garmin-/, ''))) { add(out, 'series', label); if (SERIES_SPORT[label]) add(out, 'sport', SERIES_SPORT[label], 0.7); }
  }
  return out;
}

/** What one catalog product says. */
export function productFacets(doc) {
  const out = categoryFacets(doc.categories || []);
  const name = text(doc.name || doc.title);
  for (const [label, rx] of SERIES) if (rx.test(name)) { add(out, 'series', label); if (SERIES_SPORT[label]) add(out, 'sport', SERIES_SPORT[label], 0.7); }
  // Garmin Pay and long battery are on most watches: they say little about one shopper.
  for (const label of [].concat(doc.softCategory || [])) for (const [rx, [dim, value]] of SOFT) if (rx.test(label)) add(out, dim, value, /Garmin Pay|סוללה ארוכה/.test(value) ? 0.3 : 0.8);
  if (/rangefinder|launch monitor|approach®? r\d|xero/i.test(name)) { add(out, 'type', 'ציוד גולף'); add(out, 'sport', 'גולף'); }
  if (/משקל|scale/i.test(name)) { add(out, 'type', 'מוצרי בריאות'); add(out, 'sport', 'בריאות'); }
  if (!Object.keys(out.type).length) for (const [label, rx] of TYPE_WORDS) if (rx.test(name)) { add(out, 'type', label); break; }
  // The watch series name the product when nothing else does (quatix 8, Lily 2 Active).
  if (!Object.keys(out.type).length && Object.keys(out.series).some((s) => WATCH_SERIES.has(s))) add(out, 'type', 'שעון');
  // Colour: the attribute; for products without one (bands), the name.
  const colours = attr(doc, /^צבע$/).join(' / ') || name;
  for (const [label, rx] of COLOURS) if (rx.test(colours)) add(out, 'colour', label);
  const materialText = [...attr(doc, /חומר הגוף|חומר המסגרת|חומר העדשה|הרכב הרצועה|חומר הרצועה/), name].join(' | ');
  for (const [label, rx] of MATERIALS) if (rx.test(materialText)) add(out, 'material', label, label === 'סיליקון' ? 0.5 : 1);
  if (out.type['שעון']) {
    const size = watchSize(attr(doc, /גודל השעון/).join(' ')) || watchSize(name);
    if (size) add(out, 'size', size);
  }
  if (out.type['רצועה']) {
    const width = text(name).match(/(?<!\d)(14|18|20|22|24|26)\s*(?:mm|מ["״]?מ)/i) || text(name).match(/quickfit\s*(20|22|26)/i);
    if (width) add(out, 'size', `רצועה ${width[1]} מ״מ`);
  }
  if (attr(doc, /מסך צבעוני/).some((v) => /amoled/i.test(v))) add(out, 'feature', 'AMOLED');
  for (const [label, rx] of FEATURE_WORDS) if (rx.test(name)) add(out, 'feature', label);
  return out;
}

/** What a search or a category page's name says. */
export function textFacets(value) {
  const out = emptyFacets(), t = text(value);
  if (!t.trim()) return out;
  for (const [label, rx] of SERIES) if (rx.test(t)) add(out, 'series', label);
  for (const [label, rx] of SPORT_WORDS) if (rx.test(t)) add(out, 'sport', label);
  for (const [label, rx] of TYPE_WORDS) if (rx.test(t)) { add(out, 'type', label); break; }
  for (const [label, rx] of COLOURS) if (rx.test(t)) add(out, 'colour', label);
  for (const [label, rx] of MATERIALS) if (rx.test(t)) add(out, 'material', label);
  for (const [label, rx] of FEATURE_WORDS) if (rx.test(t)) add(out, 'feature', label);
  if (/נשים|לאישה|לאשה|נשי|women/i.test(t)) add(out, 'audience', 'נשים');
  if (/ילד|\bkids?\b/i.test(t)) add(out, 'audience', 'ילדים');
  if (/גברים|לגבר|men\b/i.test(t)) add(out, 'audience', 'גברים');
  const size = watchSize(t);
  if (size) add(out, 'size', size);
  return out;
}

/** A chosen variation ("colour: black", "pa_צבע: שחור") as facets. */
export function variationFacets(label) {
  const out = emptyFacets(), t = text(label);
  for (const [l, rx] of COLOURS) if (rx.test(t)) add(out, 'colour', l);
  for (const [l, rx] of MATERIALS) if (rx.test(t)) add(out, 'material', l);
  const size = watchSize(t);
  if (size) add(out, 'size', size);
  return out;
}

/** The store's facet source for visitor-profiles.mjs: products by id (all read once, kept six hours), text, variations. */
export function createGarminTaste({ getCollection, ttlMs = 6 * 60 * 60 * 1000 }) {
  let cache = null, at = 0, loading = null, rare = {};
  // How rare each value is in the catalog (For you): liking titanium says more than liking silicone or black.
  // 0.6 for a value on most products, up to 1 for one on 1 in 50 or fewer.
  const scaled = (facets) => Object.fromEntries(Object.entries(facets).map(([d, values]) => [d,
    Object.fromEntries(Object.entries(values).map(([v, w]) => [v, Math.round(w * (rare[`${d}|${v}`] ?? 1) * 1000) / 1000]))]));
  async function load() {
    const rows = await (await getCollection()).find({ hidden: { $ne: true } }, { projection: { _id: 0, id: 1, name: 1, categories: 1, softCategory: 1, attributes: 1 } }).toArray();
    const raw = rows.map((r) => [String(r.id), productFacets(r)]);
    const count = {};
    for (const [, f] of raw) for (const d of DIMENSIONS) for (const v of Object.keys(f[d])) count[`${d}|${v}`] = (count[`${d}|${v}`] || 0) + 1;
    rare = Object.fromEntries(Object.entries(count).map(([k, c]) => [k, 0.6 + 0.4 * Math.min(1, Math.log(rows.length / c) / Math.log(50))]));
    cache = new Map(raw.map(([id, f]) => [id, scaled(f)]));
    at = Date.now();
  }
  return {
    async product(id) {
      if (!cache || Date.now() - at > ttlMs) {
        loading ||= load().finally(() => { loading = null; });
        if (!cache) await loading; else loading.catch(() => {});
      }
      return cache.get(String(id)) || null;
    },
    categories: (list) => {
      const out = categoryFacets(list);
      const named = textFacets(list.map((c) => c.name).join(' | '));
      for (const d of DIMENSIONS) for (const [v, w] of Object.entries(named[d])) out[d][v] = Math.max(out[d][v] || 0, w * 0.8);
      return scaled(out);
    },
    text: (value) => scaled(textFacets(value)),
    variation: (value) => scaled(variationFacets(value)),
  };
}
