// App tour: shown on first login, hideable, replayable; steps are filtered to what
// the user may see. Org-details fields each need their own permission.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_devices$2");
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

const realLog = console.log;
console.log = () => {};

let app;
let saToken;
let userToken;
let userId;
let org;
const IP = "10.42.0.1";
const call = (method, url, body, tok = saToken) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
  return body === undefined ? r : r.send(body);
};


const U = { companyName: "Dev Co", email: "dev@test.local", password: "Good@1234", phoneNumber: "9123400077", agreeToTerms: true };
const login = (deviceId, { ua = "Browser/1.0 (Windows)", ip = IP } = {}) =>
  request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", ip).set("User-Agent", ua).set("X-Device-Id", deviceId).send({ email: U.email, password: U.password });
const entries = async () => (await mongoose.model("user").findOne({ email: U.email }).lean()).allowed_ips;
const A = "aaaaaaaaaaaaaaaa0001";
const B = "bbbbbbbbbbbbbbbb0002";
const C = "cccccccccccccccc0003";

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
  const sa = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: "superadmin@test.local", password: "Super@1234" });
  saToken = sa.body.token;
  await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).set("X-Device-Id", A).send(U);
  userId = String((await mongoose.model("user").findOne({ email: U.email }).lean())._id);
  await call("patch", `/api/v1/admin/users/${userId}`, { status: "active", permissions: { home: ["view"] }, ip_limit: 1 });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("the same browser on the same network that lost its id keeps its one slot", async () => {
  await mongoose.model("user").updateOne({ _id: userId }, { $set: { allowed_ips: [] } });
  assert.equal((await login(A)).status, 200, "first device");
  assert.equal((await login(A)).status, 200, "again, same id");
  const again = await login(B);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  const list = await entries();
  assert.equal(list.length, 1, "no second slot was used");
  assert.equal(list[0].device_id, B, "the entry carries the new id");
});

test("a different browser or network is still turned away at the limit", async () => {
  const other = await login(C, { ua: "Another/2.0 (Linux)" });
  assert.equal(other.status, 403);
  assert.equal(other.body.code, "IP_LIMIT_REACHED");
  const elsewhere = await login(C, { ip: "10.42.9.9" });
  assert.equal(elsewhere.status, 403, "same browser, another network");
  assert.equal((await entries()).length, 1);
});

test("two identical computers on one network are never guessed between", async () => {
  await call("patch", `/api/v1/admin/users/${userId}`, { status: "active", ip_limit: 2 });
  await mongoose.model("user").updateOne({ _id: userId }, { $set: { allowed_ips: [
    { ip: IP, device_id: A, user_agent: "Browser/1.0 (Windows)", last_login_at: new Date() },
    { ip: IP, device_id: B, user_agent: "Browser/1.0 (Windows)", last_login_at: new Date() },
  ] } });
  const third = await login(C);
  assert.equal(third.status, 403, "ambiguous: blocked, not a guess");
  assert.equal((await entries()).length, 2);
});

test("a device unused for over a month stops counting", async () => {
  await call("patch", `/api/v1/admin/users/${userId}`, { status: "active", ip_limit: 1 });
  await mongoose.model("user").updateOne({ _id: userId }, { $set: { allowed_ips: [{ ip: "10.42.7.7", device_id: A, user_agent: "Old/1.0", last_login_at: new Date(Date.now() - 31 * 86400000) }] } });
  const fresh = await login(C, { ua: "Another/2.0 (Linux)" });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  const list = await entries();
  assert.equal(list.length, 1);
  assert.equal(list[0].device_id, C, "the stale one was dropped");
  // and one used yesterday still counts
  await mongoose.model("user").updateOne({ _id: userId }, { $set: { allowed_ips: [{ ip: "10.42.7.7", device_id: A, user_agent: "Old/1.0", last_login_at: new Date(Date.now() - 86400000) }] } });
  assert.equal((await login(B, { ua: "Third/3.0" })).status, 403);
});
