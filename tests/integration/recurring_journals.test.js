// Recurring journal entries.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_recjournals$2");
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
const runner = require("../../helpers/recurringJournals");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const acct = {};
const IP = "10.9.1.8";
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
  adminId = (await mongoose.model("user").findOne({ role: "superadmin" }).lean())._id;
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Recurring Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "IT" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: org }).lean();
  acct.expense = coa.chart_of_accounts.find((a) => a.account_type === "expense");
  acct.bank = coa.chart_of_accounts.find((a) => a.account_type === "bank") || coa.chart_of_accounts.find((a) => a.account_type === "cash");
  assert.ok(acct.expense && acct.bank);
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const lines = (amount = 25000) => [{ account_id: acct.expense.account_id, side: "Debit", amount }, { account_id: acct.bank.account_id, side: "Credit", amount }];
const make = (b = {}) => call("post", "/api/v1/recurring-journals", { org_id: org, name: "Office rent", frequency: "monthly", start_date: day(0), lines: lines(), ...b });
const posted = () => mongoose.model("Journal").find({ organization_id: org, type: "Manual Journal", reference_number: /^REC-/ }).sort({ journal_date: 1 }).lean();

test("the dates step by week, month, quarter and year and keep the day of the month", () => {
  assert.equal(runner.nextAfter("2026-01-31", "monthly", 31), "2026-02-28");
  assert.equal(runner.nextAfter("2026-02-28", "monthly", 31), "2026-03-31", "back to the 31st");
  assert.equal(runner.nextAfter("2026-03-15", "quarterly", 15), "2026-06-15");
  assert.equal(runner.nextAfter("2026-02-28", "yearly", 28), "2027-02-28");
  assert.equal(runner.nextAfter("2026-03-01", "weekly", 1), "2026-03-08");
});

test("templates are checked", async () => {
  const other = [{ account_id: acct.expense.account_id, side: "Debit", amount: 100 }, { account_id: acct.bank.account_id, side: "Credit", amount: 90 }];
  for (const bad of [{ name: "x" }, { frequency: "daily" }, { start_date: "2026-02-30" }, { start_date: day(-900) }, { end_date: day(-10) }, { lines: [lines()[0]] }, { lines: other },
    { lines: [{ account_id: "NOPE", side: "Debit", amount: 5 }, lines()[1]] }, { lines: [{ ...lines()[0], side: "Left" }, lines()[1]] }, { lines: [{ ...lines()[0], amount: 0 }, lines()[1]] },
    { lines: [{ ...lines()[0], amount: 10.123 }, { ...lines()[1], amount: 10.123 }] }, { lines: [lines()[0], { ...lines()[0] }] }]) {
    assert.equal((await make(bad)).status, 400, JSON.stringify(bad).slice(0, 80));
  }
  assert.equal((await make()).status, 201);
  assert.equal((await make()).status, 400, "same name twice");
});

test("a template due today posts once, dated on its due date, and moves on", async () => {
  const [tpl] = (await call("get", `/api/v1/recurring-journals?org_id=${org}`)).body.data;
  assert.equal(tpl.amount, 25000);
  const r = await call("post", `/api/v1/recurring-journals/${tpl._id}/run`, { org_id: org });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.data.posted, 1);
  const entries = await posted();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].total_amount, 25000);
  assert.equal(dayjs(entries[0].journal_date).format("YYYY-MM-DD"), day(0));
  const sum = (side) => entries[0].line_items.filter((l) => l.creditOrDebit === side).reduce((t, l) => t + l.amount, 0);
  assert.equal(sum("Debit"), sum("Credit"));
  assert.equal((await call("post", `/api/v1/recurring-journals/${tpl._id}/run`, { org_id: org })).body.data.posted, 0, "the next one is a month away");
  assert.equal((await call("get", `/api/v1/recurring-journals?org_id=${org}`)).body.data[0].next_date, dayjs().add(1, "month").format("YYYY-MM-DD"));
});

test("a template that fell behind catches up, ends on its end date, and never posts into a closed period", async () => {
  const start = dayjs().subtract(3, "month").format("YYYY-MM-DD");
  const made = await make({ name: "Loan interest", start_date: start, end_date: dayjs().subtract(1, "month").format("YYYY-MM-DD"), lines: lines(1000) });
  assert.equal(made.status, 201, made.text);
  const before = (await posted()).length;
  const run = await call("post", `/api/v1/recurring-journals/${made.body.data._id}/run`, { org_id: org });
  assert.equal(run.body.data.posted, 3, "three months ago, two ago, one ago, and then the end date stops it");
  assert.equal(run.body.data.finished, true);
  assert.equal((await posted()).length, before + 3);
  assert.equal((await call("get", `/api/v1/recurring-journals?org_id=${org}`)).body.data.find((t) => t.name === "Loan interest").active, false);

  await mongoose.model("PeriodLock").create({ organization_id: org, admin_id: adminId, locked_until: new Date(Date.now() - 86400000 * 5) });
  const old = await make({ name: "Depreciation", start_date: dayjs().subtract(2, "month").format("YYYY-MM-DD"), lines: lines(500) });
  const locked = await call("post", `/api/v1/recurring-journals/${old.body.data._id}/run`, { org_id: org });
  assert.equal(locked.status, 400);
  assert.match(locked.body.message, /locked/);
  assert.equal((await posted()).length, before + 3, "nothing posted into the closed period");
  assert.match((await call("get", `/api/v1/recurring-journals?org_id=${org}`)).body.data.find((t) => t.name === "Depreciation").last_error, /locked/);
  await mongoose.model("PeriodLock").deleteMany({ organization_id: org });
});

test("the daily job posts every due template and skips switched-off ones", async () => {
  const t = await make({ name: "Accrual", start_date: day(-1), lines: lines(300) });
  const off = await make({ name: "Paused", start_date: day(-1), lines: lines(300) });
  await call("patch", `/api/v1/recurring-journals/${off.body.data._id}`, { org_id: org, active: false });
  const summary = await runner.runAll();
  assert.ok(summary.find((s) => s.name === "Accrual" && s.posted >= 1));
  assert.equal(summary.find((s) => s.name === "Paused"), undefined);
  assert.equal((await call("post", `/api/v1/recurring-journals/${off.body.data._id}/run`, { org_id: org })).status, 400, "switch it on first");
  assert.equal((await call("delete", `/api/v1/recurring-journals/${t.body.data._id}?org_id=${org}`)).status, 200);
});

test("recurring journals have their own permission", () => {
  const only = (a) => ({ role: "user", permissions: { recurringJournals: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/recurring-journals"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "POST", "/api/v1/recurring-journals"));
  assert.equal(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/recurring-journals/x/run"), null);
});
