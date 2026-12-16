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

test('settle decides: a sure match is found, anything less is not exactly this', () => {
  const a = { id: '1', image: 'A' }, b = { id: '2', image: 'B' }, a375 = { id: '3', image: 'A' };
  const sure = settle({ bottleVisible: true, label: 'x', matches: [{ id: '2', confidence: 0.97, verdict: 'match' }], identified: { type: 'red', description: 'יין אדום' } }, [a, b]);
  assert.equal(sure.found, '2');
  assert.deepEqual(sure.identified, { type: 'red', description: 'יין אדום' });
  // The engine decides even when two sizes share one photo: the top one opens.
  assert.equal(settle({ bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.97, verdict: 'match' }, { id: '3', confidence: 0.92, verdict: 'match' }] }, [a, a375]).found, '1');
  // "uncertain" never opens; ids not offered are dropped; no bottle = nothing, and no description.
  const unsure = settle({ bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.99, verdict: 'uncertain' }, { id: '9', confidence: 1, verdict: 'match' }] }, [a, b]);
  assert.deepEqual(unsure.matches, [{ id: '1', confidence: 0.89 }]);
  assert.equal(unsure.found, null);
  const none = settle({ bottleVisible: false, label: '', matches: [{ id: '1', confidence: 1, verdict: 'match' }], identified: { type: 'red', description: 'x' } }, [a]);
  assert.deepEqual([none.matches, none.found, none.identified.description], [[], null, '']);
  assert.equal(settle({ bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.85, verdict: 'match' }] }, [a]).found, null);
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
      if (name === 'products') return { find: find(products), findOne: async q => products.find(p => String(p.id) === String(q.id)) || null, aggregate: () => ({ toArray: async () => [] }) };
      if (name === 'bottle_images') return { find: (q) => ({ toArray: async () => images.filter(r => q.image.$in.includes(r.image)) }) };
      if (name === 'bottle_scans') return { insertOne: async d => { inserted.push(d); }, updateOne: async (q, u) => { updated.push([q, u]); } };
      throw new Error(name);
    }
  };
}
const res = () => { const r = { statusCode: 200, headers: {}, status(c) { r.statusCode = c; return r; }, set(k, v) { r.headers[k] = v; return r; }, json(v) { r.body = v; return r; } }; return r; };

test('the route answers only Mano Vino, returns shop data and logs no photo', async () => {
  const db = fakeDb({
    products: [{ id: 47910, name: 'גראז׳ דה פאפא לבן', price: 152, image: 'A', url: 'https://www.manovino.co.il/shop/wines/israel/?ItemID=47910', stockStatus: 'instock' }, { id: 47917, name: 'אחר', price: 99, image: 'B', url: 'u2', stockStatus: 'instock' }],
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
  assert.equal(r.body.outcome, 'in_stock');
  assert.deepEqual(r.body.found, { id: '47910', name: 'גראז׳ דה פאפא לבן', price: 152, salePrice: undefined, image: 'A', url: 'https://www.manovino.co.il/shop/wines/israel/?ItemID=47910', inStock: true, volume: undefined });
  assert.deepEqual(r.body.similar, []);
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
  assert.equal(out.found, null);
});

test('a slow comparison is retried once with the six closest photos', async () => {
  const products = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: 'w' + i, image: 'I' + i, url: 'u' + i }));
  const db = fakeDb({ products, images: products.map((p, i) => ({ image: p.image, vector: vec(i), thumb: Buffer.from('x') })) });
  const calls = [];
  const scanner = createBottleScan({ getDb: async () => db, key: () => 'k', embed: async () => vec(0),
    check: async (photo, candidates) => { calls.push(candidates.length); if (calls.length === 1) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); return { bottleVisible: true, label: '', matches: [{ id: '1', confidence: 0.97 }], found: '1', identified: { type: 'red', description: '' } }; } });
  const out = await scanner.scan({ mime: 'image/png', data: 'x' });
  assert.deepEqual(calls, [9, 6]);
  assert.equal(out.found.id, '1');
});

test('not in the shop: what it might be first, then in-stock wines like the description, never retired or gift boxes', async () => {
  const products = [{ id: 1, name: 'קרוב', image: 'A', url: 'u1', stockStatus: 'instock' }, { id: 2, name: 'אחר', image: 'B', url: 'u2', stockStatus: 'instock' }, { id: 3, name: 'אזל', image: 'C', url: 'u3', stockStatus: 'outofstock' }];
  const db = fakeDb({ products, images: [{ image: 'A', vector: vec(0), thumb: Buffer.from('a') }, { image: 'B', vector: vec(1), thumb: Buffer.from('b') }, { image: 'C', vector: vec(0), thumb: Buffer.from('c') }] });
  const products2 = db.collection('products');
  let pipeline;
  products2.aggregate = p => { pipeline = p; return { toArray: async () => [{ id: 7, name: 'דורו אדום', image: 'I7', url: '/shop/wines/portugal/?ItemID=7', stockStatus: 'instock' }, { id: 8, name: 'ישן', image: 'I8', url: '/shop/inactive/?ItemID=8', stockStatus: 'instock' }, { id: 9, name: 'מארז מזח | כשר', image: 'I9', url: 'u9', stockStatus: 'instock' }, { id: 2, name: 'אחר', image: 'B', url: 'u2', stockStatus: 'instock' }] }; };
  const orig = db.collection.bind(db); db.collection = n => n === 'products' ? products2 : orig(n);
  const texts = [];
  const scanner = createBottleScan({ getDb: async () => db, key: () => 'k', embed: async () => vec(0), embedText: async t => { texts.push(t); return [0.1]; },
    check: async () => ({ bottleVisible: true, label: 'VALE D. MARIA', matches: [{ id: '3', confidence: 0.75 }, { id: '2', confidence: 0.7 }], found: null, identified: { type: 'red', description: 'יין אדום מפורטוגל, דורו' } }) });
  const r = res();
  await scanner.handler({ store: { dbName: 'manoVino' }, body: { image: PNG, visitor_id: 'vis_s' } }, r);
  assert.equal(r.body.found, null);
  assert.equal(r.body.outcome, 'not_carried');
  // The sold-out lookalike (3) is never offered as an option.
  assert.deepEqual(r.body.similar.map(p => p.id), ['2', '7', '1']);
  assert.deepEqual(texts, ['יין אדום מפורטוגל, דורו']);
  assert.equal(pipeline[0].$vectorSearch.filter.stockStatus, 'instock');
});

test('a label that names another wine stops the page from opening; the bottle still heads the similar list', async () => {
  const products = [{ id: 94211, name: 'אולדה וולה ד. מריה "וינחס דו סבור" יין אדום', image: 'A', url: 'u1', stockStatus: 'instock' }];
  const db = fakeDb({ products, images: [{ image: 'A', vector: vec(0), thumb: Buffer.from('a') }] });
  const asked = [];
  const make = verdict => createBottleScan({ getDb: async () => db, key: () => 'k', embed: async () => vec(0),
    nameCheck: async (label, name) => { asked.push([label, name]); return verdict; },
    check: async () => ({ bottleVisible: true, label: 'VALE D. MARIA DOURO SUPERIOR', matches: [{ id: '94211', confidence: 0.96 }], found: '94211', identified: { type: 'red', description: '' } }) });
  const no = await make('different').scan({ mime: 'image/png', data: 'x' });
  assert.equal(no.found, null);
  assert.deepEqual(no.similar.map(p => p.id), ['94211']);
  assert.deepEqual(asked[0], ['VALE D. MARIA DOURO SUPERIOR', products[0].name]);
  assert.equal((await make('same').scan({ mime: 'image/png', data: 'x' })).found.id, '94211');
  assert.equal((await make('unknown').scan({ mime: 'image/png', data: 'x' })).found.id, '94211');
});

test('three outcomes: in stock → one more like it; sold out → in-stock options like it; never itself or sold out', async () => {
  const products = [{ id: 10, name: 'במלאי', image: 'A', url: 'u10', stockStatus: 'instock', embedding: [1, 0] }, { id: 11, name: 'אזל', image: 'B', url: 'u11', stockStatus: 'outofstock', embedding: [0, 1] }];
  const db = fakeDb({ products, images: [{ image: 'A', vector: vec(0), thumb: Buffer.from('a') }, { image: 'B', vector: vec(1), thumb: Buffer.from('b') }] });
  const col = db.collection('products'), orig = db.collection.bind(db);
  const queries = [];
  col.aggregate = p => { queries.push(p[0].$vectorSearch); return { toArray: async () => [{ id: 10, name: 'במלאי', image: 'A', url: 'u10', stockStatus: 'instock' }, { id: 20, name: 'דומה 1', image: 'X', url: 'u20', stockStatus: 'instock' }, { id: 21, name: 'מארז דומה', image: 'Y', url: 'u21', stockStatus: 'instock' }, { id: 22, name: 'דומה 2', image: 'Z', url: 'u22', stockStatus: 'instock' }, { id: 23, name: 'דומה 3', image: 'W', url: 'u23', stockStatus: 'instock' }] }; };
  db.collection = n => n === 'products' ? col : orig(n);
  const make = id => createBottleScan({ getDb: async () => db, key: () => 'k', embed: async () => vec(0), nameCheck: async () => 'same',
    check: async () => ({ bottleVisible: true, label: 'x', matches: [{ id, confidence: 0.97 }], found: id, identified: { type: 'red', description: 'd' } }) });
  const inStock = await make('10').scan({ mime: 'image/png', data: 'x' });
  assert.equal(inStock.outcome, 'in_stock');
  assert.deepEqual(inStock.similar.map(p => p.id), ['20']);
  assert.deepEqual(queries[0].queryVector, [1, 0]);
  assert.equal(queries[0].filter.stockStatus, 'instock');
  const soldOut = await make('11').scan({ mime: 'image/png', data: 'x' });
  assert.equal(soldOut.outcome, 'sold_out');
  assert.equal(soldOut.found.inStock, false);
  assert.deepEqual(soldOut.similar.map(p => p.id), ['10', '20', '22', '23']);
});
