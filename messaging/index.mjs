// Store messaging: flows on a timer, and the two public pages a message links to (cart link, unsubscribe).
//
// Environment:
//   MESSAGING_STORES       store databases the flows run for (dry run: they read, log and send nothing)
//   MESSAGING_LIVE         of those, the ones that really send (also needs the store's profile complete)
//   MESSAGING_SECRET       signs unsubscribe links (required)
//   MESSAGING_BASE_URL     public address of this server, e.g. https://api.semantix-ai.com
//   MESSAGING_TEST_SENDS   stores whose campaign test messages really go out while the store is still in dry run
//   SEMANTIX_ADMIN_TOKEN   the campaigns admin API (campaigns.mjs) answers only requests carrying it in X-Semantix-Admin
//   SES_SNS_TOPICS         SNS topics whose SES bounces / complaints POST /m/ses accepts (ses-feedback.mjs)
//   MESSAGING_EMAIL_RATE / MESSAGING_SMS_RATE   campaign messages per second (default 14 / 5)
//   SES_*, MESSAGING_EMAIL_FROM, SMS_PROVIDER ("flashy" | "019"), FLASHY_API_KEY or SMS019_USERNAME + SMS019_TOKEN; each store sends under its own smsSource
import { ObjectId } from "mongodb";
import { runAbandonedCart, MESSAGES } from "./abandoned-cart.mjs";
import { CAMPAIGN_RULES, registerCampaignRoutes, runCampaigns } from "./campaigns.mjs";
import { registerSesFeedback } from "./ses-feedback.mjs";
import { CONTACTS, readUnsubscribeToken, revoke } from "./consent.mjs";
import { sendersFromEnv } from "./providers.mjs";
import { israelTime, storeProfile } from "./stores.mjs";
import { trackedUrl } from "./templates.mjs";
import { registerReviewRoutes, runReviewRequests } from "./reviews.mjs";
import { israelDate, memberForPage, readMemberToken, runClub, saveBirthday } from "./club.mjs";
import { memberPage } from "./club-templates.mjs";

const list = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);

/** Whether a store really sends: listed in MESSAGING_LIVE and nothing the law or the links need is missing. */
export function liveState(env, name, store, log = null) {
  if (!list(env.MESSAGING_LIVE).includes(name) || !store) return false;
  const missing = [...store.missing, ...(!env.MESSAGING_SECRET ? ["MESSAGING_SECRET"] : []), ...(!env.MESSAGING_BASE_URL ? ["MESSAGING_BASE_URL"] : [])];
  if (missing.length) { log?.error(`[MESSAGING] ${name}: not sending, missing ${missing.join(", ")}`); return false; }
  return true;
}

export function campaignRules(env) {
  return { ...CAMPAIGN_RULES, rate: { email: Number(env.MESSAGING_EMAIL_RATE) || CAMPAIGN_RULES.rate.email, sms: Number(env.MESSAGING_SMS_RATE) || CAMPAIGN_RULES.rate.sms } };
}

export function startMessaging({ env = process.env, getDb, productsCollection = async () => "products",
  intervalMs = 10 * 60e3, firstDelayMs = 3 * 60e3, campaignIntervalMs = 60e3, clubFromHour = 10, log = console } = {}) {
  const stores = list(env.MESSAGING_STORES);
  if (!stores.length) return null;
  const stopCampaigns = startCampaigns({ env, getDb, productsCollection, intervalMs: campaignIntervalMs, log });
  let timer, stopped = false;
  // The club pass reads every customer (tens of thousands): once a day per instance, from clubFromHour Israel time.
  const clubRanOn = new Map();
  const later = (ms) => { if (!stopped) { timer = setTimeout(pass, ms); timer.unref?.(); } };
  async function pass() {
    for (const name of stores) {
      try {
        const store = storeProfile(name);
        if (!store) { log.error(`[MESSAGING] ${name}: no store profile`); continue; }
        const live = liveState(env, name, store, log);
        const result = await runAbandonedCart(await getDb(name), {
          store, live, senders: sendersFromEnv(env, { live, log }), secret: env.MESSAGING_SECRET || "dry-run",
          baseUrl: env.MESSAGING_BASE_URL || "https://api.semantix-ai.com", productsCollection: await productsCollection(name), log,
        });
        const { wouldSend, ...counts } = result;
        log.log(`[MESSAGING] ${name} abandoned_cart: ${JSON.stringify(counts)}`);
        if (store.club) {
          const common = { store, live, senders: sendersFromEnv(env, { live, log }), secret: env.MESSAGING_SECRET || "dry-run",
            baseUrl: env.MESSAGING_BASE_URL || "https://api.semantix-ai.com", productsCollection: await productsCollection(name), log };
          const reviews = await runReviewRequests(await getDb(name), common);
          if (reviews.orders) log.log(`[MESSAGING] ${name} review_request: ${JSON.stringify({ ...reviews, wouldSend: undefined })}`);
          const today = israelDate(new Date());
          if (clubRanOn.get(name) !== today && israelTime(new Date()).hour >= clubFromHour) {
            clubRanOn.set(name, today);
            log.log(`[MESSAGING] ${name} club: ${JSON.stringify(await runClub(await getDb(name), common))}`);
          }
        }
      } catch (error) {
        log.error(`[MESSAGING] ${name}: ${error.message}`);
      }
    }
    later(intervalMs);
  }
  later(firstDelayMs);
  return () => { stopped = true; clearTimeout(timer); stopCampaigns(); };
}

/**
 * Campaigns on their own, shorter timer: a due newsletter starts within a minute, and a pass keeps sending (at the
 * channel's rate) until the campaign is done or the quiet hours begin. Passes never overlap in one instance; the
 * campaign lease keeps the other instance off a campaign this one is sending.
 */
export function startCampaigns({ env = process.env, getDb, productsCollection = async () => "products", intervalMs = 60e3, log = console } = {}) {
  const stores = list(env.MESSAGING_STORES);
  const rules = campaignRules(env);
  const reported = new Set(); // dry run: each due campaign is reported once per process
  let timer, stopped = false;
  const later = () => { if (!stopped) { timer = setTimeout(pass, intervalMs); timer.unref?.(); } };
  async function pass() {
    for (const name of stores) {
      if (stopped) break;
      try {
        const store = storeProfile(name);
        if (!store) continue;
        const live = liveState(env, name, store);
        const result = await runCampaigns(await getDb(name), { store, live, rules, log, shouldStop: () => stopped,
          senders: sendersFromEnv(env, { live, log }), secret: env.MESSAGING_SECRET || "dry-run",
          baseUrl: env.MESSAGING_BASE_URL || "https://api.semantix-ai.com", productsCollection: await productsCollection(name) });
        for (const w of result.wouldSend) {
          if (reported.has(w.campaign)) continue;
          reported.add(w.campaign);
          log.log(`[MESSAGING] ${name} campaign ${w.campaign} due (dry run, nothing sent): ${JSON.stringify(w)}`);
        }
        if (result.worked) log.log(`[MESSAGING] ${name} campaigns: ${JSON.stringify({ ...result, wouldSend: undefined })}`);
      } catch (error) {
        log.error(`[MESSAGING] ${name} campaigns: ${error.message}`);
      }
    }
    later();
  }
  later();
  return () => { stopped = true; clearTimeout(timer); };
}

const page = (store, body) => `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${store?.name || ""}</title>
<style>body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f6f2ef;color:#222}main{max-width:440px;margin:12vh auto;background:#fff;border-radius:8px;padding:28px;text-align:center}
h1{font-size:22px;margin:0 0 12px;color:${store?.color || "#222"}}p{line-height:1.6}button{background:${store?.color || "#222"};color:#fff;border:0;border-radius:6px;font-size:17px;padding:12px 28px;cursor:pointer}
label{display:block;margin:12px 0 20px;font-size:15px}a{color:${store?.colorDark || "#222"}}</style></head><body><main>${body}</main></body></html>`;

/**
 * Public routes: GET /m/c/:store/:id (cart link), GET+POST /m/u/:store/:token (unsubscribe), GET /m/l/:store/:id/:n
 * (campaign link), POST /m/ses (SES bounces and complaints, signed by SNS), reviews (reviews.mjs: /m/r, /m/reviews), the
 * member page GET+POST /m/club/:store/:token; and the campaigns admin API under /m/admin/:store/ (campaigns.mjs; X-Semantix-Admin only).
 */
export function registerMessagingRoutes(app, { getDb, formParser = (req, res, next) => next(), env = process.env, log = console,
  productsCollection = async () => "products", senders = null, now = undefined, textParser = undefined, fetchCert = undefined, reviewParser = null }) {
  const allowed = new Set(list(env.MESSAGING_STORES));
  const known = (name) => allowed.has(name) && storeProfile(name);
  const testSends = new Set(list(env.MESSAGING_TEST_SENDS));
  registerSesFeedback(app, { getDb, env, log, bodyParser: textParser, fetchCert, now });
  registerReviewRoutes(app, { getDb, env, log, known, formParser: reviewParser || formParser, productsCollection, now: typeof now === "function" ? now : () => (now ? new Date(now) : new Date()) });
  // Member page: tier, progress, perks, birthday. Linked from every club e-mail.
  const memberRoute = async (req, res) => {
    const store = known(req.params.store);
    const contactId = store?.club && readMemberToken(env.MESSAGING_SECRET || "dry-run", req.params.token);
    if (!contactId) return res.status(404).send(memberPage({ store, invalid: true }));
    const db = await getDb(store.dbName);
    let member = await memberForPage(db, contactId, { store });
    if (!member) return res.status(404).send(memberPage({ store, invalid: true }));
    let saved = null;
    if (req.method === "POST") {
      saved = await saveBirthday(db, member, req.body || {});
      if (saved) member = await memberForPage(db, contactId, { store });
    }
    res.set("Cache-Control", "no-store").send(memberPage({ store, member, saved }));
  };
  app.get("/m/club/:store/:token", (req, res) => memberRoute(req, res).catch((e) => { log.error(`[MESSAGING] member page: ${e.message}`); res.status(500).end(); }));
  app.post("/m/club/:store/:token", formParser, (req, res) => memberRoute(req, res).catch((e) => { log.error(`[MESSAGING] member page: ${e.message}`); res.status(500).end(); }));
  registerCampaignRoutes(app, { getDb, env, log, productsCollection, known, now, isLive: (name) => liveState(env, name, storeProfile(name)),
    // Test messages go out for real in a live store, or one listed in MESSAGING_TEST_SENDS; otherwise they are only logged.
    senders: senders || ((store) => sendersFromEnv(env, { live: liveState(env, store.dbName, store) || testSends.has(store.dbName), log })) });

  app.get("/m/c/:store/:id", async (req, res) => {
    const store = known(req.params.store);
    if (!store) return res.status(404).end();
    let target = store.site;
    try {
      if (/^[0-9a-f]{24}$/.test(req.params.id)) {
        const db = await getDb(store.dbName);
        const message = await db.collection(MESSAGES).findOneAndUpdate({ _id: new ObjectId(req.params.id) },
          { $inc: { clicks: 1 }, $min: { clicked_at: new Date() } }, { projection: { items: 1, channel: 1, flow: 1 } });
        const doc = message?.value ?? message;
        if (doc?.items?.length) {
          // The site script puts these back in the cart when they are missing (another device, an emptied cart), then
          // opens the checkout. Not the checkout itself: with an empty cart it sends the shopper home without the parameter.
          const url = new URL(store.site + "/");
          url.searchParams.set("smx_cart", doc.items.map((i) => `${i.cart_id || i.product_id}x${i.quantity}`).join(","));
          target = trackedUrl(url.toString(), { channel: doc.channel, flow: doc.flow, messageId: req.params.id });
        }
      }
    } catch (error) {
      log.error(`[MESSAGING] cart link: ${error.message}`);
    }
    res.set("Cache-Control", "no-store").redirect(302, target);
  });

  const unsubscribe = async (req, res) => {
    const store = known(req.params.store);
    const token = readUnsubscribeToken(env.MESSAGING_SECRET, req.params.token);
    if (!store || !token) return res.status(404).send(page(store, "<h1>הקישור אינו תקין</h1>"));
    const db = await getDb(store.dbName);
    const contact = await db.collection(CONTACTS).findOne({ _id: new ObjectId(token.contactId) }, { projection: { consent: 1 } });
    if (!contact) return res.status(404).send(page(store, "<h1>הקישור אינו תקין</h1>"));
    const channelName = token.channel === "sms" ? "הודעות SMS" : "דיוור במייל";
    if (req.method === "GET") {
      return res.set("Cache-Control", "no-store").send(page(store, `<h1>הסרה מרשימת התפוצה</h1>
<p>להפסיק לקבל ${channelName} מ${store.name}?</p>
<form method="post"><label><input type="checkbox" name="all" value="1" checked> הסירו אותי גם מ${token.channel === "sms" ? "המייל" : "ה-SMS"}</label>
<button type="submit">כן, להסיר</button></form>`));
    }
    // A one-click request from a mail client (List-Unsubscribe-Post) carries no checkbox: that channel only.
    const all = String(req.body?.all ?? "") === "1";
    // ?m= names the campaign message whose link this was, for the campaign's unsubscribe count.
    const messageId = /^[0-9a-f]{24}$/.test(String(req.query?.m ?? "")) ? req.query.m : null;
    await revoke(db, token.contactId, all ? ["email", "sms"] : [token.channel], { source: all ? "page" : "link", messageId });
    log.log(`[MESSAGING] ${store.dbName}: unsubscribe ${all ? "email+sms" : token.channel}`);
    res.set("Cache-Control", "no-store").send(page(store, `<h1>הוסרת מרשימת התפוצה</h1>
<p>לא נשלח אליך יותר ${all ? "דיוור" : channelName} מ${store.name}.</p><p><a href="${store.site}">חזרה לאתר</a></p>`));
  };
  app.get("/m/u/:store/:token", (req, res) => unsubscribe(req, res).catch((e) => { log.error(`[MESSAGING] unsubscribe: ${e.message}`); res.status(500).end(); }));
  app.post("/m/u/:store/:token", formParser, (req, res) => unsubscribe(req, res).catch((e) => { log.error(`[MESSAGING] unsubscribe: ${e.message}`); res.status(500).end(); }));
}
