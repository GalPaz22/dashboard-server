// One abandoned-cart pass by hand, reading only: what would go out now. No customer details are printed.
//   node messaging/messaging-run.mjs manoVino [--assume-consent] [--at=2026-12-13T10:00:00Z] [--preview=out.html]
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { MongoClient } from "mongodb";
import { runAbandonedCart } from "./abandoned-cart.mjs";
import { logSender } from "./providers.mjs";
import { storeProfile } from "./stores.mjs";
import { abandonedCartEmail, abandonedCartSms } from "./templates.mjs";

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith("--"));
const flag = (k) => args.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=");
const store = storeProfile(name);
if (!store) { console.error("usage: node messaging/messaging-run.mjs <store> [--assume-consent] [--at=ISO] [--preview=file.html]"); process.exit(1); }

const client = await new MongoClient(process.env.MONGODB_URI, { readPreference: "secondaryPreferred" }).connect();
try {
  const db = client.db(name);
  const now = flag("at") ? new Date(flag("at")) : new Date();
  const result = await runAbandonedCart(db, { store, live: false, now, assumeConsent: args.includes("--assume-consent"),
    senders: { email: logSender("email"), sms: logSender("sms") }, secret: "dry-run", baseUrl: "https://api.semantix-ai.com" });
  const { wouldSend, ...counts } = result;
  console.log(JSON.stringify(counts, null, 1));
  for (const w of wouldSend) console.log(`  step ${w.step} ${w.channel}: ${w.items} items, ₪${w.value}, cart ${w.minutesSinceCart} min ago`);
  if (flag("preview")) {
    const product = await db.collection("products").findOne({ stockStatus: "instock", hidden: { $ne: true }, image: { $type: "string" } }, { sort: { updatedAt: -1 } });
    const items = [{ product_id: String(product.ItemID ?? product.id), name: product.name, price: product.price, quantity: 2, image: product.image, url: product.url }];
    const input = { store: { ...store, address: store.address || "[כתובת העסק]" }, firstName: "דנה", items, cartUrl: store.checkoutUrl, unsubscribeUrl: "https://api.semantix-ai.com/m/u/example" };
    writeFileSync(flag("preview"), abandonedCartEmail(input).html);
    console.log("\nSMS:\n" + abandonedCartSms(input));
  }
} finally {
  await client.close();
}
