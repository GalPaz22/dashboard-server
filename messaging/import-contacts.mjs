// Contacts from another mailing tool (Flashy's CSV exports) → marketing_contacts, with consent per channel.
//
//   node messaging/import-contacts.mjs <store> --subscribers=list.csv [--subscribers=more.csv] [--unsubscribers=out.csv]
//        [--map=email:Email,phone:Phone,sms:"SMS Status"] [--sms-from-list] [--apply]
//
// Without --apply it only reads the files and prints what would happen (no customer details are printed).
// Rules, conservative on purpose (Israeli law asks for proof of consent per channel):
// - A subscribers file grants e-mail consent to rows with an e-mail, unless the row's own e-mail status says otherwise.
// - SMS consent only from an explicit SMS status column that says subscribed (or --sms-from-list, for a file that is
//   itself the SMS list).
// - An unsubscribers file revokes both channels, and is applied after the subscribers, so a revoke always wins.
// - A contact revoked earlier (our unsubscribe link) is never re-granted by an import.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { normalizeEmail, normalizePhone, upsertContact, revoke, findContact } from "./consent.mjs";

/** RFC 4180 CSV with a BOM, quoted fields and , ; or tab as the delimiter. → [{header: value}] */
export function parseCsv(text) {
  text = String(text).replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delimiter = [",", ";", "\t"].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  const [headers = [], ...body] = rows;
  const names = headers.map((h) => h.trim());
  return body.map((r) => Object.fromEntries(names.map((h, i) => [h, (r[i] ?? "").trim()])));
}

// Header patterns, checked in this order; the first header that matches wins and is not reused.
const COLUMNS = [
  ["sms", /sms|טקסט|מסרון/i, /(status|subscri|consent|opt|מנוי|סטטוס|אישור|הסכמ)/i],
  ["emailStatus", /(e-?mail|newsletter|מייל|דוא"?ל|ניוזלטר)/i, /(status|subscri|consent|opt|מנוי|סטטוס|אישור|הסכמ)/i],
  ["email", /^(e-?mail( address)?|כתובת (מייל|דוא"?ל)|מייל|דוא"?ל|אימייל)$/i],
  ["phone", /(phone|mobile|cell|tel|טלפון|נייד|סלולר)/i],
  ["first_name", /^(first[ _]?name|fname|name|full[ _]?name|שם פרטי|שם|שם מלא)$/i],
  ["subscribed_at", /(subscri.*(date|at|time)|sign.?up|created|joined|opt.?in.*date|date added|תאריך)/i],
  ["source", /(source|origin|מקור)/i],
];

/** {email, phone, first_name, emailStatus, sms, subscribed_at, source} → header name, from the headers and --map. */
export function mapColumns(headers, overrides = {}) {
  const map = {};
  const used = new Set(Object.values(overrides));
  for (const [key, a, b] of COLUMNS) {
    if (overrides[key]) { map[key] = overrides[key]; continue; }
    const hit = headers.find((h) => !used.has(h) && a.test(h) && (!b || b.test(h)));
    if (hit) { map[key] = hit; used.add(hit); }
  }
  return map;
}

const GRANTED = /^(subscribed|active|yes|true|1|y|opt.?in|opted.?in|confirmed|כן|מנוי|רשום|פעיל|מאושר)$/i;
const REVOKED = /^(unsubscribed|inactive|no|false|0|n|opt.?out|opted.?out|blocked|bounced|cleaned|complained|spam|לא|הוסר|חסום|לא פעיל)$/i;
/** "granted" | "revoked" | null (unknown or empty). */
export function readStatus(value) {
  const v = String(value ?? "").trim();
  if (!v) return null;
  if (GRANTED.test(v)) return "granted";
  if (REVOKED.test(v)) return "revoked";
  return null;
}

const date = (value) => {
  if (!value) return null;
  const t = Date.parse(String(value).replace(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/, "$3-$2-$1"));
  return Number.isFinite(t) ? new Date(t) : null;
};

/**
 * What one file means, row by row: [{email, phone, first_name, grant: {email, sms}, revoke: [channels], at, evidence}].
 * kind: "subscribers" | "unsubscribers".
 */
export function planFile(rows, { kind, file, mapping, smsFromList = false }) {
  const out = [];
  const counts = { rows: rows.length, invalid: 0, grantEmail: 0, grantSms: 0, revoke: 0, emailStatusNo: 0, smsUnknown: 0 };
  rows.forEach((row, index) => {
    const email = mapping.email ? normalizeEmail(row[mapping.email]) : null;
    const phone = mapping.phone ? normalizePhone(row[mapping.phone]) : null;
    if (!email && !phone) { counts.invalid++; return; }
    const evidence = { source: "import", file, row: index + 2, kind,
      email_status: mapping.emailStatus ? row[mapping.emailStatus] || null : null,
      sms_status: mapping.sms ? row[mapping.sms] || null : null,
      subscribed_at: mapping.subscribed_at ? row[mapping.subscribed_at] || null : null,
      signup_source: mapping.source ? row[mapping.source] || null : null };
    const entry = { email, phone, first_name: mapping.first_name ? row[mapping.first_name] : "", grant: { email: false, sms: false }, revoke: [],
      at: mapping.subscribed_at ? date(row[mapping.subscribed_at]) : null, evidence };
    if (kind === "unsubscribers") {
      entry.revoke = ["email", "sms"];
      counts.revoke++;
    } else {
      const emailStatus = mapping.emailStatus ? readStatus(row[mapping.emailStatus]) : null;
      if (email && emailStatus !== "revoked") { entry.grant.email = true; counts.grantEmail++; }
      if (emailStatus === "revoked") { entry.revoke.push("email"); counts.emailStatusNo++; }
      const smsStatus = mapping.sms ? readStatus(row[mapping.sms]) : null;
      if (phone && (smsStatus === "granted" || (smsFromList && smsStatus !== "revoked"))) { entry.grant.sms = true; counts.grantSms++; }
      else if (smsStatus === "revoked") entry.revoke.push("sms");
      else if (phone) counts.smsUnknown++;
    }
    out.push(entry);
  });
  return { entries: out, counts };
}

/** Applies planned entries: subscribers first, then every revoke. Returns counts. */
export async function applyPlan(db, entries, { now = new Date() } = {}) {
  const result = { contacts: 0, granted: { email: 0, sms: 0 }, revoked: 0, keptRevoked: 0 };
  const grants = entries.filter((e) => e.grant.email || e.grant.sms);
  const revokes = entries.filter((e) => e.revoke.length);
  for (const e of grants) {
    const before = await findContact(db, e);
    const contact = await upsertContact(db, { email: e.email, phone: e.phone, first_name: e.first_name, consented_at: e.at || undefined },
      { consent: e.grant, source: "import", evidence: e.evidence, now });
    if (!contact) continue;
    result.contacts++;
    for (const ch of ["email", "sms"]) {
      if (!e.grant[ch]) continue;
      if (before?.consent?.[ch]?.status === "revoked") result.keptRevoked++;
      else if (contact.consent?.[ch]?.status === "granted" || contact[`consent.${ch}`]?.status === "granted") result.granted[ch]++;
    }
  }
  for (const e of revokes) {
    const contact = (await findContact(db, e)) || await upsertContact(db, { email: e.email, phone: e.phone, first_name: e.first_name }, { now });
    if (!contact) continue;
    await revoke(db, contact._id, e.revoke, { source: "import", now });
    result.revoked++;
  }
  return result;
}

// ---- CLI ----
const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = process.argv.slice(2);
  const store = args.find((a) => !a.startsWith("--"));
  const all = (k) => args.filter((a) => a.startsWith(`--${k}=`)).map((a) => a.slice(k.length + 3));
  const overrides = Object.fromEntries((all("map")[0] || "").split(",").filter(Boolean).map((p) => p.split(":").map((s) => s.trim().replace(/^"|"$/g, ""))));
  const files = [...all("subscribers").map((f) => ["subscribers", f]), ...all("unsubscribers").map((f) => ["unsubscribers", f])];
  if (!store || !files.length) {
    console.error("usage: node messaging/import-contacts.mjs <store> --subscribers=a.csv [--unsubscribers=b.csv] [--map=email:Email,sms:\"SMS Status\"] [--sms-from-list] [--apply]");
    process.exit(1);
  }
  const entries = [];
  for (const [kind, path] of files) {
    const rows = parseCsv(readFileSync(path, "utf8"));
    const mapping = mapColumns(Object.keys(rows[0] || {}), overrides);
    const plan = planFile(rows, { kind, file: basename(path), mapping, smsFromList: args.includes("--sms-from-list") });
    console.log(`${basename(path)} (${kind})\n  columns: ${JSON.stringify(mapping)}\n  ${JSON.stringify(plan.counts)}`);
    if (!mapping.email && !mapping.phone) console.log("  !! no e-mail or phone column found: pass --map");
    if (kind === "subscribers" && !mapping.sms) console.log("  note: no SMS status column, so nobody gets SMS consent from this file");
    entries.push(...plan.entries);
  }
  if (!args.includes("--apply")) { console.log("\nDry run: nothing written. Add --apply to import."); process.exit(0); }
  await import("dotenv/config");
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(process.env.MONGODB_URI).connect();
  try {
    console.log(JSON.stringify(await applyPlan(client.db(store), entries)));
  } finally {
    await client.close();
  }
}
