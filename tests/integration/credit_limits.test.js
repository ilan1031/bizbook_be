// Credit limits: an invoice that would take a customer over their limit is held back.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_creditlimits$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";

const mongoose = require("mongoose");
const request = require("supertest");
const rbac = require("../../helpers/rbac");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const IP = "10.9.0.8";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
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
  token = res.body.token;
  assert.ok(token, JSON.stringify(res.body));
  adminId = (await mongoose.model("user").findOne({ role: "superadmin" }).lean())._id;
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Limit Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  await mongoose.model("Contact").create({ contact_id: "CU-L1", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Limited Buyer" });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const inv = (id, total, extra = {}) =>
  mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: adminId, invoice_id: id, invoice_number: id, customer_id: "CU-L1", customer_name: "Limited Buyer", date: "2026-03-01", status: "sent", total, balance: total, ...extra });
const send = (id) => call("put", `/api/v1/invoices/status?organization_id=${org}&invoice_id=${id}`, { status: "sent", status_formatted: "Sent" });
const setLimit = (limit, id = "CU-L1") => call("put", `/api/v1/credit-limits/${id}`, { org_id: org, limit });

test("limits are checked when they are set", async () => {
  for (const bad of ["abc", -5, "10.123", null]) assert.equal((await setLimit(bad)).status, 400, String(bad));
  assert.equal((await setLimit(50000, "NOPE")).status, 404);
  assert.equal((await setLimit(50000)).status, 200);
});

test("what the customer owes counts, and an invoice that would pass the limit is held back", async () => {
  await inv("L-1", 30000);
  await inv("L-PAID", 99999, { status: "paid", balance: 0 });
  await inv("L-PART", 20000, { status: "partially paid", balance: 5000 });
  await inv("L-DRAFT", 10000, { status: "draft" });
  await inv("L-VOID", 70000, { status: "void" });

  const list = await call("get", `/api/v1/credit-limits?org_id=${org}`);
  assert.equal(list.body.data[0].outstanding, 35000, "30000 plus the 5000 still due, nothing else");
  assert.equal(list.body.data[0].available, 15000);
  assert.equal(list.body.data[0].over, false);

  const fits = await call("get", `/api/v1/credit-limits/check?org_id=${org}&customer_id=CU-L1&amount=15000`);
  assert.equal(fits.body.data.allowed, true);
  const over = await call("get", `/api/v1/credit-limits/check?org_id=${org}&customer_id=CU-L1&amount=15000.01`);
  assert.equal(over.body.data.allowed, false);
  assert.equal(over.body.data.after, 50000.01);
  assert.equal((await call("get", `/api/v1/credit-limits/check?org_id=${org}&customer_id=CU-L1&amount=abc`)).status, 400);

  await inv("L-BIG", 16000, { status: "draft", balance: 16000 });
  const blocked = await send("L-BIG");
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, "CREDIT_LIMIT_EXCEEDED");
  assert.match(blocked.body.message, /over their credit limit of ₹50,000/);
  assert.equal((await mongoose.model("Invoice").findOne({ invoice_id: "L-BIG" }).lean()).status, "draft", "nothing changed");

  await inv("L-FITS", 15000, { status: "draft", balance: 15000 });
  const ok = await send("L-FITS");
  assert.notEqual(ok.status, 403, ok.text);
  assert.equal((await mongoose.model("Invoice").findOne({ invoice_id: "L-FITS" }).lean()).status, "sent");
});

test("raising the limit lets it through, removing it lifts the check, and others are unaffected", async () => {
  assert.equal((await send("L-BIG")).status, 403);
  assert.equal((await setLimit(100000)).status, 200);
  assert.notEqual((await send("L-BIG")).status, 403);
  await mongoose.model("Contact").create({ contact_id: "CU-L2", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Free Buyer" });
  await mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: adminId, invoice_id: "L-FREE", invoice_number: "L-FREE", customer_id: "CU-L2", date: "2026-03-01", status: "draft", total: 9999999, balance: 9999999 });
  assert.notEqual((await send("L-FREE")).status, 403, "a customer with no limit");
  assert.equal((await setLimit(0)).status, 200);
  assert.equal((await call("get", `/api/v1/credit-limits?org_id=${org}`)).body.data.length, 0);
});

test("credit limits follow their own page permission", () => {
  const only = (a) => ({ role: "user", permissions: { creditLimits: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/credit-limits"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "PUT", "/api/v1/credit-limits/CU-1"));
  assert.equal(rbac.checkApiAccess(only(["view", "edit"]), "PUT", "/api/v1/credit-limits/CU-1"), null);
});
