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
