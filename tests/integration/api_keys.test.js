// API keys: read-only, one organisation, revocable.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_apikeys$2");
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
const rbac = require("../../helpers/rbac");

const realLog = console.log;
console.log = () => {};

let app;
let saToken;
let userToken;
let org;
let org2;
const IP = "10.9.0.5";
const USER = { companyName: "Key Co", email: "key.user@test.local", password: "Good@1234", phoneNumber: "9123456781", agreeToTerms: true };
const call = (method, url, body, tok = userToken, ip = IP) => {
  const r = request(app)[method](url).set("X-Forwarded-For", ip).set("Authorization", `Bearer ${tok}`);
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
  saToken = res.body.token;
  assert.ok(saToken, JSON.stringify(res.body));
  const reg = await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).send(USER);
  assert.equal(reg.status, 201, reg.text);
  const u = await mongoose.model("user").findOne({ email: USER.email }).lean();
  // Same grant call the other access tests use.
  const grant = await call("patch", `/api/v1/admin/users/${u._id}`, { status: "active", permissions: { apiKeys: ["view", "create", "delete"], customers: ["view"], invoices: ["view"] } }, saToken);
  assert.ok([200, 201].includes(grant.status), grant.text);
  const l = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: USER.email, password: USER.password });
  userToken = l.body.token;
  assert.ok(userToken, JSON.stringify(l.body));
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Key Org One", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  const o2 = await call("post", "/api/v1/org/create-organisation", { organizationName: "Key Org Two", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org2 = String(o2.body.data?.organization_id);
  assert.ok(org && org2 && org !== org2, JSON.stringify([o.body, o2.body]));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("a key is made once, works from any address, and only reads its own organisation", async () => {
  assert.equal((await call("post", "/api/v1/api-keys", { org_id: org, name: "x", days: 90 })).status, 400);
  assert.equal((await call("post", "/api/v1/api-keys", { org_id: org, name: "Sheets", days: 7 })).status, 400);
  const made = await call("post", "/api/v1/api-keys", { org_id: org, name: "Google Sheets", days: 90 });
  assert.equal(made.status, 201, made.text);
  const key = made.body.data.key;
  assert.ok(key.length > 40);

  const list = await call("get", `/api/v1/api-keys?org_id=${org}`);
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].status, "active");
  assert.equal(JSON.stringify(list.body).includes(key), false, "the key itself is never listed again");

  const read = await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, key, "203.0.113.9");
  assert.equal(read.status, 200, read.text);
  assert.equal((await call("get", `/api/v1/invoices`, undefined, key, "203.0.113.9")).status, 400, "an organisation is required");
  assert.equal((await call("get", `/api/v1/invoices?organization_id=${org2}`, undefined, key, "203.0.113.9")).status, 403, "another organisation of the same owner");
  const write = await call("post", `/api/v1/invoices?organization_id=${org}`, {}, key, "203.0.113.9");
  assert.equal(write.status, 403);
  assert.equal(write.body.code, "API_KEY_READ_ONLY");
  assert.equal((await call("post", "/api/v1/api-keys", { org_id: org, name: "Sneaky", days: 30 }, key, "203.0.113.9")).status, 403, "keys cannot make keys");
  assert.equal((await call("get", `/api/v1/api-keys?org_id=${org}`, undefined, key, "203.0.113.9")).status, 403);
  assert.equal((await call("get", `/api/v1/bills/get-bills?org_id=${org}`, undefined, key, "203.0.113.9")).status, 403, "bills are not granted to this account");
  assert.ok((await mongoose.model("ApiKey").findOne({}).lean()).last_used_at);
});

test("a revoked key stops working at once, and a forged one is refused", async () => {
  const made = await call("post", "/api/v1/api-keys", { org_id: org, name: "Temp", days: 30 });
  const key = made.body.data.key;
  assert.equal((await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, key, "203.0.113.9")).status, 200);
  assert.equal((await call("delete", `/api/v1/api-keys/${made.body.data._id}?org_id=${org}`)).status, 200);
  assert.equal((await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, key, "203.0.113.9")).status, 401);
  assert.equal((await call("delete", `/api/v1/api-keys/${made.body.data._id}?org_id=${org}`)).status, 404, "already revoked");

  const jwt = require("jsonwebtoken");
  const u = await mongoose.model("user").findOne({ email: USER.email }).lean();
  const forged = jwt.sign({ userId: String(u._id), role: "admin", api_key: "doesnotexist", api_org: org }, process.env.JWT_SECRET, { expiresIn: "1d" });
  assert.equal((await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, forged, "203.0.113.9")).status, 401);
});

test("a password change ends every key, and a superadmin cannot have one", async () => {
  const made = await call("post", "/api/v1/api-keys", { org_id: org, name: "Old", days: 30 });
  const key = made.body.data.key;
  await mongoose.model("user").updateOne({ email: USER.email }, { $set: { password_changed_at: new Date(Date.now() + 5000) } });
  assert.equal((await call("get", `/api/v1/invoices?organization_id=${org}`, undefined, key, "203.0.113.9")).status, 401);
  const sa = await call("post", "/api/v1/api-keys", { org_id: org, name: "Boss", days: 30 }, saToken);
  assert.equal(sa.status, 403);
});

test("the page permission controls who manages keys", () => {
  const only = (a) => ({ role: "user", permissions: { apiKeys: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/api-keys"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "POST", "/api/v1/api-keys"));
  assert.equal(rbac.checkApiAccess(only(["view", "delete"]), "DELETE", "/api/v1/api-keys/abc"), null);
});
