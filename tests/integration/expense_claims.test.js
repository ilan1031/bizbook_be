// Expense claims, and approval gates on purchase orders and credit notes.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_claims$2");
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
const IP = "10.9.2.4";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const today = dayjs().format("YYYY-MM-DD");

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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Claims Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "IT" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const claim = (b = {}) =>
  call("post", "/api/v1/expense-claims", {
    org_id: org, employee_name: "Asha Rao", title: "Client visit", lines: [{ date: today, description: "Cab", account_id: "AC_051", amount: 1200.5 }, { date: today, description: "Phone", account_id: "AC_052", amount: 300 }], ...b,
  });
const rule = (module, b) => call("put", `/api/v1/approvals/rules/${module}`, { org_id: org, enabled: true, min_amount: 0, allow_self_approval: false, ...b });
const journals = (ref) => mongoose.model("Journal").find({ organization_id: org, reference_number: ref }).lean();

test("claims are checked", async () => {
  for (const bad of [{ employee_name: "A" }, { title: "" }, { lines: [] }, { lines: "x" },
    { lines: [{ date: today, description: "x", account_id: "AC_051", amount: 0 }] },
    { lines: [{ date: today, description: "x", account_id: "AC_051", amount: "5" }] },
    { lines: [{ date: today, description: "x", account_id: "AC_051", amount: 1.234 }] },
    { lines: [{ date: dayjs().add(3, "day").format("YYYY-MM-DD"), description: "x", account_id: "AC_051", amount: 5 }] },
    { lines: [{ date: "2026-02-30", description: "x", account_id: "AC_051", amount: 5 }] },
    { lines: [{ date: today, description: "x", account_id: "AC_018", amount: 5 }] },
    { lines: [{ date: today, description: "", account_id: "AC_051", amount: 5 }] }]) {
    assert.equal((await claim(bad)).status, 400, JSON.stringify(bad));
  }
  const ok = await claim();
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.data.total, 1500.5);
  assert.equal(ok.body.data.status, "submitted");
});

test("nobody approves their own claim unless the rule allows it", async () => {
  const c = (await claim({ title: "Self" })).body.data;
  const denied = await call("post", `/api/v1/expense-claims/${c.claim_number}/approve`, { org_id: org });
  assert.equal(denied.status, 403);
  assert.match(denied.body.message, /own claim/);
  assert.equal((await mongoose.model("Journal").countDocuments({ organization_id: org, reference_number: `CLM-${c.claim_number}` })), 0, "nothing posted");
  assert.equal((await rule("expense", { allow_self_approval: true })).status, 200);
  assert.equal((await call("post", `/api/v1/expense-claims/${c.claim_number}/approve`, { org_id: org })).status, 200);
});

test("approving owes the money to the employee, paying settles it, each only once", async () => {
  const c = (await claim({ title: "Posting" })).body.data;
  const n = c.claim_number;
  assert.equal((await call("post", `/api/v1/expense-claims/${n}/pay`, { org_id: org, account_id: "AC_018" })).status, 400, "not approved yet");
  const ok = await call("post", `/api/v1/expense-claims/${n}/approve`, { org_id: org });
  assert.equal(ok.status, 200, ok.text);
  const posted = await journals(`CLM-${n}`);
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].line_items.map((l) => [l.coa_account_id, l.creditOrDebit, l.amount]), [["AC_051", "Debit", 1200.5], ["AC_052", "Debit", 300], ["AC_021", "Credit", 1500.5]]);
  assert.equal((await call("post", `/api/v1/expense-claims/${n}/approve`, { org_id: org })).status, 400, "not twice");
  assert.equal((await call("post", `/api/v1/expense-claims/${n}/cancel`, { org_id: org })).status, 400, "an approved claim can't be withdrawn");

  for (const bad of [{ account_id: "AC_051" }, { account_id: "NOPE" }, {}, { account_id: "AC_018", date: dayjs().add(2, "day").format("YYYY-MM-DD") }, { account_id: "AC_018", date: "2020-01-01" }]) {
    assert.equal((await call("post", `/api/v1/expense-claims/${n}/pay`, { org_id: org, ...bad })).status, 400, JSON.stringify(bad));
  }
  const paid = await call("post", `/api/v1/expense-claims/${n}/pay`, { org_id: org, account_id: "AC_018" });
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.body.data.status, "paid");
  const both = await journals(`CLM-${n}`);
  assert.equal(both.length, 2);
  const pay = both.find((j) => j.line_items[0].creditOrDebit === "Debit" && j.line_items[0].coa_account_id === "AC_021");
  assert.deepEqual(pay.line_items.map((l) => [l.coa_account_id, l.creditOrDebit, l.amount]), [["AC_021", "Debit", 1500.5], ["AC_018", "Credit", 1500.5]]);
  assert.equal((await call("post", `/api/v1/expense-claims/${n}/pay`, { org_id: org, account_id: "AC_018" })).status, 400, "not twice");
});

test("a rejected claim needs a reason and posts nothing; a submitted one can be withdrawn", async () => {
  const c = (await claim({ title: "Reject" })).body.data;
  assert.equal((await call("post", `/api/v1/expense-claims/${c.claim_number}/reject`, { org_id: org, reason: "no" })).status, 400);
  const r = await call("post", `/api/v1/expense-claims/${c.claim_number}/reject`, { org_id: org, reason: "No receipts attached" });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.reject_reason, "No receipts attached");
  assert.equal((await journals(`CLM-${c.claim_number}`)).length, 0);
  assert.equal((await call("post", `/api/v1/expense-claims/${c.claim_number}/approve`, { org_id: org })).status, 400, "already rejected");
  const w = (await claim({ title: "Withdraw" })).body.data;
  assert.equal((await call("post", `/api/v1/expense-claims/${w.claim_number}/cancel`, { org_id: org })).status, 200);
  assert.equal((await call("get", `/api/v1/expense-claims?org_id=${org}&status=cancelled`)).body.data.length, 1);
  assert.equal((await call("post", `/api/v1/expense-claims/NOPE/approve`, { org_id: org })).status, 404);
});

test("a closed period stops approval and payment", async () => {
  const c = (await claim({ title: "Locked" })).body.data;
  await mongoose.model("PeriodLock").create({ organization_id: org, admin_id: adminId, locked_until: new Date() });
  const r = await call("post", `/api/v1/expense-claims/${c.claim_number}/approve`, { org_id: org });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /locked/);
  await mongoose.model("PeriodLock").deleteMany({ organization_id: org });
  assert.equal((await call("post", `/api/v1/expense-claims/${c.claim_number}/approve`, { org_id: org })).status, 200);
});

test("purchase orders can't be opened until approved", async () => {
  const PO = mongoose.model("Purchase_Order");
  await PO.create({ admin_id: adminId, org_id: org, purchase_number: "PO-G1", status: "1", status_type: "DRAFT", total: 50000 });
  await rule("purchaseorder", { min_amount: 10000, allow_self_approval: true });
  const url = "/api/v1/purchase-orders/update-status-from-draft?org_id=" + org + "&po_id=PO-G1&status=open";
  const held = await call("post", url);
  assert.equal(held.status, 403);
  assert.equal(held.body.code, "APPROVAL_REQUIRED");
  assert.equal((await PO.findOne({ purchase_number: "PO-G1" }).lean()).status, "1", "still a draft");
  const asked = await call("post", "/api/v1/approvals", { org_id: org, module: "purchaseorder", record_id: "PO-G1", amount: 50000 });
  await call("post", `/api/v1/approvals/${asked.body.data._id}/decide`, { org_id: org, decision: "approved" });
  assert.notEqual((await call("post", url)).status, 403);
  assert.equal((await PO.findOne({ purchase_number: "PO-G1" }).lean()).status, "0", "opened");
});

test("credit notes stay drafts until approved", async () => {
  await mongoose.model("Contact").create({ contact_id: "CU-CN", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Refund Buyer" });
  await rule("creditnote", { min_amount: 1000, allow_self_approval: true });
  const made = await call("post", `/api/v1/credit-notes?org_id=${org}`, { contact_id: "CU-CN", date: today, status: "open", line_items: [{ account_id: "AC_046", name: "Return", quantity: 1, rate: 5000 }] });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.body.data.status, "draft", "forced to a draft while a rule is on");
  const id = made.body.data.credit_number;
  const held = await call("put", `/api/v1/credit-notes/${id}/status?org_id=${org}`, { status: "open" });
  assert.equal(held.status, 403);
  assert.equal(held.body.code, "APPROVAL_REQUIRED");
  const asked = await call("post", "/api/v1/approvals", { org_id: org, module: "creditnote", record_id: id, amount: made.body.data.total });
  await call("post", `/api/v1/approvals/${asked.body.data._id}/decide`, { org_id: org, decision: "approved" });
  const opened = await call("put", `/api/v1/credit-notes/${id}/status?org_id=${org}`, { status: "open" });
  assert.equal(opened.status, 200, opened.text);
});

test("expense claims have their own permission", () => {
  const only = (a) => ({ role: "user", permissions: { expenseClaims: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/expense-claims"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "POST", "/api/v1/expense-claims"));
  assert.equal(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/expense-claims"), null);
  assert.ok(rbac.checkApiAccess(only(["view", "create", "edit"]), "POST", "/api/v1/expense-claims/EC-1/approve"));
  assert.equal(rbac.checkApiAccess(only(["view", "approve"]), "POST", "/api/v1/expense-claims/EC-1/approve"), null);
  assert.ok(rbac.checkApiAccess(only(["view", "approve"]), "POST", "/api/v1/expense-claims/EC-1/pay"));
  assert.equal(rbac.checkApiAccess(only(["view", "edit"]), "POST", "/api/v1/expense-claims/EC-1/pay"), null);
});
