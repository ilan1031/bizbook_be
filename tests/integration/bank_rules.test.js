// Bank rules: sort unmatched statement lines into the books.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_bankrules$2");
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
const acct = {};
const IP = "10.9.1.6";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const day = (n) => dayjs().add(n, "day").format("YYYY-MM-DD");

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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Rules Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "IT" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: org }).lean();
  const all = coa.chart_of_accounts;
  acct.bank = all.find((a) => a.account_type === "bank") || all.find((a) => a.account_type === "cash");
  acct.expense = all.find((a) => a.account_type === "expense");
  acct.income = all.find((a) => a.account_type === "income");
  assert.ok(acct.bank && acct.expense && acct.income);
  const rows = [
    { date: day(-6), description: "UPI ZOMATO ORDER 8841", debit: "450.00" },
    { date: day(-5), description: "UPI zomato order 9921", debit: "300.00" },
    { date: day(-4), description: "NEFT Kumar Traders invoice", amount: "5000.00" },
    { date: day(-3), description: "Zomato refund", amount: "150.00" },
    { date: day(-2), description: "ATM cash withdrawal", debit: "2000.00" },
  ];
  const r = await call("post", "/api/v1/banking/transactions/import", { org_id: org, account_id: acct.bank.account_id, rows });
  assert.equal(r.body.data.imported, 5, r.text);
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const rule = (b = {}) => call("post", "/api/v1/bank-rules", { org_id: org, name: "Zomato meals", contains: "zomato", direction: "out", category_account_id: acct.expense.account_id, ...b });
const apply = (b = {}) => call("post", "/api/v1/bank-rules/apply", { org_id: org, ...b });

test("rules are checked", async () => {
  for (const bad of [{ name: "x" }, { contains: "z" }, { direction: "sideways" }, { category_account_id: "NOPE" }, { category_account_id: acct.bank.account_id }, { account_id: acct.expense.account_id }]) {
    assert.equal((await rule(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await apply()).status, 400, "no rules yet");
  const ok = await rule();
  assert.equal(ok.status, 201, ok.text);
  assert.equal((await rule({ name: "Kumar receipts", contains: "kumar traders", direction: "in", category_account_id: acct.income.account_id })).status, 201);
  assert.equal((await call("get", `/api/v1/bank-rules?org_id=${org}`)).body.data.length, 2);
});

test("a dry run shows what would happen and changes nothing", async () => {
  const r = await apply();
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.data.dry_run, true);
  assert.equal(r.body.data.summary.planned, 3, "two Zomato payments and the Kumar receipt; the refund is money in, the ATM line fits nothing");
  assert.equal(r.body.data.summary.unmatched_left, 2);
  assert.equal(await mongoose.model("BankTransaction").countDocuments({ organization_id: org, status: "matched" }), 0);
  assert.equal(await mongoose.model("Journal").countDocuments({ organization_id: org, type: "Bank Rule" }), 0);
});

test("applying posts a balanced entry per line and marks the line matched", async () => {
  const r = await apply({ dry_run: false });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.data.summary.applied, 3);
  const journals = await mongoose.model("Journal").find({ organization_id: org, type: "Bank Rule" }).lean();
  assert.equal(journals.length, 3);
  const out = journals.find((j) => j.total_amount === 450);
  assert.deepEqual(out.line_items.map((l) => [l.coa_account_id, l.creditOrDebit, l.amount]), [[acct.expense.account_id, "Debit", 450], [acct.bank.account_id, "Credit", 450]]);
  const inn = journals.find((j) => j.total_amount === 5000);
  assert.deepEqual(inn.line_items.map((l) => [l.coa_account_id, l.creditOrDebit]), [[acct.bank.account_id, "Debit"], [acct.income.account_id, "Credit"]]);
  for (const j of journals) {
    const sum = (side) => j.line_items.filter((l) => l.creditOrDebit === side).reduce((t, l) => t + l.amount, 0);
    assert.equal(sum("Debit"), sum("Credit"));
    assert.equal(j.posting_status, "posted");
  }
  const matched = await mongoose.model("BankTransaction").find({ organization_id: org, status: "matched" }).lean();
  assert.equal(matched.length, 3);
  assert.ok(matched.every((t) => journals.some((j) => j.journal_id === t.matched_journal_id)));
  const again = await apply({ dry_run: false });
  assert.equal(again.body.data.summary.applied, 0, "nothing left to sort, and nothing is posted twice");
  assert.equal(await mongoose.model("Journal").countDocuments({ organization_id: org, type: "Bank Rule" }), 3);
});

test("a rule for another account is left alone, a switched-off rule is ignored and a locked period is skipped", async () => {
  await rule({ name: "ATM", contains: "atm cash", direction: "out", category_account_id: acct.expense.account_id, active: false });
  assert.equal((await apply()).body.data.summary.planned, 0, "a switched-off rule does nothing");
  const rules = (await call("get", `/api/v1/bank-rules?org_id=${org}`)).body.data;
  const atm = rules.find((r) => r.name === "ATM");
  assert.equal((await call("patch", `/api/v1/bank-rules/${atm._id}`, { org_id: org, active: true })).status, 200);
  await mongoose.model("PeriodLock").create({ organization_id: org, admin_id: (await mongoose.model("user").findOne({ role: "superadmin" }).lean())._id, locked_until: new Date(Date.now() - 86400000) });
  const locked = await apply({ dry_run: false });
  assert.equal(locked.body.data.summary.skipped, 1);
  assert.match(locked.body.data.lines[0].reason, /locked/);
  assert.equal(await mongoose.model("Journal").countDocuments({ organization_id: org, type: "Bank Rule" }), 3, "nothing was posted into a closed period");
  await mongoose.model("PeriodLock").deleteMany({ organization_id: org });
  assert.equal((await apply({ account_id: acct.expense.account_id })).status, 400, "not a bank account");
  assert.equal((await apply({ dry_run: false })).body.data.summary.applied, 1);
  assert.equal((await call("delete", `/api/v1/bank-rules/${atm._id}?org_id=${org}`)).status, 200);
});

test("applying rules is a separate permission from managing them", () => {
  const only = (a) => ({ role: "user", permissions: { bankRules: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/bank-rules"), null);
  assert.ok(rbac.checkApiAccess(only(["view", "create", "edit"]), "POST", "/api/v1/bank-rules/apply"));
  assert.equal(rbac.checkApiAccess(only(["view", "approve"]), "POST", "/api/v1/bank-rules/apply"), null);
  assert.equal(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/bank-rules"), null);
});
