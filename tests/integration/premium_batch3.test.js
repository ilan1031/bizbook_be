// Cost centres: tagging documents and the profit-by-centre report.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_premium3$2");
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
const dayjs = require("dayjs");
const rbac = require("../../helpers/rbac");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const IP = "10.9.0.3";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const day = (n = 0) => dayjs().add(n, "day").format("YYYY-MM-DD");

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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Centre Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail", gst_in: "33AAACB2902M1Z0" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const centre = (b) => call("post", "/api/v1/cost-centres", { org_id: org, name: "Chennai Branch", code: "chn", ...b });

test("cost centres are checked and kept unique", async () => {
  const ok = await centre();
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.data.code, "CHN", "codes are upper-cased");
  assert.equal((await centre({ name: "chennai branch" })).status, 400, "same name in another case");
  for (const bad of [{ name: "x" }, { name: "" }, { name: "Bengaluru", code: "a" }, { name: "Bengaluru", code: "bad code!" }]) assert.equal((await centre(bad)).status, 400, JSON.stringify(bad));
  const second = await centre({ name: "Bengaluru Branch", code: "" });
  assert.equal(second.status, 201);
  const patch = await call("patch", `/api/v1/cost-centres/${second.body.data._id}`, { org_id: org, name: "Chennai Branch" });
  assert.equal(patch.status, 400, "renaming onto an existing name");
  assert.equal((await call("patch", `/api/v1/cost-centres/${second.body.data._id}`, { org_id: org, name: "Bengaluru Hub" })).status, 200);
  assert.equal((await call("get", `/api/v1/cost-centres?org_id=${org}`)).body.data.length, 2);
});

test("documents are tagged and the report shows profit by centre", async () => {
  const list = (await call("get", `/api/v1/cost-centres?org_id=${org}`)).body.data;
  const chennai = list.find((c) => c.name === "Chennai Branch");
  const blr = list.find((c) => c.name === "Bengaluru Hub");
  const Invoice = mongoose.model("Invoice");
  const mk = (id, extra) => Invoice.create({ organization_id: Number(org), admin_id: adminId, invoice_id: id, invoice_number: id, customer_id: "C", customer_name: "C", date: day(-3), status: "sent", total: 118, sub_total: 100, balance: 118, ...extra });
  await mk("CC-1");
  await mk("CC-2", { sub_total: 300, total: 354 });
  await mk("CC-3", { sub_total: 50, total: 59 });
  await mk("CC-4", { status: "draft", sub_total: 9999 });
  await mk("CC-OLD", { date: day(-400), sub_total: 7777 });
  await mongoose.model("Expense").create({ organization_id: Number(org), admin_id: adminId, expense_id: "EX-1", date: new Date(), tot_amount: 40, tot_amount_with_tax: 47.2 });
  await mongoose.model("PO_bill").create({ organization_id: Number(org), admin_id: adminId, bill_number: "BL-1", billDate: new Date(), status_type: "OPEN", subtotal: 60, total: 70.8 });

  const tag = (module, record_id, centre_id) => call("put", "/api/v1/cost-centres/assign", { org_id: org, module, record_id, centre_id });
  assert.equal((await tag("invoice", "CC-1", chennai._id)).status, 200);
  assert.equal((await tag("invoice", "CC-2", chennai._id)).status, 200);
  assert.equal((await tag("invoice", "CC-3", blr._id)).status, 200);
  assert.equal((await tag("expense", "EX-1", chennai._id)).status, 200);
  assert.equal((await tag("bill", "BL-1", blr._id)).status, 200);
  assert.equal((await tag("invoice", "NOPE", blr._id)).status, 404);
  assert.equal((await tag("spaceship", "CC-1", blr._id)).status, 400);
  assert.equal((await tag("invoice", "CC-1", "not-an-id")).status, 400);
  assert.equal((await tag("invoice", "CC-4", chennai._id)).status, 404, "a draft isn't a real sale yet");
  assert.equal((await call("get", `/api/v1/cost-centres/assignment?org_id=${org}&module=invoice&record_id=CC-1`)).body.data.centre_id, chennai._id);

  const rep = await call("get", `/api/v1/cost-centres/report?org_id=${org}&from=${day(-30)}&to=${day(0)}`);
  assert.equal(rep.status, 200, rep.text);
  const row = (name) => rep.body.data.centres.find((c) => c.name === name);
  assert.deepEqual([row("Chennai Branch").income, row("Chennai Branch").cost, row("Chennai Branch").profit], [400, 40, 360]);
  assert.deepEqual([row("Bengaluru Hub").income, row("Bengaluru Hub").cost, row("Bengaluru Hub").profit], [50, 60, -10]);
  assert.equal(row("Not tagged").income, 0, "drafts and out-of-range invoices are left out");
  assert.deepEqual(rep.body.data.totals, { income: 450, cost: 100, profit: 350 });

  assert.equal((await call("delete", `/api/v1/cost-centres/${chennai._id}?org_id=${org}`)).status, 400, "documents are tagged with it");
  assert.equal((await tag("invoice", "CC-1", null)).status, 200);
  const moved = await call("get", `/api/v1/cost-centres/report?org_id=${org}&from=${day(-30)}&to=${day(0)}`);
  assert.equal(moved.body.data.centres.find((c) => c.name === "Not tagged").income, 100, "untagged now shows up here");
  assert.equal((await call("patch", `/api/v1/cost-centres/${blr._id}`, { org_id: org, active: false })).status, 200);
  assert.equal((await tag("invoice", "CC-1", blr._id)).status, 400, "a switched-off centre can't be used");
  for (const q of ["from=2026-02-30&to=2026-03-01", `from=${day(0)}&to=${day(-5)}`, "from=abc&to=abc"]) assert.equal((await call("get", `/api/v1/cost-centres/report?org_id=${org}&${q}`)).status, 400, q);
});

test("an unused cost centre can be deleted, and permissions are separate", async () => {
  const fresh = await centre({ name: "Spare", code: "" });
  assert.equal((await call("delete", `/api/v1/cost-centres/${fresh.body.data._id}?org_id=${org}`)).status, 200);
  const only = (a) => ({ role: "user", permissions: { costCentres: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/cost-centres/report"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "PUT", "/api/v1/cost-centres/assign"));
  assert.equal(rbac.checkApiAccess(only(["view", "edit"]), "PUT", "/api/v1/cost-centres/assign"), null);
  assert.ok(rbac.checkApiAccess(only(["view", "edit"]), "POST", "/api/v1/cost-centres"));
  assert.ok(rbac.checkApiAccess({ role: "user", permissions: { invoices: ["view"] } }, "GET", "/api/v1/cost-centres"));
});
