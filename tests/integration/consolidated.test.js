// Consolidated view across an account's organisations.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_consolidated$2");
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
let orgA;
let orgB;
let adminId;
const IP = "10.9.1.3";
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
  const a = await call("post", "/api/v1/org/create-organisation", { organizationName: "North Unit Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  const b = await call("post", "/api/v1/org/create-organisation", { organizationName: "South Unit Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  orgA = String(a.body.data?.organization_id);
  orgB = String(b.body.data?.organization_id);
  assert.ok(orgA && orgB && orgA !== orgB, JSON.stringify([a.body, b.body]));
  const Inv = mongoose.model("Invoice");
  const inv = (org, id, date, sub, extra = {}) => Inv.create({ organization_id: Number(org), admin_id: adminId, invoice_id: id, invoice_number: id, customer_id: "C", date, status: "sent", sub_total: sub, total: sub * 1.18, balance: sub * 1.18, ...extra });
  await inv(orgA, "A-1", "2026-03-10", 10000);
  await inv(orgA, "A-PAID", "2026-03-11", 5000, { status: "paid", balance: 0 });
  await inv(orgA, "A-DRAFT", "2026-03-12", 99999, { status: "draft" });
  await inv(orgA, "A-OUT", "2026-06-01", 7777);
  await inv(orgB, "B-1", "2026-03-15", 20000);
  const Bill = mongoose.model("PO_bill");
  await Bill.create({ organization_id: Number(orgA), admin_id: adminId, bill_number: "AB-1", billDate: new Date(2026, 2, 5), status_type: "OPEN", subtotal: 4000, total: 4720, due_amt: 4720 });
  await Bill.create({ organization_id: Number(orgB), admin_id: adminId, bill_number: "BB-1", billDate: new Date(2026, 2, 6), status_type: "PAID", subtotal: 1000, total: 1180, due_amt: 0 });
  await mongoose.model("Expense").create({ organization_id: Number(orgA), admin_id: adminId, expense_id: "EXA", date: new Date(2026, 2, 8), tot_amount: 500 });
  await mongoose.model("Expense").create({ organization_id: Number(orgB), admin_id: adminId, expense_id: "EXB", date: new Date(2026, 2, 9), tot_amount: 250 });
  await mongoose.model("Organization").updateOne({ organization_id: orgB }, { $set: { currency_code: "USD" } });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const get = (q = "from=2026-03-01&to=2026-03-31") => call("get", `/api/v1/consolidated/summary?${q}`);

test("each organisation is summarised for the period, with what is owed now", async () => {
  const r = await get();
  assert.equal(r.status, 200, r.text);
  const a = r.body.data.organisations.find((o) => o.organization_id === orgA);
  const b = r.body.data.organisations.find((o) => o.organization_id === orgB);
  assert.deepEqual([a.sales, a.purchases, a.expenses, a.profit], [15000, 4000, 500, 10500], "paid invoices count as sales; drafts and other months do not");
  assert.equal(a.receivable, Math.round((10000 * 1.18 + 7777 * 1.18) * 100) / 100, "unpaid balance now, whatever its date");
  assert.equal(a.payable, 4720);
  assert.deepEqual([b.sales, b.purchases, b.expenses, b.profit, b.payable], [20000, 1000, 250, 18750, 0], "a paid bill still counts as a purchase but owes nothing");
});

test("totals are never added across currencies", async () => {
  const t = (await get()).body.data.totals_by_currency;
  assert.deepEqual(Object.keys(t).sort(), ["INR", "USD"]);
  assert.equal(t.INR.organisations, 1);
  assert.equal(t.INR.sales, 15000);
  assert.equal(t.USD.sales, 20000);
});

test("another period, the CSV and bad dates", async () => {
  const june = (await get("from=2026-06-01&to=2026-06-30")).body.data.organisations.find((o) => o.organization_id === orgA);
  assert.equal(june.sales, 7777);
  const csv = await call("get", "/api/v1/consolidated/summary?from=2026-03-01&to=2026-03-31&format=csv");
  assert.match(csv.headers["content-type"], /text\/csv/);
  assert.equal(csv.text.split("\n")[0], "organization_id,name,currency,sales,purchases,expenses,profit,receivable,payable");
  assert.equal(csv.text.split("\n").length, 3);
  for (const q of ["from=2026-03-31&to=2026-03-01", "from=abc&to=2026-03-01", "to=2026-03-01", "from=2026-02-30&to=2026-03-31"]) assert.equal((await get(q)).status, 400, q);
});

test("the summary is a view permission of its own", () => {
  const only = (a) => ({ role: "user", permissions: { consolidated: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/consolidated/summary"), null);
  assert.ok(rbac.checkApiAccess({ role: "user", permissions: { invoices: ["view"] } }, "GET", "/api/v1/consolidated/summary"));
});
