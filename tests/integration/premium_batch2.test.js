// Custom fields, approval workflows and retainer invoices.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_premium2$2");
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
const IP = "10.9.0.2";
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Business Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail", gst_in: "33AAACB2902M1Z0" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  await mongoose.model("Contact").create({ contact_id: "CU-R1", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Retainer Client" });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

// ---- custom fields -----------------------------------------------------------
const def = (extra) => call("post", "/api/v1/custom-fields/definitions", { org_id: org, module: "invoice", label: "PO Number", type: "text", ...extra });

test("custom fields: definitions are checked and kept per document type", async () => {
  const ok = await def();
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.data.key, "po_number");
  assert.equal((await def()).status, 400, "the same name twice");
  assert.equal((await def({ module: "bill" })).status, 201, "but it can exist on another document type");
  for (const bad of [{ module: "spaceship" }, { type: "colour" }, { label: "x" }, { label: "!!!" }, { type: "dropdown", label: "Region" }, { type: "dropdown", label: "Region", options: ["North"] }]) {
    assert.equal((await def(bad)).status, 400, JSON.stringify(bad));
  }
  const dd = await def({ label: "Region", type: "dropdown", options: ["North", "South", "North"], required: true });
  assert.deepEqual(dd.body.data.options, ["North", "South"]);
  const patch = await call("patch", `/api/v1/custom-fields/definitions/${dd.body.data._id}`, { org_id: org, options: ["North", "South", "East"] });
  assert.equal(patch.status, 200);
  assert.equal((await call("patch", `/api/v1/custom-fields/definitions/${dd.body.data._id}`, { org_id: org, type: "text" })).status, 400, "type can't change");
  const list = await call("get", `/api/v1/custom-fields/definitions?org_id=${org}&module=invoice`);
  assert.equal(list.body.data.length, 2);
  assert.equal((await call("get", `/api/v1/custom-fields/definitions?org_id=${org}&module=nope`)).status, 400);
});

test("custom fields: values are validated against their definitions", async () => {
  await def({ label: "Order Date", type: "date" });
  await def({ label: "Quantity Ordered", type: "number" });
  await def({ label: "Urgent", type: "checkbox" });
  const url = `/api/v1/custom-fields/values/invoice/INV-1`;
  const put = (values) => call("put", url, { org_id: org, values });
  const miss = await put({ po_number: "PO-9" });
  assert.equal(miss.status, 400);
  assert.match(miss.body.message, /Region is required/);
  const good = await put({ po_number: "PO-9", region: "East", order_date: "2026-03-10", quantity_ordered: "12.5", urgent: true });
  assert.equal(good.status, 200, good.text);
  assert.equal(good.body.data.values.quantity_ordered, 12.5);
  for (const [bad, text] of [[{ region: "West" }, /one of: North, South, East/], [{ order_date: "2026-02-30" }, /real date/], [{ quantity_ordered: "abc" }, /must be a number/], [{ urgent: "yes" }, /yes or no/], [{ colour: "red" }, /not a field/]]) {
    const r = await put({ po_number: "PO-9", region: "East", ...bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match(r.body.message, text);
  }
  const part = await put({ po_number: "PO-10" });
  assert.equal(part.body.data.values.region, "East", "fields not sent keep their value");
  const got = await call("get", url + `?org_id=${org}`);
  assert.equal(got.body.data.values.po_number, "PO-10");
  assert.equal(got.body.data.definitions.length, 5);
  // Another record starts empty; removing a field strips it from every record.
  assert.equal((await call("get", `/api/v1/custom-fields/values/invoice/INV-2?org_id=${org}`)).body.data.values.po_number, null);
  const defs = (await call("get", `/api/v1/custom-fields/definitions?org_id=${org}&module=invoice`)).body.data;
  const urgent = defs.find((d) => d.key === "urgent");
  assert.equal((await call("delete", `/api/v1/custom-fields/definitions/${urgent._id}?org_id=${org}`)).status, 200);
  assert.equal(await mongoose.model("CustomFieldValue").countDocuments({ "values.urgent": { $exists: true } }), 0);
});

// ---- approvals ---------------------------------------------------------------
const rule = (b) => call("put", "/api/v1/approvals/rules/bill", { org_id: org, enabled: true, min_amount: 10000, approver_ids: [], ...b });
const ask = (b) => call("post", "/api/v1/approvals", { org_id: org, module: "bill", record_id: "BILL-1", record_label: "BILL-1", amount: 25000, ...b });

test("approvals: a document is only sent for approval when a rule asks for it", async () => {
  assert.equal((await ask()).status, 400, "no rule yet");
  assert.equal((await rule({ min_amount: -1 })).status, 400);
  assert.equal((await rule({ approver_ids: ["nope"] })).status, 400);
  assert.equal((await call("put", "/api/v1/approvals/rules/spaceship", { org_id: org })).status, 400);
  assert.equal((await rule()).status, 200);
  const rules = await call("get", `/api/v1/approvals/rules?org_id=${org}`);
  assert.equal(rules.body.data.find((r) => r.module === "bill").min_amount, 10000);
  assert.equal(rules.body.data.find((r) => r.module === "invoice").enabled, false);
  assert.equal((await ask({ amount: 500 })).status, 400, "below the threshold");
  assert.equal((await ask({ amount: "abc" })).status, 400);
  const need = await call("get", `/api/v1/approvals/check?org_id=${org}&module=bill&record_id=BILL-1&amount=25000`);
  assert.deepEqual(need.body.data, { required: true, status: "none", cleared: false });
  assert.equal((await call("get", `/api/v1/approvals/check?org_id=${org}&module=bill&record_id=BILL-2&amount=500`)).body.data.cleared, true);
});

test("approvals: nobody approves their own request unless the rule lets them", async () => {
  const sent = await ask();
  assert.equal(sent.status, 201, sent.text);
  assert.equal((await ask()).status, 400, "already waiting");
  const id = sent.body.data._id;
  const own = await call("post", `/api/v1/approvals/${id}/decide`, { org_id: org, decision: "approved" });
  assert.equal(own.status, 403);
  assert.match(own.body.message, /your own request/);
  assert.equal((await call("get", `/api/v1/approvals?org_id=${org}&to_decide=1`)).body.data.length, 0);
  await rule({ allow_self_approval: true });
  assert.equal((await call("get", `/api/v1/approvals?org_id=${org}&to_decide=1`)).body.data.length, 1);
  assert.equal((await call("post", `/api/v1/approvals/${id}/decide`, { org_id: org, decision: "rejected" })).status, 400, "a rejection needs a reason");
  assert.equal((await call("post", `/api/v1/approvals/${id}/decide`, { org_id: org, decision: "maybe" })).status, 400);
  const done = await call("post", `/api/v1/approvals/${id}/decide`, { org_id: org, decision: "approved", comment: "Fine" });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.body.data.status, "approved");
  assert.equal((await call("post", `/api/v1/approvals/${id}/decide`, { org_id: org, decision: "rejected", comment: "Changed my mind" })).status, 400, "decided once");
  const check = await call("get", `/api/v1/approvals/check?org_id=${org}&module=bill&record_id=BILL-1&amount=25000`);
  assert.deepEqual(check.body.data, { required: true, status: "approved", cleared: true });
});

test("approvals: a team member is an approver only when named, and a request can be withdrawn", async () => {
  const ctl = require("../../controllers/approvalController");
  const { ApprovalRequest } = require("../../model/businessFeaturesSchema");
  const member = String(new mongoose.Types.ObjectId());
  const approver = String(new mongoose.Types.ObjectId());
  const row = await ApprovalRequest.create({ organization_id: org, admin_id: adminId, module: "bill", record_id: "BILL-7", amount: 90000, requested_by: member });
  const run = async (actor, extra = {}) => {
    const out = {};
    const res = { locals: { user_id: String(adminId), actor_id: actor, actor_name: "Tester" }, status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } };
    await ctl.decide({ query: { org_id: org }, params: { id: String(row._id) }, body: { org_id: org, decision: "approved", ...extra } }, res);
    return out;
  };
  await rule({ allow_self_approval: false, approver_ids: [] });
  const stranger = await run(String(new mongoose.Types.ObjectId()));
  assert.equal(stranger.code, 403, "not an approver");
  assert.match(stranger.body.message, /aren't an approver/);
  assert.equal((await run(member)).code, 403, "the requester can't approve it either");
  const real = await mongoose.model("user").create({ email: "approver@test.local", password: "x", companyName: "A", phoneNumber: "9111111111", role: "user" }).catch(() => null);
  const approverId = real ? String(real._id) : approver;
  if (real) {
    assert.equal((await rule({ approver_ids: [approverId] })).status, 200);
    const ok = await run(approverId);
    assert.equal(ok.code, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.decided_by, approverId);
  }
  // Withdrawing: only the person who asked (or the owner) while it is pending.
  const second = await ApprovalRequest.create({ organization_id: org, admin_id: adminId, module: "bill", record_id: "BILL-8", amount: 90000, requested_by: member });
  const w = await call("delete", `/api/v1/approvals/${second._id}?org_id=${org}`);
  assert.equal(w.status, 200, "the owner may withdraw");
  assert.equal(w.body.data.status, "cancelled");
  assert.equal((await call("delete", `/api/v1/approvals/${second._id}?org_id=${org}`)).status, 400, "already withdrawn");
});

// ---- retainers ---------------------------------------------------------------
const bankId = async () => {
  const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: org }).lean();
  return coa.chart_of_accounts.find((a) => ["bank", "cash"].includes(a.account_type)).account_id;
};
const retainer = (b) => call("post", "/api/v1/retainers", { org_id: org, customer_id: "CU-R1", date: day(0), amount: 50000, description: "Advance for project", ...b });
const balanceOf = async (account_id) => {
  const journals = await mongoose.model("Journal").find({ organization_id: org, posting_status: "posted" }).lean();
  let bal = 0;
  for (const j of journals) for (const l of j.line_items) if (l.coa_account_id === account_id) bal += (l.creditOrDebit === "Debit" ? 1 : -1) * l.amount;
  return Math.round(bal * 100) / 100;
};

test("retainer invoices: money in goes to unearned revenue, then is applied against invoices", async () => {
  for (const bad of [{ amount: 0 }, { amount: "12.345" }, { amount: "abc" }, { date: "2026-02-30" }, { customer_id: "NOPE" }]) {
    assert.equal((await retainer(bad)).status, 400, JSON.stringify(bad));
  }
  const made = await retainer({ status: "sent" });
  assert.equal(made.status, 201, made.text);
  const num = made.body.data.retainer_number;
  assert.match(num, /^RET-/);
  const bank = await bankId();

  const pay = (b) => call("post", `/api/v1/retainers/${num}/payments`, { org_id: org, amount: 30000, date: day(0), account_id: bank, ...b });
  assert.equal((await pay({ amount: 60000 })).status, 400, "more than the retainer");
  assert.equal((await pay({ account_id: "AC_024" })).status, 400, "must be cash or bank");
  const first = await pay();
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body.data.status, "partially paid");
  assert.equal(first.body.data.unused, 30000);
  assert.equal(await balanceOf(bank), 30000);
  assert.equal(await balanceOf("AC_024"), -30000, "credited to unearned revenue");
  assert.equal((await call("post", `/api/v1/retainers/${num}/void`, { org_id: org })).status, 400, "money has been received");

  const second = await pay({ amount: 20000 });
  assert.equal(second.body.data.status, "paid");

  const inv = await mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: adminId, invoice_id: "RI-1", invoice_number: "RET-INV-1", customer_id: "CU-R1", customer_name: "Retainer Client", date: day(-1), status: "sent", total: 45000, balance: 45000 });
  const apply = (apps, extra) => call("post", `/api/v1/retainers/${num}/apply`, { org_id: org, date: day(0), applications: apps, ...extra });
  assert.equal((await apply([{ invoice_id: "RI-1", amount: 60000 }])).status, 400, "more than the money received");
  assert.equal((await apply([{ invoice_id: "RI-1", amount: 46000 }])).status, 400, "more than the invoice due");
  assert.equal((await apply([{ invoice_id: "NOPE", amount: 100 }])).status, 400);
  assert.equal((await apply([])).status, 400);
  assert.equal((await apply([{ invoice_id: "RI-1", amount: 100 }], { date: "bad" })).status, 400);
  const done = await apply([{ invoice_id: "RI-1", amount: 40000 }]);
  assert.equal(done.status, 200, done.text);
  assert.equal(done.body.data.unused, 10000);
  assert.equal(done.body.data.status, "paid", "not fully applied yet");
  const after = await mongoose.model("Invoice").findOne({ invoice_id: "RI-1" }).lean();
  assert.equal(after.balance, 5000);
  assert.equal(after.status, "partially paid");
  assert.equal(await balanceOf("AC_024"), -10000, "unearned revenue now holds only what's unused");
  assert.equal(await balanceOf("AC_019"), -40000, "receivable reduced");

  const rest = await apply([{ invoice_id: "RI-1", amount: 5000 }]);
  assert.equal(rest.body.data.unused, 5000);
  assert.equal((await mongoose.model("Invoice").findOne({ invoice_id: "RI-1" }).lean()).status, "paid");

  const detail = await call("get", `/api/v1/retainers/${num}?org_id=${org}`);
  assert.equal(detail.body.data.applications.length, 2);
  assert.equal(detail.body.data.payments.length, 2);
  const list = await call("get", `/api/v1/retainers?org_id=${org}`);
  assert.equal(list.body.totals.received, 50000);
  assert.equal(list.body.totals.unused, 5000);
});

test("retainer invoices: an unpaid one can be voided", async () => {
  const made = await retainer({ amount: 1000 });
  const v = await call("post", `/api/v1/retainers/${made.body.data.retainer_number}/void`, { org_id: org });
  assert.equal(v.status, 200);
  assert.equal(v.body.data.status, "void");
  assert.equal((await call("post", `/api/v1/retainers/${made.body.data.retainer_number}/payments`, { org_id: org, amount: 100, date: day(0), account_id: await bankId() })).status, 400);
});

test("each feature follows its own permission", () => {
  const only = (page, a) => ({ role: "user", permissions: { [page]: a } });
  assert.equal(rbac.checkApiAccess(only("customFields", ["view"]), "GET", "/api/v1/custom-fields/values/invoice/X"), null);
  assert.ok(rbac.checkApiAccess(only("customFields", ["view"]), "PUT", "/api/v1/custom-fields/values/invoice/X"));
  assert.equal(rbac.checkApiAccess(only("customFields", ["view", "fill"]), "PUT", "/api/v1/custom-fields/values/invoice/X"), null);
  assert.ok(rbac.checkApiAccess(only("customFields", ["view", "fill"]), "POST", "/api/v1/custom-fields/definitions"));
  assert.equal(rbac.checkApiAccess(only("approvals", ["view", "create"]), "POST", "/api/v1/approvals"), null);
  assert.ok(rbac.checkApiAccess(only("approvals", ["view", "create"]), "POST", "/api/v1/approvals/abc/decide"));
  assert.equal(rbac.checkApiAccess(only("approvals", ["view", "approve"]), "POST", "/api/v1/approvals/abc/decide"), null);
  assert.ok(rbac.checkApiAccess(only("approvals", ["view", "approve"]), "PUT", "/api/v1/approvals/rules/bill"));
  assert.equal(rbac.checkApiAccess(only("approvals", ["view", "edit"]), "PUT", "/api/v1/approvals/rules/bill"), null);
  assert.equal(rbac.checkApiAccess(only("retainers", ["view", "create"]), "POST", "/api/v1/retainers"), null);
  assert.ok(rbac.checkApiAccess(only("retainers", ["view", "create"]), "POST", "/api/v1/retainers/RET-1/payments"));
  assert.equal(rbac.checkApiAccess(only("retainers", ["view", "edit"]), "POST", "/api/v1/retainers/RET-1/apply"), null);
  assert.ok(rbac.checkApiAccess(only("retainers", ["view", "edit"]), "POST", "/api/v1/retainers/RET-1/void"));
});
