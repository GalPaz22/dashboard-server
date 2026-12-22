// Garmin Israel's blog (garmin.co.il/blog) as reference knowledge for the concierge: buying guides, model comparisons,
// how the training and health metrics work. The passages that fit a question are looked up at answer time and the article
// is offered as a button under the answer; nothing is used to train a model (the site's robots.txt: ai-train=no,
// use=reference). Articles are re-read from the store's public API once a day in the background, so a new article needs
// no deploy; the snapshot beside this file (scripts/garmin-blog-snapshot.mjs) answers until the first read and whenever
// the site cannot be read.
import { readFileSync } from 'node:fs';
import { modelWords } from './knowledge.mjs';
import { looksLikeGarminSimpleQuery } from './concierge.mjs';

const API = 'https://www.garmin.co.il/wp-json/wp/v2/blog?per_page=100&_fields=slug,link,date,title,content';
const ARTICLE_URL = /^https:\/\/www\.garmin\.co\.il\/blog\/[^"'<>\s]+$/;
const MIN_TEXT = 400;           // some articles were published with a title and no text
const PASSAGE_CHARS = 650;

/* ------------------------------------------------------------------ reading */

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const decode = (text) => String(text || '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (all, name) => ENTITIES[name.toLowerCase()] ?? all);

export function articleText(html) {
  return decode(String(html || '')
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(p|h[1-6]|li|div|br|tr|table|ul|ol|figure|figcaption)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim();
}

/** API rows → articles. Empty posts and guides dated to a past year in their title ("Black Friday 2023") are left out. */
export function parseArticles(rows, year = new Date().getFullYear()) {
  const out = [], titles = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const title = articleText(row?.title?.rendered).replace(/\s*\|\s*בלוג Garmin\s*$/i, '');
    const text = articleText(row?.content?.rendered);
    const named = (title.match(/(?<!\d)20\d\d(?!\d)/g) || []).map(Number);
    if (!title || titles.has(title) || !ARTICLE_URL.test(row.link || '') || text.length < MIN_TEXT) continue;
    if (named.length && Math.max(...named) < year - 1) continue;
    titles.add(title);
    out.push({ slug: String(row.slug), url: row.link, title, date: String(row.date || '').slice(0, 10), text });
  }
  return out;
}

/* ------------------------------------------------------------------ search */

const STOP = new Set(('של על עם את זה זו זאת הוא היא הם הן יש אין לא כן או גם אם כי מה מי איך איזה איזו אילו למה מתי איפה האם כמה לי לך שלי שלך שלכם שלי אני אתה אתם אנחנו ' +
  'כל רק עוד יותר הכי בין לבין אל עד מול צריך רוצה אפשר כדאי טוב טובה בשביל עבור לגבי אחרי לפני ולא שלו שלה להיות הזה הזאת כדי מתאים מתאימה הבדל ההבדל הבדלים ההבדלים תודה שלום היי משתמש משתמשים משתמשי משתמשת להשתמש עובד עובדת ' +
  'garmin גרמין גארמין the a of to and or for with is in on my what how שעון שעוני השעון שעונים').split(' '));
// Words a shopper uses → the word the articles use.
const SAME = [
  [/וי ?או ?2|vo ?₂|vo2( ?max)?|צריכת חמצן מרבית/gi, ' vo2max '], [/בודי באטרי|body ?battery/gi, ' bodybattery '],
  [/סף (ה)?(לקטט|חומצת חלב)|lactate threshold/gi, ' לקטט '], [/א\.?ק\.?ג|אק"ג|אקג|ecg/gi, ' ecg '], [/hrv|שונות (קצב ה)?(לב|דופק)/gi, ' hrv '],
  [/ftp|מד ?-?(ה)?(הספק|וואט|ואט)(ים)?|power meter/gi, ' הספק '], [/מחזור (ה)?(חודשי)|וסת|ביוץ/g, ' מחזור '], [/הריון|היריון/g, ' הריון '],
  [/אינריץ'?|אין ?ריץ'?|in ?reach/gi, ' inreach '], [/לווי?יני(ת|ים)?|לווין|לוויין/g, ' לוויני inreach '], [/גרמין קואץ'?|קואץ'?|garmin coach/gi, ' coach '],
  [/גרמין קונקט|קונקט|garmin connect/gi, ' connect '], [/מחשב(ון|וני|י)? (ה)?רכיבה|מחשבון (ל)?אופניים/g, ' מחשבון רכיבה edge '],
  [/טריאת?לון/g, ' טריאתלון '], [/מנוי(ים)?|subscription/g, ' מסלול שירות מנוי '], [/אייפון|iphone|אנדרואיד|android/gi, ' טלפון '],
];

const stem = (word) => {
  let w = word;
  if (!/^[א-ת]+$/.test(w)) return w;
  for (let i = 0; i < 2 && w.length > 4 && /^[והשבלמכ]/.test(w); i++) w = w.slice(1);
  if (w.length > 4) w = w.replace(/(יות|ויות|ים|ות|ית)$/, '');
  if (w.length > 3) w = w.replace(/[התיון]$/, '');
  return w.replace(/ך$/, 'כ').replace(/ם$/, 'מ').replace(/ן$/, 'נ').replace(/ף$/, 'פ').replace(/ץ$/, 'צ');
};

/** Search terms of a text: stemmed Hebrew, plain English, and "fenix 9" also as one term, so the 9 never matches alone. */
export function terms(text) {
  let t = String(text || '').normalize('NFKC').replace(/[®™©℠"״]/g, '');
  for (const [pattern, word] of SAME) t = t.replace(pattern, word);
  const models = modelWords(t);
  const out = [];
  for (let i = 0; i < models.length; i++) {
    if (/^\d+[a-z]?$|^x\d$/.test(models[i])) { if (i && /^[a-z]{4,}$/.test(models[i - 1])) out.push(models[i - 1] + models[i]); }
    else if (models[i].length > 1 && !STOP.has(models[i])) out.push(models[i]);
  }
  for (const word of t.toLowerCase().match(/[א-ת]+(?:'[א-ת]*)?/g) || []) {
    if (word.length < 2 || STOP.has(word)) continue;
    const s = stem(word.replace(/'/g, ''));
    if (s.length > 1 && !STOP.has(s)) out.push(s);
  }
  return out;
}

function passages(text) {
  const out = [];
  let now = '';
  for (const line of text.split('\n')) {
    // Footnotes ("*נדרש מנוי פעיל") are kept with the passage before them.
    if (now && now.length + line.length > PASSAGE_CHARS && !/^[*¹²³⁴⁵⁶]/.test(line)) { out.push(now); now = ''; }
    now += (now ? '\n' : '') + line;
  }
  if (now) out.push(now);
  return out;
}

const counts = (list) => list.reduce((m, w) => m.set(w, (m.get(w) || 0) + 1), new Map());

export function buildIndex(articles) {
  const docs = articles.map((article) => {
    const parts = passages(article.text).map((text) => ({ text, tf: counts(terms(text)) }));
    return { article, title: new Set(terms(`${article.title} ${/^[a-z0-9-]+$/i.test(article.slug) ? article.slug.replace(/-/g, ' ') : ''}`)), all: counts(terms(article.text)), parts };
  });
  const df = new Map();
  for (const doc of docs) for (const w of new Set([...doc.all.keys(), ...doc.title])) df.set(w, (df.get(w) || 0) + 1);
  return { docs, idf: (w) => (df.has(w) ? Math.log(1 + docs.length / df.get(w)) : 0) };
}

/**
 * The articles that fit a question, best first: [{ article, score, coverage, titleHits, passages }].
 * coverage = the share of the question's weight the article holds; titleHits = the question's words in its title.
 */
export function searchArticles(query, index, { limit = 2, perArticle = 5 } = {}) {
  const asked = [...new Set(terms(query))];
  const weight = asked.reduce((sum, w) => sum + (index.idf(w) || 2), 0);
  if (!weight) return [];
  const saturate = (n) => (n * 2.2) / (n + 1.2);
  const found = [];
  for (const doc of index.docs) {
    let score = 0, held = 0, titleHits = 0;
    for (const w of asked) {
      const inText = doc.all.get(w) || 0, inTitle = doc.title.has(w);
      if (!inText && !inTitle) continue;
      held += index.idf(w);
      titleHits += inTitle ? 1 : 0;
      score += index.idf(w) * (saturate(inText) + (inTitle ? 2.5 : 0));
    }
    if (!score) continue;
    // Articles of 2024 name models that were since replaced: between two that fit alike, the recent one answers.
    if (doc.article.date < '2026') score *= 0.8;
    const best = doc.parts.map((part, i) => ({ i, text: part.text, score: asked.reduce((s, w) => s + index.idf(w) * saturate(part.tf.get(w) || 0), 0) }))
      .filter((p) => p.score > 0).sort((a, b) => b.score - a.score).slice(0, perArticle).sort((a, b) => a.i - b.i);
    found.push({ article: doc.article, score, coverage: held / weight, titleHits, passages: (best.length ? best : doc.parts.slice(0, 1)).map((p) => p.text) });
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit);
}

/* ------------------------------------------------------------------ store */

const readSnapshot = () => JSON.parse(readFileSync(new URL('./blog.snapshot.json', import.meta.url), 'utf8'));
const TTL_MS = 24 * 60 * 60 * 1000;

export function createBlog({ fetchImpl = globalThis.fetch, now = Date.now, ttlMs = TTL_MS, snapshot = readSnapshot } = {}) {
  let articles = null, index = null, expires = 0, pending = null;
  const load = () => { if (!index) { articles = snapshot(); index = buildIndex(articles); } };
  const refresh = () => pending ??= (async () => {
    // A failed read keeps the articles in hand and tries again in an hour.
    expires = now() + 60 * 60 * 1000;
    const rows = [];
    for (let page = 1, pages = 1; page <= pages && page <= 5; page++) {
      const response = await fetchImpl(`${API}&page=${page}`, { signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      pages = Number(response.headers?.get?.('x-wp-totalpages')) || 1;
      rows.push(...await response.json());
    }
    const read = parseArticles(rows, new Date(now()).getFullYear());
    // An answer that lost most of the articles (an outage, a redesign) does not replace a full list.
    if (read.length < articles.length / 2) throw Error(`only ${read.length} articles`);
    index = buildIndex(read);
    articles = read;
    expires = now() + ttlMs;
  })().catch((err) => console.warn('[CONCIERGE] Garmin blog not refreshed:', err.message)).finally(() => { pending = null; });
  /** Never waits for the store: answers from the articles in hand and refreshes behind them. */
  const get = () => { load(); if (now() >= expires) refresh(); return index; };
  return { get, refresh: () => { load(); return refresh(); }, articles: () => { load(); return articles; } };
}
const blog = createBlog();

/* ------------------------------------------------------------------ answers */

export const GUIDE_RULES = 'קטעים מהבלוג של Garmin ישראל. בסס עליהם את התשובה במילים שלך, בקצרה. מחיר, מלאי ומפרט של מוצר באים רק מכלי הקטלוג, וגוברים על המאמר. ' +
  'מידע על בריאות, תזונה או היריון הוא כללי: אל תאבחן ואל תיתן הנחיה אישית. מה שלא כתוב בקטעים אל תייחס למאמר. עלות של מנוי שלא כתובה בקטעים אל תציין: אמור שהמחירים מופיעים אצל Garmin.';
const button = ({ article }) => ({ id: `page-blog-${article.slug.slice(0, 60)}`, name: `לקריאה: ${article.title}`, url: article.url, note: 'מהבלוג של Garmin' });
const shape = (hit) => ({ title: hit.article.title, published: hit.article.date, passages: hit.passages });

/** For the store_guides tool: the model wrote the query, so anything that shares enough of it is offered. */
export function guidesFor(query, index = blog.get()) {
  const hits = searchArticles(query, index).filter((h, i, all) => h.coverage >= 0.4 && h.score >= all[0].score * 0.5);
  return { articles: hits.map(shape), pages: hits.slice(0, 1).map(button) };
}

const QUESTION = /\?|(?<![א-ת])(מה|מהו|מהי|איך|כיצד|איזה|איזו|אילו|למה|מדוע|כמה|האם|כדאי|עדיף|הבדל|ההבדל|הסבר|תסביר|תסבירי)(?![א-ת])/;
const CHOICE = /(איזה|איזו|אילו) (ה)?שעו(ן|נים)|שעון.{0,40}(מתאים|מומלץ|כדאי|עדיף|לבחור)|(מתאים|ממליץ|ממליצים|ממליצה|מומלץ|לבחור).{0,20}שעון/;
const WATCH_GUIDE = 'which-garmin-smartwatch-is-right-for-me';
/**
 * For the shopper's own words, before the model runs: only an article whose title is about what they asked, so that a
 * plain product request ("רצועה לונו 3") carries none. Saves the round trip of a tool call.
 */
export function guideNote(text, index = blog.get()) {
  const asked = new Set(terms(text));
  // The name of a model or a series alone is a product search; the cards answer it.
  if (!asked.size || asked.size > 25 || looksLikeGarminSimpleQuery(text)) return null;
  const hits = searchArticles(text, index, { limit: index.docs.length, perArticle: 8 });
  const hit = hits[0];
  if (!hit) return null;
  // "איזה שעון מתאים לי לריצה": running tips share the words, the guide to the watch series answers the question.
  const guide = hit.titleHits < 2 && CHOICE.test(text) && hits.find((h) => h.article.slug === WATCH_GUIDE);
  if (guide) return { article: shape(guide), pages: [button(guide)] };
  if (hit.coverage < 0.6) return null;
  const about = hit.titleHits >= Math.min(2, asked.size)
    || (hit.titleHits === 1 && hit.coverage > 0.99 && hit.score >= 6.5 && QUESTION.test(text));
  return about ? { article: shape(hit), pages: [button(hit)] } : null;
}
