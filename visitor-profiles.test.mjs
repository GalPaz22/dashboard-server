import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {cleanBeacon, profileWrites, mountVisitorProfiles, profileStores} from './visitor-profiles.mjs';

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

import {tasteSignals, tasteIncrements, tasteGrowth, TASTE_HALF_LIFE_MS} from './visitor-profiles.mjs';
import {productFacets, textFacets, categoryFacets, variationFacets, createGarminTaste} from './tenants/garmin/taste.mjs';

const fr170 = { id: 80949, name: 'Forerunner®170 – שחור/צהוב', categories: [{ slug: 'forerunner', name: 'GARMIN Forerunner' }, { slug: 'running-watch', name: 'שעוני ריצה' }, { slug: 'smart-watches-for-woman', name: 'שעונים חכמים לנשים' }],
  softCategory: ['שעון עם מוזיקה (Spotify)'], attributes: [{ name: 'צבע', options: ['שחור/צהוב'] }, { name: 'הרכב הרצועה', options: ['סיליקון'] }, { name: 'מסך צבעוני', options: ['AMOLED'] }] };

test('a Garmin product says sport, series, type, colour, material, feature and audience', () => {
  const f = productFacets(fr170);
  assert.ok(f.sport['ריצה'] && f.series.Forerunner && f.type['שעון'] && f.colour['שחור'] && f.colour['צהוב']);
  assert.ok(f.material['סיליקון'] && f.feature.AMOLED && f.feature['מוזיקה'] && f.audience['נשים']);
  assert.deepEqual(Object.keys(productFacets({ name: 'fēnix® 8 – 47 mm, AMOLED, Titanium' }).colour), [], 'Titanium is not tan');
  assert.equal(Object.keys(productFacets({ name: 'quatix® 8 - 51 mm, AMOLED' }).type)[0], 'שעון');
});

test('searches, category pages and chosen variations carry taste too', () => {
  assert.deepEqual(Object.keys(textFacets('רצועה לונו 4 עור').series), ['Venu']);
  assert.ok(textFacets('שעון לחייל').sport['שטח וטקטי']);
  assert.ok(categoryFacets([{ slug: 'diving-watches', name: 'שעוני צלילה' }]).sport['צלילה']);
  assert.ok(variationFacets('colour: שחור').colour['שחור']);
});

test('one beacon becomes weighted taste increments; a later signal grows more', async () => {
  const source = { product: async (id) => (String(id) === '80949' ? productFacets(fr170) : null), categories: categoryFacets, text: textFacets, variation: variationFacets };
  const b = cleanBeacon({ ...base, ms: 180000, clicks: [{ k: 'add_to_cart', id: '80949' }, { k: 'variation', t: 'צבע: כחול' }] });
  const signals = await tasteSignals(b, source);
  assert.equal(signals[0].w, 3, 'view: half on arrival + one for three minutes, times 2');
  const now = Date.UTC(2026, 11, 1);
  const inc = tasteIncrements(signals, now);
  assert.equal(inc['taste.series.Forerunner'], 3 + 4.5);
  assert.equal(inc['taste.colour.כחול'], 1.5);
  const later = tasteIncrements(signals, now + TASTE_HALF_LIFE_MS);
  assert.equal(later['taste.series.Forerunner'], 2 * inc['taste.series.Forerunner']);
  assert.equal(tasteGrowth(now), 1);
});

test('the Garmin source reads the catalog once and answers by id', async () => {
  let reads = 0;
  const source = createGarminTaste({ getCollection: async () => ({ find: () => ({ toArray: async () => { reads++; return [fr170]; } }) }) });
  assert.ok((await source.product('80949')).series.Forerunner);
  assert.equal(await source.product('1'), null);
  assert.equal(reads, 1);
});

test('the route adds taste to the profile update', async () => {
  const calls = [];
  const collection = { createIndex: async () => {}, updateOne: async (...args) => calls.push(args) };
  const app = express();
  mountVisitorProfiles(app, { express,
    getStoreConfigByApiKey: async () => ({ dbName: 'garmin' }),
    getMongoClient: async () => ({ db: () => ({ collection: () => collection }) }),
    tasteSource: () => ({ product: async () => productFacets(fr170), categories: categoryFacets, text: textFacets, variation: variationFacets }) });
  const server = app.listen(0);
  await fetch(`http://127.0.0.1:${server.address().port}/profile/beacon`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(base) });
  await new Promise((r) => setTimeout(r, 50));
  server.close();
  assert.ok(calls[0][1].$inc['taste.sport.ריצה'] > 0);
  assert.ok(calls[0][1].$set.taste_at instanceof Date);
});

test('Mano Vino beacons (vis_ ids) are kept, with no env needed', async () => {
  assert.ok(cleanBeacon({ ...base, session_id: 'vis_1791097501952_t96wm8l1x' }));
  assert.equal(cleanBeacon({ ...base, session_id: 'vis_x' }), null);
  assert.equal(cleanBeacon({ ...base, session_id: 'other_1791097501952' }), null);
  const calls = [];
  const collection = { createIndex: async () => {}, updateOne: async (...args) => calls.push(args) };
  const app = express();
  delete process.env.PROFILE_TRACKING_STORES;
  mountVisitorProfiles(app, { express,
    getStoreConfigByApiKey: async (key) => (key === 'mv' ? { dbName: 'manoVino' } : null),
    getMongoClient: async () => ({ db: () => ({ collection: () => collection }) }) });
  const server = app.listen(0);
  await fetch(`http://127.0.0.1:${server.address().port}/profile/beacon`, { method: 'POST', headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ ...base, key: 'mv', session_id: 'vis_1791097501952_t96wm8l1x', page: { type: 'category', path: '/shop/wines/israel', categories: [{ slug: 'wines/israel', name: 'ישראל' }] } }) });
  await new Promise((r) => setTimeout(r, 50));
  server.close();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0]._id, 'vis_1791097501952_t96wm8l1x');
  assert.equal(calls[0][1].$inc['categories.wines/israel.views'], 1);
});

test('Beautics beacons (vis- ids) are kept, with no env needed', async () => {
  assert.ok(cleanBeacon({ ...base, session_id: 'vis-1791097501952-t96wm8l1x' }));
  assert.equal(cleanBeacon({ ...base, session_id: 'vis-x' }), null);
  const calls = [];
  const collection = { createIndex: async () => {}, updateOne: async (...args) => calls.push(args) };
  const app = express();
  delete process.env.PROFILE_TRACKING_STORES;
  mountVisitorProfiles(app, { express,
    getStoreConfigByApiKey: async (key) => (key === 'bt' ? { dbName: 'woo-beautics-shop-co-il' } : null),
    getMongoClient: async () => ({ db: () => ({ collection: () => collection }) }) });
  const server = app.listen(0);
  await fetch(`http://127.0.0.1:${server.address().port}/profile/beacon`, { method: 'POST', headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ ...base, key: 'bt', session_id: 'vis-1791097501952-t96wm8l1x', page: { type: 'product', path: '/product/gel', product: { id: '210633', name: 'לק ג׳ל', price: 39 } } }) });
  await new Promise((r) => setTimeout(r, 50));
  server.close();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0]._id, 'vis-1791097501952-t96wm8l1x');
});

test('Shipi beacons (vis-<uuid> ids) are on by default', () => {
  assert.ok(profileStores().has('shipi'));
  assert.ok(profileStores().has('yashas-wood'));
  assert.ok(cleanBeacon({ ...base, session_id: 'vis-3f2b8c1e-9a4d-4e7b-8c21-5d6f0a1b2c3d' }));
});
