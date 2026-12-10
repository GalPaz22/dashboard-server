import test from 'node:test';
import assert from 'node:assert/strict';
import {productFacts, imageUrlOf, enrichMissing} from './enrich-missing.mjs';

test('facts are plain text; the image is the first https one', () => {
  const row = {name: 'Enduro™ 4', categories: [{name: 'GARMIN ENDURO'}, {name: 'שעונים חכמים'}], short_description: '<p><strong>שעון</strong> שטח</p>', description: '<style>.x{}</style>'};
  assert.equal(productFacts(row), 'Name: Enduro™ 4\nStore categories: GARMIN ENDURO, שעונים חכמים\nShort description: שעון שטח');
  assert.equal(imageUrlOf({images: [{src: 'https://a/b.jpg'}]}), 'https://a/b.jpg');
  assert.equal(imageUrlOf({image: 'http://a/b.jpg'}), null);
});

test('only rows without an embedding are written, with description1 only when it was missing', async () => {
  const rows = [{_id: 1, name: 'A', description1: '**A** an existing long English description of the product.'}, {_id: 2, name: 'B'}];
  const writes = [];
  const col = {
    countDocuments: async () => 2,
    aggregate: () => ({toArray: async () => rows}),
    updateOne: async (filter, update) => { writes.push([filter, update.$set]); return {modifiedCount: 1}; },
  };
  const db = {databaseName: 't', collection: () => col};
  const gemini = {models: {generateContent: async () => ({text: '**B** a generated English description of product B.'})}};
  const openai = {embeddings: {create: async ({input}) => ({data: [{embedding: [input.length]}]})}};
  const out = await enrichMissing({db, apply: true, gemini, openai, fetchImpl: async () => { throw new Error('no net'); }, log: () => {}});
  assert.deepEqual(out, {store: 't', missing: 2, filled: 2, described: 1, failed: 0});
  const byId = Object.fromEntries(writes.map(([f, set]) => [f._id, set]));
  assert.ok(writes.every(([f]) => f.$or));
  assert.equal(byId[1].description1, undefined);
  assert.equal(byId[2].description1, '**B** a generated English description of product B.');
  assert.equal(byId[2].embeddingSource, 'enrich-missing');
  assert.equal(await enrichMissing({db, apply: false}).then(o => o.filled), 0);
});
