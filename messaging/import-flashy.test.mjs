import test from "node:test";
import assert from "node:assert/strict";
import { crmDocument, planConsent } from "./import-flashy-customers.mjs";

const row = (o) => ({ contact_id: "c1", email: "", phone: "", email_marketing_consent: "non-subscribed", sms_marketing_consent: "non-subscribed", ...o });

test("crmDocument normalizes and types Flashy fields", () => {
  const d = crmDocument(row({ email: " A@B.co ", phone: "972501234567", total_purchases: "3", purchased_products: '["1","2"]', campaign: "kipodim%2009.09.25", current_rfm_segment: "champions" }), { file: "f.csv" });
  assert.equal(d._id, "flashy:c1");
  assert.equal(d.email, "a@b.co");
  assert.equal(d.phone, "0501234567");
  assert.equal(d.purchases.total, 3);
  assert.deepEqual(d.purchases.products, ["1", "2"]);
  assert.equal(d.signup.campaign, "kipodim 09.09.25");
  assert.equal(d.rfm.segment, "champions");
  assert.equal(d.cart, undefined);
});

test("consent: subscribed grants, unsubscribed revokes, non-subscribed gives nothing", () => {
  const docs = [
    crmDocument(row({ contact_id: "1", email: "a@b.co", phone: "0501111111", email_marketing_consent: "subscribed", sms_marketing_consent: "unsubscribed" })),
    crmDocument(row({ contact_id: "2", email: "c@d.co", email_marketing_consent: "non-subscribed" })),
  ];
  const { people } = planConsent(docs);
  assert.equal(people[0].consent.email.status, "granted");
  assert.equal(people[0].consent.sms.status, "revoked");
  assert.equal(people[1].consent.email, undefined);
});

test("an earlier revoke in our DB is never re-granted", () => {
  const existing = [{ _id: "x", email: "a@b.co", consent: { email: { status: "revoked", source: "link" } } }];
  const { people } = planConsent([crmDocument(row({ email: "a@b.co", email_marketing_consent: "subscribed" }))], existing);
  assert.equal(people[0].consent.email.status, "revoked");
  assert.equal(people[0].consent.email.source, "link");
});

test("shared phone: one SMS consent per number, and a revoke on the number wins", () => {
  const two = planConsent([
    crmDocument(row({ contact_id: "1", email: "a@b.co", phone: "0501111111", sms_marketing_consent: "subscribed" })),
    crmDocument(row({ contact_id: "2", email: "c@d.co", phone: "0501111111", sms_marketing_consent: "subscribed" })),
  ]).people;
  assert.equal(two.filter((p) => p.consent.sms?.status === "granted").length, 1);
  const revoked = planConsent([
    crmDocument(row({ contact_id: "1", email: "a@b.co", phone: "0502222222", sms_marketing_consent: "subscribed" })),
    crmDocument(row({ contact_id: "2", email: "c@d.co", phone: "0502222222", sms_marketing_consent: "unsubscribed" })),
  ]).people;
  assert.ok(revoked.every((p) => p.consent.sms.status === "revoked"));
});

test("linkNewSessions links only unlinked sessions, by e-mail then phone", async () => {
  const { linkNewSessions } = await import("./import-flashy-customers.mjs");
  const writes = {};
  const coll = (name, rows) => ({
    find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => rows }) }), toArray: async () => rows }),
    bulkWrite: async (ops) => { writes[name] = ops; },
  });
  const db = { collection: (n) => n === "session_identities"
    ? coll(n, [{ _id: 1, session_id: "s1", email: "A@b.co" }, { _id: 2, session_id: "s2", phone: "050-111-1111" }, { _id: 3, session_id: "s3", email: "x@y.co" }])
    : coll(n, [{ _id: "flashy:1", email: "a@b.co", rfm: { segment: "champions" } }, { _id: "flashy:2", phone: "0501111111" }]) };
  const r = await linkNewSessions(db);
  assert.deepEqual(r, { checked: 3, linked: 2 });
  assert.equal(writes.session_identities[0].updateOne.update.$set.crm.segment, "champions");
  assert.equal(writes.session_identities[1].updateOne.update.$set.crm_matched_by, "phone");
});
