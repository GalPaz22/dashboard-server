// Where messages leave the server: Amazon SES for e-mail, 019 for SMS. No SDKs: SES requests are signed here
// (Signature V4), 019 takes plain JSON. Each sender returns {ok, id} or {ok:false, error, permanent}.
// A "log" sender stands in for both while a store is in dry run: it sends nothing and says what it would have sent.
import crypto from "node:crypto";
import { emailSender } from "./stores.mjs";

const sha256 = (data) => crypto.createHash("sha256").update(data, "utf8").digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data, "utf8").digest();

const encode = (value) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * AWS Signature V4 headers for one request. `date` is fixed only by tests.
 * Returns the headers to send (host, x-amz-date, authorization, and the ones given).
 */
export function signV4({ method, url, headers = {}, body = "", region, service, accessKeyId, secretAccessKey, sessionToken, date = new Date() }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const all = { ...headers, host: u.host, "x-amz-date": amzDate, ...(sessionToken ? { "x-amz-security-token": sessionToken } : {}) };
  const names = Object.keys(all).map((n) => n.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]));
  const query = [...u.searchParams].map(([k, v]) => [encode(k), encode(v)]).sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join("&");
  const path = u.pathname.split("/").map((s) => encode(decodeURIComponent(s))).join("/") || "/";
  const canonical = [method, path, query, names.map((n) => `${n}:${lower[n]}\n`).join(""), names.join(";"), sha256(body)].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = ["aws4_request"].reduce((k, part) => hmac(k, part),
    [region, service].reduce((k, part) => hmac(k, part), hmac("AWS4" + secretAccessKey, day)));
  const signature = crypto.createHmac("sha256", key).update(toSign, "utf8").digest("hex");
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

/** "Name <address>", the name encoded when it is not plain English letters (RFC 2047). */
export function fromHeader(address, name) {
  if (!name || address.includes("<")) return address;
  return /^[\w .-]+$/.test(name) ? `${name} <${address}>` : `=?UTF-8?B?${Buffer.from(name, "utf8").toString("base64")}?= <${address}>`;
}

/** E-mail through SES v2. config: {region, accessKeyId, secretAccessKey, from, replyTo, configurationSet}. */
export function sesSender(config, { fetchImpl = fetch } = {}) {
  const missing = ["region", "accessKeyId", "secretAccessKey", "from"].filter((k) => !config?.[k]);
  if (missing.length) throw new Error(`SES sender needs ${missing.join(", ")}`);
  const url = `https://email.${config.region}.amazonaws.com/v2/email/outbound-emails`;
  return async function sendEmail({ to, subject, html, text, unsubscribeUrl, tags = {} }) {
    const body = JSON.stringify({
      FromEmailAddress: config.from,
      ...(config.replyTo ? { ReplyToAddresses: [config.replyTo] } : {}),
      Destination: { ToAddresses: [to] },
      Content: { Simple: {
        Subject: { Data: subject, Charset: "UTF-8" },
        Body: { Html: { Data: html, Charset: "UTF-8" }, Text: { Data: text, Charset: "UTF-8" } },
        // One-click unsubscribe (RFC 8058): Gmail and Yahoo require it from bulk senders.
        ...(unsubscribeUrl ? { Headers: [
          { Name: "List-Unsubscribe", Value: `<${unsubscribeUrl}>` },
          { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
        ] } : {}),
      } },
      ...(config.configurationSet ? { ConfigurationSetName: config.configurationSet } : {}),
      EmailTags: Object.entries(tags).map(([Name, Value]) => ({ Name, Value: String(Value).replace(/[^\w-]/g, "_").slice(0, 256) })),
    });
    const headers = signV4({ method: "POST", url, body, region: config.region, service: "ses",
      accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, sessionToken: config.sessionToken,
      headers: { "content-type": "application/json" } });
    try {
      const response = await fetchImpl(url, { method: "POST", headers, body });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.MessageId) return { ok: true, id: data.MessageId };
      // 400s about the address or the account will fail again; throttling and 5xx may not.
      const permanent = response.status >= 400 && response.status < 500 && response.status !== 429;
      return { ok: false, permanent, error: `SES ${response.status}: ${data.message || data.Message || "no message id"}` };
    } catch (error) {
      return { ok: false, permanent: false, error: `SES request failed: ${error.message}` };
    }
  };
}

// 019 status codes that will not change by trying again.
const SMS_PERMANENT = new Set([1, 2, 3, 8, 9, 11, 50, 515, 714, 715, 986, 989, 992, 995]);

/** Israeli mobile in 019's form (05xxxxxxxx), or null. */
export function smsNumber(phone) {
  let digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.startsWith("972")) digits = "0" + digits.slice(3);
  return /^05\d{8}$/.test(digits) ? digits : null;
}

const SOURCE = /^[A-Za-z0-9]{1,11}$/;

/**
 * SMS through 019. One account (Semantix) sends for several stores: each message names its sender (`source`, the
 * store's approved sender name); config.source is only the fallback. config: {username, token, source?, test}.
 */
export function sms019Sender(config, { fetchImpl = fetch } = {}) {
  const missing = ["username", "token"].filter((k) => !config?.[k]);
  if (missing.length) throw new Error(`019 sender needs ${missing.join(", ")}`);
  if (config.source && !SOURCE.test(config.source)) throw new Error("019 source must be up to 11 English letters or digits");
  const url = config.test ? "https://019sms.co.il/api/test" : "https://019sms.co.il/api";
  return async function sendSms({ to, text, campaign, ref, source = config.source }) {
    if (!SOURCE.test(String(source ?? ""))) return { ok: false, permanent: true, error: "no valid sender name (up to 11 English letters or digits)" };
    const phone = smsNumber(to);
    if (!phone) return { ok: false, permanent: true, error: "not an Israeli mobile number" };
    const body = JSON.stringify({ sms: {
      user: { username: config.username },
      source,
      destinations: { phone: [{ $: { id: String(ref ?? "") }, _: phone }] },
      message: text,
      // Our own removal link is in the text; 019's would unsubscribe on their side without telling us.
      add_unsubscribe: "0",
      ...(campaign ? { campaign_name: String(campaign).slice(0, 50) } : {}),
    } });
    try {
      const response = await fetchImpl(url, { method: "POST", headers: {
        "content-type": "application/json", authorization: `Bearer ${config.token}` }, body });
      const data = await response.json().catch(() => ({}));
      const status = Number(data.status);
      if (status === 0) return { ok: true, id: String(data.shipment_id ?? "") || null };
      return { ok: false, permanent: SMS_PERMANENT.has(status), error: `019 ${Number.isFinite(status) ? status : response.status}: ${data.message || "no status"}` };
    } catch (error) {
      return { ok: false, permanent: false, error: `019 request failed: ${error.message}` };
    }
  };
}

/** Israeli mobile in Flashy's form (972xxxxxxxxx, no +), or null. */
export function intlNumber(phone) {
  const local = smsNumber(phone);
  return local ? "972" + local.slice(1) : null;
}

/**
 * SMS through Flashy's API (POST /messages/sms), for a store whose sender name is already approved there. We decide
 * who gets what and when; Flashy only delivers. The text carries our own removal link. Flashy returns no message id.
 * config: {apiKey, source?}.
 */
export function flashySmsSender(config, { fetchImpl = fetch } = {}) {
  if (!config?.apiKey) throw new Error("Flashy sender needs apiKey");
  if (config.source && !SOURCE.test(config.source)) throw new Error("Flashy source must be up to 11 English letters or digits");
  const url = "https://api.flashy.app/messages/sms";
  return async function sendSms({ to, text, source = config.source }) {
    if (!SOURCE.test(String(source ?? ""))) return { ok: false, permanent: true, error: "no valid sender name (up to 11 English letters or digits)" };
    const phone = intlNumber(to);
    if (!phone) return { ok: false, permanent: true, error: "not an Israeli mobile number" };
    const body = JSON.stringify({ message: { from: source, to: phone, message: text, transactional: false } });
    try {
      const response = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json", "x-api-key": config.apiKey }, body });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.success === true) return { ok: true, id: null };
      const detail = data.message || data.error || (data.errors && JSON.stringify(data.errors)) || "not sent";
      // Bad key, no credits, bad request: retrying will not help. Throttling and server errors may pass.
      const permanent = response.status >= 400 && response.status < 500 && response.status !== 429;
      return { ok: false, permanent, error: `Flashy ${response.status}: ${String(detail).slice(0, 200)}` };
    } catch (error) {
      return { ok: false, permanent: false, error: `Flashy request failed: ${error.message}` };
    }
  };
}

/** Sends nothing; for dry runs and tests. Keeps what it was given in `sent`. */
export function logSender(channel, log = null) {
  const sent = [];
  const send = async (message) => {
    sent.push(message);
    log?.log(`[MESSAGING] would send ${channel}: ${message.subject || String(message.text).slice(0, 60)}`);
    return { ok: true, id: `dry-${channel}-${sent.length}`, dry: true };
  };
  send.sent = sent;
  return send;
}

/** The senders a store uses, from the environment. Missing credentials leave that channel on the log sender. */
export function sendersFromEnv(env = process.env, { live = false, log = console, store = null } = {}) {
  const sender = store ? emailSender(store, env) : { from: env.MESSAGING_EMAIL_FROM, replyTo: env.MESSAGING_EMAIL_REPLY_TO };
  const email = live && env.SES_ACCESS_KEY_ID && !sender ? async () => ({ ok: false, permanent: false, error: "no sender address on the store's domain" })
    : live && env.SES_ACCESS_KEY_ID
    ? sesSender({ region: env.SES_REGION || "eu-west-1", accessKeyId: env.SES_ACCESS_KEY_ID, secretAccessKey: env.SES_SECRET_ACCESS_KEY,
      from: fromHeader(sender.from || "", sender.name), replyTo: sender.replyTo, configurationSet: env.SES_CONFIGURATION_SET })
    : logSender("email", log);
  // SMS_PROVIDER picks the gateway: "flashy" (default while Mano Vino's sender name lives there) or "019".
  const provider = env.SMS_PROVIDER || (env.FLASHY_API_KEY ? "flashy" : "019");
  const sms = !live ? logSender("sms", log)
    : provider === "flashy" && env.FLASHY_API_KEY ? flashySmsSender({ apiKey: env.FLASHY_API_KEY })
    : provider === "019" && env.SMS019_TOKEN ? sms019Sender({ username: env.SMS019_USERNAME, token: env.SMS019_TOKEN, source: env.SMS019_SOURCE, test: env.SMS019_TEST === "1" })
    : logSender("sms", log);
  return { email, sms };
}
