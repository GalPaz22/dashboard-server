// E-mails and pages of the club and the reviews. Every e-mail is marketing under the Communications Law §30A:
// "פרסומת" opens the subject, the sender is named with an address, and the way out is in the footer.
import { storeCopy, trackedUrl, adSubject } from "./templates.mjs";

export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => `₪${Number(n).toLocaleString("he-IL", { maximumFractionDigits: 0 })}`;

function emailShell({ store, subject, preheader = "", body, unsubscribeUrl }) {
  const copy = storeCopy(store);
  const onColor = store.colorText || "#fff";
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f2ef;font-family:Arial,Helvetica,sans-serif;direction:rtl">
  ${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(preheader)}</div>` : ""}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f2ef">
    <tr><td align="center" style="padding:24px 12px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:8px;overflow:hidden;text-align:right">
        <tr><td style="background:${store.color};padding:20px 24px;color:${onColor};font-size:22px;font-weight:bold">${esc(store.name)}</td></tr>
        ${body}
        <tr><td style="padding:16px 24px 24px;font-size:14px;color:#555;line-height:1.6">
          ${store.contactEmail ? `${esc(copy.help)} <a href="mailto:${esc(store.contactEmail)}" style="color:${store.colorDark}">${esc(store.contactEmail)}</a>` : ""}${store.contactPhone ? ` · ${esc(store.contactPhone)}` : ""}
        </td></tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
        <tr><td style="padding:16px 24px;font-size:12px;color:#888;line-height:1.6;text-align:center">
          ההודעה נשלחה מ${esc(store.name)}${store.address ? `, ${esc(store.address)}` : ""}.<br>
          לא רוצה לקבל מאיתנו דיוור? <a href="${esc(unsubscribeUrl)}" style="color:#888">להסרה מרשימת התפוצה</a>${copy.footer ? `<br>${esc(copy.footer)}` : ""}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

const para = (html) => `<tr><td style="padding:16px 24px 0;font-size:16px;line-height:1.6;color:#222">${html}</td></tr>`;
const button = (store, url, label) => `<tr><td align="center" style="padding:24px">
  <a href="${esc(url)}" style="display:inline-block;background:${store.color};color:${store.colorText || "#fff"};text-decoration:none;font-size:17px;font-weight:bold;padding:14px 32px;border-radius:6px">${esc(label)}</a></td></tr>`;
const productRows = (items, track) => `<tr><td style="padding:8px 24px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items.map((i) => `
  <tr><td style="padding:10px 0;border-bottom:1px solid #eee;width:72px;vertical-align:top">${i.image ? `<a href="${esc(track(i.url))}"><img src="${esc(i.image)}" alt="" width="60" style="display:block;width:60px;height:auto;border:0"></a>` : ""}</td>
  <td style="padding:10px 12px 10px 0;border-bottom:1px solid #eee;vertical-align:top;font-size:15px;line-height:1.4">
    <a href="${esc(track(i.url))}" style="color:#222;text-decoration:none;font-weight:bold">${esc(i.name)}</a>${i.price ? `<div style="color:#777;font-size:13px;margin-top:4px">${money(i.price)}</div>` : ""}</td></tr>`).join("")}
  </table></td></tr>`;
const footerText = (store, unsubscribeUrl) => [`${store.name}${store.address ? `, ${store.address}` : ""}${store.contactEmail ? ` · ${store.contactEmail}` : ""}`,
  `להסרה מרשימת התפוצה: ${unsubscribeUrl}`, ...(storeCopy(store).footer ? [storeCopy(store).footer] : [])];

// ---- reviews ----
export function reviewRequestEmail({ store, firstName, items, reviewUrl, unsubscribeUrl }) {
  const hello = firstName ? `היי ${esc(firstName)},` : "היי,";
  const what = items.length === 1 ? esc(items[0].name) : "מה שהזמנת";
  const subject = adSubject(store.club?.copy?.reviewSubject || `איך היה? ספרו לנו על ${items.length === 1 ? items[0].name : "ההזמנה"} מ${store.name}`);
  const body = para(`<p style="margin:0 0 12px">${hello}</p><p style="margin:0">עבר שבוע מאז ההזמנה. נשמח לשמוע איך היה ${what}: כמה כוכבים, ואם בא לך גם כמה מילים.
    הדירוג שלך יופיע באתר ליד היין ויעזור ללקוחות אחרים לבחור.</p>`)
    + productRows(items.map((i) => ({ ...i, price: 0, url: reviewUrl })), (u) => u)
    + button(store, reviewUrl, "לדירוג בדקה");
  const html = emailShell({ store, subject, preheader: "כמה כוכבים הוא מקבל?", body, unsubscribeUrl });
  const text = [firstName ? `היי ${firstName},` : "היי,", "", "עבר שבוע מאז ההזמנה. נשמח לשמוע איך היה: כמה כוכבים, ואם בא לך גם כמה מילים.",
    ...items.map((i) => `- ${i.name}`), "", `לדירוג: ${reviewUrl}`, "", ...footerText(store, unsubscribeUrl)].join("\n");
  return { subject, html, text };
}

const pageShell = (store, body, extraHead = "") => `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(store?.name || "")}</title>
<style>body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f6f2ef;color:#222}main{max-width:560px;margin:5vh auto;background:#fff;border-radius:8px;padding:24px 22px}
header{background:${store?.color || "#222"};color:${store?.colorText || "#fff"};margin:-24px -22px 20px;padding:18px 22px;border-radius:8px 8px 0 0;font-size:20px;font-weight:bold}
h1{font-size:22px;margin:0 0 10px}p{line-height:1.6}a{color:${store?.colorDark || "#222"}}
button{background:${store?.color || "#222"};color:${store?.colorText || "#fff"};border:0;border-radius:6px;font-size:17px;padding:13px 30px;cursor:pointer;font-family:inherit}
.item{display:flex;gap:14px;padding:16px 0;border-bottom:1px solid #eee}.item img{width:64px;height:auto;align-self:flex-start}.item .b{flex:1}
.name{font-weight:bold;margin-bottom:6px}.stars{direction:ltr;display:inline-flex;flex-direction:row-reverse;gap:2px}
.stars input{position:absolute;opacity:0;width:1px;height:1px}.stars label{font-size:32px;color:#ccc;cursor:pointer;line-height:1}
.stars input:checked~label,.stars label:hover,.stars label:hover~label{color:#e0a100}.stars input:focus-visible+label{outline:2px solid ${store?.color || "#222"}}
textarea,input[type=text],select{width:100%;box-sizing:border-box;border:1px solid #ccc;border-radius:6px;padding:9px;font:inherit;margin-top:8px}
textarea{min-height:64px}.muted{color:#777;font-size:14px}.tier{display:inline-block;background:${store?.color || "#222"};color:${store?.colorText || "#fff"};border-radius:20px;padding:5px 14px;font-weight:bold}
.bar{height:10px;background:#eee;border-radius:5px;overflow:hidden;margin:10px 0 6px}.bar i{display:block;height:100%;background:${store?.color || "#222"}}
ul{padding-inline-start:20px;line-height:1.8}.row{display:flex;gap:8px}.row>*{flex:1}</style>${extraHead}</head>
<body><main><header>${esc(store?.name || "")}</header>${body}</main></body></html>`;

export function reviewPage({ store, items = [], firstName = "", existing = new Map(), invalid = false, thanks = null }) {
  if (invalid || !store) return pageShell(store, "<h1>הקישור אינו תקין</h1><p>אפשר לפנות אלינו ונשמח לעזור.</p>");
  if (thanks) {
    return pageShell(store, `<h1>${thanks.saved ? "תודה!" : "לא נבחרו כוכבים"}</h1>
<p>${thanks.saved ? `${thanks.saved === 1 ? "הדירוג נשמר" : `${thanks.saved} דירוגים נשמרו`}${thanks.pending ? " (חלק מהם יופיעו באתר אחרי בדיקה קצרה)" : " ויופיעו באתר"}.` : "כדי לשמור דירוג, בחרו בין כוכב אחד לחמישה."}</p>
<p><a href="javascript:history.back()">חזרה לדירוג</a> · <a href="${esc(store.site)}">לאתר ${esc(store.name)}</a></p>`);
  }
  const rows = items.map((i) => {
    const r = existing.get(i.product_id) || {};
    const stars = [5, 4, 3, 2, 1].map((n) => `<input type="radio" id="r${esc(i.product_id)}_${n}" name="rating_${esc(i.product_id)}" value="${n}"${r.rating === n ? " checked" : ""}><label for="r${esc(i.product_id)}_${n}" title="${n}">★</label>`).join("");
    return `<div class="item">${i.image ? `<img src="${esc(i.image)}" alt="">` : ""}<div class="b"><div class="name">${esc(i.name)}</div>
<div class="stars" role="radiogroup" aria-label="דירוג ${esc(i.name)}">${stars}</div>
<textarea name="text_${esc(i.product_id)}" maxlength="1500" placeholder="מה אהבת? למה זה מתאים? (לא חובה)">${esc(r.text || "")}</textarea></div></div>`;
  }).join("");
  const name = [...existing.values()][0]?.author ?? firstName;
  return pageShell(store, `<h1>איך היה?</h1><p class="muted">הדירוג יופיע באתר עם השם שתבחרו ותג "קנה באתר". אפשר לדרג רק חלק מהמוצרים.</p>
<form method="post">${rows}
<label style="display:block;margin:18px 0">השם שיופיע ליד הדירוג<input type="text" name="name" maxlength="40" value="${esc(name)}"></label>
<button type="submit">שליחה</button></form>`);
}

// ---- club e-mails ----
const CLUB_COPY = {
  birthday: {
    subject: "מזל טוב! מתנת יום הולדת מ{store}",
    title: "יום הולדת שמח",
    intro: "כמו בין חברים, יש לנו משהו קטן בשבילך ליום ההולדת. הקוד תקף להזמנה באתר ובסניפים:",
    cta: "לבחירת בקבוק חגיגי",
  },
  tier_up: {
    subject: "עלית דרגה במועדון של {store}: {tier}",
    title: "ברוכים הבאים ל{tier}",
    intro: "הקניות שלך העלו אותך דרגה במועדון. מעכשיו מחכות לך גם ההטבות האלה:",
    cta: "לאזור המועדון שלי",
  },
  replenish: {
    subject: "מתחיל להיגמר? מה שאהבת מחכה לך ב{store}",
    title: "הגיע הזמן למלא את המדף",
    intro: "לפי הקצב שלך, אולי כבר נגמר. אלה הבקבוקים שלקחת בפעם הקודמת, וכולם במלאי:",
    cta: "להזמנה חוזרת",
  },
  winback: {
    subject: "מזמן לא התראינו. מה חדש ב{store}",
    title: "התגעגענו",
    intro: "עבר זמן מאז הביקור האחרון. הנה כמה מהבקבוקים שאהבת, ובאתר מחכים לך הרבה חדשים:",
    cta: "למה חדש באתר",
  },
};

/** One club e-mail. state = memberState; items = products (replenish / winback); coupon = birthday code. */
export function clubEmail({ store, flow, firstName, state, items = [], coupon = null, memberUrl, unsubscribeUrl, messageId = null }) {
  const copy = { ...CLUB_COPY[flow], ...(store.club?.copy?.[flow] || {}) };
  const fill = (s) => String(s).replace(/\{store\}/g, store.name).replace(/\{tier\}/g, state.tier.name);
  const track = (url) => trackedUrl(url, { channel: "email", flow, messageId });
  const subject = adSubject(fill(copy.subject));
  const hello = firstName ? `היי ${esc(firstName)},` : "היי,";
  const perks = store.club?.perks?.[state.tier.id] || [];
  let body = `<tr><td style="padding:24px 24px 0;font-size:22px;font-weight:bold;color:#222">${esc(fill(copy.title))}</td></tr>`
    + para(`<p style="margin:0 0 12px">${hello}</p><p style="margin:0">${esc(fill(copy.intro))}</p>`);
  if (flow === "birthday") body += `<tr><td align="center" style="padding:20px 24px 0"><div style="display:inline-block;border:2px dashed ${store.color};border-radius:8px;padding:14px 28px;font-size:24px;font-weight:bold;letter-spacing:2px;color:${store.colorDark}">${esc(coupon)}</div></td></tr>`;
  if (flow === "tier_up" && perks.length) body += para(`<ul style="margin:0;padding-inline-start:20px">${perks.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`);
  if (items.length) body += productRows(items, track);
  const target = flow === "tier_up" ? memberUrl : flow === "replenish" && items[0] ? items[0].url : store.site;
  body += button(store, flow === "tier_up" ? memberUrl : track(target), fill(copy.cta));
  const tierLine = state.tier.next ? `את/ה ב${state.tier.name}. עוד ${money(state.tier.next.missing)} בקניות ל${state.tier.next.name}.` : `את/ה ב${state.tier.name}, הדרגה הגבוהה במועדון.`;
  body += para(`<p style="margin:0;font-size:14px;color:#555">${esc(tierLine)} <a href="${esc(memberUrl)}" style="color:${store.colorDark}">לאזור המועדון שלך</a></p>`);
  const html = emailShell({ store, subject, body, unsubscribeUrl });
  const text = [firstName ? `היי ${firstName},` : "היי,", "", fill(copy.title), fill(copy.intro), ...(coupon ? [`קוד: ${coupon}`] : []),
    ...(flow === "tier_up" ? perks.map((p) => `- ${p}`) : []), ...items.map((i) => `- ${i.name}: ${money(i.price)} ${track(i.url)}`), "",
    `${fill(copy.cta)}: ${flow === "tier_up" ? memberUrl : track(target)}`, tierLine, `אזור המועדון: ${memberUrl}`, "", ...footerText(store, unsubscribeUrl)].join("\n");
  return { subject, html, text };
}

// ---- member page ----
const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

export function memberPage({ store, member, invalid = false, saved = null }) {
  if (invalid || !member) return pageShell(store, "<h1>הקישור אינו תקין</h1><p>את הקישור לאזור המועדון אפשר למצוא בכל מייל מאיתנו.</p>");
  const { state, contact, crm, birthday } = member;
  const name = contact.first_name || crm?.first_name || "";
  const tiers = store.club?.tiers || [];
  const next = state.tier.next;
  const pct = next ? Math.min(100, Math.round((state.spent - state.tier.min) / Math.max(1, next.min - state.tier.min) * 100)) : 100;
  const perks = store.club?.perks?.[state.tier.id] || [];
  const nextPerks = next ? (store.club?.perks?.[next.id] || []).filter((p) => !perks.includes(p)) : [];
  const bday = birthday ? new Date(birthday) : null;
  const inIsrael = (part) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", [part]: "numeric" }).format(bday));
  const bdayText = bday ? `${inIsrael("day")} ב${MONTHS[inIsrael("month") - 1]}` : null;
  const days = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
  const months = MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("");
  return pageShell(store, `<h1>${name ? `היי ${esc(name)}` : "אזור המועדון שלך"}</h1>
${saved === true ? `<p style="color:#2a7a2a">יום ההולדת נשמר. נחגוג יחד!</p>` : saved === false ? `<p style="color:#b00">התאריך לא תקין, נסו שוב.</p>` : ""}
<p><span class="tier">${esc(state.tier.name)}</span></p>
${next ? `<div class="bar" aria-hidden="true"><i style="width:${pct}%"></i></div><p class="muted">עוד ${money(next.missing)} בקניות (באתר ובסניפים) ל${esc(next.name)}</p>` : `<p class="muted">זו הדרגה הגבוהה במועדון. תודה שאת/ה איתנו!</p>`}
${perks.length ? `<h2 style="font-size:18px">ההטבות שלך</h2><ul>${perks.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
${nextPerks.length ? `<h2 style="font-size:18px">ב${esc(next.name)} מחכים לך גם</h2><ul class="muted">${nextPerks.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
<h2 style="font-size:18px">יום הולדת</h2>
${bdayText ? `<p>יום ההולדת שלך: ${esc(bdayText)}. ביום הזה תקבל/י מאיתנו מתנה.</p>` : `<p>ספרו לנו מתי יום ההולדת ונשלח מתנה ביום הזה.</p>
<form method="post"><div class="row"><select name="day" aria-label="יום">${days}</select><select name="month" aria-label="חודש">${months}</select></div>
<p><button type="submit">שמירה</button></p></form>`}
<h2 style="font-size:18px">ניקובים ונקודות</h2>
<p>כרטיסיית הניקובים והנקודות שלך נמצאות באזור האישי באתר ובסניפים, כמו תמיד. <a href="${esc(store.club?.accountUrl || store.site)}">לאזור האישי באתר</a></p>
${tiers.length > 1 ? `<p class="muted">דרגות המועדון: ${tiers.map((t) => `${esc(t.name)}${t.min ? ` (מ-${money(t.min)})` : ""}`).join(" · ")}</p>` : ""}`);
}
