// The superadmin can open any organisation read-only, as its owner sees it,
// without the owner knowing, and can see every account's numbers. Nobody else can.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_viewas$2");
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

const realLog = console.log;
console.log = () => {};

let app;
let saToken;
let userToken;
let otherToken;
let userId;
let org;
let otherOrg;
const IP = "10.6.0.1";
const call = (method, url, body, tok, headers = {}) => {
  let r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return body === undefined ? r : r.send(body);
};
const asSa = (m, u, b, h) => call(m, u, b, saToken, h);
const VIEW = (id) => ({ "X-View-As-Org": String(id) });
const signUp = async (email, phone) => {
  const reg = await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).send({ companyName: `${email} Co`, email, password: "Good@1234", phoneNumber: phone, agreeToTerms: true });
  assert.equal(reg.status, 201, reg.text);
  const u = await mongoose.model("user").findOne({ email }).lean();
  const ok = await call("patch", `/api/v1/admin/users/${u._id}`, { status: "active", permissions: { invoices: ["view", "create"], customers: ["view", "create"] } }, saToken);
  assert.equal(ok.status, 200, ok.text);
  const l = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email, password: "Good@1234" });
  assert.ok(l.body.token, JSON.stringify(l.body));
  return { token: l.body.token, id: String(u._id) };
};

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
  saToken = res.body.token;
  assert.ok(saToken, JSON.stringify(res.body));
  const a = await signUp("owner.one@test.local", "9123456781");
  userToken = a.token;
  userId = a.id;
  const b = await signUp("owner.two@test.local", "9123456782");
  otherToken = b.token;
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Owner One Traders", country: "India", state: "Tamil Nadu", industry_name: "Retail" }, userToken);
  org = String(o.body.data?.organization_id);
  const o2 = await call("post", "/api/v1/org/create-organisation", { organizationName: "Owner Two Stores", country: "India", state: "Kerala", industry_name: "Retail" }, otherToken);
  otherOrg = String(o2.body.data?.organization_id);
  assert.ok(org && otherOrg && org !== otherOrg);
  const Invoice = mongoose.model("Invoice");
  for (let n = 1; n <= 2; n++) {
    await Invoice.create({ organization_id: Number(org), admin_id: userId, invoice_id: `V${n}`, invoice_number: `VIEW-${n}`, customer_name: "Seen Buyer", date: "2026-11-02", due_date: "2026-11-30", status: "sent", total: 1000 * n, balance: 1000 * n });
  }
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("without the header, another organisation's data is out of reach, even for the superadmin", async () => {
  assert.equal((await asSa("get", `/api/v1/invoices?organization_id=${org}`)).status, 403);
  assert.equal((await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, otherToken)).status, 403);
});

test("the superadmin opens an organisation view-only and sees its owner's records", async () => {
  const r = await asSa("get", `/api/v1/invoices?organization_id=${org}`, undefined, VIEW(org));
  assert.equal(r.status, 200, r.text);
  const numbers = JSON.stringify(r.body);
  assert.match(numbers, /VIEW-1/);
  assert.match(numbers, /VIEW-2/);
  // Org details too, as the owner would read them.
  const o = await asSa("get", `/api/v1/organization/${org}`, undefined, VIEW(org));
  assert.equal(o.status, 200, o.text);
  assert.equal(o.body.data.org_name, "Owner One Traders");
});

test("it is strictly read-only and limited to the organisation opened", async () => {
  const write = await asSa("post", `/api/v1/invoices?org_id=${org}`, { customer_id: "x" }, VIEW(org));
  assert.equal(write.status, 403);
  assert.equal(write.body.code, "VIEW_ONLY");
  assert.equal((await asSa("put", `/api/v1/organization/${org}`, { tagline: "Hacked" }, VIEW(org))).status, 403);
  assert.equal((await asSa("delete", `/api/v1/invoices?org_id=${org}&invoice_id=V1`, undefined, VIEW(org))).status, 403);
  // Asking for a different organisation than the one opened is refused.
  assert.equal((await asSa("get", `/api/v1/invoices?organization_id=${otherOrg}`, undefined, VIEW(org))).status, 403);
  assert.equal((await asSa("get", `/api/v1/invoices?organization_id=${org}`, undefined, VIEW("nonsense"))).status, 400);
  assert.equal((await asSa("get", `/api/v1/invoices?organization_id=999999`, undefined, VIEW(999999))).status, 404);
  const owner = await mongoose.model("Organization").findOne({ organization_id: org }).lean();
  assert.ok(!owner.tagline, "nothing was changed");
  assert.equal(await mongoose.model("Invoice").countDocuments({ organization_id: Number(org) }), 2);
});

test("nobody else can use the header, and the owner sees no trace", async () => {
  // Another user sending the header gets no access to the organisation they asked for.
  assert.equal((await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, otherToken, VIEW(org))).status, 403);
  // The owner's own session is untouched by the superadmin's visits.
  const before = await mongoose.model("user").findById(userId).lean();
  await asSa("get", `/api/v1/invoices?organization_id=${org}`, undefined, VIEW(org));
  const after = await mongoose.model("user").findById(userId).lean();
  assert.deepEqual(after.last_login_at, before.last_login_at);
  assert.deepEqual(after.allowed_ips, before.allowed_ips);
  const own = await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, userToken);
  assert.equal(own.status, 200);
});

test("every visit is logged for the superadmin, once per ten minutes per organisation", async () => {
  await asSa("get", `/api/v1/invoices?organization_id=${org}`, undefined, VIEW(org));
  await new Promise((r) => setTimeout(r, 300));
  const log = await asSa("get", "/api/v1/admin/access-log");
  assert.equal(log.status, 200, log.text);
  const mine = log.body.data.filter((x) => x.organization_id === org);
  assert.equal(mine.length, 1, "visits within ten minutes share one entry");
  assert.equal(mine[0].owner_email, "owner.one@test.local");
  assert.ok(mine[0].count >= 3);
  assert.equal((await call("get", "/api/v1/admin/access-log", undefined, userToken)).status, 403);
});

test("the superadmin sees every account with its organisations, records and balances", async () => {
  const list = await asSa("get", "/api/v1/admin/accounts");
  assert.equal(list.status, 200, list.text);
  const one = list.body.data.find((u) => u.email === "owner.one@test.local");
  assert.equal(one.organisations, 1);
  assert.equal(one.invoices, 2);
  assert.ok(list.body.data.some((u) => u.email === "owner.two@test.local"));
  assert.ok(!list.body.data.some((u) => u.email === "superadmin@test.local"), "the superadmin is not listed as an account");
  assert.ok(!JSON.stringify(list.body).includes("password"));

  const found = await asSa("get", "/api/v1/admin/accounts?search=two");
  assert.deepEqual(found.body.data.map((u) => u.email), ["owner.two@test.local"]);

  const d = await asSa("get", `/api/v1/admin/accounts/${userId}`);
  assert.equal(d.status, 200, d.text);
  assert.equal(d.body.data.user.email, "owner.one@test.local");
  assert.equal(d.body.data.user.password, undefined);
  const o = d.body.data.organisations[0];
  assert.equal(o.org_name, "Owner One Traders");
  assert.equal(o.counts.invoices, 2);
  assert.equal(o.totals.invoiced, 3000);
  assert.equal(o.totals.receivables, 3000);
  assert.equal((await asSa("get", "/api/v1/admin/accounts/not-an-id")).status, 404);
});

test("account lists and details are closed to everyone but the superadmin", async () => {
  assert.equal((await call("get", "/api/v1/admin/accounts", undefined, userToken)).status, 403);
  assert.equal((await call("get", `/api/v1/admin/accounts/${userId}`, undefined, otherToken)).status, 403);
});
