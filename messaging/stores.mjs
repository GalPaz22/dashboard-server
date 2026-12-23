// What each store's messages say about the store. A store is live only when everything the law asks of an
// advertisement is filled in (sender name, a way to reach them, the sender's address).
export const STORES = {
  manoVino: {
    name: "מנו וינו",
    site: "https://www.manovino.co.il",
    checkoutUrl: "https://www.manovino.co.il/0/Checkout",
    contactEmail: "manovinocs@manovino.co.il",
    contactPhone: "054-800-7423",
    address: null, // the registered address for the footer: to come from the store
    color: "#910347",
    colorDark: "#6e0235",
    smsSource: "ManoVino",
    // Shabbat and late hours: no SMS. Times are Israel time.
    quiet: { smsHours: [9, 20], emailHours: [8, 22], noSmsFrom: { day: 5, hour: 14 }, noSmsUntil: { day: 6, hour: 20 } },
  },
  // Beautics (WooCommerce). Carts and consent come from the semantix-beautics plugin (1.19.0+): checkout_contact while
  // the shopper types, marketing_consent on checkout_contact and on the order. The cart link lands on the site with
  // ?smx_cart=, which the plugin refills and sends to the checkout.
  "woo-beautics-shop-co-il": {
    name: "ביוטיקס",
    site: "https://www.beautics-shop.co.il",
    checkoutUrl: "https://www.beautics-shop.co.il/checkout/",
    contactEmail: null, // customer-service address for the footer: to come from the store
    contactPhone: null,
    address: null,      // the registered address for the footer: to come from the store
    color: "#ffbacc",
    colorDark: "#000000",
    colorText: "#000000", // pink header and button: black text reads, white does not
    smsSource: "Beautics", // must match a sender name approved on the SMS account
    copy: {
      subject: "פרסומת: המוצרים שבחרת עוד מחכים לך ב{store}",
      intro: "שמרנו לך את מה שבחרת. ההזמנה עוד לא הושלמה, ואפשר להמשיך בדיוק מאיפה שעצרת.",
      help: "שאלה על מוצר? אנחנו כאן:",
      footer: null,
    },
    quiet: { smsHours: [9, 20], emailHours: [8, 22], noSmsFrom: { day: 5, hour: 14 }, noSmsUntil: { day: 6, hour: 20 } },
  },
  // Yasha's Wood (WooCommerce). Newsletters, and abandoned carts by e-mail only (no smsSource): semantix-search
  // 1.4+ sends checkout_contact with the consent ticked at the checkout and refills ?smx_cart=. Customers come from the Flashy export (import-flashy-customers.mjs → crm_contacts).
  "yashas-wood": {
    name: "העץ של יאשה",
    site: "https://yashas-wood.co.il",
    checkoutUrl: "https://yashas-wood.co.il/checkout/",
    contactEmail: "ya.artwork@gmail.com",
    contactPhone: "052-391-7777",
    address: "המשביר 16, חולון",
    emailFrom: "shop@yashas-wood.co.il",
    emailReplyTo: "ya.artwork@gmail.com",
    flows: ["campaign", "abandoned_cart"],
    logo: { src: "https://yashas-wood.co.il/wp-content/uploads/2023/01/logo.png", width: 140 },
    color: "#96643c",
    colorDark: "#7a4f2d",
    smsSource: null,
    copy: {
      subject: "פרסומת: המוצרים שבחרת עוד מחכים לך ב{store}",
      intro: "שמרנו לך את מה שבחרת. ההזמנה עוד לא הושלמה, ואפשר להמשיך בדיוק מאיפה שעצרת.",
      help: "שאלה על מוצר? אנחנו כאן:",
      footer: null,
    },
    personal: {
      minPrice: 25,
      oneOf: [/^(מיטה|מיטת|מערכת|גלריה|גלריית)(?![\u05d0-\u05ea])/, /^(מגדל|מגדלי) למידה/, /^(מזרן|מזרני)(?![\u05d0-\u05ea])/],
      skipProducts: /תוספת|תוספות|משלוח|gift ?card|כרטיס מתנה|מותאמים|תשלום/i,
      // Shelves of the site, not kinds of product.
      skipCategories: /^(כללי|רבי מכר|מבצע|חדש|המומלצים|מתנות עד|עד \d|מחוץ לכל|November|Black|מציאון|מעצבים את)|sale/i,
    },
    quiet: { smsHours: [9, 20], emailHours: [8, 22], noSmsFrom: { day: 5, hour: 14 }, noSmsUntil: { day: 6, hour: 20 } },
  },
};

export function storeProfile(dbName) {
  const profile = STORES[dbName];
  if (!profile) return null;
  const missing = ["name", "site", "contactEmail", "address"].filter((k) => !profile[k]);
  return { ...profile, dbName, readyForLive: missing.length === 0, missing };
}

/** Whether the store uses this flow; a profile without `flows` uses them all. */
export const usesFlow = (profile, flow) => !profile.flows || profile.flows.includes(flow);

/**
 * The address the store's e-mail comes from: its own, else MESSAGING_EMAIL_FROM when that is on the store's domain.
 * One store's mail never goes out under another's address: null when neither fits.
 */
export function emailSender(profile, env = {}) {
  const domain = new URL(profile.site).hostname.replace(/^www\./, "");
  const own = (address) => { const host = String(address || "").replace(/^.*<|>.*$/g, "").split("@")[1]?.toLowerCase(); return !!host && (host === domain || host.endsWith("." + domain)); };
  if (profile.emailFrom) return own(profile.emailFrom) ? { from: profile.emailFrom, name: profile.name, replyTo: profile.emailReplyTo || profile.contactEmail } : null;
  return own(env.MESSAGING_EMAIL_FROM) ? { from: env.MESSAGING_EMAIL_FROM, name: null, replyTo: env.MESSAGING_EMAIL_REPLY_TO } : null;
}

/** Hour and weekday (0 = Sunday) in Israel. */
export function israelTime(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hour: "numeric", hourCycle: "h23", weekday: "short" })
    .formatToParts(date).map((p) => [p.type, p.value]));
  return { hour: Number(parts.hour), day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday) };
}

/** Whether a message on this channel may go out now. */
export function inSendWindow(profile, channel, date) {
  const { hour, day } = israelTime(date);
  const q = profile.quiet || {};
  const [from, to] = (channel === "sms" ? q.smsHours : q.emailHours) || [0, 24];
  if (hour < from || hour >= to) return false;
  if (channel === "sms") {
    if (q.noSmsFrom && day === q.noSmsFrom.day && hour >= q.noSmsFrom.hour) return false;
    if (q.noSmsUntil && day === q.noSmsUntil.day && hour < q.noSmsUntil.hour) return false;
  }
  return true;
}
