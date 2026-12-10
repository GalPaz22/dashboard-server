// Fills the embedding of catalog rows that have none.
//
// Every catalog upsert (store syncs, the dashboard's importers) inserts a new product with embedding: null, and the
// processor that enriches rows runs only on in-stock products and only when someone starts it. On 10.12.2026 139 of
// Garmin's 471 visible rows had no embedding, 1,664 at Carmella, 870 at Mano Vino, 527 at Beautics. Such a row is
// invisible to vector search, and the concierge could only match its name's words when looking for alternatives
// (Enduro 4 got Venu 4).
//
// This job writes only what is missing: description1 (an English description written from the row and its image,
// as the processor writes it) when the row has none, and the embedding of description1 (text-embedding-3-large, the
// model queries use). It never touches category, softCategory, type, names, prices or stock: tenant modules read those.

const EMBEDDING_MODEL = "text-embedding-3-large";
const DESCRIBE_MODEL = "gemini-3.5-flash-lite";
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

export const MISSING_EMBEDDING = {
  hidden: { $ne: true },
  name: { $type: "string", $ne: "" },
  $or: [{ embedding: { $exists: false } }, { embedding: null }, { embedding: { $size: 0 } }],
};

const DESCRIBE_PROMPT = `You write the search description of one product in an online store.
Write it in English, 80–180 words, in Markdown, starting with a bold title line: the product's full English name (translate a Hebrew name).
Then: what the product is (type), brand, model or variant, size / volume / colour when given, what it is for and who it suits, and its key features.
Use only the data and the image you are given and general knowledge of that exact product. Never invent specifications, prices, stock or offers. No marketing filler.`;

const clean = (html) => String(html || "")
  .replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&[#a-z0-9]+;/gi, " ").replace(/\s+/g, " ").trim();

const categoryNames = (row) => [...(Array.isArray(row.categories) ? row.categories : []), ...(Array.isArray(row.category) ? row.category : [])]
  .map((c) => (typeof c === "string" ? c : c?.name)).filter(Boolean);

export function imageUrlOf(row) {
  const first = Array.isArray(row.images) ? row.images[0] : null;
  const url = row.image || (typeof first === "string" ? first : first?.src) || null;
  return typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
}

/** The facts the describer reads: name, categories, descriptions, sku, all plain text. */
export function productFacts(row) {
  const lines = [`Name: ${row.name}`];
  const cats = [...new Set(categoryNames(row))];
  if (cats.length) lines.push(`Store categories: ${cats.join(", ")}`);
  if (row.sku) lines.push(`SKU: ${row.sku}`);
  const short = clean(row.short_description).slice(0, 1200);
  const long = clean(row.description).slice(0, 2500);
  if (short) lines.push(`Short description: ${short}`);
  if (long && long !== short) lines.push(`Description: ${long}`);
  return lines.join("\n");
}

async function fetchImage(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > IMAGE_MAX_BYTES) return null;
    return { mimeType: type, data: buf.toString("base64") };
  } catch {
    return null;
  }
}

async function describe(row, { gemini, fetchImpl }) {
  const parts = [{ text: productFacts(row) }];
  const url = imageUrlOf(row);
  const image = url ? await fetchImage(url, fetchImpl) : null;
  if (image) parts.push({ inlineData: image });
  const res = await gemini.models.generateContent({
    model: DESCRIBE_MODEL,
    contents: [{ role: "user", parts }],
    config: { systemInstruction: DESCRIBE_PROMPT, maxOutputTokens: 700, thinkingConfig: { thinkingLevel: "MINIMAL" } },
  });
  const text = String(res.text || "").trim();
  return text.length >= 40 ? text : null;
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i], i); }
  }));
}

/**
 * One store: rows without an embedding, in-stock first. apply:false only counts and describes nothing.
 * Returns {store, missing, filled, described, failed}.
 */
export async function enrichMissing({ db, collection = "products", limit = 300, apply = false, gemini, openai, fetchImpl = fetch, concurrency = 4, log = console.log }) {
  const col = db.collection(collection);
  const missing = await col.countDocuments(MISSING_EMBEDDING);
  const out = { store: db.databaseName, missing, filled: 0, described: 0, failed: 0 };
  if (!apply || !missing) return out;
  const rows = await col.aggregate([
    { $match: MISSING_EMBEDDING },
    { $addFields: { _inStock: { $cond: [{ $eq: ["$stockStatus", "instock"] }, 0, 1] } } },
    { $sort: { _inStock: 1, _id: -1 } },
    { $limit: limit },
    { $project: { name: 1, categories: 1, category: 1, sku: 1, short_description: 1, description: 1, description1: 1, image: 1, images: 1 } },
  ]).toArray();
  await mapLimit(rows, concurrency, async (row) => {
    try {
      let description1 = typeof row.description1 === "string" && row.description1.trim().length >= 40 ? row.description1.trim() : null;
      const generated = !description1;
      if (generated) description1 = await describe(row, { gemini, fetchImpl });
      if (!description1) throw new Error("no description");
      const embedding = (await openai.embeddings.create({ model: EMBEDDING_MODEL, input: description1.slice(0, 8000) })).data[0]?.embedding;
      if (!embedding?.length) throw new Error("no embedding");
      // Only a row that is still without an embedding: a processor run in between wins.
      const res = await col.updateOne(
        { _id: row._id, $or: MISSING_EMBEDDING.$or },
        { $set: { embedding, embeddingFilledAt: new Date(), embeddingSource: "enrich-missing", ...(generated ? { description1 } : {}) } }
      );
      if (res.modifiedCount) { out.filled++; if (generated) out.described++; }
    } catch (err) {
      out.failed++;
      log(`[ENRICH] ${db.databaseName} ${row._id} ${String(row.name).slice(0, 50)}: ${err.message}`);
    }
  });
  log(`[ENRICH] ${JSON.stringify(out)}`);
  return out;
}

/** Daily run inside the server for the databases in ENRICH_MISSING_STORES (comma-separated). Off when empty. */
export function startEnrichMissing({ stores, getDb, gemini, openai, limit = 300, firstRunMs = 15 * 60 * 1000 }) {
  const names = String(stores || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!names.length) return null;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (const name of names) {
        try { await enrichMissing({ db: await getDb(name), limit, apply: true, gemini: gemini(), openai }); }
        catch (err) { console.warn(`[ENRICH] ${name} failed: ${err.message}`); }
      }
    } finally { running = false; }
  };
  const first = setTimeout(run, firstRunMs);
  const timer = setInterval(run, DAY_MS);
  first.unref?.(); timer.unref?.();
  console.log(`[ENRICH] daily missing-embedding fill for ${names.join(", ")}`);
  return { run, stop: () => { clearTimeout(first); clearInterval(timer); } };
}
