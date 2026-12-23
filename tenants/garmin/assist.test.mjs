// The client's cases of 29.11.2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalGarminQuery, serviceTopics, productIntent, isManualQuestion, garminAssist, refinement } from './assist.mjs';
import { findManuals, manualAnswer, parseManualPage, createManuals } from './knowledge.mjs';
import { guardGarminSearch } from './search-guard.mjs';
import { rankGarmin, dropIdLists, runAgent } from '../../concierge.mjs';

const row = (id, name, price, stockStatus = 'instock', extra = {}) => ({ id, name, price, stockStatus, url: `https://www.garmin.co.il/product/${id}/`, ...extra });
const CATALOG = [
  row(1, 'צמיד בריאות Cirqa™, צבע: שחור, מידה: L-XL', 899),
  row(2, 'רצועת זרוע ל-Cirqa, מידה: S-M, צבע: שחור', 239, 'outofstock'),
  row(3, 'רצועה חלופית לCirqa, מידה: L-XL, צבע: סגלגל', 209),
  row(4, 'Venu®  X1 Black', 2290),
  row(5, 'שעון ספורט חכם - Venu® 3 | 45mm', 1390),
  row(6, 'מחשב צלילה Descent™ X10', 1549, 'outofstock', { date_created: '2026-11-02T10:00:00' }),
  row(7, 'שעון ספורט חכם ומחשב צלילה Descent G2 - Black', 2370),
  row(8, 'fēnix® 9 | 47mm Carbon Gray DLC Titanium with black Silicone band', 4399),
  row(9, 'שעון ספורט fēnix® 8 – 47mm AMOLED Sapphire TITANIUM', 3190),
  row(10, 'רצועת דופק HRM-600™ M-XL', 530),
  row(11, 'UltraFit Nylon Straps (26 mm) Black', 199, 'instock', { category: ['רצועות לשעון'] }),
  row(12, 'QuickFit® 22 Watch Bands', 199, 'instock', { category: ['רצועות לשעון'] }),
  row(13, 'צמיד חכם vivosmart 5 - מידה S / M', 530),
];
const find = async (filter) => CATALOG.filter((p) => filter.name.test(p.name));
const ask = (text, context = []) => garminAssist({ text, context }, { find, now: Date.parse('2026-11-29T12:00:00Z') });
const names = (found) => found.products.map((p) => p.id);

test('shoppers\' spellings of a series are read as the series', () => {
  for (const q of ['Ciriqa', 'Circa', 'cirqa', 'סירקה']) assert.match(canonicalGarminQuery(q), /cirqa/i);
  assert.equal(canonicalGarminQuery('Vinyl 4'), 'Venu 4');
  assert.equal(canonicalGarminQuery('Decent'), 'Descent');
  assert.equal(canonicalGarminQuery('Forerunner 55'), 'Forerunner 55');
});

test('service questions are recognised and ordinary product searches are not', () => {
  assert.deepEqual(serviceTopics('משלוחים'), ['shipping']);
  assert.deepEqual(serviceTopics('סניפים'), ['branches']);
  assert.deepEqual(serviceTopics('מגן מסך 570'), ['screen_protector']);
  assert.deepEqual(serviceTopics('מגן מסך מזכוכית לשעון גרמין'), ['screen_protector']);
  assert.deepEqual(serviceTopics('טרייד אין'), ['unlisted']);
  for (const q of ['שעון ריצה עם מפות', 'שעון שמחובר לטלפון', 'מגן שלדה', 'מעמד תיקון', 'שעון בהנחה', 'fenix 9', 'שעון לשחייה בבריכה']) assert.deepEqual(serviceTopics(q), [], q);
  assert.ok(isManualQuestion('הוראות הפעלה לשעון גרמין VENU 3S'));
  assert.ok(!isManualQuestion('שעון לריצה'));
});

test('product words are read as the store means them', () => {
  assert.equal(productIntent('Bicep'), 'cirqa-armband');
  assert.equal(productIntent('Ciriqa'), 'cirqa');
  assert.equal(productIntent('צמיד'), 'bracelet');
  assert.equal(productIntent('venu sq 2'), 'square');
  assert.equal(productIntent('שעון חכם לנשים מרובע'), 'square');
  assert.equal(productIntent('חגורה'), 'heart-strap');
  assert.equal(productIntent('רצועת מד דופק'), 'heart-strap');
  assert.equal(productIntent('שכון צלילה'), 'dive');
  for (const q of ['שעון עם מד דופק', 'Descent G2', 'Venu 4', 'שעון ריצה', 'רצועה לשעון']) assert.equal(productIntent(q), null, q);
});

test('a bicep strap search answers with Cirqa and says the arm strap is sold out, also after "Circa"', async () => {
  for (const found of [await ask('Bicep'), await ask('Circa', ['Bicep'])]) {
    assert.equal(found.kind, 'cirqa-armband');
    assert.deepEqual(names(found), [1]);
    assert.match(found.facts, /אזלה/);
    assert.ok(found.pages.some((p) => /רצועת זרוע/.test(p.name)));
  }
});

test('a square watch is the Venu X1, diving shows Descent, fēnix and the new X10', async () => {
  assert.deepEqual(names(await ask('venu sq 2')), [4]);
  const dive = await ask('שעון לצלילה וספורט ימי');
  assert.deepEqual(names(dive), [7, 8, 9]);
  assert.match(dive.pages[0].name, /X10/);
});

test('a dive list holds a fēnix 8 written with a hard space, and a helmet is answered without products', async () => {
  const hard = row(14, 'שעון ספורט fēnix®\u00a08 – 51mm Sapphire Solar TITANIUM', 3520);
  CATALOG.push(hard);
  assert.ok(names(await ask('מחשב צלילה')).includes(14));
  CATALOG.pop();
  const helmet = await ask('קסדה');
  assert.equal(helmet.kind, 'not-sold');
  assert.deepEqual(helmet.products, []);
});

test('bands by width and by the watch named later', async () => {
  const wide = await ask('UltraFit Nylon Straps 22');
  assert.ok(names(wide).includes(11));
  assert.match(wide.facts, /26 מ"מ בלבד/);
  const instinct = await ask('יש לי את האינסטינקט 2', ['UltraFit Nylon Straps 22']);
  assert.deepEqual(names(instinct), [12]);
  assert.equal(await ask('יש לי את האינסטינקט 2', []), null);
});

test('a manual opens on the model asked for, and an unknown model gets the index', async () => {
  const [venu] = findManuals('הוראות הפעלה לשעון גרמין VENU 3S');
  assert.match(venu.title, /VENU 3s/i);
  assert.match(findManuals('מדריך לפוראנר 265')[0].title, /265/);
  assert.match(findManuals('הוראות הפעלה סירקה')[0].title, /CIRQA/);
  assert.deepEqual(findManuals('מדריך Forerunner 245'), []);
  const found = await ask('איפה ההוראות הפעלה?', ['Venu 4']);
  assert.match(found.pages[0].url, /^https:\/\/www8\.garmin\.com\/manuals\//);
  assert.equal(manualAnswer(['מדריך']).pages[0].url, 'https://www.garmin.co.il/manual/');
});

test('the manual page is read only from Garmin links, and a broken page keeps the list', async () => {
  const link = (href, text) => `<a href="${href}">${text}</a>`;
  assert.equal(parseManualPage(link('https://evil.example/x', 'שעון VENU 4') + link('https://www8.garmin.com/manuals/a', 'שעון VENU 4')).length, 1);
  const manuals = createManuals({ fetchImpl: async () => ({ ok: true, text: async () => '<html></html>' }) });
  const before = manuals.get().length;
  await manuals.refresh();
  assert.equal(manuals.get().length, before);
});

test('sale items come first only among equally good matches', () => {
  const sale = (name) => ({ name, price: 90, regular_price: 100 });
  const full = (name) => ({ name, price: 100 });
  const pool = [full('צמיד בריאות Cirqa™ שחור'), sale('MARQ Captain'), sale('Edge 540')];
  assert.equal(rankGarmin(pool, 'Garmin Cirqa', 12)[0].name, pool[0].name);
  const straps = [sale('Enduro 3'), full('UltraFit Nylon Straps (26 mm) Black')];
  assert.equal(rankGarmin(straps, 'UltraFit Nylon Straps 22', 12)[0].name, straps[1].name);
  const watches = [full('Forerunner 55'), sale('Forerunner 165')];
  assert.equal(rankGarmin(watches, 'Forerunner', 12)[0].name, 'Forerunner 165');
});

test('product ids never reach the shopper, prices do', () => {
  const ids = ['27130', '5573', '5611'];
  assert.equal(dropIdLists('איזה סגנון תרצו? 27130, 5573, 5611. מזהים: 27130, 5573.', ids), 'איזה סגנון תרצו?');
  const priced = 'המחירים: 5573 ₪ ליחידה.';
  assert.equal(dropIdLists(priced, ids), priced);
});

test('the grid answers bicep and venu sq with what the store means, and finds heart straps the engine missed', async () => {
  const products = CATALOG.map((p) => ({ id: String(p.id), title: p.name, stockStatus: p.stockStatus, categories: [], tenantId: 't' }));
  const profile = {};
  const engine = async () => ({ status: 'matched', matches: [products[4]], total: 1, metadata: {} });
  const grid = async (query) => (await guardGarminSearch({ query, products, profile, engine })).matches.map((p) => p.id);
  assert.ok((await grid('Bicep')).includes('1'));
  assert.deepEqual(await grid('venu sq 2'), ['4']);
  assert.deepEqual(await grid('רצועת מד דופק'), ['10']);
  assert.deepEqual(await grid('Venu 3'), ['5']);
});

test('a service answer may end in words, with its page buttons and no forced cards', async () => {
  const events = [];
  const modelClient = { models: { generateContentStream: async () => (async function* () { yield { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'משלוח חינם מעל 500 ₪.' }] } }] }; })() } };
  const result = await runAgent({ messages: [{ role: 'user', parts: [{ text: 'x' }] }], ctx: { store: { dbName: 'garmin' }, textOnly: true, shown: new Map([['1', {}]]) }, onEvent: (e) => events.push(e), modelClient });
  assert.equal(result.stopped, 'STOP');
  assert.equal(result.usage.rounds, 1);
});

test('a short reply narrows what was asked before: "XL" after a watch strap stays a watch strap', async () => {
  const band = (id, name) => ({ id, name, price: 149, stockStatus: 'instock', category: ['רצועות לשעון גרמין'] });
  const rows = [
    band(1, 'רצועה Quick Release Bands (20 mm)'), band(2, 'רצועה Quick Release Bands (20 mm) Black'), band(3, 'רצועה Quick Release Bands (22 mm)'),
    { id: 4, name: 'רצועת דופק HRM-600™ M-XL', price: 530, stockStatus: 'instock', category: ['רצועות דופק'] },
    { id: 5, name: 'שעון ספורט - vívoactive® 6 שחור', price: 1140, stockStatus: 'instock', category: ['שעונים'] },
  ];
  const find = async ({ name }) => rows.filter((p) => name.test(p.name));
  const run = (text, context = []) => garminAssist({ text, context }, { find });
  const ids = (found) => found.products.map((p) => p.id);

  assert.deepEqual(ids(await run('Vivo 6 רצועה')), [1, 2]);
  const xl = await run('XL', ['Vivo 6 רצועה']);
  assert.equal(xl.kind, 'narrow');
  assert.deepEqual(ids(xl), [1, 2]);
  assert.match(xl.facts, /לא לרצועת דופק/);
  assert.deepEqual(ids(await run('שחורה', ['XL', 'Vivo 6 רצועה'])), [2]);
  assert.deepEqual(ids(await run('רצועה שחורה', ['Vivo 6 רצועה'])), [2]);
  // The same size after a heart-rate strap is the heart-rate strap.
  assert.deepEqual(ids(await run('XL', ['רצועת דופק'])), [4]);
  assert.deepEqual(ids(await run('דופק', ['רצועת'])), [4]);
  // A strap conversation without a watch asks for it instead of guessing.
  const unknown = await run('XL', ['רצועה']);
  assert.equal(unknown.textOnly, true);
  assert.deepEqual(ids(unknown), []);
  // Anything else keeps its context as a note; a model name or a first message is not a short reply.
  const cheaper = await run('זול יותר', ['שעוני טריאתלון']);
  assert.equal(cheaper.noteOnly, true);
  assert.match(cheaper.facts, /שעוני טריאתלון/);
  assert.equal(refinement('Forerunner 265'), null);
  assert.equal(await run('XL'), null);
});

test('"רצועות סיליקון לשעון VIVOACTIVE5" is a yes when the silicone band has no material in its title (21.12.2026)', async () => {
  const row = { id: 5376, name: 'רצועה Quick Release Bands (20 mm)', sku: '010-11251-1PH', price: 149, stockStatus: 'instock', category: ['רצועות לשעון גרמין'], attributes: [{ name: 'צבע', options: ['לבן'] }] };
  const run = (text) => garminAssist({ text, context: [] }, { find: async ({ name }) => [row].filter((p) => name.test(p.name)) });
  const yes = await run('האם ניתן לקנות רצועות סיליקון לשעון VIVOACTIVE5');
  assert.deepEqual(yes.products.map((p) => p.id), [5376]);
  assert.doesNotMatch(yes.facts, /אין כרגע במלאי/);
  assert.match(yes.products[0].description, /סיליקון.*לבן/);
  assert.match((await run('רצועת עור לשעון vivoactive 5')).facts, /אין כרגע במלאי רצועה מתאימה בחומר/);
});
