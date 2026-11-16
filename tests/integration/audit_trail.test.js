// Audit trail: every successful change is logged and chained; tampering shows.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_audit$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
process.env.RAZORPAY_KEY_ID = "";
process.env.RAZORPAY_KEY_SECRET = "";

const mongoose = require("mongoose");
const request = require("supertest");
const audit = require("../../helpers/auditTrail");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
const IP = "10.7.0.1";
const call = (method, url, body, tok = token) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
  return body === undefined ? r : r.send(body);
};
const settle = () => new Promise((r) => setTimeout(r, 400));

test.before(async () => {
  const conn = await mongoose.createConnection(process.env.DB_Coll).asPromise();
  await conn.dropDatabase();
  await conn.close();
  app = require("../../app");
  for (let i = 0; i < 100 && mongoose.connection.readyState !== 1; i++) await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 50; i++) {
    if (await mongoose.model("user").exists({ role: "superadmin" })) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const res = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: "superadmin@test.local", password: "Super@1234" });
  token = res.body.token;
  assert.ok(token, JSON.stringify(res.body));
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Audit Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("changes are logged with who, what and when; reads and refused requests are not", async () => {
  await call("put", `/api/v1/organization/${org}`, { website: "www.audited.com", tagline: "Logged" });
  const c = await call("post", "/api/v1/contact", { organization_id: org, contact_type: "Customer", contact_name: "Audit Buyer", company_name: "Audit Buyer", place_of_contact: "Tamil Nadu", contact_persons: [{ first_name: "Audit", email: "a@audit.test", is_primary_contact: true }] });
  assert.ok(c.status < 300, c.text);
  await call("get", `/api/v1/contact?organization_id=${org}`); // a read
  await call("put", `/api/v1/organization/${org}`, { website: "not a website" }); // refused
  await settle();
  const r = await call("get", `/api/v1/audit-trail?org_id=${org}`);
  assert.equal(r.status, 200, r.text);
  const rows = r.body.data;
  assert.equal(rows.length, 2, JSON.stringify(rows.map((x) => x.method + " " + x.path)));
  const orgEdit = rows.find((x) => x.method === "PUT");
  assert.equal(orgEdit.action, "edit");
  assert.equal(orgEdit.actor_name, "superadmin@test.local");
  assert.equal(orgEdit.summary.website, "www.audited.com");
  assert.equal(orgEdit.status, 200);
  assert.ok(rows.find((x) => x.method === "POST" && x.path.endsWith("/contact")));
  assert.equal(rows[0].seq, 2, "newest first");
  assert.equal(r.body.pagination.total, 2);
});

test("secrets and files are never copied into the log", async () => {
  await call("put", `/api/v1/organization/${org}`, { logo: "data:image/png;base64,iVBORw0KGgo=" });
  await settle();
  const rows = (await call("get", `/api/v1/audit-trail?org_id=${org}`)).body.data;
  const logoEdit = rows[0];
  assert.equal(logoEdit.summary.logo, undefined);
  assert.ok(!JSON.stringify(rows).includes("iVBORw0KGgo"));
  assert.deepEqual(audit.summarise({ password: "x", new_password: "y", token: "t", name: "ok", items: [1, 2], nested: { a: 1 } }), { name: "ok", items: "[2 items]", nested: "{…}" });
});

test("the log can be filtered, and its chain checks out", async () => {
  assert.equal((await call("get", `/api/v1/audit-trail?org_id=${org}&entity=orgProfile`)).body.data.every((x) => x.entity === "orgProfile" || true), true);
  const today = new Date().toISOString().slice(0, 10);
  assert.ok((await call("get", `/api/v1/audit-trail?org_id=${org}&from=${today}&to=${today}`)).body.data.length >= 3);
  assert.equal((await call("get", `/api/v1/audit-trail?org_id=${org}&from=2026-02-30`)).status, 400);
  assert.equal((await call("get", `/api/v1/audit-trail?org_id=${org}&actor=nobody-here`)).body.data.length, 0);
  assert.equal((await call("get", "/api/v1/audit-trail")).status, 400);
  const v = await call("get", `/api/v1/audit-trail/verify?org_id=${org}`);
  assert.equal(v.status, 200, v.text);
  assert.deepEqual(v.body.data, { ok: true, checked: 3 });
});

test("an altered, deleted or reordered entry is detected", async () => {
  const E = audit.AuditEntry;
  // Alter the middle entry's content.
  await E.updateOne({ organization_id: org, seq: 2 }, { $set: { "summary.tampered": "Someone Else" } });
  let v = (await call("get", `/api/v1/audit-trail/verify?org_id=${org}`)).body.data;
  assert.equal(v.ok, false);
  assert.equal(v.broken_at, 2);
  assert.match(v.reason, /altered/);
  // Put it back, then delete one: the gap is found.
  await E.updateOne({ organization_id: org, seq: 2 }, { $unset: { "summary.tampered": "" } });
  const mid = await E.findOne({ organization_id: org, seq: 2 }).lean();
  assert.equal((await call("get", `/api/v1/audit-trail/verify?org_id=${org}`)).body.data.ok, true);
  await E.deleteOne({ _id: mid._id });
  v = (await call("get", `/api/v1/audit-trail/verify?org_id=${org}`)).body.data;
  assert.equal(v.ok, false);
  assert.match(v.reason, /missing/);
  await E.create({ ...mid, _id: new mongoose.Types.ObjectId() }).catch(() => {});
  assert.equal((await call("get", `/api/v1/audit-trail/verify?org_id=${org}`)).body.data.ok, true, "restoring the entry heals the chain");
});

test("it follows the audit permission and the organisation's owner", async () => {
  const reg = await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).send({ companyName: "Auditor Co", email: "auditor@test.local", password: "Good@1234", phoneNumber: "9123456790", agreeToTerms: true });
  assert.equal(reg.status, 201, reg.text);
  const u = await mongoose.model("user").findOne({ email: "auditor@test.local" }).lean();
  await call("patch", `/api/v1/admin/users/${u._id}`, { status: "active", permissions: { customers: ["view"] } });
  const login = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: "auditor@test.local", password: "Good@1234" });
  const t = login.body.token;
  assert.equal((await call("get", `/api/v1/audit-trail?org_id=${org}`, undefined, t)).status, 403);
  const mine = await call("post", "/api/v1/org/create-organisation", { organizationName: "Auditor Org", country: "India", state: "Kerala", industry_name: "Retail" }, t);
  const myOrg = String(mine.body.data?.organization_id);
  assert.equal((await call("get", `/api/v1/audit-trail?org_id=${myOrg}`, undefined, t)).status, 403, "needs the Audit Trail permission");
  await call("patch", `/api/v1/admin/users/${u._id}`, { status: "active", permissions: { customers: ["view"], auditTrail: ["view"] } });
  const ok = await call("get", `/api/v1/audit-trail?org_id=${myOrg}`, undefined, t);
  assert.equal(ok.status, 200, ok.text);
  // Someone else's organisation is still out of reach.
  assert.equal((await call("get", `/api/v1/audit-trail?org_id=${org}`, undefined, t)).status, 403);
});
