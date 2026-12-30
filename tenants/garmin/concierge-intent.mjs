import {canonicalQuery} from './query-words.mjs';
// Product kind is a constraint, including when the model fails or broadens its search.
const accessory = /רצוע|חגור|מטענ|מטען|כבל|מגן|תושבת|עריסה|אביזר|\b(?:strap|bands?|charger|cable|protector|mount|hrm)\b/i;
const watch = /שעו[ןני]|\b(?:watch|watches|forerunner|fenix|fēnix|venu|instinct|enduro|tactix|epix|descent|quatix|lily|vivoactive|vívoactive|marq|approach|swim)\b/i;
export const WATCH_NAME = /forerunner|f[eē]nix|epix|venu|instinct|enduro|tactix|descent|quatix|lily|v[ií]voactive|marq|approach\s*s\d|garmin\s*swim|שעון/i;
export function isGarminWatch(p) {
  const name = String(p?.name || p?.title || '');
  // A watch may end in "with ... Band"; an accessory may contain several model names.
  return WATCH_NAME.test(name) && !/רצוע|מטען|מטענ|כבל|מגן|תושבת|עריסה|מאמר|מדריך|חבילה|תוכנית|neuro|quickfit|ultrafit|watch bands?|replacement|charging|charger|cable|protector|mount|bracelet|strap|\bbands\b/i.test(name.replace(/(?:עם|with)\s+.*(?:רצוע|band).*$/i, ''))
    && !/\/(?:blog|article|product-category)\//i.test(p.url || '');
}
const shopperOnly = text => String(text).match(/<shopper_message>\s*([\s\S]*?)<\/shopper_message>/)?.[1] || text;
const cap = text => {
  const m = String(text).match(/(?:עד|מתחת ל|פחות מ|up to|under)\s*(?:₪\s*)?([\d,]+)(?:\s*(?:שקל|שח|ש״ח|ש"ח|₪|nis|ils))?/i);
  return m && Number(m[1].replaceAll(',', '')) > 0 ? Number(m[1].replaceAll(',', '')) : null;
};
export function garminTurnIntent(ctx, messages = []) {
  if (ctx.store?.dbName !== 'garmin') return null;
  const current = ctx.message || ctx.trigger?.query || '';
  const classify = text => accessory.test(text) ? 'accessory' : watch.test(text) ? 'watch' : null;
  let kind = classify(current), origin = current;
  // Only a conversational continuation inherits a kind/budget, never an unrelated new question.
  if (!kind && /מבין|שהצעת|הכי זול|המחיר שלו|מה המחיר|מהם|מהן|ומה עם|cheapest|which of/i.test(current)) {
    const prior = messages.filter(m => m.role === 'user').flatMap(m => (m.parts || []).filter(p => p.text).map(p => p.text)).reverse();
    origin = prior.filter(t => !t.startsWith('נתוני קטלוג מאומתים')).map(shopperOnly).find(t => classify(t)) || current;
    kind = classify(origin);
  }
  if (kind !== 'watch') return null;
  const named = canonicalQuery(origin).normalize('NFD').replace(/[\u0300-\u036f®™]/g, '').match(/(forerunner|fenix|venu|instinct|enduro|tactix|epix|descent|quatix|vivoactive)\s*(\d+[a-z]?)/i);
  return {kind, named: named ? [named[1].toLowerCase(), named[2].toLowerCase()] : null, solar: /solar|סולאר|סולרי|סולרי/i.test(origin), budget: /ללא תקציב|לא משנה המחיר/.test(current) ? null : cap(current) || cap(origin), running: /ריצ|running|forerunner/i.test(origin), gps: /gps/i.test(origin)};
}
export function allowsGarminProduct(p, intent) {
  if (!intent) return true;
  const price = Number(p.price);
  const title = String(p.name || p.title || '').normalize('NFD').replace(/[\u0300-\u036f®™]/g, '').toLowerCase();
  if (intent.named && !(title.includes(intent.named[0]) && new RegExp('(?:^|[^0-9])' + intent.named[1] + '(?![0-9])').test(title))) return false;
  if (intent.solar && !/solar|סולאר|סולרי/i.test([p.name, p.description].join(' '))) return false;
  if (!intent.named && (p.in_stock === false || p.stockStatus && p.stockStatus !== 'instock')) return false;
  return isGarminWatch(p) && price > 0 && (!intent.budget || price <= intent.budget);
}
export const FR170 = /forerunner[®™\s\u00a0]*170\b/i;
export const TRIATHLON_NOTE = 'Forerunner 170: מצב טריאתלון/מולטי-ספורט משולב אינו מאומת במדריך הרשמי. אין להסיק תמיכה בו מקטגוריית החנות או מפעילויות ריצה, רכיבה ושחייה נפרדות.';
export const TRIATHLON_SOURCE = 'https://www8.garmin.com/manuals/webhelp/GUID-4A2FC8FE-7025-4AEC-946E-097B31131B45/EN-US/GUID-954A824B-7050-4BC3-88C8-F0C927F6ACA4.html';
export function corrected170(p) {
  if (!FR170.test(p.name || '')) return p;
  const clean = values => (Array.isArray(values) ? values : values ? [values] : []).filter(v => !/טריאת|triath|מולטי.?ספורט|multisport/i.test(typeof v === 'string' ? v : v?.name || ''));
  return {...p, categories: clean(p.categories), category: clean(p.category), tags: clean(p.tags), softCategory: clean(p.softCategory),
    description: `${TRIATHLON_NOTE} ${String(p.description || '').replace(/[^.!?\n<>]*(?:טריאתלון|triathlon|multisport|מולטי.?ספורט)[^.!?\n<>]*/gi, '')}`};
}
