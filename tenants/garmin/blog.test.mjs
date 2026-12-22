import test from 'node:test';
import assert from 'node:assert/strict';
import { articleText, buildIndex, createBlog, guideNote, guidesFor, parseArticles } from './blog.mjs';

const row = (title, text, extra = {}) => ({ slug: 'a-b', link: 'https://www.garmin.co.il/blog/a-b/', date: '2026-07-05T10:00:00', title: { rendered: title }, content: { rendered: `<p>${text}</p>` }, ...extra });
const long = 'מילה '.repeat(120);
const index = createBlog({ now: () => -1 }).get();
const first = (q) => guidesFor(q, index).articles[0]?.title || '';

test('article html becomes plain text', () => {
  assert.equal(articleText('<style>.a{}</style><h2>כותרת</h2><p>שורה&nbsp;ראשונה &#8211; סוף</p><ul><li>א</li><li>ב</li></ul>'), 'כותרת\nשורה ראשונה – סוף\nא\nב');
});

test('empty posts, past-year guides, repeated titles and foreign links are left out', () => {
  const rows = [row('מדריך', long), row('מדריך | בלוג Garmin', long), row('ריק', 'קצר'), row('בלאק פריידי 2023', long), row('סיכום 2026', long), row('זר', long, { link: 'https://example.com/blog/x/' })];
  assert.deepEqual(parseArticles(rows, 2026).map((a) => a.title), ['מדריך', 'סיכום 2026']);
  assert.deepEqual(parseArticles({ code: 'error' }), []);
});

test('a question finds its article', () => {
  assert.match(first('מה ההבדל בין פניקס 8 לפניקס 9'), /fēnix 8 ל-fēnix 9/);
  assert.match(first('venu 3 או venu 4'), /Venu 3/);
  assert.match(first('פורראנר 965 מול 970'), /965/);
  assert.match(first('סף לקטט'), /הלקטט/);
  assert.match(first('איזה מנוי צריך ל-inReach'), /מסלולי השירות/);
  assert.match(first('איך משתמשים ב-Garmin Coach'), /Garmin Coach/);
  assert.match(first('איזה מחשבון רכיבה לבחור'), /מחשבון רכיבה/);
});

test('a note is attached to advice and not to product or service searches', () => {
  for (const q of ['מה ההבדל בין venu 3 ל venu 4', 'למה ה vo2 max שלי לא עולה', 'איזה רצועת דופק מתאימה לי', 'מה זה סף לקטט']) assert.ok(guideNote(q, index), q);
  for (const q of ['Venu 4', 'fenix 8 pro', 'רצועה לונו 3', 'מטען', 'משלוח', 'יש קופון?', 'תודה', '', null, 'מתנה לבעלי', '010-02935-50H']) assert.equal(guideNote(q, index), null, String(q));
});

test('which watch to buy is answered from the guide to the series', () => {
  for (const q of ['איזה שעון מתאים לריצה למתחילים', 'מחפש שעון שמתאים לשחייה', 'איזה שעון כדאי לטיולים']) assert.match(guideNote(q, index).article.title, /איזה שעון חכם/, q);
  assert.match(guideNote('איזה שעון עדיף venu 3 או venu 4', index).article.title, /Venu 3/);
});

test('the button leads to the store blog', () => {
  const [page] = guideNote('מה זה סף לקטט', index).pages;
  assert.match(page.url, /^https:\/\/www\.garmin\.co\.il\/blog\//);
  assert.match(page.name, /^לקריאה: /);
});

test('the blog is re-read once a day, and a broken answer keeps the articles in hand', async () => {
  const seed = Array.from({ length: 4 }, (_, i) => ({ slug: `s${i}`, url: 'https://www.garmin.co.il/blog/s/', title: `ישן ${i}`, date: '2026-01-01', text: long }));
  let body = [], calls = 0, time = 1;
  const blog = createBlog({ snapshot: () => seed, now: () => time, ttlMs: 1000, fetchImpl: async () => { calls++; return { ok: true, headers: new Map([['x-wp-totalpages', '1']]), json: async () => body }; } });
  await blog.refresh();
  assert.equal(blog.articles().length, 4);
  body = Array.from({ length: 5 }, (_, i) => row(`חדש ${'אבגדה'[i]}`, long));
  await blog.refresh();
  assert.equal(blog.articles().length, 5);
  const before = calls;
  blog.get(); assert.equal(calls, before);
  time = 5000; blog.get(); assert.equal(calls, before + 1);
});
