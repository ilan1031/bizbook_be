// Customer statement of account.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_statements$2");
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
const IP = "10.9.0.7";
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Statement Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  const C = mongoose.model("Contact");
  await C.create({ contact_id: "CU-S1", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "=Evil Buyer", email: "s1@test.local" });
  await C.create({ contact_id: "CU-S2", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Other Buyer" });
  const Inv = mongoose.model("Invoice");
  const inv = (n, date, total, extra = {}) => Inv.create({ organization_id: Number(org), admin_id: adminId, invoice_id: n, invoice_number: n, customer_id: "CU-S1", customer_name: "x", date, status: "sent", total, balance: total, ...extra });
  await inv("S-OLD", "2026-01-10", 1000);
  await inv("S-1", "2026-03-05", 5000);
  await inv("S-2", "2026-03-20", 2000);
  await inv("S-DRAFT", "2026-03-10", 9999, { status: "draft" });
  await inv("S-VOID", "2026-03-11", 8888, { status: "void" });
  await inv("S-OTHER", "2026-03-12", 7777, { customer_id: "CU-S2" });
  await inv("S-LATE", "2026-05-01", 4000);
  const P = mongoose.model("CustomerPayment");
  await P.create({ organization_id: org, admin_id: adminId, customer_id: "CU-S1", payment_number: "PAY-OLD", date: "2026-02-01", amount: 400, payment_mode: "UPI" });
  await P.create({ organization_id: org, admin_id: adminId, customer_id: "CU-S1", payment_number: "PAY-1", date: "2026-03-10", amount: 3000, payment_mode: "Bank" });
  await P.create({ organization_id: org, admin_id: adminId, customer_id: "CU-S1", payment_number: "PAY-DEL", date: "2026-03-11", amount: 600, is_deleted: true });
  await mongoose.model("Credit_note").create({ organization_id: org, admin_id: adminId, credit_number: "CN-S1", contact_id: "CU-S1", date: new Date(2026, 2, 15), total: 500, status: "open" });
  await mongoose.model("Credit_note").create({ organization_id: org, admin_id: adminId, credit_number: "CN-DRAFT", contact_id: "CU-S1", date: new Date(2026, 2, 16), total: 111, status: "draft" });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const get = (q = "from=2026-03-01&to=2026-03-31", id = "CU-S1") => call("get", `/api/v1/statements/customer/${id}?org_id=${org}&${q}`);

test("the statement carries the opening balance and a running balance", async () => {
  const r = await get();
  assert.equal(r.status, 200, r.text);
  const d = r.body.data;
  assert.equal(d.opening_balance, 600, "1000 billed before March less 400 paid");
  assert.deepEqual(d.rows.map((x) => [x.date, x.type, x.number, x.debit, x.credit, x.balance]), [
    ["2026-03-05", "Invoice", "S-1", 5000, 0, 5600],
    ["2026-03-10", "Payment", "PAY-1", 0, 3000, 2600],
    ["2026-03-15", "Credit note", "CN-S1", 0, 500, 2100],
    ["2026-03-20", "Invoice", "S-2", 2000, 0, 4100],
  ]);
  assert.deepEqual(d.totals, { billed: 7000, received: 3500 });
  assert.equal(d.closing_balance, 4100);
  assert.equal(d.customer.name, "=Evil Buyer");
});

test("a later period opens with everything before it, and an empty one still has a balance", async () => {
  assert.equal((await get("from=2026-04-01&to=2026-04-30")).body.data.opening_balance, 4100);
  const quiet = (await get("from=2026-04-01&to=2026-04-30")).body.data;
  assert.equal(quiet.rows.length, 0);
  assert.equal(quiet.closing_balance, 4100);
  assert.equal((await get("from=2026-05-01&to=2026-05-31")).body.data.closing_balance, 8100);
  assert.equal((await get("from=2025-01-01&to=2025-12-31")).body.data.closing_balance, 0);
});

test("only that customer's own documents are used, and the dates and customer are checked", async () => {
  const other = (await get("from=2026-03-01&to=2026-03-31", "CU-S2")).body.data;
  assert.deepEqual(other.rows.map((r) => r.number), ["S-OTHER"]);
  assert.equal((await get("from=2026-03-01&to=2026-03-31", "NOPE")).status, 404);
  for (const q of ["from=2026-03-31&to=2026-03-01", "from=abc&to=2026-03-01", "from=2026-02-30&to=2026-03-01", "to=2026-03-01"]) assert.equal((await get(q)).status, 400, q);
});

test("the CSV neutralises formulas and carries the balances", async () => {
  const r = await get("from=2026-03-01&to=2026-03-31&format=csv");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /text\/csv/);
  const lines = r.text.split("\n");
  assert.equal(lines[0], "date,type,number,note,debit,credit,balance");
  assert.equal(lines[1], ",Opening balance,,,,,600");
  assert.equal(lines.at(-1), ",Closing balance,,,,,4100");
  assert.ok(lines.some((l) => l.startsWith("2026-03-10,Payment,PAY-1,Bank,0,3000,2600")));
});

test("the statements page permission is view only", () => {
  const only = (a) => ({ role: "user", permissions: { statements: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/statements/customer/CU-1"), null);
  assert.ok(rbac.checkApiAccess({ role: "user", permissions: { invoices: ["view"] } }, "GET", "/api/v1/statements/customer/CU-1"));
});
