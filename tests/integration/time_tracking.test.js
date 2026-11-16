// Projects and time tracking.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_timetracking$2");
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
const IP = "10.9.1.4";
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Time Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Services" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  const C = mongoose.model("Contact");
  await C.create({ contact_id: "CU-T1", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Retainer Client" });
  await C.create({ contact_id: "CU-T2", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Other Client" });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const project = (b = {}) => call("post", "/api/v1/time/projects", { org_id: org, name: "Website Redesign", customer_id: "CU-T1", billing: "hourly", hourly_rate: 2000, budget_hours: 40, ...b });
const log = (id, b = {}) => call("post", "/api/v1/time/entries", { org_id: org, project_id: id, date: day(-1), hours: 2.5, note: "Wireframes", ...b });
let pid;

test("projects are checked and kept unique", async () => {
  for (const bad of [{ name: "x" }, { billing: "monthly" }, { hourly_rate: 0 }, { hourly_rate: "abc" }, { customer_id: "NOPE" }, { budget_hours: -1 }, { billing: "fixed", fixed_fee: 0 }]) {
    assert.equal((await project(bad)).status, 400, JSON.stringify(bad));
  }
  const ok = await project();
  assert.equal(ok.status, 201, ok.text);
  pid = ok.body.data._id;
  assert.equal(ok.body.data.customer_name, "Retainer Client");
  assert.equal((await project({ name: "website redesign" })).status, 400, "same name, other case");
  assert.equal((await project({ name: "Annual Audit", billing: "fixed", fixed_fee: 50000, hourly_rate: undefined })).status, 201);
  assert.equal((await call("patch", `/api/v1/time/projects/${pid}`, { org_id: org, status: "paused" })).status, 400);
});

test("time is logged in quarter hours, never more than 24 a day, never for the future", async () => {
  for (const bad of [{ hours: 0 }, { hours: 25 }, { hours: 1.1 }, { hours: "2" }, { hours: -1 }, { date: "2026-02-30" }, { date: day(3) }, { project_id: "nope" }]) {
    assert.equal((await log(bad.project_id || pid, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await log(pid)).status, 201);
  assert.equal((await log(pid, { hours: 3, note: "Build", billable: true })).status, 201);
  assert.equal((await log(pid, { hours: 1, billable: false, note: "Internal sync" })).status, 201);
  assert.equal((await log(pid, { hours: 18 })).status, 400, "6.5 + 18 is over a day");
  assert.equal((await log(pid, { hours: 17.5 })).status, 201, "exactly 24 in the day");
  assert.equal((await log(pid, { hours: 0.25 })).status, 400, "the day is full");
});

test("the project shows hours and what is unbilled", async () => {
  const p = (await call("get", `/api/v1/time/projects?org_id=${org}`)).body.data.find((x) => x._id === pid);
  assert.equal(p.total_hours, 24);
  assert.equal(p.billable_hours, 23);
  assert.equal(p.unbilled_hours, 23);
  assert.equal(p.unbilled_amount, 46000);
  assert.equal(p.budget_used_percent, 60);
  assert.equal((await call("delete", `/api/v1/time/projects/${pid}?org_id=${org}`)).status, 400, "it has time on it");
  const fixed = (await call("get", `/api/v1/time/projects?org_id=${org}`)).body.data.find((x) => x.name === "Annual Audit");
  assert.equal(fixed.unbilled_amount, 0, "a fixed fee is billed as agreed, not by the hour");
  assert.equal((await call("delete", `/api/v1/time/projects/${fixed._id}?org_id=${org}`)).status, 200, "no time, so it can go");
});

test("billed time is marked against a real invoice for the right customer and then locked", async () => {
  const Inv = mongoose.model("Invoice");
  await Inv.create({ organization_id: Number(org), admin_id: adminId, invoice_id: "T-INV-1", invoice_number: "INV-TIME-1", customer_id: "CU-T1", date: day(0), status: "sent", total: 1000 });
  await Inv.create({ organization_id: Number(org), admin_id: adminId, invoice_id: "T-INV-2", invoice_number: "INV-OTHER", customer_id: "CU-T2", date: day(0), status: "sent", total: 1000 });
  const bill = (b) => call("post", "/api/v1/time/bill", { org_id: org, project_id: pid, ...b });
  assert.equal((await bill({ invoice_id: "NOPE" })).status, 400);
  const wrong = await bill({ invoice_id: "T-INV-2" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.message, /different customer/);
  const entries = (await call("get", `/api/v1/time/entries?org_id=${org}&project_id=${pid}&billed=0`)).body.data;
  const internal = entries.find((e) => !e.billable);
  assert.equal((await bill({ invoice_id: "T-INV-1", entry_ids: [internal._id] })).status, 400, "non-billable time can't be billed");
  const first = entries.find((e) => e.hours === 2.5);
  const some = await bill({ invoice_id: "T-INV-1", entry_ids: [first._id] });
  assert.equal(some.status, 200, some.text);
  assert.equal(some.body.data.hours, 2.5);
  assert.equal(some.body.data.amount, 5000);
  assert.equal((await bill({ invoice_id: "T-INV-1", entry_ids: [first._id] })).status, 400, "already billed");
  const rest = await bill({ invoice_id: "T-INV-1" });
  assert.equal(rest.body.data.hours, 20.5);
  assert.equal((await bill({ invoice_id: "T-INV-1" })).status, 400, "nothing left");

  const billed = (await call("get", `/api/v1/time/entries?org_id=${org}&project_id=${pid}&billed=1`)).body.data;
  assert.equal(billed.length, 3);
  assert.ok(billed.every((e) => e.billed_invoice === "INV-TIME-1"));
  assert.equal((await call("patch", `/api/v1/time/entries/${first._id}`, { org_id: org, hours: 3 })).status, 400, "billed time is locked");
  assert.equal((await call("delete", `/api/v1/time/entries/${first._id}?org_id=${org}`)).status, 400);
  const p = (await call("get", `/api/v1/time/projects?org_id=${org}`)).body.data.find((x) => x._id === pid);
  assert.equal(p.unbilled_hours, 0);
});

test("unbilled time can be edited and removed, and the list filters by date", async () => {
  const e = await log(pid, { date: day(-5), hours: 1 });
  assert.equal(e.status, 201);
  const id = e.body.data._id;
  assert.equal((await call("patch", `/api/v1/time/entries/${id}`, { org_id: org, hours: 1.75, note: "Edited" })).body.data.hours, 1.75);
  assert.equal((await call("patch", `/api/v1/time/entries/${id}`, { org_id: org, hours: 0 })).status, 400);
  assert.equal((await call("get", `/api/v1/time/entries?org_id=${org}&project_id=${pid}&from=${day(-6)}&to=${day(-4)}`)).body.data.length, 1);
  assert.equal((await call("get", `/api/v1/time/entries?org_id=${org}&from=2026-02-30`)).status, 400);
  assert.equal((await call("delete", `/api/v1/time/entries/${id}?org_id=${org}`)).status, 200);
  await call("patch", `/api/v1/time/projects/${pid}`, { org_id: org, status: "completed" });
  assert.equal((await log(pid)).status, 400, "a finished project takes no more time");
});

test("timesheets, projects and billing are separate permissions", () => {
  const only = (page, a) => ({ role: "user", permissions: { [page]: a } });
  assert.equal(rbac.checkApiAccess(only("timesheets", ["view", "create"]), "POST", "/api/v1/time/entries"), null);
  assert.ok(rbac.checkApiAccess(only("timesheets", ["view", "create"]), "POST", "/api/v1/time/projects"));
  assert.equal(rbac.checkApiAccess(only("projects", ["view"]), "GET", "/api/v1/time/projects"), null);
  assert.ok(rbac.checkApiAccess(only("projects", ["view", "create", "edit"]), "POST", "/api/v1/time/bill"));
  assert.equal(rbac.checkApiAccess(only("projects", ["view", "approve"]), "POST", "/api/v1/time/bill"), null);
});
