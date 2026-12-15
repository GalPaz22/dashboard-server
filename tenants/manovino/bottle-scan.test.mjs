import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePhoto, settle, groupCandidates, createBottleScan, DIMENSIONS, EMBED_MODEL } from './bottle-scan.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const vec = (i) => Array.from({ length: DIMENSIONS }, (_, k) => (k === i ? 1 : 0.001));

test('parsePhoto accepts a real PNG and refuses text dressed as an image', () => {
  assert.equal(parsePhoto(PNG).mime, 'image/png');
  assert.throws(() => parsePhoto('data:image/jpeg;base64,' + Buffer.from('hello world!').toString('base64')), /invalid_image/);
  assert.throws(() => parsePhoto('not a data url'), /invalid_image/);
  assert.throws(() => parsePhoto(PNG, 10), /image_too_large/);
});

test('settle opens only on one clear match and never on a shared photo', () => {
  const a = { id: '1', image: 'A' }, b = { id: '2', image: 'B' }, a375 = { id: '3', image: 'A' };
  assert.equal(settle({ bottleVisible: true, label: 'x', matches: [{ id: '2', confidence: 0.97, verdict: 'match' }] }, [a, b]).autoOpen, true);
  // Two products share photo A: the shopper chooses the size.
  const shared = settle({ bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.97, verdict: 'match' }] }, [a, a375]);
  assert.equal(shared.autoOpen, false);
  assert.deepEqual(shared.matches.map(m => m.id), ['1']);
  // "uncertain" is capped below the open line; ids not offered are dropped; no bottle = no matches.
  const unsure = settle({ bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.99, verdict: 'uncertain' }, { id: '9', confidence: 1, verdict: 'match' }] }, [a, b]);
  assert.deepEqual(unsure.matches, [{ id: '1', confidence: 0.89 }]);
  assert.equal(unsure.autoOpen, false);
  assert.deepEqual(settle({ bottleVisible: false, label: '', matches: [{ id: '1', confidence: 1, verdict: 'match' }] }, [a]).matches, []);
  // Two close matches: show both, open neither.
  assert.equal(settle({ bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.96, verdict: 'match' }, { id: '2', confidence: 0.9, verdict: 'match' }] }, [a, b]).autoOpen, false);
  assert.throws(() => settle({ matches: [] }, [a]), /invalid_visual_verification/);
});

test('groupCandidates ranks by similarity and sends a shared photo once', () => {
  const entries = [
    { image: 'A', vector: vec(0), product: { id: '1' } },
    { image: 'A', vector: vec(0), product: { id: '3' } },
    { image: 'B', vector: vec(1), product: { id: '2' } }
  ];
  const groups = groupCandidates(vec(1), entries, 12);
  assert.deepEqual(groups.map(g => g.image), ['B', 'A']);
  assert.deepEqual(groups[1].products.map(p => p.id), ['1', '3']);
  assert.equal(groupCandidates(vec(1), entries, 1).length, 1);
});

function fakeDb({ products, images }) {
  const inserted = [], updated = [];
  const find = rows => () => ({ toArray: async () => rows });
  return {
    inserted, updated,
    collection(name) {
      if (name === 'products') return { find: find(products) };
      if (name === 'bottle_images') return { find: (q) => ({ toArray: async () => images.filter(r => q.image.$in.includes(r.image)) }) };
      if (name === 'bottle_scans') return { insertOne: async d => { inserted.push(d); }, updateOne: async (q, u) => { updated.push([q, u]); } };
      throw new Error(name);
    }
  };
}
const res = () => { const r = { statusCode: 200, headers: {}, status(c) { r.statusCode = c; return r; }, set(k, v) { r.headers[k] = v; return r; }, json(v) { r.body = v; return r; } }; return r; };

test('the route answers only Mano Vino, returns shop data and logs no photo', async () => {
  const db = fakeDb({
    products: [{ id: 47910, name: 'גראז׳ דה פאפא לבן', price: 152, image: 'A', url: 'https://www.manovino.co.il/shop/wines/israel/?ItemID=47910' }, { id: 47917, name: 'אחר', price: 99, image: 'B', url: 'u2' }],
    images: [{ image: 'A', vector: vec(0), model: EMBED_MODEL, thumb: Buffer.from('a'), mime: 'image/jpeg' }, { image: 'B', vector: vec(1), model: EMBED_MODEL, thumb: Buffer.from('b'), mime: 'image/jpeg' }]
  });
  let seenCandidates;
  const scanner = createBottleScan({
    getDb: async () => db, key: () => 'k', embed: async () => vec(0),
    check: async (photo, candidates) => { seenCandidates = candidates; return settle({ bottleVisible: true, label: 'Garage de Papa', matches: [{ id: '47910', confidence: 0.96, verdict: 'match' }] }, candidates.flatMap(c => c.products)); }
  });
  const other = res();
  await scanner.handler({ store: { dbName: 'garmin' }, body: { image: PNG } }, other);
  assert.equal(other.statusCode, 404);

  const r = res();
  await scanner.handler({ store: { dbName: 'manoVino' }, body: { image: PNG, visitor_id: 'vis_1' } }, r);
  assert.equal(r.statusCode, 200);
  assert.equal(seenCandidates[0].image, 'A');
  assert.equal(seenCandidates[0].thumb.data, Buffer.from('a').toString('base64'));
  assert.equal(r.body.autoOpen, true);
  assert.deepEqual(r.body.matches[0], { id: '47910', name: 'גראז׳ דה פאפא לבן', price: 152, salePrice: undefined, image: 'A', url: 'https://www.manovino.co.il/shop/wines/israel/?ItemID=47910', confidence: 0.96, volume: undefined });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(db.inserted.length, 1);
  assert.equal(JSON.stringify(db.inserted[0]).includes('iVBOR'), false);
  assert.equal(db.inserted[0].visitor_id, 'vis_1');

  const ev = res();
  await scanner.event({ store: { dbName: 'manoVino' }, body: { scan_id: r.body.scan_id, action: 'open', id: '47910' } }, ev);
  assert.equal(ev.body.ok, true);
  assert.equal(db.updated[0][0].scan_id, r.body.scan_id);
});

test('a visitor gets 20 scans an hour', async () => {
  const db = fakeDb({ products: [{ id: 1, name: 'x', image: 'A', url: 'u' }], images: [{ image: 'A', vector: vec(0), thumb: Buffer.from('a') }] });
  const scanner = createBottleScan({ getDb: async () => db, key: () => 'k', embed: async () => vec(0), check: async () => ({ bottleVisible: false, label: '', matches: [], autoOpen: false }) });
  let last;
  for (let i = 0; i < 21; i++) { last = res(); await scanner.handler({ store: { dbName: 'manoVino' }, body: { image: PNG, visitor_id: 'vis_q' } }, last); }
  assert.equal(last.statusCode, 429);
});

test('no key: 503, the page says the scan is unavailable', async () => {
  const db = fakeDb({ products: [], images: [] });
  const r = res();
  await createBottleScan({ getDb: async () => db, key: () => '' }).handler({ store: { dbName: 'manoVino' }, body: { image: PNG } }, r);
  assert.equal(r.statusCode, 503);
});

test('a label that names another wine of the same producer is dropped', () => {
  const red = { id: '94211', image: 'A' }, sibling = { id: '94209', image: 'B' };
  const out = settle({ bottleVisible: true, label: 'VALE D. MARIA DOURO SUPERIOR', matches: [{ id: '94211', confidence: 0.95, verdict: 'match', nameAgrees: false }, { id: '94209', confidence: 0.7, verdict: 'uncertain', nameAgrees: true }] }, [red, sibling]);
  assert.deepEqual(out.matches, [{ id: '94209', confidence: 0.7 }]);
  assert.equal(out.autoOpen, false);
});

test('a slow comparison is retried once with the six closest photos', async () => {
  const products = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: 'w' + i, image: 'I' + i, url: 'u' + i }));
  const db = fakeDb({ products, images: products.map((p, i) => ({ image: p.image, vector: vec(i), thumb: Buffer.from('x') })) });
  const calls = [];
  const scanner = createBottleScan({ getDb: async () => db, key: () => 'k', embed: async () => vec(0),
    check: async (photo, candidates) => { calls.push(candidates.length); if (calls.length === 1) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); return { bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.97 }], autoOpen: true }; } });
  const out = await scanner.scan({ mime: 'image/png', data: 'x' });
  assert.deepEqual(calls, [9, 6]);
  assert.equal(out.matches[0].id, '1');
});
