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

// ---- campaigns (newsletters to the whole list or a segment) ----
// Blocks, in order: {type:"heading", text} · {type:"text", text} (blank line = new paragraph) · {type:"image", src, url?, alt?}
// · {type:"products", title?, ids} (cards from the store's products, priced at send time) · {type:"button", text, url}.

/** "פרסומת" must open the subject (Communications Law §30A); added when the author left it out. */
export const adSubject = (subject) => (/^\s*פרסומת/.test(String(subject ?? "")) ? String(subject).trim() : `פרסומת: ${String(subject ?? "").trim()}`);

const paragraphs = (text) => String(text ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

/**
 * The newsletter e-mail. `products` maps a block's ids to items (currentItems: name, price, image, url); `href(url)`
 * turns every link into a tracked one; `unsubscribeUrl` is the contact's own. Returns {subject, html, text}.
 */
export function campaignEmail({ store, campaign, products = new Map(), href = (url) => url, unsubscribeUrl, test = false }) {
  const onColor = store.colorText || "#fff";
  const copy = storeCopy(store);
  const subject = (test ? "[בדיקה] " : "") + adSubject(campaign.subject);
  const textLines = [];
  const body = (campaign.blocks || []).map((block) => {
    if (block.type === "heading") {
      textLines.push(block.text, "");
      return `<tr><td style="padding:24px 24px 0;font-size:22px;font-weight:bold;line-height:1.35;color:#222">${esc(block.text)}</td></tr>`;
    }
    if (block.type === "text") {
      textLines.push(...paragraphs(block.text), "");
      return `<tr><td style="padding:12px 24px 0;font-size:16px;line-height:1.6;color:#222">${paragraphs(block.text)
        .map((p) => `<p style="margin:0 0 12px">${esc(p).replace(/\n/g, "<br>")}</p>`).join("")}</td></tr>`;
    }
    if (block.type === "image") {
      const img = `<img src="${esc(block.src)}" alt="${esc(block.alt || "")}" width="512" style="display:block;width:100%;max-width:512px;height:auto;border:0;border-radius:6px">`;
      if (block.url) textLines.push(`${block.alt || "לפרטים"}: ${href(block.url)}`, "");
      return `<tr><td style="padding:16px 24px 0">${block.url ? `<a href="${esc(href(block.url))}">${img}</a>` : img}</td></tr>`;
    }
    if (block.type === "products") {
      const items = (block.ids || []).map((id) => products.get(String(id))).filter(Boolean);
      if (!items.length) return "";
      if (block.title) textLines.push(block.title);
      const cells = items.map((i) => {
        textLines.push(`- ${plainName(i.name)}: ${money(i.price)} ${href(i.url)}`);
        return `<td width="50%" style="padding:8px;vertical-align:top;text-align:center">
            <a href="${esc(href(i.url))}" style="color:#222;text-decoration:none">
              ${i.image ? `<img src="${esc(i.image)}" alt="" width="220" style="display:block;width:100%;max-width:220px;height:auto;margin:0 auto 8px;border:0">` : ""}
              <div style="font-size:14px;line-height:1.4;font-weight:bold">${esc(plainName(i.name))}</div>
              <div style="font-size:14px;color:#555;margin-top:4px">${money(i.price)}</div>${i.reason ? `
              <div style="font-size:12px;color:${store.colorDark};margin-top:4px">${esc(i.reason)}</div>` : ""}
            </a></td>`;
      });
      textLines.push("");
      const rows = [];
      for (let k = 0; k < cells.length; k += 2) rows.push(`<tr>${cells[k]}${cells[k + 1] || '<td width="50%"></td>'}</tr>`);
      return `<tr><td style="padding:16px 16px 0">${block.title ? `<div style="font-size:18px;font-weight:bold;padding:0 8px 8px;color:#222">${esc(block.title)}</div>` : ""}
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.join("")}</table></td></tr>`;
    }
    if (block.type === "button") {
      textLines.push(`${block.text}: ${href(block.url)}`, "");
      return `<tr><td align="center" style="padding:24px">
          <a href="${esc(href(block.url))}" style="display:inline-block;background:${store.color};color:${onColor};text-decoration:none;font-size:17px;font-weight:bold;padding:14px 32px;border-radius:6px">${esc(block.text)}</a></td></tr>`;
    }
    return "";
  }).join("\n");
  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f2ef;font-family:Arial,Helvetica,sans-serif;direction:rtl">
  ${campaign.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(campaign.preheader)}</div>` : ""}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f2ef">
    <tr><td align="center" style="padding:24px 12px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:8px;overflow:hidden;text-align:right">
        ${store.logo ? `<tr><td align="center" style="padding:20px 24px 12px;border-bottom:3px solid ${store.color}"><a href="${esc(href(store.site))}"><img src="${esc(store.logo.src)}" alt="${esc(store.name)}" width="${store.logo.width}" style="display:block;width:${store.logo.width}px;height:auto;border:0"></a></td></tr>`
    : `<tr><td style="background:${store.color};padding:20px 24px;font-size:22px;font-weight:bold"><a href="${esc(href(store.site))}" style="color:${onColor};text-decoration:none">${esc(store.name)}</a></td></tr>`}
        ${body}
        <tr><td style="padding:16px 24px 24px;font-size:14px;color:#555;line-height:1.6">
          ${store.contactEmail ? `${esc(copy.help)} <a href="mailto:${esc(store.contactEmail)}" style="color:${store.colorDark}">${esc(store.contactEmail)}</a>` : ""}${store.contactPhone ? ` · ${esc(store.contactPhone)}` : ""}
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
    ...textLines,
    `${store.name}${store.address ? `, ${store.address}` : ""}${store.contactEmail ? ` · ${store.contactEmail}` : ""}`,
    `להסרה מרשימת התפוצה: ${unsubscribeUrl}`,
    ...(copy.footer ? [copy.footer] : []),
  ].join("\n");
  return { subject, html, text };
}

/**
 * The newsletter SMS: "פרסומת" first, the store named, the author's text with {link} replaced by a tracked link
 * (added at the end when the text has none and the campaign has a url), and our removal link last.
 */
export function campaignSms({ store, campaign, link = null, unsubscribeUrl, test = false }) {
  let text = String(campaign.sms_text ?? "").trim().replace(/^פרסומת\s*:?\s*/, "");
  if (!text.includes(store.name)) text = `${store.name}: ${text}`;
  if (link) text = text.includes("{link}") ? text.replace("{link}", link) : `${text} ${link}`;
  else text = text.replace(/\s*\{link\}/g, "");
  return `${test ? "[בדיקה] " : ""}פרסומת: ${text}\nלהסרה: ${unsubscribeUrl}`;
}
