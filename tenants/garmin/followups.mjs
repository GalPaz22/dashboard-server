// Reply buttons under a Garmin concierge answer: what the shopper would most likely send next, so one tap continues
// the conversation (Mano Vino has fixed chips per moment; Garmin's depend on what was asked and shown). A band search
// is completed by model, case size, width or material; a watch search by use, budget or feature.
import {parseBandQuery, bandsFor, MATERIALS} from './search-guard.mjs';

export const FOLLOWUP_PROMPT = `You write reply buttons for the shopping assistant of Garmin Israel (garmin.co.il). Under the assistant's last answer the shopper sees 2–4 buttons; tapping one sends its text as the shopper's next message.

Write what this shopper would most likely send next, in Hebrew, as the shopper:
- If the answer ends with a question, the buttons answer it. Asked which watch they have → watch models ("Forerunner 265", "fēnix 8 47 מ״מ", "Venu 4"). Asked about budget → "עד 1,500 ₪", "עד 3,000 ₪". Asked about use → "ריצה", "שחייה", "גולף".
- Otherwise the buttons narrow or continue the request with what is still open:
  · watch bands: the watch model, the case size, the band width ("22 מ״מ"), material ("סיליקון", "ניילון", "עור", "מתכת"), colour;
  · watches: main use, budget, a feature ("מפות", "מסך AMOLED", "סוללה ארוכה", "תשלום NFC"), case size, "לאישה";
  · one product shown: what people ask next ("מה חיי הסוללה?", "יש בצבע אחר?", "אילו רצועות מתאימות?");
  · several shown: "מה ההבדל ביניהם?", "משהו זול יותר".
- Use the store facts given (widths, models, materials in the catalog); never offer a width, model or material that is not there.
- Never repeat something the shopper already said or the answer already settled, and never offer what the assistant cannot do (order status, delivery dates, restock dates, phone calls).
- 1–4 words each, at most 24 characters. Neutral wording: no "אתה"/"את", no imperative verbs addressed to anyone. Garmin model names in Latin letters as Garmin writes them. No emojis, no question about the assistant itself.
- When nothing useful remains (the shopper said goodbye, the answer is a service handoff), return an empty list.

Return JSON: {"suggestions": ["...", "..."]}`;

export const FOLLOWUP_SCHEMA = {
  type: 'object',
  properties: { suggestions: { type: 'array', items: { type: 'string' }, maxItems: 4 } },
  required: ['suggestions'],
};

const FAMILY_NAMES = { fenix: 'fēnix', forerunner: 'Forerunner', venu: 'Venu', vivoactive: 'vívoactive', instinct: 'Instinct', enduro: 'Enduro', epix: 'epix', lily: 'Lily', quatix: 'quatix', tactix: 'tactix', approach: 'Approach', descent: 'Descent' };
const MATERIAL_NAMES = ['מתכת', 'עור', 'ניילון', 'סיליקון'];

/** What a band request still leaves open, from everything the shopper wrote in this conversation. */
export function bandGaps(texts, shownNames = []) {
  if (!texts.some((t) => parseBandQuery(t))) return null;
  // Once the conversation is about a band, a later "סיליקון" or "fenix 8" answers it.
  const wanted = texts.map((t) => parseBandQuery(t) || parseBandQuery(`רצועה ${t}`)).filter(Boolean).reduce((all, w) => ({
    family: w.family || all.family, model: w.model || all.model, size: w.size || all.size,
    width: w.width || all.width, material: w.material || all.material, colours: [...all.colours, ...w.colours],
  }), { family: null, model: null, size: null, width: null, material: null, colours: [] });
  const fits = wanted.family ? bandsFor(wanted) : null;
  const widths = [...new Set((fits || []).map(([, w]) => w))];
  const materials = MATERIALS.map((m, i) => (shownNames.some((n) => m.title.test(n)) ? MATERIAL_NAMES[i] : null)).filter(Boolean);
  const known = [
    wanted.family && `watch: ${[FAMILY_NAMES[wanted.family] || wanted.family, wanted.model, wanted.size && `${wanted.size} מ״מ`].filter(Boolean).join(' ')}`,
    wanted.width && `width ${wanted.width} מ״מ`,
    wanted.material && `material ${MATERIAL_NAMES[MATERIALS.indexOf(wanted.material)]}`,
    wanted.colours.length && 'colour chosen',
  ].filter(Boolean);
  const open = [
    !wanted.family && !wanted.width && 'which watch (model) — the band depends on it',
    wanted.family && !wanted.model && `which ${FAMILY_NAMES[wanted.family] || wanted.family} model`,
    widths.length > 1 && !wanted.width && `case size: this watch takes ${widths.map((w) => `${w} מ״מ`).join(' or ')} bands depending on size`,
    !wanted.material && (materials.length > 1 ? `material (shown: ${materials.join(', ')})` : 'material'),
    !wanted.colours.length && 'colour',
  ].filter(Boolean);
  return { known, open, widths };
}

/** The text the follow-up model reads. */
export function followupInput({ shopperTexts = [], triggerQuery = '', reply = '', products = [] }) {
  const texts = [triggerQuery, ...shopperTexts].filter(Boolean);
  const names = products.map((p) => p.name).filter(Boolean);
  const band = bandGaps(texts, names);
  return [
    `Shopper's search and messages, oldest first:\n${texts.map((t) => `- ${t}`).join('\n') || '- (none)'}`,
    `Assistant's last answer:\n${String(reply).slice(0, 1200)}`,
    names.length ? `Products shown with it:\n${names.slice(0, 6).map((n, i) => `- ${n}${products[i]?.price ? ` (₪${products[i].price})` : ''}`).join('\n')}` : 'No products shown.',
    band && `Watch band request. Known: ${band.known.join('; ') || 'nothing yet'}. Still open: ${band.open.join('; ') || 'nothing'}.`,
  ].filter(Boolean).join('\n\n');
}

const said = (text) => String(text || '').toLocaleLowerCase('he').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** At most four short, distinct buttons that do not echo the shopper. */
export function cleanFollowups(list, { shopperTexts = [], triggerQuery = '', shownCount = 2 } = {}) {
  const echoes = new Set([triggerQuery, ...shopperTexts].map(said));
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((s) => String(s || '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim())
    .filter((s) => shownCount >= 2 || !/ביניהם|השוואה|השווה/.test(s))
    // 11.12: "מעבר להזמנה", "מעבר לדף הבית": the assistant cannot order or navigate.
    .filter((s) => !/הזמנה|לסל|עגלה|קופה|רכישה|תשלום ע|דף הבית/.test(s))
    .filter((s) => s && s.length <= 28 && /[\p{L}\p{N}]/u.test(s) && !/[Ѐ-ӿ؀-ۿ]/.test(s) && !/(^|\s)(אתה|את)(\s|$)/.test(s))
    .filter((s) => { const key = said(s); if (!key || echoes.has(key) || seen.has(key)) return false; seen.add(key); return true; })
    .slice(0, 4);
}

/** The buttons for one answer, or [] (never throws). generate(input, abortSignal) → the model's JSON text. */
export async function garminFollowups({ shopperTexts, triggerQuery, reply, products }, { generate, timeoutMs = 2500 }) {
  if (!reply || !generate) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const text = await generate(followupInput({ shopperTexts, triggerQuery, reply, products }), controller.signal);
    const parsed = JSON.parse(text || '{}');
    const items = cleanFollowups(parsed.suggestions, { shopperTexts, triggerQuery, shownCount: (products || []).length });
    return items.length >= 2 ? items : [];
  } catch (err) {
    if (!controller.signal.aborted) console.warn('[CONCIERGE] Garmin follow-ups failed:', err.message);
    return [];
  } finally {
    clearTimeout(timer);
  }
}
