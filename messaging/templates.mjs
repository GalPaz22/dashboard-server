// Abandoned-cart messages. Advertising rules (Israel): the word "פרסומת" opens the subject / the SMS, the sender is
// named, and every message carries a way out.
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => `₪${Number(n).toLocaleString("he-IL", { maximumFractionDigits: 2 })}`;

/** The link with our tracking parameters, so an order can be traced to the message. */
export function trackedUrl(url, { channel, flow, messageId }) {
  const u = new URL(url);
  u.searchParams.set("utm_source", "semantix");
  u.searchParams.set("utm_medium", channel);
  u.searchParams.set("utm_campaign", flow);
  if (messageId) u.searchParams.set("smx_m", messageId);
  return u.toString();
}

const plainName = (name) => String(name ?? "").split("|")[0].trim();

// Mano Vino's wording is the default; a store's profile.copy replaces any of it.
const DEFAULT_COPY = {
  subject: "פרסומת: הבקבוקים שבחרת עוד מחכים לך ב{store}",
  intro: "שמרנו לך את מה שבחרת. ההזמנה עוד לא הושלמה, ואפשר להמשיך בדיוק מאיפה שעצרת.",
  help: "שאלה על יין? אנחנו כאן:",
  footer: "שתייה מופרזת של אלכוהול מסכנת חיים. אסור למכור משקאות משכרים לקטינים.",
};
export const storeCopy = (store) => ({ ...DEFAULT_COPY, ...(store.copy || {}) });

export function abandonedCartEmail({ store, firstName, items, cartUrl, unsubscribeUrl, track = (url) => url }) {
  const hello = firstName ? `היי ${esc(firstName)},` : "היי,";
  const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
  const copy = storeCopy(store);
  const onColor = store.colorText || "#fff";
  const subject = copy.subject.replace("{store}", store.name);
  const rows = items.map((i) => `
        <tr>
          <td style="padding:12px 0;border-bottom:1px solid #eee;width:84px;vertical-align:top">
            ${i.image ? `<a href="${esc(track(i.url))}"><img src="${esc(i.image)}" alt="" width="72" style="display:block;width:72px;height:auto;border:0"></a>` : ""}
          </td>
          <td style="padding:12px 12px 12px 0;border-bottom:1px solid #eee;vertical-align:top;font-size:15px;line-height:1.4">
            <a href="${esc(track(i.url))}" style="color:#222;text-decoration:none;font-weight:bold">${esc(plainName(i.name))}</a>
            <div style="color:#777;font-size:13px;margin-top:4px">${i.quantity > 1 ? `${i.quantity} × ` : ""}${money(i.price)}</div>
          </td>
        </tr>`).join("");
  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f2ef;font-family:Arial,Helvetica,sans-serif;direction:rtl">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f2ef">
    <tr><td align="center" style="padding:24px 12px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:8px;overflow:hidden;text-align:right">
        <tr><td style="background:${store.color};padding:20px 24px;color:${onColor};font-size:22px;font-weight:bold">${esc(store.name)}</td></tr>
        <tr><td style="padding:24px 24px 8px;font-size:16px;line-height:1.6;color:#222">
          <p style="margin:0 0 12px">${hello}</p>
          <p style="margin:0">${esc(copy.intro)}</p>
        </td></tr>
        <tr><td style="padding:8px 24px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}
          </table>
          <p style="margin:12px 0 0;font-size:15px;color:#222">סה״כ בעגלה: <strong>${money(total)}</strong></p>
        </td></tr>
        <tr><td align="center" style="padding:24px">
          <a href="${esc(cartUrl)}" style="display:inline-block;background:${store.color};color:${onColor};text-decoration:none;font-size:17px;font-weight:bold;padding:14px 32px;border-radius:6px">להשלמת ההזמנה</a>
        </td></tr>
        <tr><td style="padding:0 24px 24px;font-size:14px;color:#555;line-height:1.6">
          ${esc(copy.help)} <a href="mailto:${esc(store.contactEmail)}" style="color:${store.colorDark}">${esc(store.contactEmail)}</a>${store.contactPhone ? ` · ${esc(store.contactPhone)}` : ""}
        </td></tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
        <tr><td style="padding:16px 24px;font-size:12px;color:#888;line-height:1.6;text-align:center">
          ההודעה נשלחה מ${esc(store.name)}${store.address ? `, ${esc(store.address)}` : ""}.<br>
          לא רוצה לקבל מאיתנו דיוור? <a href="${esc(unsubscribeUrl)}" style="color:#888">להסרה מרשימת התפוצה</a>${copy.footer ? `<br>
          ${esc(copy.footer)}` : ""}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  const text = [
    hello.replace(/&#39;|&quot;|&amp;/g, (m) => ({ "&#39;": "'", "&quot;": '"', "&amp;": "&" })[m]),
    "",
    copy.intro,
    ...items.map((i) => `- ${plainName(i.name)}${i.quantity > 1 ? ` × ${i.quantity}` : ""}: ${money(i.price)}`),
    `סה״כ: ${money(total)}`,
    "",
    `להשלמת ההזמנה: ${cartUrl}`,
    "",
    `${store.name}${store.address ? `, ${store.address}` : ""} · ${store.contactEmail}`,
    `להסרה מרשימת התפוצה: ${unsubscribeUrl}`,
  ].join("\n");
  return { subject, html, text };
}

export function abandonedCartSms({ store, firstName, items, cartUrl, unsubscribeUrl }) {
  const first = plainName(items[0]?.name);
  const what = items.length > 1 ? `${first} ועוד ${items.length - 1}` : first;
  const hello = firstName ? `${firstName}, ` : "";
  return `פרסומת: ${hello}${what} עוד מחכים לך בעגלה ב${store.name}. להשלמת ההזמנה: ${cartUrl}\nלהסרה: ${unsubscribeUrl}`;
}
