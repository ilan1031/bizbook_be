// Payroll: pay details, the monthly pay run and its statutory totals.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_payroll$2");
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
const { compute } = require("../../helpers/payrollMath");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
const IP = "10.9.1.1";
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Payroll Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("the pay maths follows the standard rules", () => {
  const high = compute({ basic: 30000, hra: 12000, other_allowances: 3000, pf_enabled: true, esi_enabled: true, professional_tax: 200, tds: 500 }, 30, 30);
  assert.equal(high.gross, 45000);
  assert.equal(high.pf_employee, 1800, "12% of the 15,000 wage ceiling, not of 30,000");
  assert.equal(high.esi_employee, 0, "gross is over 21,000, so no ESI");
  assert.equal(high.net_pay, 45000 - 1800 - 200 - 500);
  const low = compute({ basic: 12000, hra: 4800, other_allowances: 2000, pf_enabled: true, esi_enabled: true, professional_tax: 0, tds: 0 }, 30, 30);
  assert.equal(low.pf_employee, 1440);
  assert.equal(low.esi_employee, 141);
  assert.equal(low.esi_employer, 611);
  const half = compute({ basic: 12000, hra: 4800, other_allowances: 2000, pf_enabled: true, esi_enabled: true, professional_tax: 0, tds: 0 }, 15, 30);
  assert.equal(half.gross, 9400);
  assert.equal(half.pf_employee, 720);
  assert.equal(half.esi_employee, 71, "70.50 rounds up to the next rupee");
  assert.equal(half.esi_employer, 306, "305.50 rounds up");
  const absent = compute({ basic: 12000, hra: 0, other_allowances: 0, pf_enabled: true, esi_enabled: true, professional_tax: 200, tds: 100 }, 0, 30);
  assert.equal(absent.gross, 0);
  assert.equal(absent.net_pay, 0, "no pay, so no fixed deductions either");
  const none = compute({ basic: 20000, hra: 0, other_allowances: 0, pf_enabled: false, esi_enabled: false, professional_tax: 0, tds: 0 }, 30, 30);
  assert.equal(none.net_pay, 20000);
});

const staff = (b) => call("post", "/api/v1/payroll/staff", { org_id: org, name: "Asha Rao", basic: 30000, hra: 12000, other_allowances: 3000, professional_tax: 200, ...b });

test("staff details are checked", async () => {
  for (const bad of [{ name: "A" }, { basic: 0 }, { basic: "abc" }, { basic: -1 }, { hra: "1.234" }, { pan: "ABCDE12345" }, { uan: "12345" }, { professional_tax: 301 }, { pf_enabled: "yes" }, { basic: undefined }]) {
    assert.equal((await staff(bad)).status, 400, JSON.stringify(bad));
  }
  const ok = await staff({ pan: "ABCPE1234F", uan: "123456789012", designation: "Accountant" });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.data.pan, "ABCPE1234F");
  assert.equal((await staff({ name: "Ravi Kumar", basic: 12000, hra: 4800, other_allowances: 2000, professional_tax: 0, esi_enabled: true })).status, 201);
  assert.equal((await staff({ name: "Left Staff", basic: 15000 })).status, 201);
  const list = (await call("get", `/api/v1/payroll/staff?org_id=${org}`)).body.data;
  assert.equal(list.length, 3);
  const left = list.find((s) => s.name === "Left Staff");
  assert.equal((await call("patch", `/api/v1/payroll/staff/${left._id}`, { org_id: org, active: false })).status, 200);
  assert.equal((await call("patch", `/api/v1/payroll/staff/${left._id}`, { org_id: org, basic: -5 })).status, 400);
  assert.equal((await call("patch", `/api/v1/payroll/staff/${new mongoose.Types.ObjectId()}`, { org_id: org, basic: 5 })).status, 404);
});

const month = "2026-04";
const run = (b = {}) => call("post", "/api/v1/payroll/runs", { org_id: org, month, ...b });

test("a pay run is checked, calculated per person, and totalled", async () => {
  for (const bad of [{ month: "2026-13" }, { month: "April" }, { month: dayjs().add(1, "month").format("YYYY-MM") }, { paid_days: { nobody: 10 } }]) assert.equal((await run(bad)).status, 400, JSON.stringify(bad));
  const ravi = (await call("get", `/api/v1/payroll/staff?org_id=${org}`)).body.data.find((s) => s.name === "Ravi Kumar");
  for (const days of [31, -1, 10.3, "20"]) assert.equal((await run({ paid_days: { [ravi._id]: days } })).status, 400, String(days));
  const made = await run({ paid_days: { [ravi._id]: 15 } });
  assert.equal(made.status, 200, made.text);
  const lines = made.body.data.lines;
  assert.equal(lines.length, 2, "only people who are still active");
  const asha = lines.find((l) => l.name === "Asha Rao");
  const r = lines.find((l) => l.name === "Ravi Kumar");
  assert.equal(asha.net_pay, 45000 - 1800 - 200);
  assert.equal(asha.paid_days, 30);
  assert.equal(r.paid_days, 15);
  assert.equal(r.gross, 9400);
  assert.equal(r.esi_employee, 71);
  assert.equal(r.net_pay, 9400 - 720 - 71);
  const t = made.body.data.totals;
  assert.equal(t.gross, 45000 + 9400);
  assert.equal(t.pf_payable, 1800 * 2 + 720 * 2);
  assert.equal(t.esi_payable, 71 + 306);
  assert.equal(t.professional_tax, 200);
  assert.equal(t.cost_to_company, 45000 + 9400 + 1800 + 720 + 306);
  // Making it again replaces the draft, it does not add a second one.
  assert.equal((await run()).status, 200);
  assert.equal((await call("get", `/api/v1/payroll/runs?org_id=${org}`)).body.data.length, 1);
  const csv = await call("get", `/api/v1/payroll/runs/${month}?org_id=${org}&format=csv`);
  assert.match(csv.headers["content-type"], /text\/csv/);
  assert.equal(csv.text.split("\n")[0], "name,paid_days,basic,hra,other_allowances,gross,pf_employee,esi_employee,professional_tax,tds,total_deductions,net_pay,pf_employer,esi_employer");
  assert.equal(csv.text.split("\n").length, 3);
});

test("a finalized month is locked", async () => {
  assert.equal((await call("post", `/api/v1/payroll/runs/2025-01/finalize`, { org_id: org })).status, 404, "no such run");
  const fin = await call("post", `/api/v1/payroll/runs/${month}/finalize`, { org_id: org });
  assert.equal(fin.status, 200, fin.text);
  assert.equal(fin.body.data.status, "finalized");
  assert.equal((await call("post", `/api/v1/payroll/runs/${month}/finalize`, { org_id: org })).status, 400, "already final");
  assert.equal((await run()).status, 400, "can't be remade");
  assert.equal((await call("delete", `/api/v1/payroll/runs/${month}?org_id=${org}`)).status, 400, "can't be deleted");
  const asha = (await call("get", `/api/v1/payroll/staff?org_id=${org}`)).body.data.find((s) => s.name === "Asha Rao");
  assert.equal((await call("delete", `/api/v1/payroll/staff/${asha._id}?org_id=${org}`)).status, 400, "she is in a pay run");
  const left = (await call("get", `/api/v1/payroll/staff?org_id=${org}`)).body.data.find((s) => s.name === "Left Staff");
  assert.equal((await call("delete", `/api/v1/payroll/staff/${left._id}?org_id=${org}`)).status, 200, "someone in no run can go");
  // A draft month can be dropped.
  assert.equal((await call("post", "/api/v1/payroll/runs", { org_id: org, month: "2026-05" })).status, 200);
  assert.equal((await call("delete", `/api/v1/payroll/runs/2026-05?org_id=${org}`)).status, 200);
  assert.equal((await call("get", `/api/v1/payroll/runs/2026-05?org_id=${org}`)).status, 404);
});

test("payroll follows its own permissions, and finalizing is separate", () => {
  const only = (a) => ({ role: "user", permissions: { payroll: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/payroll/runs"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "POST", "/api/v1/payroll/runs"));
  assert.equal(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/payroll/runs"), null);
  assert.ok(rbac.checkApiAccess(only(["view", "create", "edit"]), "POST", "/api/v1/payroll/runs/2026-04/finalize"));
  assert.equal(rbac.checkApiAccess(only(["view", "approve"]), "POST", "/api/v1/payroll/runs/2026-04/finalize"), null);
  assert.ok(rbac.checkApiAccess({ role: "user", permissions: { expenses: ["view"] } }, "GET", "/api/v1/payroll/staff"));
});
