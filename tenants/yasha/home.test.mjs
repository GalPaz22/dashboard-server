import test from 'node:test';
import assert from 'node:assert/strict';
import {ideasFor, popular, popularSearches, sellable, shelfFor, shortName, yashaHome} from './home.mjs';
const P = (id, name, more = {}) => ({id, name, price: 100, url: 'https://x/' + id, image: 'i.jpg', stock_status: 'instock', status: 'publish', categories: ['כללי'], ...more});

test('the shelf leaves out services, outlet copies and what cannot be bought', () => {
  assert.equal(sellable(P(1, 'מגדל למידה')), true); assert.equal(sellable(P(1, 'מגדל למידה', {status: 'ACTIVE'})), true);
  for (const p of [P(2, 'תוספת משלוח 69'), P(3, 'מתקני עץ מותאמים'), P(4, 'מדרגות הגבהה - מציאון'), P(5, 'מיטה', {stock_status: 'outofstock'}), P(6, 'מיטה', {hidden: true}), P(7, 'מיטה', {price: 0}), P(8, 'מיטה', {status: 'draft'}), P(9, 'מיטה', {image: '', images: []}), null]) assert.equal(sellable(p), false);
});
test('popular searches: several visitors, found products, one spelling of each, nothing personal', () => {
  const r = (query, visitors, found = 12) => ({query, visitors, found});
  assert.deepEqual(popularSearches([r('מגדל למידה', 178, 8), r('ספריה', 17), r('ספרייה', 16), r('סולם שוודי', 14), r('שוודי', 12), r('סהר', 18, 1), r('0501234567', 40), r('a@b.co', 40), r('lego', 20), r('דנה כהן', 2), r('מיטה', 9)]), ['מגדל למידה', 'ספריה', 'סולם שוודי', 'מיטה']);
});
test('names fit a button', () => {
  assert.equal(shortName('דמויות מגנטיות – חיות פרא – 20 יח’ – VIGA'), 'דמויות מגנטיות');
  assert.ok(shortName('סט שולחן עגול מתכוונן עם כיסאות מעץ מלא לילדים').length <= 30);
  assert.doesNotMatch(shortName('שולחן פעילות גדול לילדים עם מגירות'), /עם$/);
});
test('own questions come first, two at most, then the usual ones', () => {
  const a = {name: 'מגדל למידה נורדי', kind: 'מגדל למידה'}, b = {name: 'מגדל למידה קומפקטי', kind: 'מגדל למידה'};
  assert.deepEqual(ideasFor({viewed: [a, b], cart: [{name: 'מיטת סהר'}], searched: ['מדף']}).slice(0, 3), ['מה ההבדל בין מגדל למידה נורדי למגדל למידה קומפקטי?', 'מה משתלב עם מיטת סהר?', 'איזה מגדל למידה לבחור?']);
  assert.equal(ideasFor({viewed: [a]})[0], 'עזרה בהחלטה על מגדל למידה נורדי');
  assert.equal(ideasFor({searched: ['מדף']})[0], 'עזרה בבחירת מדף');
  assert.equal(ideasFor().length, 5);
});
test('the shelf: seen first, then their categories, never what they own', () => {
  const top = [P(1, 'א'), P(2, 'ב', {categories: ['כללי', 'מיטות']}), P(3, 'ג'), P(4, 'ד'), P(5, 'ה')];
  const mine = shelfFor(top, {viewed: [P(9, 'מיטה', {categories: ['כללי', 'מיטות']})], bought: [P(1, 'א')]}, 4);
  assert.deepEqual(mine.items.map(p => p.id), [9, 2, 3, 4]); assert.equal(mine.personal, true);
  const all = shelfFor(top, {}, 4); assert.deepEqual(all.items.map(p => p.id), [1, 2, 3, 4]); assert.equal(all.personal, false);
});
const fakeDb = ({fail = false} = {}) => { const calls = {}; return {calls, collection: name => { calls[name] = (calls[name] || 0) + 1; const rows = {products: [P(11, 'מגדל למידה'), P(12, 'מיטת קשת')], queries: [{_id: 'מגדל למידה', n: 50, found: 8}]}; return {
  aggregate: () => ({toArray: async () => { if (fail) throw Error('down'); return name === 'checkout_events' ? [{_id: '11', n: 9}, {_id: '12', n: 4}] : rows.queries; }}),
  find: () => { const c = {sort: () => c, limit: () => c, toArray: async () => (name === 'products' ? rows.products : [{query: 'מדף', deliveredProducts: ['1']}])}; return c; },
  findOne: async q => ({products: {12: {last: new Date()}}, asked: q._id}),
}; }}; };
test('one read an hour, and a failed refresh keeps the last answer', async () => {
  const db = fakeDb(), at = Date.now(), one = await popular(db, {scope: 't', now: at});
  await popular(db, {scope: 't', now: at + 1000}); assert.equal(db.calls.checkout_events, 1); assert.deepEqual(one.top.map(p => p.id), [11, 12]);
  assert.equal(await popular(fakeDb({fail: true}), {scope: 't', now: at + 2 * 36e5}), one);
  await assert.rejects(popular(fakeDb({fail: true}), {scope: 'never'}));
});
test('the answer: session first, no contact details, malformed ids ignored', async () => {
  const home = await yashaHome(fakeDb(), 'vis-12345678-abcd', {cart: [{$ne: 1}, 'x']});
  assert.equal(home.products.items[0].product_id, '12'); assert.equal(home.searches.items[0], 'מדף'); assert.equal(home.searches.personal, true);
  const guest = await yashaHome(fakeDb(), {$ne: 1}, null); assert.equal(guest.products.personal, false); assert.deepEqual(guest.searches.items, ['מגדל למידה']);
});
