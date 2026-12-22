import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { createTenantRoutes, manifest } from './tenants/tenant-b553bbf7/index.mjs';
import { applyMerchantRanking } from './merchant-ranking.mjs';
import { applyPermanentRules } from './experiments-hook.mjs';

test('Beautics autocomplete honors saved exact layouts, including catalog additions before the limit', async () => {
  const rows = Array.from({ length: 36 }, (_, i) => ({
    _id: new ObjectId(), id: 'woo_product_' + i, name: 'Base ' + i, status: 'publish', stockStatus: 'instock',
  }));
  rows[34].hidden = true;
  rows[35].stockStatus = 'outofstock';
  const ids = indexes => indexes.map(i => String(rows[i]._id));
  const query = 'בייס';
  const rules = [{
    _id: 'layout', condition: { mode: 'queryMatch', patterns: [query], matchType: 'exact' },
    patch: { pinnedResults: [{ query, matchType: 'exact', productIds: ids([34,35,33,32,31,0]) }], excludedProductIds: ids([1,2]) },
  }];
  const db = { databaseName: manifest.dbName, client: { db: () => ({ collection: () => ({
    find: () => ({ limit: () => ({ toArray: async () => rules }) }),
  }) }) }, collection: () => ({ find: () => ({ toArray: async () => rows }) }) };
  const store = { dbName: manifest.dbName, apiKey: 'fixture', semantix: { module: manifest.slug, enabled: true } };
  const routes = createTenantRoutes({
    getDb: async () => db, onError: e => { throw e; },
    search: { suggest: async ({ query, limit }) => ({
      matches: query === 'none' ? [] : rows.slice(0, Math.min(limit, 30)).map(p => ({id: 'bt:' + p.id, title: p.name})),
    }) },
    merchandise: async (req, matches) => {
      const query = req.query.query;
      const config = await applyPermanentRules(store, query, db, null, new Date(), { record: false });
      return applyMerchantRanking({ collection: db.collection('products'), matches, query, store: config });
    },
  });
  async function get(query, limit) {
    const res = { setHeader() {}, json: body => body.map(p => p.suggestion) };
    return routes.autocomplete({ method: 'GET', store, query: { query, limit } }, res, () => 'fallback');
  }
  assert.deepEqual(await get(query, 2), ['Base 33','Base 32']);
  assert.deepEqual(await get(query, 5), ['Base 33','Base 32','Base 31','Base 0','Base 3']);
  assert.deepEqual(await get('ביי', 2), ['Base 0','Base 1']);
  assert.deepEqual(await get('none', 2), 'fallback');
  rules[0].patch.excludedProductIds = ids(rows.map((_, i) => i));
  assert.deepEqual(await get(query, 2), []);
});
