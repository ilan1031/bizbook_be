// Deferred revenue: recognising advance receipts as sales month by month.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_deferred$2");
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
const engine = require("../../helpers/deferredRevenue");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const IP = "10.9.1.9";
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Deferred Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "IT" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const make = (b = {}) => call("post", "/api/v1/deferred-revenue", { org_id: org, name: "AMC 2026", total: 120000, months: 12, start_date: day(0), ...b });
const entries = () => mongoose.model("Journal").find({ organization_id: org, reference_number: /^DEF-/ }).sort({ journal_date: 1 }).lean();

test("the total is split into months that add up exactly, on dates that keep the day", () => {
  assert.deepEqual(engine.split(100, 3), [33.34, 33.33, 33.33]);
  assert.equal(engine.split(100, 3).reduce((t, x) => t + Math.round(x * 100), 0), 10000);
  assert.deepEqual(engine.split(120000, 12), Array(12).fill(10000));
  assert.deepEqual(engine.datesFrom("2026-01-31", 4), ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
});

test("schedules are checked", async () => {
  for (const bad of [{ name: "x" }, { total: 0 }, { total: "100" }, { total: 10.123 }, { months: 1 }, { months: 61 }, { months: 2.5 }, { start_date: "2026-02-30" }, { start_date: day(-900) },
    { deferral_account_id: "NOPE" }, { revenue_account_id: "NOPE" }, { revenue_account_id: "AC_024" }]) {
    assert.equal((await make(bad)).status, 400, JSON.stringify(bad));
  }
  const ok = await make({ start_date: day(1) });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.data.entries.length, 12);
  assert.deepEqual([ok.body.data.recognised, ok.body.data.remaining], [0, 120000]);
  assert.equal((await make()).status, 400, "the same name twice");
});

test("only entries that are due are posted, once each, as unearned revenue to sales", async () => {
  const sched = await make({ name: "Support plan", total: 1000, months: 4, start_date: day(-65) });
  assert.equal(sched.status, 201, sched.text);
  const id = sched.body.data._id;
  const run = await call("post", `/api/v1/deferred-revenue/${id}/run`, { org_id: org });
  assert.equal(run.status, 200, run.text);
  assert.equal(run.body.data.posted, 3, "65 days ago, 35 days ago, 5 days ago are due; the fourth is in the future");
  const posted = await entries();
  assert.equal(posted.length, 3);
  assert.deepEqual(posted[0].line_items.map((l) => [l.coa_account_id, l.creditOrDebit, l.amount]), [["AC_024", "Debit", 250], ["AC_046", "Credit", 250]]);
  assert.equal((await call("post", `/api/v1/deferred-revenue/${id}/run`, { org_id: org })).body.data.posted, 0, "nothing posts twice");
  const row = (await call("get", `/api/v1/deferred-revenue?org_id=${org}`)).body.data.find((s) => s.name === "Support plan");
  assert.deepEqual([row.recognised, row.remaining, row.entries_posted, row.status], [750, 250, 3, "active"]);
  const later = await engine.runAll(dayjs().add(40, "day").format("YYYY-MM-DD"));
  assert.equal(later.find((s) => s.name === "Support plan").posted, 1, "the daily job posts the last one when its date comes");
  assert.equal((await call("get", `/api/v1/deferred-revenue?org_id=${org}`)).body.data.find((s) => s.name === "Support plan").status, "completed");
});

test("a closed period stops it, and a cancelled schedule posts no more", async () => {
  await mongoose.model("PeriodLock").create({ organization_id: org, admin_id: adminId, locked_until: new Date(Date.now() - 86400000 * 2) });
  const s = await make({ name: "Locked one", total: 600, months: 3, start_date: day(-40) });
  const before = (await entries()).length;
  const run = await call("post", `/api/v1/deferred-revenue/${s.body.data._id}/run`, { org_id: org });
  assert.equal(run.status, 400);
  assert.match(run.body.message, /locked/);
  assert.equal((await entries()).length, before, "nothing posted into the closed period");
  await mongoose.model("PeriodLock").deleteMany({ organization_id: org });
  assert.equal((await call("post", `/api/v1/deferred-revenue/${s.body.data._id}/cancel`, { org_id: org })).status, 200);
  assert.equal((await call("post", `/api/v1/deferred-revenue/${s.body.data._id}/run`, { org_id: org })).status, 400, "cancelled");
  assert.equal((await call("post", `/api/v1/deferred-revenue/${s.body.data._id}/cancel`, { org_id: org })).status, 404, "already cancelled");
});

test("deferred revenue has its own permission", () => {
  const only = (a) => ({ role: "user", permissions: { deferredRevenue: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/deferred-revenue"), null);
  assert.ok(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/deferred-revenue/x/run"));
  assert.equal(rbac.checkApiAccess(only(["view", "edit"]), "POST", "/api/v1/deferred-revenue/x/run"), null);
  assert.equal(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/deferred-revenue"), null);
});
