// Automatic payment reminders.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_autoreminders$2");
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
const IP = "10.9.0.9";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const day = (n) => dayjs().add(n, "day").format("YYYY-MM-DD");
let n = 0;
const invoice = (dueOffset, extra = {}) => {
  n += 1;
  return mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: adminId, invoice_id: `AR${n}`, invoice_number: `AUTO-${n}`, customer_id: `c${n}`, customer_name: `Customer ${n}`, email: `c${n}@example.com`, date: day(dueOffset - 30), due_date: day(dueOffset), status: "sent", total: 1000, balance: 1000, ...extra });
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Auto Remind Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const save = (b) => call("put", "/api/v1/reminders/auto", { org_id: org, enabled: true, days: [-3, 1, 7], ...b });

test("the schedule is checked", async () => {
  const off = await call("get", `/api/v1/reminders/auto?org_id=${org}`);
  assert.equal(off.body.data.enabled, false);
  assert.deepEqual(off.body.data.days, [1, 7, 14]);
  for (const bad of [{ days: [1.5] }, { days: ["a"] }, { days: [-31] }, { days: [91] }, { days: [1, 2, 3, 4, 5, 6, 7] }, { days: [] }, { days: "7" }]) assert.equal((await save(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await call("post", "/api/v1/reminders/auto/run", { org_id: org })).status, 400, "switched off");
  const ok = await save({ days: [7, 1, -3, 7] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.data.days, [-3, 1, 7], "sorted and without repeats");
});

test("only invoices on one of the chosen days are reminded, once, and it is logged", async () => {
  await invoice(3); // due in 3 days -> -3: yes
  await invoice(-1); // 1 day late: yes
  await invoice(-7); // 7 days late: yes
  await invoice(-2); // 2 days late: no
  await invoice(-1, { email: "" }); // no address
  await invoice(-1, { status: "paid", balance: 0 }); // settled
  await invoice(-1, { status: "draft" }); // not issued
  const run = await call("post", "/api/v1/reminders/auto/run", { org_id: org });
  assert.equal(run.status, 200, run.text);
  assert.equal(run.body.data.sent, 3);
  const log = await mongoose.model("ReminderLog").find({ organization_id: Number(org), auto: true }).lean();
  assert.deepEqual(log.map((l) => l.days_past_due).sort((a, b) => a - b), [-3, 1, 7]);
  assert.ok(log.every((l) => l.ok));
  const again = await call("post", "/api/v1/reminders/auto/run", { org_id: org });
  assert.equal(again.body.data.sent, 0, "the 24-hour cooldown stops a second reminder");
  const settings = await call("get", `/api/v1/reminders/auto?org_id=${org}`);
  assert.ok(settings.body.data.last_run_at);
});

test("the daily job runs every switched-on organisation and skips the others", async () => {
  const { runAll } = require("../../helpers/autoReminders");
  await invoice(-14);
  await save({ days: [14] });
  await mongoose.model("AutoReminder").create({ organization_id: "999999", admin_id: adminId, enabled: false, days: [1] });
  await mongoose.model("AutoReminder").create({ organization_id: "888888", admin_id: adminId, enabled: true, days: [1] });
  const summary = await runAll();
  const mine = summary.find((s) => s.organization_id === org);
  assert.equal(mine.sent, 1);
  assert.ok(summary.find((s) => s.organization_id === "888888"), "another organisation is processed too");
  assert.equal(summary.find((s) => s.organization_id === "999999"), undefined, "a switched-off one is not");
  await save({ enabled: false });
  assert.equal((await runAll()).find((s) => s.organization_id === org), undefined);
});

test("settings follow the reminders page permission", () => {
  const only = (a) => ({ role: "user", permissions: { paymentReminders: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/reminders/auto"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "PUT", "/api/v1/reminders/auto"));
  assert.equal(rbac.checkApiAccess(only(["view", "edit"]), "PUT", "/api/v1/reminders/auto"), null);
  assert.ok(rbac.checkApiAccess(only(["view", "edit"]), "POST", "/api/v1/reminders/auto/run"));
  assert.equal(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/reminders/auto/run"), null);
});
