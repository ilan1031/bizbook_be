// Approval gate: a document that needs approval can't be sent until approved.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_premium4$2");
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

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const IP = "10.9.0.4";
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Gate Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail", gst_in: "33AAACB2902M1Z0" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const draftInvoice = (id, total) =>
  mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: adminId, invoice_id: id, invoice_number: id, customer_id: "C", customer_name: "C", date: dayjs().format("YYYY-MM-DD"), status: "draft", total, sub_total: total, balance: total });
const send = (id) => call("put", `/api/v1/invoices/status?organization_id=${org}&invoice_id=${id}`, { status: "sent", status_formatted: "Sent" });
const rule = (module, b) => call("put", `/api/v1/approvals/rules/${module}`, { org_id: org, enabled: true, min_amount: 10000, allow_self_approval: true, ...b });

test("with no rule an invoice is sent as before", async () => {
  await draftInvoice("G-0", 50000);
  const r = await send("G-0");
  assert.notEqual(r.status, 403, r.text);
  assert.equal((await mongoose.model("Invoice").findOne({ invoice_id: "G-0" }).lean()).status, "sent");
});

test("a big invoice waits for approval, a small one doesn't", async () => {
  assert.equal((await rule("invoice")).status, 200);
  await draftInvoice("G-1", 25000);
  await draftInvoice("G-2", 500);
  const small = await send("G-2");
  assert.notEqual(small.status, 403, "under the limit");

  const blocked = await send("G-1");
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, "APPROVAL_REQUIRED");
  assert.equal((await mongoose.model("Invoice").findOne({ invoice_id: "G-1" }).lean()).status, "draft", "nothing changed");

  const asked = await call("post", "/api/v1/approvals", { org_id: org, module: "invoice", record_id: "G-1", record_label: "G-1", amount: 25000 });
  assert.equal(asked.status, 201, asked.text);
  assert.equal((await send("G-1")).status, 403, "still pending");

  const done = await call("post", `/api/v1/approvals/${asked.body.data._id}/decide`, { org_id: org, decision: "approved" });
  assert.equal(done.status, 200, done.text);
  const ok = await send("G-1");
  assert.notEqual(ok.status, 403, ok.text);
  assert.equal((await mongoose.model("Invoice").findOne({ invoice_id: "G-1" }).lean()).status, "sent");
});

test("changing the amount after approval needs approving again, and a rejection keeps it blocked", async () => {
  await draftInvoice("G-3", 30000);
  const asked = await call("post", "/api/v1/approvals", { org_id: org, module: "invoice", record_id: "G-3", amount: 30000 });
  await call("post", `/api/v1/approvals/${asked.body.data._id}/decide`, { org_id: org, decision: "approved" });
  await mongoose.model("Invoice").updateOne({ invoice_id: "G-3" }, { $set: { total: 90000 } });
  const r = await send("G-3");
  assert.equal(r.status, 403);
  assert.match(r.body.message, /changed after it was approved/);

  await draftInvoice("G-4", 40000);
  const second = await call("post", "/api/v1/approvals", { org_id: org, module: "invoice", record_id: "G-4", amount: 40000 });
  await call("post", `/api/v1/approvals/${second.body.data._id}/decide`, { org_id: org, decision: "rejected", comment: "Wrong rates" });
  assert.equal((await send("G-4")).status, 403);
});

test("switching the rule off lets everything through again; bills are gated the same way", async () => {
  await rule("invoice", { enabled: false });
  await draftInvoice("G-5", 99999);
  assert.notEqual((await send("G-5")).status, 403);

  await rule("bill");
  await mongoose.model("PO_bill").create({ organization_id: Number(org), admin_id: adminId, bill_number: "B-G1", billDate: new Date(), status_type: "DRAFT", status: 0, subtotal: 40000, total: 40000, due_amt: 40000 });
  const blocked = await call("post", `/api/v1/bills/update-status-from-draft?org_id=${org}&bill_id=B-G1&status=open`);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, "APPROVAL_REQUIRED");
});
