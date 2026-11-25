// App tour: shown on first login, hideable, replayable; steps are filtered to what
// the user may see. Org-details fields each need their own permission.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_apptour$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
for (const k of ["IMAGEKIT_PUBLIC_KEY", "IMAGEKIT_PRIVATE_KEY", "IMAGEKIT_URL_ENDPOINT"]) process.env[k] = "";

const mongoose = require("mongoose");
const request = require("supertest");
const rbac = require("../../helpers/rbac");
const { stepsFor } = require("../../helpers/appTour");

const realLog = console.log;
console.log = () => {};

let app;
let saToken;
let userToken;
let userId;
let org;
const IP = "10.41.0.1";
const call = (method, url, body, tok = saToken) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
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
  const l = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: "superadmin@test.local", password: "Super@1234" });
  saToken = l.body.token;
  assert.ok(saToken, l.text);
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Tour Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "IT" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, o.text);
  const USER = { companyName: "Tour User", email: "tour@test.local", password: "Good@1234", phoneNumber: "9123456790", agreeToTerms: true };
  await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).send(USER);
  userId = String((await mongoose.model("user").findOne({ email: USER.email }).lean())._id);
  await call("patch", `/api/v1/admin/users/${userId}`, {
    status: "active",
    permissions: { appTour: ["view"], home: ["view"], customers: ["view"], invoices: ["view"], orgProfile: ["view", "edit_tagline"] },
  });
  const ul = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: USER.email, password: USER.password });
  userToken = ul.body.token;
  assert.ok(userToken, ul.text);
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("the tour lists only steps the user may open, and never anything they can't", () => {
  const user = { role: "user", permissions: { home: ["view"], customers: ["view"] } };
  const steps = stepsFor(user);
  const ids = steps.map((s) => s.id);
  assert.ok(ids.includes("welcome") && ids.includes("home") && ids.includes("customers"), ids.join(","));
  assert.equal(ids.includes("payroll"), false, "payroll needs its page");
  assert.equal(ids.includes("vendors"), false);
  assert.equal(stepsFor({ role: "superadmin" }).length >= steps.length, true, "the superadmin sees every step");
});

test("a user with the tour feature sees unseen at first, can hide it, and replay it", async () => {
  const first = await call("get", "/api/v1/app-tour", undefined, userToken);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body.data.enabled, true);
  assert.equal(first.body.data.seen, false, "a new account hasn't finished the tour");
  const ids = first.body.data.steps.map((s) => s.id);
  assert.ok(ids.includes("welcome") && ids.includes("home") && ids.includes("customers") && ids.includes("invoices"));
  assert.equal(ids.includes("payroll"), false, "no permission -> no payroll step");

  assert.equal((await call("post", "/api/v1/app-tour/seen", {}, userToken)).status, 200);
  assert.equal((await call("get", "/api/v1/app-tour", undefined, userToken)).body.data.seen, true);
  assert.equal((await call("post", "/api/v1/app-tour/replay", {}, userToken)).status, 200);
  assert.equal((await call("get", "/api/v1/app-tour", undefined, userToken)).body.data.seen, false);
});

test("the tour can be switched off per user; without appTour it is disabled, with no steps", async () => {
  await call("patch", `/api/v1/admin/users/${userId}`, { status: "active", permissions: { home: ["view"] } });
  const res = await call("get", "/api/v1/app-tour", undefined, userToken);
  assert.equal(res.body.data.enabled, false);
  assert.equal(res.body.data.steps.length, 0);
  // Restore for the next test.
  await call("patch", `/api/v1/admin/users/${userId}`, {
    status: "active",
    permissions: { appTour: ["view"], home: ["view"], customers: ["view"], invoices: ["view"], orgProfile: ["view", "edit_tagline"] },
  });
});

test("each org field is its own switch; the catalog lists all of them", () => {
  const cat = rbac.PAGES.find((p) => p.key === "orgProfile");
  assert.ok(cat.fieldLevel && cat.fields.length >= 15, "the org field list grew");
  for (const key of ["edit_org_name", "edit_pan", "edit_gstin", "edit_currency", "edit_website", "edit_tagline"]) {
    assert.ok(cat.actions.includes(key), key);
  }
});

test("a user may only change the org fields the superadmin allows", async () => {
  // Owner-only fallback: only a non-owner team member is gated.
  const Team = mongoose.model("team_member");
  const Role = mongoose.model("team_role");
  const admin = await mongoose.model("user").findOne({ role: "superadmin" }).lean();
  const role = await Role.create({ organization_id: Number(org), name: "Limited", name_key: "limited", created_by: admin._id, permissions: { home: ["view"], orgProfile: ["view", "edit_tagline"] } });
  const Member = mongoose.model("team_member");
  const Users = mongoose.model("user");
  await Member.create({ organization_id: Number(org), owner_id: admin._id, user_id: userId, role_id: String(role._id), status: "active", name: "Tour User", invited_by: admin._id, accepted_at: new Date() });
  // The organisation belongs to the superadmin; the user above is a member, not the owner.
  await mongoose.model("Organization").updateOne({ organization_id: Number(org) }, { $set: { admin_id: admin._id } });
  void Users;

  const allowed = await call("put", `/api/v1/organization/${org}`, { tagline: "New tagline" }, userToken);
  assert.equal(allowed.status, 200, allowed.text);
  const blocked = await call("put", `/api/v1/organization/${org}`, { website: "https://example.com" }, userToken);
  assert.equal(blocked.status, 403, blocked.text);
  assert.match(blocked.body.message || "", /Website/);
  // Same-value sends never need a permission, so a form that posts everything doesn't trip.
  const same = await call("put", `/api/v1/organization/${org}`, { tagline: "New tagline", website: (await mongoose.model("Organization").findOne({ organization_id: org }).lean()).website || "" }, userToken);
  assert.equal(same.status, 200, same.text);
});
