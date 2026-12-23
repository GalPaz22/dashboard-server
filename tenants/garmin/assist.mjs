// What Garmin Israel told us its shoppers mean, resolved before the model runs: service questions get the store's own
// facts and page links; product words the search read wrongly ("Bicep", "venu sq 2", "Ciriqa", "UltraFit 22",
// "מחשב צלילה") get the products themselves. From the store's review of 29.11.2026.
import { parseBandQuery, bandsFor, bandSpec, isWatchBand, bandMaterial, bandHasColour, describeBand, COLOURS, MATERIALS } from './search-guard.mjs';
import { TOPICS, PAGES, manualAnswer } from './knowledge.mjs';

/* ------------------------------------------------------------------ spellings */

// Ways shoppers wrote a series name that match no title in the catalog.
const SPELLINGS = [
  [/(?<![a-z])(ciriqa|circa|circka|cirka|cirqua|cirqe|sirqa|siriqa|cirq)(?![a-z])/gi, 'Cirqa'],
  [/(?<![א-ת])(סירקה|סרקה|צירקה|סירקא|סירקל|צרקה)(?![א-ת])/g, 'Cirqa'],
  [/(?<![a-z])(vinyl|vinu|venus|venue|vanue|vanu)(?=[\s-]*(\d|sq|x1))/gi, 'Venu'],
  [/(?<![a-z])decent(?![a-z])/gi, 'Descent'],
  [/(?<![a-z])eipx(?![a-z])/gi, 'epix'],
  [/(?<![a-z])instict(?![a-z])/gi, 'Instinct'],
  [/(?<![a-z])felix(?![a-z])/gi, 'fenix'],
];
export function canonicalGarminQuery(query) {
  return SPELLINGS.reduce((text, [pattern, name]) => text.replace(pattern, name), String(query || ''));
}

/* ------------------------------------------------------------------ intents */

const clean = (text) => canonicalGarminQuery(text).replace(/[®™"'׳״`?!.,:()]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

const SERVICE = [
  ['screen_protector', /(מגן|מגני|מדבקת|מדבקות)( ה)? ?(ל)?מסך|(מגן|מגני) (מ)?זכוכית|הגנת מסך|הגנה (ל|על ה)מסך|screen ?(protector|guard)|tempered glass/],
  ['unlisted', /טרייד|trade[\s-]?in|buy ?me|ביימי|שובר|תווי (קניה|קנייה|שי)|gift ?card|neuro ?brave|nuro ?brave|חבילה טיפולית|תוכנית טיפולים|מועדון|לארגונים|מתי (זה |הוא |היא )?(יחזור|תחזור|חוזר|חוזרת)/],
  ['status', /סטטוס|מצב ה?(תיקון|קריאה)|קריאת שירות/],
  ['cancel', /ביטול|לבטל|החזרה|להחזיר|החזרת (ה)?(מוצר|שעון|הזמנה)|זיכוי/],
  ['warranty', /אחריות|warranty|רישום (ה)?מוצר/],
  ['repair', /(?<!מעמד )תיקון|לתקן|תקלה|מעבדה|החלפת (ה)?(סוללה|סוללות|בטריה|בטרייה)|נשבר|סדוק|לא נדלק|לא נטען|לא מגיב|תקוע|קפוא|עדכון (ה)?(שעון|תוכנה|גרסה)|הסוללה (נגמרת|מתרוקנת)/],
  ['maps', /(התקנת|התקנה של|להתקין|עדכון) ?(ה)?מפ(ה|ות)/],
  ['shipping', /משלוח|שליח|איסוף עצמי|נקודת איסוף|נקודות איסוף|shipping|delivery|זמן אספקה|מתי (זה )?(יגיע|מגיע)/],
  ['branches', /סניף|סניפ|חנויות|חנות (פיזית|גארמין|גרמין)|איפה (אפשר|ניתן) (לקנות|לראות|למדוד|לנסות)|שעות (ה)?(פתיחה|פעילות)|נקוד(ת|ות) מכירה/],
  ['contact', /שירות (ה)?לקוחות|ואטסאפ|וואטסאפ|whatsapp|נציג|ליצור קשר|צור קשר/],
];
const MANUAL = /הוראות|מדריך (למשתמש|הפעלה|בעברית)|^מדריך|חוברת|(user |owner'?s? )?manual|user guide|איך (מפעילים|משתמשים ב)/;

export function serviceTopics(text) {
  const t = clean(text);
  const found = SERVICE.filter(([, pattern]) => pattern.test(t)).map(([name]) => name);
  // A protector question mentions the shop or its branches in passing; one topic answers it.
  return found.includes('screen_protector') ? ['screen_protector'] : found.slice(0, 2);
}
export const isManualQuestion = (text) => MANUAL.test(clean(text));

const STRAP = /רצוע|strap|band(?![a-z])/;
const ARM = /(?<![a-z])biceps?(?![a-z])|בי?י?ספ|זרוע/;
const HEART = /(רצוע(ה|ת|ות)|חגור(ה|ת|ות))( (ה)?(מד|ניטור))? ?(ה)?(דופק|חזה)|^(ה)?חגור(ה|ת|ות)( (ל)?דופק)?$|חגורת|(?<![a-z])hrm|chest strap|heart ?rate strap|^(מד|חיישן) דופק( חזה)?$/;
const BRACELET = /^צמיד(י)?( (חכם|כושר|בריאות|ספורט|פעילות|גארמין|גרמין))*$/;
const SQUARE = /venu ?sq|ו?וניו ?sq|(?<![a-z])sq ?2(?![0-9])|מרובע|square/;
const DIVE = /צליל(ה|ת)|צולל|מחשב(ון|י)? צליל|(?<![a-z])(dive|diver|diving|descent)(?![a-z])|דיסנט|דסנט/;
// A particular Descent model or its transmitter is an ordinary search.
const DIVE_MODEL = /(?<![a-z0-9])(g1|g2|mk ?[123]i?s?|t1|t2)(?![a-z0-9])|משדר|transceiver/;

export function productIntent(text) {
  const t = clean(text);
  if (!t) return null;
  if (ARM.test(t)) return 'cirqa-armband';
  if (/cirqa/.test(t)) return STRAP.test(t) ? 'cirqa-strap' : 'cirqa';
  if (HEART.test(t)) return 'heart-strap';
  if (SQUARE.test(t)) return 'square';
  if (DIVE.test(t) && !DIVE_MODEL.test(t)) return 'dive';
  if (BRACELET.test(t)) return 'bracelet';
  return null;
}

/* ------------------------------------------------------------------ products */

const inStock = (p) => (p.stockStatus || p.stock_status) === 'instock';
const split = (rows) => [rows.filter(inStock), rows.filter((p) => !inStock(p))];
const title = (p) => ({ title: p.name, categories: [p.category, p.categories].flat().filter(Boolean).map((c) => String(c?.name ?? c)) });
const link = (id, name, url, note, price = null) => ({ id: `page-${id}`, name, url, note, price });
const priced = (p, note) => link(`product-${p.id}`, p.name, p.url, note, p.price);

async function cirqa(kind, find) {
  const rows = await find({ name: /cirqa/i });
  const [bands, bandsOut] = split(rows.filter((p) => /^צמיד/.test(p.name)));
  const [wrist, wristOut] = split(rows.filter((p) => /^רצועה/.test(p.name)));
  const [arm, armOut] = split(rows.filter((p) => /^רצועת זרוע/.test(p.name)));
  const about = 'Cirqa™ הוא צמיד הבריאות של Garmin: ללא מסך, ללא מנוי, למעקב בריאות, שינה ופעילות, במידות S-M ו-L-XL.';
  const straps = link('cirqa-straps', 'כל הרצועות ל-Cirqa', 'https://www.garmin.co.il/product-category/cirqa_rplcmnt_bands/', null);
  if (kind === 'cirqa') return { facts: about, products: bands.slice(0, 8), soldOut: bandsOut, pages: [] };
  if (kind === 'cirqa-strap') {
    return {
      facts: `${about} רצועות לפרק היד ל-Cirqa ורצועת זרוע (לענידה על הזרוע, במקום על פרק היד).${arm.length ? '' : ' רצועת הזרוע אזלה כרגע באתר.'}${wrist.length ? '' : ' רצועות פרק היד אזלו כרגע באתר.'}`,
      products: [...arm, ...wrist].slice(0, 8), soldOut: [...armOut, ...wristOut], pages: [straps],
    };
  }
  return {
    facts: `הכוונה לרצועת זרוע ל-Cirqa: רצועה שעונדים את צמיד Cirqa איתה על הזרוע במקום על פרק היד. ${arm.length ? 'היא זמינה באתר.' : `היא אזלה כרגע באתר (${armOut[0] ? `${armOut[0].price} ₪, ` : ''}אפשר להירשם לעדכון בעמוד המוצר). אמור זאת במשפט הראשון, והצג את צמידי Cirqa שבמלאי.`} ${about}`,
    products: (arm.length ? [...arm, ...bands] : bands).slice(0, 8), soldOut: armOut,
    pages: arm.length ? [straps] : [...armOut.slice(0, 2).map((p) => priced(p, 'אזל כרגע · אפשר להירשם לעדכון')), straps],
  };
}

async function bracelet(find) {
  const rows = await find({ name: /^צמיד/ });
  const [stock, out] = split(rows.filter((p) => /cirqa|vivosmart|vivofit/i.test(p.name)));
  stock.sort((a, b) => /cirqa/i.test(b.name) - /cirqa/i.test(a.name));
  return {
    facts: 'צמידים של Garmin: Cirqa™ הוא צמיד הבריאות החדש, ללא מסך וללא מנוי; vívosmart 5 הוא צמיד כושר עם מסך. הצג קודם את Cirqa ואמור במשפט את ההבדל.',
    products: [...stock.filter((p) => /cirqa/i.test(p.name)).slice(0, 5), ...stock.filter((p) => !/cirqa/i.test(p.name)).slice(0, 3)], soldOut: out, pages: [],
  };
}

async function heartStraps(find) {
  const rows = await find({ name: /^\s*(רצועת דופק|HRM)/i });
  const [stock, out] = split(rows);
  return {
    facts: `הכוונה לרצועת דופק (חיישן דופק שעונדים על החזה). הצג רק רצועות דופק, לא שעונים ולא חבילות.${out.length ? ` אזלו כרגע: ${out.map((p) => p.name).join('; ')}.` : ''}`,
    products: stock, soldOut: out, pages: [],
  };
}

async function square(find) {
  const rows = await find({ name: /venu.{0,4}(sq|x1)/i });
  const [stock] = split(rows);
  const old = stock.filter((p) => /sq/i.test(p.name)), x1 = stock.filter((p) => /x1/i.test(p.name));
  if (!x1.length) return null;
  return {
    facts: `${old.length ? '' : 'Venu Sq ו-Venu Sq 2 הם דגמים ישנים ואהובים עם מסך מרובע, שאינם נמכרים עוד באתר. '}ההמלצה הנכונה למי שמחפש שעון מרובע היא Venu X1: מסך AMOLED מלבני-מרובע גדול של 2 אינץ', עדשת ספיר, גוף דק מאוד. הצג רק את Venu X1 (ולא שעונים עגולים).`,
    products: [...old, ...x1], soldOut: [], pages: [],
  };
}

const NEW_WITHIN_MS = 180 * 24 * 60 * 60 * 1000;
// One row per case size, the cheapest first: three colours of one size say nothing new.
const perSize = (list, count) => {
  const sizes = new Map();
  for (const p of [...list].sort((a, b) => (a.price || 0) - (b.price || 0))) { const size = p.name.match(/(\d{2}) ?mm/)?.[1] || p.name; if (!sizes.has(size)) sizes.set(size, p); }
  return ['47', '51', '43'].map((s) => sizes.get(s)).filter(Boolean).slice(0, count);
};
async function dive(find, now) {
  const rows = await find({ name: /descent|f[eē]nix[^0-9a-z]{0,4}(8|9)(?![0-9a-z])/i });
  const computers = rows.filter((p) => /descent/i.test(p.name) && /שעון|מחשב/.test(p.name));
  const [descent, descentOut] = split(computers);
  // A dive computer listed in the last months and not on sale yet is news, not a sold-out leftover.
  const fresh = descentOut.filter((p) => p.date_created && now - Date.parse(p.date_created) < NEW_WITHIN_MS);
  const [fenix] = split(rows.filter((p) => /f[eē]nix/i.test(p.name) && !/inreach|microled|pro/i.test(p.name)));
  const nine = perSize(fenix.filter((p) => /f[eē]nix[^0-9a-z]{0,4}9(?![0-9a-z])/i.test(p.name)), 2), eight = perSize(fenix.filter((p) => /f[eē]nix[^0-9a-z]{0,4}8(?![0-9a-z])/i.test(p.name)), 2);
  return {
    facts: `צלילה ב-Garmin: מחשבי הצלילה הייעודיים הם סדרת Descent.${fresh.length ? ` מחשב צלילה חדש: ${fresh.map((p) => `${p.name} (${p.price} ₪), שעדיין לא ניתן לרכוש באתר ואפשר להירשם לעדכון בעמוד המוצר`).join('; ')}. הזכר אותו; הוא מוצג ככפתור מתחת לתשובה.` : ''} גם fēnix 9 ו-fēnix 8 מתאימים לצלילה: דירוג צלילה ל-40 מטר וכפתורים אטומים. הצג את Descent שבמלאי וגם דגמי fēnix 9 ו-fēnix 8 מהרשימה.`,
    products: [...descent, ...nine, ...eight], soldOut: descentOut, showAll: true,
    pages: fresh.map((p) => priced(p, 'חדש · עדיין לא זמין לרכישה באתר')),
  };
}

// The watch a shopper named, with or without a band word ("יש לי את האינסטינקט 2", "לפניקס 7").
const watchIn = (text) => {
  const named = parseBandQuery(`רצועה ${String(text || '').replace(/(^| )(לה|ה)(?=פ|א|ו|פור)/g, '$1')}`);
  return named?.family ? named : null;
};
const isBandTalk = (text) => !!parseBandQuery(text)
  || (/רצוע|strap|strep|(?<![a-z])bands?(?![a-z])/i.test(text || '') && !/cirqa|heart|armband/.test(productIntent(text) || '') && !/שינה|index/i.test(text || ''));

const BANDS_PAGE = () => link('watch-bands', 'כל הרצועות לשעוני Garmin', 'https://www.garmin.co.il/product-category/accessories-for-garmin-watches/garmin-bands/', null);
const SYSTEM_NAME = { quickfit: 'QuickFit', quickrelease: 'Quick Release', lily: 'Lily' };
// The ones in the colour or material asked for, when there are such; otherwise all of them, and the reply says so.
const preferred = (list, wanted) => {
  const notes = [];
  let kept = list;
  for (const [asked, test, what] of [
    [wanted.colours?.length, (p) => wanted.colours.some((c) => bandHasColour(p, c)), 'בצבע'],
    [wanted.material, (p) => bandMaterial(p) === wanted.material, 'בחומר'],
  ]) {
    if (!asked) continue;
    const only = kept.filter(test);
    if (only.length) { kept = only; notes.push(`הרצועות שברשימה הן ${what} שביקש: פתח בכן ברור.`); } else notes.push(`אין כרגע במלאי רצועה מתאימה ${what} שביקש: אמור זאת, והצג את אלה שכן מתאימות.`);
  }
  return { kept, notes };
};
// One of each width in turn: a series with two widths must not fill the list with one of them.
const everyWidth = (list) => {
  const groups = new Map();
  for (const p of list) { const w = bandSpec(p.name).width; if (!groups.has(w)) groups.set(w, []); groups.get(w).push(p); }
  const lists = [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group), out = [];
  for (let i = 0; out.length < list.length; i++) for (const group of lists) if (group[i]) out.push(group[i]);
  return out;
};
const bandRows = async (find) => split((await find({ name: /רצועה|רצועת|strap|quickfit|quick release|lily/i }, { sku: 1, 'attributes.name': 1, 'attributes.options': 1 })).filter((p) => isWatchBand(title(p))).map(describeBand));

/** Bands for what is known: the watch decides which fit; without one, the width or system asked for. */
async function bandsOffer(wanted, find) {
  const [stock, out] = await bandRows(find);
  if (wanted.family) {
    const fits = bandsFor(wanted);
    if (!fits) return null;
    const match = stock.filter((p) => { const s = bandSpec(p.name); return fits.some(([system, width]) => s.system === system && s.width === width && (!wanted.width || width === wanted.width)); });
    const takes = fits.map(([s, w]) => `${SYSTEM_NAME[s]} ${w} מ"מ`).join(' או ');
    const { kept, notes } = preferred(match, wanted);
    if (new Set(kept.map((p) => bandSpec(p.name).width)).size > 1) notes.push('יש יותר מרוחב אחד: אמור איזה רוחב מתאים לאיזה גודל ושאל איזה דגם בדיוק יש ללקוח.');
    return {
      facts: [`לשעון שהלקוח ציין מתאימות רצועות ${takes}. ${match.length ? 'הצג רק רצועות מהרשימה; אל תציע רוחב אחר, אל תציע שעון חדש ואל תשאל אם התכוון לשעון.' : 'אין כרגע רצועה כזו במלאי באתר: אמור זאת, הפנה לעמוד הרצועות או לסניף, ואל תציע רוחב אחר ולא שעון חדש.'}`, ...notes].join(' '),
      products: everyWidth(kept).slice(0, 10), soldOut: [], pages: [BANDS_PAGE()], textOnly: !match.length,
    };
  }
  const bySystem = (p) => { const s = bandSpec(p.name); return wanted.system === 'ultrafit' ? s.ultrafit : !wanted.system || s.system === wanted.system; };
  const exact = stock.filter((p) => bySystem(p) && (!wanted.width || bandSpec(p.name).width === wanted.width));
  if (exact.length) {
    const { kept, notes } = preferred(exact, wanted);
    return { facts: ['אלה הרצועות שבמלאי שמתאימות לבקשה. הרוחב תלוי בדגם השעון: שאל איזה שעון יש ללקוח.', ...notes].join(' '), products: kept.slice(0, 10), soldOut: [], pages: [BANDS_PAGE()] };
  }
  const sameSystem = wanted.system ? stock.filter(bySystem) : [], sameWidth = wanted.width ? stock.filter((p) => bandSpec(p.name).width === wanted.width) : [];
  const widths = [...new Set([...sameSystem, ...out.filter(bySystem)].map((p) => bandSpec(p.name).width).filter(Boolean))].sort((a, b) => a - b);
  const asked = [wanted.system && { ultrafit: 'UltraFit', quickfit: 'QuickFit', quickrelease: 'Quick Release' }[wanted.system], wanted.width && `${wanted.width} מ"מ`].filter(Boolean).join(' ');
  return {
    facts: `אין באתר כרגע רצועת ${asked} במלאי.${wanted.system && widths.length ? ` רצועות ${asked.split(' ')[0]} קיימות ברוחב ${widths.join(', ')} מ"מ בלבד.` : ''} אמור זאת, הצג את מה שברשימה והסבר במה הוא שונה, ושאל איזה שעון יש ללקוח. אל תציע שעון חדש.`,
    products: [...sameSystem.slice(0, 5), ...sameWidth.slice(0, 5)], soldOut: [], pages: [BANDS_PAGE()], textOnly: !sameSystem.length && !sameWidth.length,
  };
}

// Bands asked by width, system or material, with the watch named now or earlier ("UltraFit Nylon Straps 22",
// "רצועה שחורה" after "רצועה ל-Venu 3"), and a watch named in a conversation about bands.
async function bandChoice(text, context, find) {
  const own = parseBandQuery(text);
  const aboutBands = context.some(isBandTalk);
  const watch = watchIn(text) || (own && aboutBands && !own.width && !own.system ? context.map(watchIn).find(Boolean) : null);
  const wanted = own ? (own.family ? own : watch ? { ...own, family: watch.family, model: watch.model, size: watch.size } : own)
    : aboutBands && watch ? watch : null;
  if (!wanted) return null;
  if (!wanted.family && !wanted.width && !wanted.system) return null;
  return bandsOffer(wanted, find);
}

/* ------------------------------------------------------------------ short answers */

// "XL", "שחור", "22 מ״מ", "זול יותר": a reply that narrows what was already asked and names no product of its own.
// Read alone, "XL" after a watch-strap search was answered with a heart-rate strap in size M-XL (29.11).
const LARGE = /^(xl|xxl|l|l[\/-]xl|large|long|גדול|גדולה|ארוך|ארוכה)$/;
const SMALL = /^(xxs|xs|s|xs[\/-]s|s[\/-]m|small|short|קטן|קטנה|קצר|קצרה)$/;
const MIDDLE = /^(m|m[\/-]l|m[\/-]xl|medium|בינוני|בינונית)$/;
const CHEAP = /^(זול|זולה|זולים|זולות|בזול)$/;
const DEARER = /^(יקר|יקרה|איכותי|איכותית)$/;
const FILLER = /^(מידה|במידה|מידת|גודל|בגודל|צבע|בצבע|רוחב|ברוחב|אורך|באורך|mm|את|ה|אני|צריך|צריכה|רוצה|מחפש|מחפשת|יש|רק|בבקשה|כן|לא|של|עם|ב|ל|יד|ליד|לי|אפשר|זה|הכוונה|יותר|הכי|משהו|אחד|אחת|size|color)$/;

export function refinement(text) {
  const words = clean(text).replace(/(^| )מ ?מ(?= |$)/g, '$1mm').replace(/(\d)(mm)/g, '$1 mm').split(' ').filter(Boolean);
  if (!words.length || words.length > 6) return null;
  const asked = { size: null, colours: [], material: null, width: null, price: null };
  let found = false;
  for (const word of words) {
    const bare = word.replace(/^[הוב](?=[א-ת]{3})/, '');
    const is = (pattern) => pattern.test(word) || pattern.test(bare);
    const colour = COLOURS.find((c) => is(c.words)), material = MATERIALS.find((m) => is(m.words));
    if (is(LARGE)) asked.size = 'large';
    else if (is(SMALL)) asked.size = 'small';
    else if (is(MIDDLE)) asked.size = 'middle';
    else if (is(CHEAP)) asked.price = 'cheap';
    else if (is(DEARER)) asked.price = 'dear';
    else if (/^(14|18|20|22|24|26)$/.test(word)) asked.width = Number(word);
    else if (colour) asked.colours.push(colour);
    else if (material) asked.material = material;
    else if (FILLER.test(word)) continue;
    else return null;
    found = true;
  }
  return found ? asked : null;
}

// The size as the store writes it in a product's name.
const SIZED = { large: /L-XL|M-XL|Long(?![a-z])|ארוכה/, small: /S-M|XS-S|Short|קצרה/, middle: /S-M|M-XL/ };
const bySize = (list, size) => (size ? list.filter((p) => SIZED[size].test(p.name)) : []);
const byPrice = (list, price) => (price ? [...list].sort((a, b) => (price === 'cheap' ? 1 : -1) * ((a.price || 0) - (b.price || 0))) : list);

// What the reply narrows: the newest earlier text that is more than a short answer itself.
const topicOf = (context) => context.find((t) => t && !refinement(t) && !/^(כן|לא|תודה|אוקיי|ok|okay)$/i.test(String(t).trim()));
// A conversation about bands may have gone on to name the watch ("יש לי את האינסטינקט 2").
const bandTopic = (context) => {
  for (const t of context) {
    if (refinement(t)) continue;
    if (isBandTalk(t)) return t;
    if (!watchIn(t)) return null;
  }
  return null;
};

async function narrow(text, asked, context, find) {
  const said = `"${String(text).trim()}"`;
  const strapTopic = bandTopic(context);
  const topic = strapTopic || topicOf(context);
  if (!topic) return null;
  const lead = `${said} היא תשובה קצרה שמצמצמת את מה שהלקוח כבר ביקש: "${topic}". ענה רק בהקשר הזה ואל תעבור לסוג מוצר אחר.`;
  const intent = productIntent(topic);
  if (intent === 'heart-strap' || intent?.startsWith('cirqa')) {
    const base = intent === 'heart-strap' ? await heartStraps(find) : await cirqa(intent, find);
    const sized = bySize(base.products, asked.size), coloured = preferred(sized.length ? sized : base.products, { colours: asked.colours });
    const missing = asked.size && !sized.length ? ' אין במלאי את המידה שביקש: אמור זאת והצג את מה שכן יש, עם המידות.' : '';
    return { ...base, kind: 'narrow', facts: `${lead} ${base.facts}${missing} ${coloured.notes.join(' ')}`.trim(), products: byPrice(coloured.kept, asked.price) };
  }
  if (strapTopic) {
    const watch = [text, ...context].map(watchIn).find(Boolean);
    const own = parseBandQuery(strapTopic) || {};
    const wanted = {
      ...own, ...(watch ? { family: watch.family, model: watch.model, size: watch.size } : {}),
      width: asked.width || own.width || null, colours: asked.colours.length ? asked.colours : own.colours || [], material: asked.material || own.material || null,
    };
    if (!wanted.family && !wanted.width && !wanted.system) {
      return { kind: 'narrow', facts: `${lead} מדובר ברצועה לשעון. כדי להתאים צריך לדעת איזה שעון Garmin יש ללקוח: שאל על כך בלבד.`, products: [], soldOut: [], pages: [BANDS_PAGE()], textOnly: true };
    }
    const offer = await bandsOffer(wanted, find);
    if (!offer) return null;
    const sized = bySize(offer.products, asked.size);
    const size = !asked.size ? ''
      : sized.length ? ` יש רצועות באורך או במידה שביקש: הצג אותן קודם.`
        : ' זו מידה לרצועת השעון, לא לרצועת דופק. בשמות הרצועות המתאימות באתר לא מצוינת מידה כזו: אמור זאת בפשטות, הצג את הרצועות שמתאימות לשעון והמלץ למדוד בסניף. אל תמציא היקף יד או אורך.';
    return { ...offer, kind: 'narrow', facts: `${lead} ${offer.facts}${size}`, products: byPrice(sized.length ? sized : offer.products, asked.price) };
  }
  return { kind: 'narrow', facts: `${lead} חפש את אותו סוג מוצר עם התוספת הזו; אם אין כזה, אמור זאת בפשטות.`, products: [], soldOut: [], pages: [], noteOnly: true };
}

// Asked for and not sold at all. The model, told only that, still filled the screen with trainer bikes and pedals.
const NOT_SOLD = /^((ה)?קסד(ה|ות)( (ל)?(אופניים|רכיבה))?|helmet|ear ?warmer|מחמם אוזניי?ם)$/;

/* ------------------------------------------------------------------ the assist */

/**
 * `text` is what the shopper typed now (a message, or the search that opened the chat); `context` is what they typed
 * before in this conversation, newest first. `find(filter)` reads catalog rows that may be offered to shoppers.
 * Returns null when the ordinary search should answer.
 */
export async function garminAssist({ text, context = [] }, { find, now = Date.now() } = {}) {
  if (!String(text || '').trim()) return null;
  if (isManualQuestion(text)) {
    const answer = manualAnswer([text, ...context]);
    return { kind: 'manual', facts: answer.facts, pages: answer.pages.slice(0, 3), products: [], soldOut: [], textOnly: true };
  }
  const topics = serviceTopics(text);
  if (topics.length) {
    return {
      kind: topics.join('+'),
      facts: topics.map((t) => TOPICS[t].facts).join('\n\n'),
      pages: [...new Map(topics.flatMap((t) => TOPICS[t].pages).map((p) => [p.id, p])).values()].slice(0, 3),
      products: [], soldOut: [], textOnly: true,
    };
  }
  if (NOT_SOLD.test(clean(text)) && !(await find({ name: /קסדה|helmet|warmer|מחמם/i })).length) {
    return { kind: 'not-sold', facts: `"${String(text).trim()}" לא נמכר באתר Garmin. אמור זאת במשפט אחד ושאל אם לעזור בשעון, במחשבון רכיבה או באביזר של Garmin. אל תציג מוצרים.`, pages: [], products: [], soldOut: [], textOnly: true };
  }
  let intent = productIntent(text);
  // "Bicep" and then "Circa": the second word names the product whose arm strap they asked for.
  if (intent === 'cirqa' && context.slice(0, 2).some((t) => productIntent(t) === 'cirqa-armband')) intent = 'cirqa-armband';
  // "רצועת" and then "דופק".
  if (!intent && /^(ה)?(דופק|חזה)$/.test(clean(text)) && /רצוע|חגור|strap/.test(clean(context[0] || ''))) intent = 'heart-strap';
  const asked = !intent && refinement(text);
  if (asked) {
    const narrowed = await narrow(text, asked, context, find);
    if (narrowed) return { textOnly: false, ...narrowed };
  }
  let found = null;
  if (intent?.startsWith('cirqa')) found = await cirqa(intent, find);
  else if (intent === 'bracelet') found = context.some((t) => /cirqa/i.test(canonicalGarminQuery(t))) ? await cirqa('cirqa', find) : await bracelet(find);
  else if (intent === 'heart-strap') found = await heartStraps(find);
  else if (intent === 'square') found = await square(find);
  else if (intent === 'dive') found = await dive(find, now);
  else found = await bandChoice(text, context, find);
  if (!found || (!found.products.length && !found.pages.length)) return null;
  return { kind: intent || 'bands', textOnly: false, ...found };
}

export { PAGES, TOPICS };
