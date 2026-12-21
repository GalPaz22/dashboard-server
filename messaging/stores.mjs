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
    // Club layer over the store's getmood club (punch card + points stay there). approved: false until the store agrees
    // to the tiers and perks below; until then club messages are a dry run even when the store is live.
    club: {
      approved: false,
      tiers: [
        { id: "friend", name: "חברי מועדון", min: 0 },
        { id: "lover", name: "אוהבי יין", min: 1500 },      // ~5,300 customers by lifetime spend (Flashy export 20.12)
        { id: "connoisseur", name: "מביני עניין", min: 5000 }, // ~1,050
      ],
      // Draft perks, to be agreed with the store.
      perks: {
        friend: ["כרטיסיית ניקובים ונקודה על כל ₪99.9, כמו תמיד", "מתנה ביום ההולדת"],
        lover: ["כרטיסיית ניקובים ונקודה על כל ₪99.9, כמו תמיד", "מתנה ביום ההולדת", "גישה מוקדמת למבצעים", "הזמנה לערבי טעימות"],
        connoisseur: ["כרטיסיית ניקובים ונקודה על כל ₪99.9, כמו תמיד", "מתנה ביום ההולדת", "גישה מוקדמת למבצעים", "הזמנה לערבי טעימות", "בקבוקים נדירים לפני כולם", "ייעוץ אישי מהסומלייה"],
      },
      // Birthday codes are made in getmood by the store: { all: "CODE" } or per tier id. None → no birthday e-mail.
      coupons: { birthday: null },
      accountUrl: "https://www.manovino.co.il/members-club",
      reviewModeration: "auto", // verified buyers: published at once, unless the text has a link, phone or e-mail
    },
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
};

export function storeProfile(dbName) {
  const profile = STORES[dbName];
  if (!profile) return null;
  const missing = ["name", "site", "contactEmail", "address"].filter((k) => !profile[k]);
  return { ...profile, dbName, readyForLive: missing.length === 0, missing };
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
