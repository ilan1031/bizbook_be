// Who may change what: organisation details need the "Organisation Details"
// permission, and each profile field (and the password) is allowed one by one.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_profileaccess$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
process.env.RAZORPAY_KEY_ID = "";
process.env.RAZORPAY_KEY_SECRET = "";

const mongoose = require("mongoose");
const request = require("supertest");
const rbac = require("../../helpers/rbac");

const realLog = console.log;
console.log = () => {};

let app;
let saToken;
let userToken;
let userId;
let org;
const IP = "10.5.0.1";
const call = (method, url, body, tok) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
  return body === undefined ? r : r.send(body);
};
const asSa = (m, u, b) => call(m, u, b, saToken);
const asUser = (m, u, b) => call(m, u, b, userToken);
const grant = (permissions) => asSa("patch", `/api/v1/admin/users/${userId}`, { status: "active", permissions });
const USER = { companyName: "Access Co", email: "access.user@test.local", password: "Good@1234", phoneNumber: "9123456780", agreeToTerms: true };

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
  saToken = res.body.token;
  assert.ok(saToken, JSON.stringify(res.body));
  const reg = await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).send(USER);
  assert.equal(reg.status, 201, reg.text);
  userId = String((await mongoose.model("user").findOne({ email: USER.email }).lean())._id);
  assert.equal((await grant({ customers: ["view"] })).status, 200);
  const l = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: USER.email, password: USER.password });
  userToken = l.body.token;
  assert.ok(userToken, JSON.stringify(l.body));
  const o = await asUser("post", "/api/v1/org/create-organisation", { organizationName: "Access Org", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("the catalog offers organisation details and the profile fields", () => {
  const orgPage = rbac.CATALOG.find((p) => p.key === "orgProfile");
  // One permission per field; the old single "edit" still means all of them.
  assert.equal(orgPage.fieldLevel, true);
  assert.ok(orgPage.actions.includes("view") && orgPage.actions.includes("edit_website") && orgPage.actions.includes("edit_gstin"));
  assert.deepEqual(rbac.sanitizePermissions({ orgProfile: ["view", "edit"] }).orgProfile, orgPage.actions);
  const profile = rbac.CATALOG.find((p) => p.key === "profile");
  assert.equal(profile.fieldLevel, true);
  assert.deepEqual(profile.fields.map((f) => f.key), ["edit_company_name", "edit_mobile", "edit_country", "edit_state", "edit_photo", "change_password"]);
  // One field can be granted without the others, and unknown ones are dropped.
  assert.deepEqual(rbac.sanitizePermissions({ profile: ["edit_mobile", "edit_everything"] }).profile, ["view", "edit_mobile"]);
});

test("organisation details can be changed only with the Organisation Details permission", async () => {
  const put = (b) => asUser("put", `/api/v1/organization/${org}`, b);
  const denied = await put({ website: "www.example.com" });
  assert.equal(denied.status, 403);
  assert.match(denied.body.message, /Organisation Details/);
  assert.equal((await put({ logo: "" })).status, 403, "the logo is part of it");
  // View alone is not enough; edit is.
  await grant({ customers: ["view"], orgProfile: ["view"] });
  assert.equal((await put({ website: "www.example.com" })).status, 403);
  await grant({ customers: ["view"], orgProfile: ["view", "edit"] });
  const ok = await put({ website: "www.example.com", trade_name: "Access Trading" });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.data.trade_name, "Access Trading");
  // Reading stays open to the organisation's own user.
  assert.equal((await asUser("get", `/api/v1/organization/${org}`)).status, 200);
});

test("a document's own details need the template permission, apart from the organisation's", async () => {
  const put = () => asUser("put", "/api/v1/org/doc-overrides", { organization_id: org, kind: "invoice", doc_id: "I-1", fields: { org_name: "One-off Name" } });
  assert.equal((await put()).status, 403);
  await grant({ customers: ["view"], orgProfile: ["view", "edit"], templates: ["view", "edit"] });
  assert.equal((await put()).status, 200);
});

test("each profile field is allowed on its own", async () => {
  await grant({ customers: ["view"] });
  const patch = (b) => asUser("patch", "/api/v1/user/profile", b);
  const none = await patch({ company_name: "Renamed Co" });
  assert.equal(none.status, 403);
  assert.match(none.body.message, /Company name/);
  assert.deepEqual(none.body.fields, ["Company name"]);

  await grant({ customers: ["view"], profile: ["edit_company_name"] });
  const name = await patch({ company_name: "Renamed Co" });
  assert.equal(name.status, 200, name.text);
  assert.equal((await mongoose.model("user").findById(userId).lean()).company_name, "Renamed Co");

  // The form sends every field: an unchanged one needs no permission, a changed one does.
  const mixed = await patch({ company_name: "Renamed Again", mobile: "9123456780", country: "", state: "" });
  assert.equal(mixed.status, 200, mixed.text);
  const mobile = await patch({ mobile: "9123456781" });
  assert.equal(mobile.status, 403);
  assert.match(mobile.body.message, /Mobile number/);
  const both = await patch({ company_name: "Third Name", mobile: "9123456781" });
  assert.equal(both.status, 403);
  assert.equal((await mongoose.model("user").findById(userId).lean()).company_name, "Renamed Again", "nothing is saved when any field is refused");

  await grant({ customers: ["view"], profile: ["edit_company_name", "edit_mobile", "edit_state"] });
  const more = await patch({ company_name: "Third Name", mobile: "9123456781", state: "Kerala" });
  assert.equal(more.status, 200, more.text);
  const saved = await mongoose.model("user").findById(userId).lean();
  assert.equal(saved.mobile, "9123456781");
  assert.equal(saved.state, "Kerala");
  assert.equal((await patch({ country: "India" })).status, 403, "country was never allowed");
});

test("the password change is its own permission", async () => {
  await grant({ customers: ["view"] });
  const change = () => asUser("post", "/api/v1/user/change-password", { current_password: "Wrong@1234", new_password: "Newer@12345" });
  const blocked = await change();
  assert.equal(blocked.status, 403);
  assert.match(blocked.body.message, /My Profile/);
  await grant({ customers: ["view"], profile: ["change_password"] });
  const reached = await change();
  assert.equal(reached.status, 400, "allowed through: now the wrong current password is what stops it");
  assert.match(reached.body.message, /Current password is incorrect/);
});

test("the superadmin is never held back", async () => {
  const r = await asSa("patch", "/api/v1/user/profile", { company_name: "Super Co", country: "India" });
  assert.equal(r.status, 200, r.text);
  // (An organisation belongs to its owner, so the superadmin changes their own.)
  const mine = await asSa("post", "/api/v1/org/create-organisation", { organizationName: "Super Org", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  const superOrg = String(mine.body.data?.organization_id);
  assert.equal((await asSa("put", `/api/v1/organization/${superOrg}`, { tagline: "Anything" })).status, 200);
});
