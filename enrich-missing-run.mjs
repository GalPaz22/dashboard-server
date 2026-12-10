// Fill missing embeddings by hand. Counts only, unless --write is given.
//   node enrich-missing-run.mjs garmin carmella                 how many rows lack one
//   node enrich-missing-run.mjs garmin --write --limit=20       fill up to 20 rows per store
import "dotenv/config";
import { MongoClient } from "mongodb";
import { GoogleGenAI } from "@google/genai";
import { OpenAI } from "openai";
import { enrichMissing } from "./enrich-missing.mjs";

const stores = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const write = process.argv.includes("--write");
const limit = Number(process.argv.find((a) => a.startsWith("--limit="))?.split("=")[1]) || 300;
if (!stores.length) {
  console.error("usage: node enrich-missing-run.mjs <dbName> [...] [--write] [--limit=N]");
  process.exit(1);
}
const client = await new MongoClient(process.env.MONGODB_URI).connect();
const gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY });
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
try {
  for (const store of stores) {
    const summary = await enrichMissing({ db: client.db(store), limit, apply: write, gemini, openai });
    console.log(store, JSON.stringify(summary));
  }
} finally {
  await client.close();
}
