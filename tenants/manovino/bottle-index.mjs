// Builds manoVino.bottle_images for the bottle scan (bottle-scan.mjs): one row per catalog photo of a product the site shows,
// with a gemini-embedding-2 vector and a small JPEG copy (longest side 768 px) that the scan shows the model.
// Run on a Mac (the copy is made with `sips`):
//   node tenants/manovino/bottle-index.mjs              only photos that have no row yet
//   node tenants/manovino/bottle-index.mjs --refresh    every photo again
//   KIOSK_INDEX=~/Desktop/mano-kiosk/server/cache/visual-index.json node …   reuse the kiosk's vectors for the same photos
// Reads products (read-only) and writes only bottle_images.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import { MongoClient, Binary } from 'mongodb';
import { DIMENSIONS, EMBED_MODEL, embedImage, validVector } from './bottle-scan.mjs';

dotenv.config({ path: new URL('../../.env', import.meta.url).pathname });
const run = promisify(execFile);
const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
const refresh = process.argv.includes('--refresh');
if (!key) throw new Error('GEMINI_API_KEY or GOOGLE_API_KEY missing');

const kiosk = new Map();
if (process.env.KIOSK_INDEX) {
  const idx = JSON.parse(await fs.readFile(process.env.KIOSK_INDEX.replace(/^~/, os.homedir()), 'utf8'));
  if (idx.model === EMBED_MODEL && idx.dimensions === DIMENSIONS) for (const e of idx.entries) if (validVector(e.vector)) kiosk.set(e.image, e.vector);
  console.log(`[bottle-index] ${kiosk.size} kiosk vectors available`);
}

const client = await MongoClient.connect(process.env.MONGODB_URI);
const db = client.db('manoVino');
const rows = db.collection('bottle_images');
await rows.createIndex({ image: 1 }, { unique: true });
// Every bottle the site shows, sold out too (a sold-out bottle gets its own answer: notify me + options like it).
const products = await db.collection('products').find({ hidden: { $ne: true }, image: { $type: 'string', $ne: '' }, url: { $type: 'string', $not: /\/shop\/inactive\//i } }, { projection: { image: 1 } }).toArray();
const images = [...new Set(products.map(p => p.image))];
const have = new Set(refresh ? [] : (await rows.find({ image: { $in: images }, model: EMBED_MODEL, thumb: { $exists: true } }, { projection: { image: 1 } }).toArray()).map(r => r.image));
const queue = images.filter(u => !have.has(u));
console.log(`[bottle-index] ${images.length} photos, ${queue.length} to build`);

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mv-bottles-'));
async function thumbOf(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== 'media.getmood.io') throw new Error('unsupported_host');
  const r = await fetch(u, { signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!r.ok) throw new Error('status_' + r.status);
  const src = path.join(tmp, crypto.randomUUID()), out = src + '.jpg';
  await fs.writeFile(src, Buffer.from(await r.arrayBuffer()));
  await run('sips', ['-Z', '768', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', src, '--out', out]);
  const bytes = await fs.readFile(out);
  await fs.rm(src, { force: true }); await fs.rm(out, { force: true });
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('not_jpeg');
  return bytes;
}
const retry = async fn => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= 3) throw e; await new Promise(r => setTimeout(r, 1000 * 2 ** i)); } } };

let cursor = 0, done = 0, reused = 0;
const failures = [];
async function worker() {
  while (cursor < queue.length) {
    const url = queue[cursor++];
    try {
      const thumb = await retry(() => thumbOf(url));
      let vector = kiosk.get(url);
      if (vector) reused++;
      else vector = await retry(() => embedImage({ mime: 'image/jpeg', data: thumb.toString('base64') }, { key }));
      await rows.updateOne({ image: url }, { $set: { image: url, thumb: new Binary(thumb), mime: 'image/jpeg', bytes: thumb.length, vector, model: EMBED_MODEL, dimensions: DIMENSIONS, updatedAt: new Date() } }, { upsert: true });
    } catch (e) { failures.push({ url, error: e.message }); }
    if (++done % 25 === 0) console.log(`[bottle-index] ${done}/${queue.length} (${reused} kiosk vectors, ${failures.length} failed)`);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
await fs.rm(tmp, { recursive: true, force: true });
console.log(`[bottle-index] done: ${done - failures.length} built, ${reused} kiosk vectors reused, ${failures.length} failed`);
if (failures.length) { console.log(JSON.stringify(failures.slice(0, 20))); process.exitCode = 1; }
await client.close();
