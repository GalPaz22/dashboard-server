// Searches the engine answered with unrelated products (26.11.2026): "רצועות לשעון Venus 4" opened with whole watches
// after 7.75 s, "טרייד אין" showed a trainer axle, unknown part numbers showed heart-rate straps. These three kinds are
// decided here from the catalog, without a model call; everything else goes to the engine as before.
import { normalize, sellable } from '../garmin-semantix/engine/core/core.mjs';
import { looksLikeGarminSku, looksLikeGarminServiceQuery } from './concierge.mjs';
import { isBroadWatchQuery, bestSellerPicks, isWomenWatchQuery, isLilyWatch } from './shopper-order.mjs';
import { canonicalQuery, titleWords } from './query-words.mjs';

const answer = (phase, matches, message = null) => ({
  status: matches.length ? 'matched' : 'empty', matches, total: matches.length, nextCursor: null,
  message: matches.length ? null : message,
  metadata: { mode: 'text', phase, exactMatch: matches.length > 0, fullMatch: matches.length > 0, llmUsed: false, llmCalls: 0 },
});
const inStockFirst = (list) => [...list.filter((p) => p.stockStatus === 'instock'), ...list.filter((p) => p.stockStatus !== 'instock')];

/* ------------------------------------------------------------------ part numbers */

const code = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// "010-02752-08H" and "0100275208" are the same part: the trailing region letters are dropped.
const base = (value) => code(value).replace(/[A-Z]{1,2}$/, '');
export const isPartNumber = (query) => looksLikeGarminSku(query) || /^010\d{5,9}[A-Z]{0,2}$/i.test(String(query || '').trim());
export function findByPartNumber(query, products) {
  const wanted = base(query);
  return products.filter((p) => p.sku && (base(p.sku) === wanted || (wanted.length >= 8 && code(p.sku).startsWith(wanted))));
}

const OWN_SERIES = /^(venu|fenix|fr|edge|epix|marq|lily|tacx|hrm|rally|index|varia|etrex|dash|zumo|gpsmap)-/i;
// A maker's code the catalog does not have ("XS-F40CWB"): the model matched its letters to XS-S heart-rate straps.
export const isForeignCode = (query) => {
  const text = String(query || '').trim().replace(/[\u2010-\u2015]/g, '-');
  return text.length >= 8 && /^[a-z]{1,5}-[a-z0-9-]*\d{2}[a-z0-9-]*$/i.test(text) && !OWN_SERIES.test(text);
};

/* ------------------------------------------------------------------ watch bands */

const BAND_WORD = /^ו?(רצועה|רצועות|רצועת|רצוע|strap|straps|strep|band|bands)$/;
const SYSTEM_WORDS = { quickfit: 'quickfit', ultrafit: 'ultrafit', quickrelease: 'quickrelease' };
// Other things that are called a strap, or a request for a watch that comes with one.
const NOT_WATCH_BAND = /דופק|חזה|hrm|שינה|index|אינדקס|cirqa|סירקה|bundle|באנדל|mount|מתקן|תושבת|זרוע|מטען|טעינה|charg|cable|כבל|צמיד|vivosmart|מגן|screen|(^| )(עם|with)( |$)|^(שעון|watch) (?!band|strap)/;
const WIDTHS = new Set([14, 18, 20, 22, 24, 26]);
const FAMILIES = {
  venu: /^(venu|venus|venue|vanue|וניו|ווניו)$/,
  forerunner: /^(forerunner|forunner|forrunner|forner|fr|פוראנר|פורראנר|פוררנר|פורנר|פורארנר)$/,
  fenix: /^(fenix|פניקס|פיניקס|פנקס|פינקס|פלקס)$/,
  vivoactive: /^(vivoactive|vivoactiv|אקטיב|ויוואקטיב|ויואקטיב|וויוואקטיב|וויואקטיב)$/,
  instinct: /^(instinct|אינסטינקט|אינסטיקט|אינסטנקט|אינסטנט)$/,
  enduro: /^(enduro|אנדורו|אינדורו)$/, epix: /^(epix|אפיקס)$/, marq: /^(marq|מארק|מרק)$/, tactix: /^(tactix|טקטיקס)$/,
  quatix: /^(quatix|קוואטיקס|קואטיקס)$/, lily: /^(lily|לילי)$/, approach: /^(approach|אפרוץ)$/, descent: /^(descent|דיסנט)$/,
};
const familyOf = (word) => Object.keys(FAMILIES).find((f) => FAMILIES[f].test(word)) || null;
const GENERIC = /^(garmin|גארמין|גרמין|גרמן|גרמיין|גארמיין|שעון|שעוני|שעונים|לשעון|לשעוני|לשעונים|של|ל|עבור|להחלפה|החלפה|חלופית|חלופיות|חלופי|חלופה|נוספת|watch|for|replacement|spare|original|ספורט|ספורטיבית|ספורטיבי|מיוזיק|מייזיק|מיוזק|מקורית|מקורי|סדרת|לסדרת|pro|פרו|sapphire|ספיר|solar|סולר|סולאר|amoled|music|mm|ממ|מ|רוחב|ברוחב|בצבע|צבע)$/;
export const MATERIALS = [
  { words: /^(titanium|metal|bracelet|link|links|טיטניום|טיטאניום|מתכת|מתכתית|חוליות|חוליה)$/, title: /titanium|bracelet|טיטניום|מתכת/i },
  { words: /^(leather|עור|מעור)$/, title: /leather|עור/i },
  { words: /^(nylon|fabric|ניילון|בד|אריג)$/, title: /nylon|ultrafit|jacquard|ניילון/i },
  { words: /^(silicone|סיליקון)$/, title: /silicone|סיליקון/i },
];
export const COLOURS = [
  ['black', 'שחור|שחורה'], ['white', 'לבן|לבנה'], ['red', 'אדום|אדומה'], ['blue', 'כחול|כחולה|תכלת'], ['green', 'ירוק|ירוקה'],
  ['gr[ae]y', 'אפור|אפורה'], ['yellow', 'צהוב|צהובה'], ['orange', 'כתום|כתומה'], ['pink', 'ורוד|ורודה'], ['purple|orchid', 'סגול|סגולה'],
  ['brown|chestnut', 'חום|חומה'], ['mint|spearmint', 'מנטה'], ['moss|olive', 'זית'], ['navy', 'נייבי'], ['gold', 'זהב'],
  ['citron', 'citron'], ['graphite', 'גרפיט'], ['amp', 'amp'], ['cyan', 'cyan'], ['coyote', 'coyote'], ['tan', 'tan'],
].map(([en, he]) => ({ words: new RegExp(`^(${en}|${he})$`), title: new RegExp(`${en}|${he}`, 'i') }));

const prepare = (query) => normalize(query).replace(/[|./+_*#]/g, ' ')
  .replace(/quick ?fit/g, 'quickfit').replace(/ultra ?fit/g, 'ultrafit').replace(/quick ?release/g, 'quickrelease')
  // "Vivo 6" is the vívoactive 6: no other vivo watch has that number.
  .replace(/(^| )(ל)?(vivo|ויוו|וויוו) ?6(?= |$)/g, '$1vivoactive 6')
  .replace(/vivo ?activ(e)?/g, 'vivoactive').replace(/(^| )ל?ו?ויוו אקטיב( |$)/g, '$1vivoactive$2')
  // "9פרו", "7x" glued to the edition word (09.12.2026).
  .replace(/(\d)(פרו|pro)(?= |$)/g, '$1 $2')
  .replace(/(venu|venus|fenix|forerunner|instinct|vivoactive|enduro|lily|quatix|tactix|quickfit|ultrafit|וניו|פניקס|פיניקס)(?=\d)/g, '$1 ')
  .replace(/(\d)(?=mm|ממ)/g, '$1 ').replace(/\s+/g, ' ').trim();

/** What a band search asks for, or null when it is not a replacement-band search. */
export function parseBandQuery(query) {
  const text = prepare(query);
  if (!text || NOT_WATCH_BAND.test(text)) return null;
  const words = text.split(' ');
  const asks = words.some((w) => BAND_WORD.test(w) || SYSTEM_WORDS[w]) || /(^| )(14|18|20|22|24|26) (mm|ממ)( |$)/.test(text);
  if (!asks) return null;
  const wanted = { family: null, model: null, size: null, width: null, system: null, material: null, colours: [], unknown: [] };
  for (let i = 0; i < words.length; i++) {
    let word = words[i];
    if (BAND_WORD.test(word)) continue;
    if (SYSTEM_WORDS[word]) { wanted.system = SYSTEM_WORDS[word]; continue; }
    // "לפניקס": the Hebrew "to" glued to the series name.
    if (word.startsWith('ל') && familyOf(word.slice(1))) word = word.slice(1);
    const family = familyOf(word);
    if (family) { wanted.family = family; continue; }
    const number = word.match(/^(\d{1,3})(s|x)?$/);
    if (number) {
      const value = Number(number[1]);
      const unit = /^(mm|ממ)$/.test(words[i + 1] || '') || /^(מ|מילימטר)$/.test(words[i + 1] || '');
      const afterSystem = !!SYSTEM_WORDS[words[i - 1]] || /^(רוחב|ברוחב)$/.test(words[i - 1] || '');
      if (!number[2] && WIDTHS.has(value) && (unit || afterSystem || !wanted.family)) wanted.width = value;
      else if (!number[2] && value >= 38 && value <= 51 && (unit || wanted.family === 'fenix' || wanted.model)) wanted.size = value;
      else if (wanted.family && !wanted.model) wanted.model = word;
      else if (!wanted.family && /^[5-8]x$/.test(word)) { wanted.family = 'fenix'; wanted.model = word; }
      else wanted.unknown.push(word);
      continue;
    }
    if (wanted.family && !wanted.model && /^(sq|x1|e|plus)$/.test(word)) { wanted.model = word; continue; }
    const material = MATERIALS.find((m) => m.words.test(word));
    if (material) { wanted.material = material; continue; }
    const colour = COLOURS.find((c) => c.words.test(word));
    if (colour) { wanted.colours.push(colour); continue; }
    if (GENERIC.test(word)) continue;
    wanted.unknown.push(word);
  }
  return wanted;
}

// Which bands a watch takes, as [system, width]. Sources: the compatibility lists on the store's own band products
// and, for Venu 4 (listed on none of them), Garmin's spec pages. A model that is not here is not guessed.
const QR = (w) => ['quickrelease', w], QF = (w) => ['quickfit', w], LILY = ['lily', 14];
export function bandsFor({ family, model, size }) {
  const m = model || '';
  switch (family) {
    case 'venu':
      if (!m) return [QR(18), QR(20), QR(22)];
      if (m === '4') return size === 41 ? [QR(18)] : size === 45 ? [QR(22)] : [QR(18), QR(22)];
      if (m === '3s' || (m === '3' && size === 41)) return [QR(18)];
      if (m === '3') return [QR(22)];
      if (m === '2s') return [QR(18)];
      if (m === 'sq' || m === 'plus') return [QR(20)];
      return null;
    case 'vivoactive':
      if (!m) return [QR(18), QR(20), QR(22)];
      if (m === '4s') return [QR(18)];
      if (m === '4') return [QR(22)];
      return ['3', '5', '6'].includes(m) ? [QR(20)] : null;
    case 'forerunner':
      if (!m) return [QR(18), QR(20), QR(22), QF(22)];
      if (['55', '165', '245', '645'].includes(m)) return [QR(20)];
      if (['255s', '265s'].includes(m)) return [QR(18)];
      if (['255', '265'].includes(m)) return [QR(22)];
      if (['955', '965'].includes(m)) return [QR(22), QF(22)];
      return ['745', '935', '945'].includes(m) ? [QF(22)] : null;
    case 'fenix':
      if (/^[5-8]x$/.test(m) || size === 51) return [QF(26)];
      if (size === 47 || m === 'e') return [QF(22)];
      if (!m) return size ? null : [QF(22), QF(26)];
      if (['5', '6', '7'].includes(m)) return size ? null : [QF(22)];
      // fēnix 8 and 9 come in 43/47/51 mm; 47 and 51 are decided above, 43 mm takes QuickFit 20 (09.12.2026).
      if (['8', '9'].includes(m) && (size === 42 || size === 43)) return [QF(20)];
      return ['8', '9'].includes(m) && !size ? [QF(22), QF(26)] : null;
    case 'enduro': return ['', '2', '3'].includes(m) ? [QF(26)] : null;
    case 'instinct':
      if (m === '2x') return [QF(26)];
      return ['', '2'].includes(m) ? [QF(22)] : null;
    case 'tactix': return ['', '7'].includes(m) ? [QF(26)] : null;
    case 'quatix':
      if (['6x', '7x'].includes(m)) return [QF(26)];
      return ['', '5', '6', '7'].includes(m) ? [QF(22)] : null;
    case 'epix': return [QF(22), QF(26)];
    case 'marq': return [QF(22)];
    case 'lily': return m ? null : [LILY];
    case 'approach':
      if (['s60', 's62', 's70'].includes(m)) return [QF(22)];
      return null;
    case 'descent': return m ? null : [QF(22), QF(26)];
    default: return null;
  }
}

export const isWatchBand = (p) => (p.categories || []).some((c) => /רצועות לשעון|^quickfit \d/i.test(c)) && !/דופק|hrm|index|cirqa/i.test(p.title);
export function bandSpec(title) {
  const t = String(title || '').replace(/[®™]/g, '');
  const system = /ultrafit/i.test(t) ? 'quickfit' : /quick release/i.test(t) ? 'quickrelease' : /lily/i.test(t) ? 'lily'
    : /quickfit|fenix 5\/6\/7/i.test(t) ? 'quickfit' : null;
  const width = t.match(/(?<!\d)(14|18|20|22|24|26)\s*(?:mm|מ["״]מ)/i) || t.match(/quickfit\s*(14|18|20|22|24|26)/i);
  return { system, width: width ? Number(width[1]) : null, ultrafit: /ultrafit/i.test(t) };
}

// Many band titles name neither material nor colour ("רצועה Quick Release Bands (20 mm)" is the white silicone one), so
// "רצועת סיליקון לויואקטיב 5" was told there is no silicone band in stock, above a card of exactly that (21.12.2026).
// The store states both elsewhere: the title, its own attributes, the page address. Last, Garmin's part number: these
// series are silicone, except the ones their page calls leather or nylon.
const SILICONE_PARTS = /^010-?(11251|12932|13021|13111|13117|13280)-/;
const NOT_SILICONE_PARTS = /^010-?12932-?09/; // the white leather one
const MATERIAL_HE = ['מתכת או טיטניום', 'עור', 'ניילון', 'סיליקון'];
const attribute = (p, name) => (Array.isArray(p?.attributes) ? p.attributes : []).filter((a) => name.test(String(a?.name || '').trim())).flatMap((a) => a.options || []).join(' ');
const pagePath = (p) => { const url = String(p?.url || p?.permalink || ''); try { return decodeURIComponent(url).split('/product/')[1] || ''; } catch { return ''; } };
/** What a band is made of, as an entry of MATERIALS, or null when the store does not say. */
export function bandMaterial(p) {
  for (const text of [p?.name || p?.title, attribute(p, /^הרכב הרצועה$/), pagePath(p)]) {
    const found = MATERIALS.find((m) => m.title.test(String(text || '')));
    if (found) return found;
  }
  const sku = String(p?.sku || p?.raw?.sku || '');
  return SILICONE_PARTS.test(sku) && !NOT_SILICONE_PARTS.test(sku) ? MATERIALS[3] : null;
}
/** The store's own colour of a band ("לבן"), or an empty string. */
export const bandColour = (p) => attribute(p, /^צבע$/).trim();
export function bandHasColour(p, colour) {
  if (colour.title.test(String(p?.name || p?.title || ''))) return true;
  return `${bandColour(p)} ${pagePath(p)}`.toLowerCase().split(/[\s/,\-_]+/).some((w) => colour.words.test(w));
}
/** The band as the model should read it: its material and colour stated, since the title may hold neither. */
export function describeBand(p) {
  const material = bandMaterial(p), colour = bandColour(p);
  const facts = [material && `חומר: ${MATERIAL_HE[MATERIALS.indexOf(material)]}.`, colour && `צבע: ${colour}.`].filter(Boolean).join(' ');
  return facts ? { ...p, description: `${facts} ${p.description || ''}`.trim() } : p;
}

const label = (w) => [w.family && w.family[0].toUpperCase() + w.family.slice(1), w.model?.toUpperCase(), w.size && `${w.size} מ"מ`].filter(Boolean).join(' ');

function bandAnswer(wanted, bands) {
  // A series or width the table can decide. null = this model's band is unknown here.
  const fits = wanted.family ? bandsFor(wanted) : undefined;
  if (fits === null && !wanted.width) return null;
  let list = bands.filter((p) => {
    const spec = bandSpec(p.title);
    if (wanted.width && spec.width !== wanted.width) return false;
    if (wanted.system === 'ultrafit' ? !spec.ultrafit : wanted.system && spec.system !== wanted.system) return false;
    return !fits || fits.some(([system, width]) => spec.system === system && spec.width === width);
  });
  if (!list.length) {
    const what = [label(wanted), wanted.system && { quickfit: 'QuickFit', ultrafit: 'UltraFit', quickrelease: 'Quick Release' }[wanted.system], wanted.width && `${wanted.width} מ"מ`].filter(Boolean).join(' ');
    return answer('band-guide', [], `לא נמצאה באתר רצועה מתאימה ל-${what}.`);
  }
  if (wanted.material) { const only = list.filter((p) => bandMaterial(p) === wanted.material); if (only.length) list = only; }
  const wantedColour = (p) => (wanted.colours.some((c) => bandHasColour(p, c)) ? 1 : 0);
  list = [...list].sort((a, b) => a.title.localeCompare(b.title));
  // The first page shows every width and system that fits, not 24 colours of one of them.
  const mixed = (items) => {
    const groups = new Map();
    for (const p of items) { const s = bandSpec(p.title), key = `${s.system} ${s.width} ${s.ultrafit}`; (groups.get(key) || groups.set(key, []).get(key)).push(p); }
    const lists = [...groups.values()], out = [];
    for (let i = 0; out.length < items.length; i++) for (const group of lists) if (group[i]) out.push(group[i]);
    return out;
  };
  const inStock = list.filter((p) => p.stockStatus === 'instock'), soldOut = list.filter((p) => p.stockStatus !== 'instock');
  // In stock before sold out; inside each, the colour asked for first.
  return answer('band-guide', [inStock, soldOut].flatMap((part) => [...mixed(part.filter(wantedColour)), ...mixed(part.filter((p) => !wantedColour(p)))]));
}

/* ------------------------------------------------------------------ heart-rate straps */

// "רצועת דופק" also matched watches sold "with a silicone strap" and trainer bundles that include a strap.
// English and the bare word "חזה" (chest) asked for the same thing and got watches (09.12.2026).
const HEART_STRAP_QUERY = /^((רצועה|רצועת|רצועות|חגורה|חגורת)( ניטור| מד)? (דופק|חזה)( |$)|חגורה$|חזה$|heart ?rate (monitor|strap|belt|sensor)s?$|chest (strap|belt)s?$)/;
export const isHeartStrap = (p) => (p.categories || []).some((c) => /רצועות דופק/.test(c)) || /^(רצועת דופק|hrm)/i.test(String(p.title || '').trim());

/* ------------------------------------------------------------------ what the store says a word means (29.11.2026) */

// "Bicep" is the Cirqa arm strap; "venu sq 2" is a shopper who wants a square watch, which today is the Venu X1.
const ARM_STRAP_QUERY = /^(biceps?|(רצועה|רצועת|רצועות) (ל)?זרוע( (ל)?(cirqa|סירקה))?|(cirqa|סירקה) (biceps?|זרוע))$/;
const OLD_SQUARE_QUERY = /^((garmin|גארמין|גרמין) )?(venu|וניו|ווניו) ?(sq|סקוור)( ?2)?( music)?$/;

// 30.11.2026, from 30 days of searches: these took 2–6 s through closest alternatives (or showed car amplifiers for
// headphones) and were rarely clicked. Each is what the store sells, or says, for that word.
const SCREEN_PROTECTOR_QUERY = /^(מגן|מגני|מגנים) (מסך|מסכים|זכוכית)( (ל)?(שעון|שעונים|שעוני|גארמין|garmin))?$|^screen protectors?$/;
const NEUROBRAVE_QUERY = /^(neuro ?brave|נוירו ?בר[יא]?י?ב)$/;
const SQUARE_QUERY = /^((garmin|גארמין|גרמין) )?(שעון|שעונים) (מרובע|ריבועי|מרובעים|ריבועיים)$|^(מרובע|ריבועי)$|^square( watch)?$/;
const LILY_LIKE_QUERY = /^((lily|לילי) ?2? ?(classic|קלאסיק)|(קלאסיק|classic) (lily|לילי)|vivomove|ויוומוב|ויבומוב)( .*)?$/;
const HEADPHONES_QUERY = /^(אוזניות|אוזניה|אזניות|headphones?|earbuds|earphones)( (ל)?(שחייה|שחיה|ספורט|ריצה|בלוטוס|אלחוטיות))?$/;
// "משקל" (bathroom scale) showed Forerunner 965 (its description mentions weight); the store's scale is the INDEX S2 (07.12).
const SCALE_QUERY = /^((ה)?משקל|משקל (חכם|דיגיטלי|גוף|אמבטיה)|מאזניים|scales?|smart scale|index ?s2)$/;
const HRM_QUERY = /^(hrm|הרם)[ -]?(pro|פרו|dual|דואל|run|swim|tri|fit)?( ?(plus|פלוס|\+))?$/;

function meant(typed, visible) {
  const title = (p) => String(p.title || '');
  if (SCREEN_PROTECTOR_QUERY.test(typed)) {
    return answer('store-meaning', [], 'מגני מסך לא נמכרים באתר. אפשר להתקין מגן מסך לשעון או למחשבון באחת מחנויות הרשת בפריסה ארצית.');
  }
  if (NEUROBRAVE_QUERY.test(typed)) {
    return answer('store-meaning', [], 'חבילות NeuroBrave נמצאות בעמוד החבילות: https://www.garmin.co.il/product-category/neurobrave/');
  }
  if (HEADPHONES_QUERY.test(typed)) {
    return answer('store-meaning', [], 'כרגע אין אוזניות למכירה באתר.');
  }
  if (SQUARE_QUERY.test(typed)) {
    const x1 = visible.filter((p) => /venu.{0,4}x1/i.test(title(p)) && !/רצועה|band|strap/i.test(title(p)));
    if (x1.length) return answer('store-meaning', inStockFirst(x1));
  }
  // Lily 2 Classic and the vívomove hybrids are not sold; the Lily 2 Active is the store's watch of that look.
  if (LILY_LIKE_QUERY.test(typed)) {
    const lily = visible.filter((p) => /^lily.{0,3}2 active/i.test(title(p)));
    if (lily.length) return answer('store-meaning', inStockFirst(lily));
  }
  if (SCALE_QUERY.test(typed)) {
    const scales = visible.filter((p) => /scale/i.test(title(p)) && /index/i.test(title(p)));
    if (scales.length) return answer('store-meaning', inStockFirst(scales));
  }
  if (HRM_QUERY.test(typed)) {
    const straps = visible.filter(isHeartStrap);
    if (straps.length) return answer('store-meaning', inStockFirst(straps));
  }
  if (ARM_STRAP_QUERY.test(typed)) {
    const arm = visible.filter((p) => /^רצועת זרוע.*cirqa/i.test(title(p))), bands = visible.filter((p) => /^צמיד.*cirqa/i.test(title(p)));
    return arm.length || bands.length ? answer('store-meaning', [...inStockFirst(arm), ...inStockFirst(bands)]) : null;
  }
  if (OLD_SQUARE_QUERY.test(typed) && !visible.some((p) => /venu.{0,4}sq/i.test(title(p)) && p.stockStatus === 'instock')) {
    const x1 = visible.filter((p) => /venu.{0,4}x1/i.test(title(p)) && !/רצועה|band|strap/i.test(title(p)));
    return x1.length ? answer('store-meaning', inStockFirst(x1)) : null;
  }
  return null;
}

/* ------------------------------------------------------------------ the guard */

/**
 * engine() runs the module's search and resolves to its result with every match; products are the module's catalog.
 */
export async function guardGarminSearch({ query, products, profile, engine }) {
  if (typeof query !== 'string' || !query.trim() || query.length > 300 || !Array.isArray(products)) return engine();
  const visible = products.filter((p) => sellable(p, profile));
  const typed = normalize(query);
  const intended = meant(typed, visible);
  if (intended) return intended;
  // The engine reads the search in the catalog's spelling ("פניקס 6" → "fenix 6", "forerunner55" → "forerunner 55").
  const canonical = canonicalQuery(query), search = () => (canonical && canonical !== typed ? engine(canonical) : engine());
  // "שעון ספורט" finds only titles holding those words; the best-selling watches (Instinct 3 Tactical, Forerunner 165/265)
  // join the list, and orderForShoppers puts one of each model first.
  if (isBroadWatchQuery(query)) {
    const result = await search(), have = new Set(result.matches.map((p) => String(p.id)));
    const extra = bestSellerPicks(visible).filter((p) => !have.has(String(p.id)));
    return extra.length ? { ...result, matches: [...result.matches, ...extra], total: result.matches.length + extra.length } : result;
  }
  // A women's watch search shows the Lily 2 Active, which the store does not list under its women's category (07.12).
  if (isWomenWatchQuery(query)) {
    // Then the store's women's category ("שעונים חכמים לנשים") in the engine's order, then whatever else the engine found.
    const result = await search(), order = new Map(result.matches.map((p, i) => [String(p.id), i]));
    const lily = inStockFirst(visible.filter(isLilyWatch));
    const category = visible.filter((p) => !isLilyWatch(p) && (p.categories || []).some((c) => /נשים/.test(String(c?.name ?? c))))
      .map((p, i) => ({ p, i, at: order.get(String(p.id)) ?? Infinity })).sort((a, b) => a.at - b.at || (b.p.stockStatus === 'instock') - (a.p.stockStatus === 'instock') || a.i - b.i).map((x) => x.p);
    const lead = [...lily, ...category], led = new Set(lead.map((p) => String(p.id)));
    if (!lead.length) return result;
    const matches = [...lead, ...result.matches.filter((p) => !led.has(String(p.id)))];
    return { ...result, status: 'matched', message: null, matches, total: matches.length };
  }
  // A product's own title (autocomplete pick, a name pasted from the site) is the engine's title match.
  if (visible.some((p) => normalize(p.title) === typed)) return engine();
  // A title that carries every word typed: the shopper may well mean that product ("מעמד תיקון" is not a repair request).
  const words = typed.split(' ').filter(Boolean);
  const named = () => visible.some((p) => { const title = normalize(p.title); return words.every((w) => title.includes(w)); });

  if (isPartNumber(query)) {
    const found = findByPartNumber(query, visible);
    if (found.length) return answer('part-number', inStockFirst(found));
    return named() ? search() : answer('part-number', [], 'לא נמצא באתר מוצר עם המק"ט הזה.');
  }
  if (isForeignCode(query)) {
    const found = findByPartNumber(query, visible);
    if (found.length) return answer('part-number', inStockFirst(found));
    return named() ? search() : answer('part-number', [], 'לא נמצא באתר מוצר עם המק"ט הזה.');
  }
  if (looksLikeGarminServiceQuery(query) && !named()) {
    return answer('service-query', [], 'זו שאלת שירות. כדאי לפנות לשירות הלקוחות של גארמין ישראל.');
  }
  if (HEART_STRAP_QUERY.test(typed)) {
    const result = await search(), found = result.matches.filter(isHeartStrap);
    if (found.length) return { ...result, matches: found, total: found.length };
    // The engine answered with watches sold "with a strap" and no heart-rate strap at all ("רצועת מד דופק", 29.11).
    const straps = visible.filter(isHeartStrap);
    return straps.length ? answer('store-meaning', inStockFirst(straps)) : result;
  }
  const wanted = parseBandQuery(query);
  if (!wanted) return search();
  const bands = visible.filter(isWatchBand);
  if (!wanted.unknown.length) {
    const decided = bandAnswer(wanted, bands);
    if (decided) return decided;
  }
  // Words or a model the table does not know: the engine searches, and only watch bands it verified may be shown.
  const result = await search();
  const unverified = result.metadata?.closestFallback && wanted.family;
  const matches = unverified ? [] : result.matches.filter(isWatchBand);
  return { ...result, matches, total: matches.length, status: matches.length ? result.status : 'empty',
    message: matches.length ? result.message : 'לא נמצאה באתר רצועה שמתאימה לחיפוש.',
    metadata: { ...result.metadata, bandsOnly: true } };
}

/* ------------------------------------------------------------------ typing suggestions (07.12.2026) */

// Autocomplete goes through the same store rules as search (Hebrew series spellings, store answers, bands, best sellers,
// Lily for women). While a word is still being typed the engine matched it loosely: "end" showed Edge and Instinct,
// "li" a Descent, "ma" Forerunner 265 (its description), "שעון ס" nothing. Products whose title has a word starting
// with each typed word now lead. A number is a whole model number: "4" is not "41mm", "265" is also "265s".
// tiers ranks them by the word the last one completes, most common in the catalog first ("ci" → Cirqa before Citron).
const DECIDED = new Set(['store-meaning', 'part-number', 'band-guide', 'service-query']);
const startsWord = (typed, word) => (/^\d+$/.test(typed) ? word === typed || (word.startsWith(typed) && /^[a-z]+$/.test(word.slice(typed.length))) : word.startsWith(typed));
export async function guardGarminSuggest({ query, products, profile, suggest }) {
  const result = await guardGarminSearch({ query, products, profile, engine: (q = query) => suggest(q) });
  if (!Array.isArray(products) || DECIDED.has(result.metadata?.phase) || result.metadata?.bandsOnly || isBroadWatchQuery(query) || isWomenWatchQuery(query)) return result;
  const visible = products.filter((p) => sellable(p, profile)).map((p) => ({ p, t: titleWords(p.title) }));
  const startsTitle = (words) => {
    if (!words.length || words.join('').length < 2) return [];
    const last = words.at(-1), head = words.slice(0, -1);
    return visible.filter(({ t }) => head.every((w) => t.some((x) => startsWord(w, x))) && t.some((x) => startsWord(last, x)))
      .map(({ p, t }) => ({ p, completes: t.filter((x) => startsWord(last, x)) }));
  };
  // A title pasted from an older page ("forerunner® 965 | 47mm") is read without its last words until titles match.
  let hits = startsTitle(normalize(query).split(' ').filter(Boolean));
  for (let words = canonicalQuery(query).split(' ').filter(Boolean); !hits.length && words.length >= 2; words = words.slice(0, -1)) hits = startsTitle(words);
  if (!hits.length) return result;
  const freq = new Map();
  for (const h of hits) for (const w of new Set(h.completes)) freq.set(w, (freq.get(w) || 0) + 1);
  // The word exactly as typed first ("fenix e" is the fēnix E, not "Edition"), then the most common completion.
  const typedLast = normalize(query).split(' ').filter(Boolean).at(-1);
  const words = [...freq.keys()].sort((a, b) => (b === typedLast) - (a === typedLast) || freq.get(b) - freq.get(a) || a.length - b.length), rank = new Map(words.map((w, i) => [w, i]));
  const order = new Map(result.matches.map((p, i) => [String(p.id), i])), at = (p) => order.get(String(p.id)) ?? Infinity;
  const tiers = new Map();
  // A model number is one tier: "7" and "7x" are both the fēnix 7 family.
  const lead = hits.map((h, i) => ({ p: h.p, i, tier: /^\d+$/.test(typedLast) ? 0 : Math.min(...h.completes.map((w) => rank.get(w))) }))
    .sort((a, b) => a.tier - b.tier || at(a.p) - at(b.p) || a.i - b.i).slice(0, 60)
    .map((x) => { tiers.set(String(x.p.id), x.tier); return x.p; });
  const led = new Set(lead.map((p) => String(p.id)));
  // One row per title, as the engine's suggestions: the catalog carries some bands under several ids.
  const titles = new Set(), matches = [...lead, ...result.matches.filter((p) => !led.has(String(p.id)))]
    .filter((p) => { const t = normalize(p.title); if (titles.has(t)) return false; titles.add(t); return true; });
  return { ...result, status: 'matched', message: null, matches, total: matches.length, tiers };
}
