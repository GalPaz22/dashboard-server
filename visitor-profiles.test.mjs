import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {cleanBeacon, profileWrites, mountVisitorProfiles} from './visitor-profiles.mjs';

const base = { key: 'k', session_id: 'sess-1765000000000-abc123def', pv: 'pv1', first: true, ms: 42000, scroll: 80,
  page: { type: 'product', path: '/product/forerunner-170/', title: 'Forerunner 170', product: { id: '80949', name: 'Forerunner®170 – שחור/צהוב', price: 1499, in_stock: true }, categories: [{ slug: 'running.watches', name: 'שעוני ריצה' }] },
  clicks: [{ k: 'variation', t: 'צבע: שחור' }, { k: 'add_to_cart', id: '80949' }, { k: 'junk', t: 'x' }],
  visit: { id: 'v1', ref: 'google.com', src: 'google', campaign: '', landing: '/product/forerunner-170/', device: 'mobile' } };

test('a beacon is checked and trimmed', () => {
  const b = cleanBeacon(JSON.stringify(base));
  assert.equal(b.type, 'product');
  assert.equal(b.categories[0].slug, 'running_watches');
  assert.deepEqual(b.clicks.map((c) => c.k), ['variation', 'add_to_cart']);
  assert.equal(cleanBeacon({ ...base, session_id: 'user-5' }), null);
  assert.equal(cleanBeacon('not json'), null);
  assert.equal(cleanBeacon({ ...base, ms: 9e9 }).ms, 30 * 60 * 1000);
});

test('the first beacon of a page counts the view, the product, the visit and the clicks', () => {
  const [w] = profileWrites(cleanBeacon(base), new Date(0));
  assert.equal(w.update.$inc.pages, 1);
  assert.equal(w.update.$inc['products.80949.views'], 1);
  assert.equal(w.update.$inc['products.80949.ms'], 42000);
  assert.equal(w.update.$inc['clicks.add_to_cart'], 1);
  assert.equal(w.update.$inc.visits, 1);
  assert.equal(w.update.$min['price_viewed.min'], 1499);
  assert.equal(w.update.$push.trail.$slice, -40);
  assert.equal(w.update.$push.trail.$each[0].id, '80949');
});

test('a later beacon of the same page adds time only', () => {
  const writes = profileWrites(cleanBeacon({ ...base, first: false, clicks: [], ms: 5000 }), new Date(0));
  assert.equal(writes[0].update.$inc.pages, undefined);
  assert.equal(writes[0].update.$inc['products.80949.views'], undefined);
  assert.equal(writes[0].update.$inc['products.80949.ms'], 5000);
  assert.equal(writes[0].update.$push, undefined);
  assert.deepEqual(writes[1].arrayFilters, [{ 'e.pv': 'pv1' }]);
});

test('the route writes for a profile store and ignores others', async () => {
  const calls = [];
  const collection = { createIndex: async () => {}, updateOne: async (...args) => calls.push(args) };
  const app = express();
  process.env.PROFILE_TRACKING_STORES = 'garmin';
  mountVisitorProfiles(app, { express,
    getStoreConfigByApiKey: async (key) => (key === 'k' ? { dbName: 'garmin' } : key === 'o' ? { dbName: 'other' } : null),
    getMongoClient: async () => ({ db: () => ({ collection: () => collection }) }) });
  const server = app.listen(0); const port = server.address().port;
  const post = (body) => fetch(`http://127.0.0.1:${port}/profile/beacon`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body });
  assert.equal((await post(JSON.stringify(base))).status, 204);
  await post(JSON.stringify({ ...base, key: 'o' }));
  await post(JSON.stringify({ ...base, key: 'bad' }));
  await new Promise((r) => setTimeout(r, 50));
  server.close();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0]._id, base.session_id);
  assert.equal(calls[0][2].upsert, true);
});
