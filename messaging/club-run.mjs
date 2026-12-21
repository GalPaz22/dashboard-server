// The club and review-request passes by hand, reading only: what would go out now. No customer details are printed.
//   node messaging/club-run.mjs manoVino [--assume-consent] [--at=ISO] [--preview=dir]
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { MongoClient } from "mongodb";
import { runClub, memberState, CRM } from "./club.mjs";
import { runReviewRequests, orderProducts } from "./reviews.mjs";
import { clubEmail, reviewRequestEmail, reviewPage, memberPage } from "./club-templates.mjs";
import { logSender } from "./providers.mjs";
import { storeProfile } from "./stores.mjs";

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith("--"));
const flag = (k) => args.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=");
const store = storeProfile(name);
if (!store?.club) { console.error("usage: node messaging/club-run.mjs <store with a club> [--assume-consent] [--at=ISO] [--preview=dir]"); process.exit(1); }
const client = await new MongoClient(process.env.MONGODB_URI, { readPreference: "secondaryPreferred" }).connect();
try {
  const db = client.db(name);
  const now = flag("at") ? new Date(flag("at")) : new Date();
  const common = { store, live: false, now, assumeConsent: args.includes("--assume-consent"), senders: { email: logSender("email") }, secret: "dry-run", baseUrl: "https://api.semantix-ai.com" };
  const reviews = await runReviewRequests(db, { ...common, rules: { ...(await import("./reviews.mjs")).REVIEW_RULES, maxPerRun: 1e6 } });
  console.log("review_request", JSON.stringify({ ...reviews, wouldSend: undefined }));
  const club = await runClub(db, common);
  console.log("club (due = before daily caps)", JSON.stringify(club, null, 1));
  const dir = flag("preview");
  if (dir) {
    mkdirSync(dir, { recursive: true });
    const demo = { ...store, address: store.address || "[כתובת העסק]", club: { ...store.club, coupons: { birthday: { all: "HBD-DEMO" } } } };
    const items = (await db.collection("products").find({ stockStatus: "instock", hidden: { $ne: true }, image: { $type: "string" } }).sort({ updatedAt: -1 }).limit(3).toArray())
      .map((p) => ({ product_id: String(p.ItemID), name: String(p.name).split("|")[0].trim(), price: p.price, image: p.image, url: p.url }));
    const state = memberState({ purchases: { total: 3, spent: 1240, last_at: new Date(+now - 40 * 864e5), cycle_days: 35 }, loyalty: { member: true } }, null, store.club.tiers);
    const links = { memberUrl: "https://api.semantix-ai.com/m/club/demo", unsubscribeUrl: "https://api.semantix-ai.com/m/u/demo" };
    for (const flow of ["birthday", "tier_up", "replenish", "winback"]) {
      const s = flow === "tier_up" ? memberState({ purchases: { spent: 1600 } }, null, store.club.tiers) : state;
      writeFileSync(`${dir}/club-${flow}.html`, clubEmail({ store: demo, flow, firstName: "דנה", state: s, items: flow === "replenish" || flow === "winback" ? items : [], coupon: "HBD-DEMO", ...links }).html);
    }
    writeFileSync(`${dir}/review-email.html`, reviewRequestEmail({ store: demo, firstName: "דנה", items, reviewUrl: "https://api.semantix-ai.com/m/r/demo", ...links }).html);
    writeFileSync(`${dir}/review-page.html`, reviewPage({ store: demo, items, firstName: "דנה" }));
    writeFileSync(`${dir}/member-page.html`, memberPage({ store: demo, member: { state, contact: { first_name: "דנה" }, crm: null, birthday: null } }));
    console.log("previews in", dir);
  }
} finally {
  await client.close();
}
