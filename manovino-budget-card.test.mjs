import test from 'node:test';
import assert from 'node:assert/strict';
import { presentProducts } from './concierge.mjs';
const rows = [
  { id: '1', name: 'זול', price: 42, stockStatus: 'instock', url: 'https://x/1', image: 'i' },
  { id: '2', name: 'יקר', price: 85, stockStatus: 'instock', url: 'https://x/2', image: 'i' },
];
const ctx = (budget) => ({ store: { dbName: 'manoVino', products: 'products' }, budget, shown: new Map([['1', {}], ['2', {}]]),
  deps: { getMongoClient: async () => ({ db: () => ({ collection: () => ({ find: () => ({ toArray: async () => rows }) }) }) }) } });
test('over-budget card is dropped', async () => {
  const r = await presentProducts({ product_ids: ['1', '2'] }, ctx(50));
  assert.deepEqual(r.products.map(p => p.price), [42]);
});
test('all over budget → error asks for a capped search', async () => {
  const r = await presentProducts({ product_ids: ['2'] }, ctx(50));
  assert.equal(r.products.length, 0); assert.match(r.error, /price_max 50/);
});
test('no budget → both', async () => {
  const r = await presentProducts({ product_ids: ['1', '2'] }, ctx(null));
  assert.equal(r.products.length, 2);
});
