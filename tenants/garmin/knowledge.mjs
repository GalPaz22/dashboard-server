// Garmin Israel's customer-service knowledge for the concierge, copied from the store's own pages on 29.11.2026
// (garmin.co.il/service, /shipment, /branches, /warranty, /maps, /cancel-order, /questions-answer, /manual) and, for
// screen protectors, from the store's answer to us the same day. Until then every service question got "אין לי את
// המידע" and "סניפים" was answered "אנחנו חנות אונליין ואין לנו סניפים".
// Manuals are re-read from the store's manual page in the background, so new models appear without a deploy; the
// snapshot beside this file answers until the first read and whenever the page cannot be read.
import { readFileSync } from 'node:fs';

const SITE = 'https://www.garmin.co.il';
const page = (id, name, url, note = null) => ({ id: `page-${id}`, name, url, note });

export const PAGES = {
  shipping: page('shipment', 'משלוחים ואיסוף – כל הפרטים', `${SITE}/shipment/`),
  branches: page('branches', 'סניפי רשת Garmin – כתובות ושעות', `${SITE}/branches/`),
  service: page('service', 'שירות לקוחות Garmin', `${SITE}/service/`),
  contact: page('contact', 'פנייה לשירות הלקוחות', `${SITE}/contact-new/`),
  whatsapp: page('whatsapp', 'WhatsApp לשירות הלקוחות', 'https://wa.me/972732446060', 'א׳–ה׳ 9:00–17:00'),
  manuals: page('manuals', 'כל הוראות ההפעלה בעברית', `${SITE}/manual/`),
  warranty: page('warranty', 'רישום אחריות למוצר', `${SITE}/warranty/`),
  dropOff: page('drop-off', 'נקודות מסירה לתיקון', `${SITE}/drop-off/`),
  status: page('service-status', 'בדיקת סטטוס תיקון', `${SITE}/service_status/`),
  cancel: page('cancel-order', 'טופס ביטול עסקה', `${SITE}/cancel-order/`),
  maps: page('maps', 'התקנת מפות טופוגרפיות', `${SITE}/maps/`),
  faq: page('faq', 'שאלות נפוצות ופתרון תקלות', `${SITE}/questions-answer/`),
};

const CONTACT = 'שירות הלקוחות: טלפון ו-WhatsApp 073-244-6060, א׳–ה׳ 9:00–17:00, דוא"ל support.garmin@ronlight.co.il.';

export const TOPICS = {
  shipping: {
    facts: `משלוחים ואיסוף:
- משלוח עד הבית עם שליח (UPS): חינם בהזמנה מ-500 ₪ ומעלה, 39 ₪ בהזמנה נמוכה יותר. לקראת המסירה נשלח SMS. בעמודי המוצרים מצוין: תוך 5 ימי עסקים.
- איסוף מנקודת מסירה: אותם תנאי מחיר.
- איסוף עצמי: ממחסני UPS, רחוב צלע ההר 36, מודיעין; ההזמנה מוכנה כ-72 שעות אחרי התשלום.`,
    pages: [PAGES.shipping],
  },
  branches: {
    facts: `יש רשת חנויות Garmin בפריסה ארצית:
- תל אביב: קניון עזריאלי (דרך מנחם בגין 132); נמל תל אביב, ביתן 37.
- חולון: הלהב 15.
- אשדוד: קניון ביג פאשן, דרך הרכבת 1.
- כפר סבא: קניון G, ויצמן 207.
- חיפה: גרנד קניון, שמחה גולן 54.
- קריית ביאליק: קניון הקריון, דרך עכו 192.
- אילת: אייסמול (קאמפן 8); קניון מול הים (הפלמ"ח 1).
שעות הפתיחה שונות מסניף לסניף ומופיעות בעמוד הסניפים. מלאי בסניפים אפשר לבדוק בעמוד המוצר ("לבדיקת מלאי בסניפי הרשת").`,
    pages: [PAGES.branches],
  },
  screen_protector: {
    facts: `מגני מסך: לא נמכרים באתר. אפשר להתקין מגן מסך לשעונים ולמחשבונים (מחשבוני רכיבה וצלילה) באחת מחנויות הרשת בפריסה ארצית. אין לך מחיר או דגמים של מגנים: לפרטים לפנות לסניף. אין לך מידע אם יימכרו באתר בעתיד: אל תבטיח ואל תשלול.`,
    pages: [PAGES.branches],
  },
  warranty: {
    facts: `אחריות (היבואן הרשמי רונלייט, למוצרים שנרכשו בישראל מרונלייט או ממשווק מורשה):
- שעונים ומחשבוני רכיבה: שנתיים מיום הרכישה, אחרי רישום אחריות דיגיטלי בטופס באתר (שנה בסיסית ועוד שנה לנרשמים; מומלץ להירשם תוך 30 יום).
- מכשירי Varia, רצועות דופק ומשקלים: שנה אחת.
לרישום צריך מספר סידורי וחשבונית קנייה.`,
    pages: [PAGES.warranty, PAGES.service],
  },
  repair: {
    facts: `תיקון ותקלות:
- מוסרים את המכשיר באחת מנקודות המסירה ברחבי הארץ (מסירה ואיסוף ללא עלות). בימי שישי, שבת וחג החנויות לא מקבלות מוצרים לתיקון.
- את מצב התיקון בודקים בעמוד סטטוס קריאת שירות, לפי מספר קריאה או טלפון.
- לפני מסירה: לעדכן גרסה (Garmin Express במחשב), לכבות ולהדליק, להסיר פרצוף שעון חיצוני (Connect IQ), ואם צריך לאפס להגדרות (המידע נשמר ב-Garmin Connect).
- שעון תקוע, מסך קפוא או משולש כחול: לחיצה ארוכה של 40 שניות על לחצן ההפעלה (Forerunner / fēnix: הלחצן הימני העליון והשמאלי התחתון יחד; Venu / vívoactive: שני הלחצנים יחד).
- סוללה: ב-14 הימים הראשונים הצריכה גבוהה יותר וזה מתייצב; בהירות, GPS, חיישנים והתראות משפיעים.
${CONTACT}`,
    pages: [PAGES.dropOff, PAGES.status, PAGES.faq],
  },
  status: { facts: `בדיקת סטטוס תיקון: בעמוד סטטוס קריאת שירות, לפי מספר קריאה או מספר טלפון. ${CONTACT}`, pages: [PAGES.status] },
  cancel: {
    facts: `ביטול עסקה: אפשר לבטל תוך 14 ימים מקבלת המוצר, לפי חוק הגנת הצרכן, בטופס ביטול העסקה באתר, בטלפון 073-244-6060, בדוא"ל support.garmin@ronlight.co.il, בדואר או בחנות. התנאים המלאים בטופס. לא ניתן לשחזר עסקה אחרי ביטול.`,
    pages: [PAGES.cancel],
  },
  maps: {
    facts: `מפות טופוגרפיות מפורטות של ישראל: למי שרכש שעון או מחשבון רכיבה עם אחריות היבואן הרשמי, ההתקנה בנקודות השירות ללא עלות. כדאי לוודא שעות פעילות לפני ההגעה.`,
    pages: [PAGES.maps, PAGES.branches],
  },
  contact: { facts: CONTACT, pages: [PAGES.whatsapp, PAGES.contact] },
  // Asked often and not described on the site: say so, and send the shopper to people who know.
  unlisted: {
    facts: `אין באתר מידע על הנושא הזה (למשל טרייד אין, שוברי BuyMe או תווי קנייה, תוכניות NeuroBrave, הנחות לארגונים, מועד חזרה למלאי). אל תאמר שהשירות קיים או שאינו קיים: אמור שכדאי לשאול את שירות הלקוחות. ${CONTACT}`,
    pages: [PAGES.whatsapp, PAGES.contact],
  },
};

/* ------------------------------------------------------------------ manuals */

const readSnapshot = () => JSON.parse(readFileSync(new URL('./manuals.snapshot.json', import.meta.url), 'utf8'));
const MANUAL_URL = /^https:\/\/(www8\.garmin\.com\/manuals\/|www\.garmin\.co\.il\/wp-content\/uploads\/[^"'<>]*\.pdf$)/i;

/** The manual links of the store's manual page. Only Garmin's manual host and the store's own PDFs are accepted. */
export function parseManualPage(html) {
  const out = [], seen = new Set();
  for (const [, href, inner] of String(html).matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const url = href.replace(/&amp;/g, '&');
    const title = inner.replace(/<[^>]+>/g, ' ').replace(/&[#a-z0-9]+;/gi, ' ').replace(/\(נפתח[^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    if (!MANUAL_URL.test(url) || !title || seen.has(title + url)) continue;
    seen.add(title + url);
    out.push({ title, url });
  }
  return out;
}

const MANUALS_TTL_MS = 24 * 60 * 60 * 1000;
export function createManuals({ fetchImpl = globalThis.fetch, now = Date.now, ttlMs = MANUALS_TTL_MS } = {}) {
  let list = null, expires = 0, pending = null;
  const refresh = () => pending ??= (async () => {
    // A failed read keeps the list in hand and tries again in an hour.
    expires = now() + 60 * 60 * 1000;
    const response = await fetchImpl(PAGES.manuals.url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    const read = parseManualPage(await response.text());
    // A page that lost most of its links (a redesign, an error page) does not replace a full list.
    if (read.length < list.length / 2) throw Error(`only ${read.length} manual links`);
    list = read;
    expires = now() + ttlMs;
  })().catch((err) => console.warn('[CONCIERGE] Garmin manual page not refreshed:', err.message)).finally(() => { pending = null; });
  /** Never waits for the store: answers from the list in hand and refreshes behind it. */
  const get = () => { list ??= readSnapshot(); if (now() >= expires) refresh(); return list; };
  return { get, refresh: () => { get(); return pending ?? refresh(); } };
}
const manuals = createManuals();

const HEBREW_NAMES = [
  [/פו?ר+א?נ+ר|פורראנר|פורארנר/g, 'forerunner'], [/פ[יִ]?נ[י]?קס|פלקס/g, 'fenix'], [/וו?ניו/g, 'venu'], [/וו?יוואקטיב|וו?יואקטיב/g, 'vivoactive'],
  [/וו?יוומוב|ויומוב/g, 'vivomove'], [/אינסט[י]?נ?קט|אינסטנט/g, 'instinct'], [/אנדורו/g, 'enduro'], [/טקטיקס/g, 'tactix'], [/קוו?אטיקס/g, 'quatix'],
  [/ליל[יי]/g, 'lily'], [/אפיקס/g, 'epix'], [/מארק|מרק /g, 'marq '], [/סירקה|סרקה|צירקה|סירקא/g, 'cirqa'], [/אינדקס/g, 'index'], [/אדג'?/g, 'edge'],
];
const SERIES = ['forerunner', 'fenix', 'venu', 'vivoactive', 'vivomove', 'instinct', 'enduro', 'tactix', 'quatix', 'lily', 'swim', 'epix', 'marq', 'cirqa', 'index', 'edge', 'hrm', 'tacx', 'descent', 'approach', 'varia', 'vivosmart'];

export function modelWords(text) {
  let t = String(text || '').replace(/[®™©]/g, ' ').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  for (const [pattern, name] of HEBREW_NAMES) t = t.replace(pattern, ` ${name} `);
  return t.replace(/(forerunner|fenix|venu|vivoactive|instinct|edge|hrm|enduro|lily|quatix|tactix)[\s-]*(?=\d)/g, '$1 ')
    .replace(/(^|\s)fr[\s-]*(?=\d)/g, '$1forerunner ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}

/**
 * The manuals that fit a named model: the most exact entries first ("Venu 3S" → the 3S entry, not the Venu 3 one),
 * one per link. A series with no matching number answers nothing: another model's manual is worse than the index.
 */
export function findManuals(text, list = manuals.get()) {
  const asked = new Set(modelWords(text));
  if (![...asked].some((w) => SERIES.includes(w))) return [];
  // "255s" and "7x" are their own models; "265S" falls back to "265" only when no 265S entry exists.
  const widened = new Set([...asked].flatMap((w) => (/^\d+s$/.test(w) ? [w, w.slice(0, -1)] : [w])));
  const scored = [];
  for (const entry of list) {
    const words = modelWords(entry.title);
    const series = words.find((w) => SERIES.includes(w));
    if (!series || !asked.has(series) || !words.every((w) => widened.has(w))) continue;
    scored.push({ entry, score: words.length * 2 + (words.every((w) => asked.has(w)) ? 1 : 0), numbered: words.some((w) => /\d/.test(w)) || words.length > 1 });
  }
  // A number was asked for: an entry without it is not that model's manual.
  const numberAsked = [...asked].some((w) => /\d/.test(w));
  const fitting = scored.filter((s) => !numberAsked || s.numbered || s.entry.title.toLowerCase().includes('cirqa')).sort((a, b) => b.score - a.score);
  if (!fitting.length) return [];
  const seen = new Set();
  return fitting.filter((s) => s.score === fitting[0].score).map((s) => s.entry).filter((e) => !seen.has(e.url) && seen.add(e.url)).slice(0, 3);
}

/** Facts and link cards for a manual question; `asked` is the shopper's words and the search that opened the chat. */
export function manualAnswer(asked, list = manuals.get()) {
  let found = [];
  for (const text of [asked].flat().filter(Boolean)) { found = findManuals(text, list); if (found.length) break; }
  if (!found.length) {
    return {
      facts: 'הוראות הפעלה בעברית לרוב מוצרי Garmin נמצאות בעמוד הוראות ההפעלה באתר. לא זוהה מדריך לדגם מסוים: שאל איזה דגם יש ללקוח, והפנה לעמוד.',
      pages: [PAGES.manuals],
    };
  }
  const cards = found.map((entry, i) => page(`manual-${i}-${modelWords(entry.title).join('-')}`,
    `הוראות הפעלה בעברית – ${modelWords(entry.title).join(' ').toUpperCase()}`, entry.url, /\.pdf$/i.test(entry.url) ? 'קובץ PDF' : 'באתר Garmin העולמי'));
  return {
    facts: `יש מדריך הפעלה בעברית: ${found.map((e) => e.title).join('; ')}. הוא מוצג ללקוח ככפתור מתחת לתשובה ונפתח ישירות במדריך. אל תתאר שלבי תפעול מהזיכרון: הפנה למדריך.`,
    pages: [...cards, PAGES.manuals],
  };
}
