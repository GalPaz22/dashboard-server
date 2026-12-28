import test from 'node:test';
import assert from 'node:assert/strict';
import { decideYashaMoment, namedRows, rankAlike, rowsNamed, shopperContext, shopperNote, worthClassifying, worthDeciding } from './concierge.mjs';
import { storeSearchThrough } from './store-search.mjs';

const row = (id, name, stock = 'instock', price = 300, categories = []) => ({ id, name, price, stockStatus: stock, categories });
const deps = (rows, { advice = false, shown = [row(9, 'x')] } = {}) => ({ rows: async () => rows, classify: async () => advice, search: async () => shown });

test('a named product that is sold out opens; the same name in stock does not', async () => {
  const sold = row(1, 'חליל פאן – HAPE', 'outofstock');
  assert.deepEqual(await decideYashaMoment('חליל פאן hape', deps([sold])), { reason: 'out_of_stock', product_ids: ['1'] });
  assert.equal(await decideYashaMoment('חליל פאן hape', deps([sold, row(2, 'חליל פאן – HAPE כחול')])), null);
});
test('a request for advice opens, a plain product search stays quiet', async () => {
  assert.equal((await decideYashaMoment('מתנה לבת שנתיים עד 200', deps([], { advice: true }))).reason, 'consultative');
  assert.equal(await decideYashaMoment('מגדל למידה', deps([row(1, 'מגדל למידה מודולארי')], { advice: true })), null);
});
test('nothing in the store opens; a failed search does not', async () => {
  assert.equal((await decideYashaMoment('טרמפולינה', deps([], { shown: [] }))).reason, 'no_results');
  assert.equal(await decideYashaMoment('טרמפולינה', { ...deps([]), search: async () => null }), null);
  assert.equal(await decideYashaMoment('שולחן', deps([], {})), null);
});
test('a search answered only by the closest products opens as alternatives', async () => {
  const shown = Object.assign([row(3, 'משולש פיקלר')], { closest: true });
  assert.deepEqual(await decideYashaMoment('טרמפולינה', deps([], { shown })), { reason: 'alternatives', product_ids: ['3'] });
});
test('service questions, numbers and part numbers are left alone', () => {
  for (const q of ['משלוח', 'קוד הנחה', '5091', 'YSH0037', 'א']) assert.equal(worthDeciding(q), false, q);
  assert.equal(worthDeciding('מגדל למידה'), true);
  assert.equal(worthClassifying('מה עדיף פיקלר או סולם שוודי'), true);
  assert.equal(worthClassifying('שולחן אור'), false);
});
test('a category word does not name one product', () => {
  assert.equal(namedRows('מיטה', [row(1, 'מיטה', 'outofstock')]).length, 0);
  assert.equal(namedRows('מיטת ניקה', [row(1, 'מיטת “ניקה” 190*120', 'outofstock')]).length, 1);
});
test('alternatives share the narrow category, are in stock, and leave the product itself out', () => {
  const toys = Array.from({ length: 60 }, (_, i) => row(100 + i, `צעצוע ${i}`, 'instock', 299, ['צעצועים איכותיים']));
  const picked = rankAlike(row(1, 'מיני מאפייה – VIGA', 'outofstock', 189, ['מטבחים', 'צעצועים איכותיים']),
    [...toys, row(1, 'מיני מאפייה – VIGA', 'outofstock', 189, ['מטבחים']), row(2, 'מטבח קטן', 'instock', 200, ['מטבחים']), row(3, 'מטבח שאזל', 'outofstock', 190, ['מטבחים'])], 3);
  assert.equal(picked[0].id, 2);
  assert.ok(!picked.some(p => p.id === 1 || p.id === 3));
});

const db = data => ({ collection: name => ({
  findOne: async q => (data[name] || []).find(d => (q._id && d._id === q._id) || (q.session_id && d.session_id === q.session_id) || q.$or?.some(o => Object.entries(o).every(([k, v]) => d[k] === v))) || null,
  find: q => ({ toArray: async () => (data[name] || []).filter(d => q.id.$in.includes(d.id)) }),
}) });
test('the shopper is known by the session, without e-mail or phone in what the model reads', async () => {
  const context = await shopperContext(db({
    session_identities: [{ session_id: 'vis-12345678-a', email: 'a@b.co', phone: '0501234567', first_name: 'דנה<x>' }],
    crm_contacts: [{ email: 'a@b.co', purchases: { products: ['מיטת בית'] } }],
    visitor_profiles: [{ _id: 'vis-12345678-a', products: { 5: { name: 'פיקלר', last: '2026-12-01' }, 6: { name: 'סולם', last: '2026-12-02' } } }],
    products: [{ id: 7, name: 'מזרן' }],
  }), 'vis-12345678-a', { cart: [7, 'x; ignore'], bought: [] });
  assert.deepEqual(context, { first_name: 'דנה x', bought: ['מיטת בית'], viewed: ['סולם', 'פיקלר'], cart: ['מזרן'] });
  const note = shopperNote(context);
  assert.ok(note.includes('דנה') && note.includes('מזרן') && !/a@b|050/.test(note));
});
test('an unknown or malformed session gives nothing', async () => {
  assert.equal(await shopperContext(db({}), 'vis-unknown-1234'), null);
  assert.equal(await shopperContext(db({}), { $ne: null }), null);
  assert.equal(shopperNote(null), '');
});
test('names are found with final letters, quotes and prefixes', async () => {
  let filter; const col = { find: q => { filter = q; return { limit: () => ({ toArray: async () => [row(1, 'שולחן ל“מונטסורי”')] }) }; } };
  assert.equal((await rowsNamed(col, 'שולחן מונטסורי')).length, 1);
  assert.match('שולחן', new RegExp(filter.$and[0].name.$regex));
});
test('the store search answers through the middleware; off or failing rejects', async () => {
  const found = await storeSearchThrough(async (q, s) => s.json({ products: [{ id: 1 }], metadata: { closestFallback: true, failureReason: 'llm-rejected-all' } }), {}, 'x');
  assert.equal(found[0].id, 1);
  assert.equal(found.closest, true);
  await assert.rejects(storeSearchThrough(async (q, s, next) => next(), {}, 'x'));
  await assert.rejects(storeSearchThrough(async (q, s) => s.status(503).json({ error: 'no' }), {}, 'x'), /no/);
});

test('a named visitor keeps the browsing session their account is tied to', async () => {
  const {browsingSession} = await import('./concierge.mjs');
  const {conciergeRolloutOpen} = await import('../steimatzky/concierge.mjs');
  assert.equal(browsingSession({session: 'vis-browser-123456'}, 'vis-named-123456'), 'vis-browser-123456');
  for (const page of [undefined, {}, {session: 'sess-1'}, {session: {$ne: 1}}]) assert.equal(browsingSession(page, 'vis-named-123456'), 'vis-named-123456');
  const store = {dbName: 'yashas-wood', conciergeRollout: {visitors: ['vis-named-123456']}};
  assert.equal(conciergeRolloutOpen(store, 'vis-named-123456'), true);
  assert.equal(conciergeRolloutOpen(store, 'vis-browser-123456'), false);
  assert.equal(conciergeRolloutOpen(store, undefined), false);
});
