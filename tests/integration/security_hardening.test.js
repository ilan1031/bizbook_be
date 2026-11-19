// Sign-in, token, input, file and header hardening.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_hardening$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "true";
process.env.LOGIN_OTP_MODE = "every_login";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
process.env.AUTH_RATE_LIMIT_MAX = "100000";
process.env.LOGIN_LOCK_MAX = "3";
// A developer's own .env must not switch real file storage on for these tests.
for (const k of ["IMAGEKIT_PUBLIC_KEY", "IMAGEKIT_PRIVATE_KEY", "IMAGEKIT_URL_ENDPOINT"]) process.env[k] = "";

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const fileLinks = require("../../helpers/fileLinks");
const { originMatchers, isOriginAllowed } = require("../../helpers/hostingConfig");

const realLog = console.log;
const realWarn = console.warn;
console.log = () => {};
console.warn = () => {};

let app;
let adminId;
let session; // a real signed-in session, made through the sign-in code step
const IP = "10.40.0.1";
const call = (method, url, { token, body, ip = IP, headers = {} } = {}) => {
  let r = request(app)[method](url).set("X-Forwarded-For", ip);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  if (token) r = r.set("Authorization", `Bearer ${token}`);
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
  adminId = String((await mongoose.model("user").findOne({ role: "superadmin" }).lean())._id);
  session = jwt.sign({ userId: adminId, role: "admin", iat_ms: Date.now() }, process.env.JWT_SECRET, { expiresIn: "1h" });
});

test.after(async () => {
  console.log = realLog;
  console.warn = realWarn;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("the half-signed-in token from the sign-in code step is not a session", async () => {
  const step1 = await call("post", "/api/v1/user/user-login", { body: { email: "superadmin@test.local", password: "Super@1234" } });
  assert.equal(step1.status, 200, step1.text);
  const pending = step1.body.otp_session;
  assert.ok(pending, "the first step hands out a pending token: " + step1.text);
  assert.equal(step1.body.token, undefined, "and no session yet");
  const res = await call("get", "/api/v1/org/templates", { token: pending });
  assert.equal(res.status, 401, "the pending token must not open the API");
  // Neither may other short-lived tokens signed with the same secret.
  for (const claims of [{ userId: adminId }, { userId: adminId, purpose: "anything", role: "admin" }, { sub: adminId, purpose: "invite" }, { userId: adminId, role: "superuser" }]) {
    const t = jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: "5m" });
    assert.equal((await call("get", "/api/v1/org/templates", { token: t })).status, 401, JSON.stringify(claims));
  }
  assert.notEqual((await call("get", "/api/v1/org/templates", { token: session })).status, 401, "a real session still works");
});

test("a token signed any other way is refused", async () => {
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url") + "." + Buffer.from(JSON.stringify({ userId: adminId, role: "admin" })).toString("base64url") + ".";
  assert.equal((await call("get", "/api/v1/org/templates", { token: none })).status, 401);
  const wrong = jwt.sign({ userId: adminId, role: "admin" }, "another-secret-0123456789", { expiresIn: "1h" });
  assert.equal((await call("get", "/api/v1/org/templates", { token: wrong })).status, 401);
  const hs512 = jwt.sign({ userId: adminId, role: "admin" }, process.env.JWT_SECRET, { expiresIn: "1h", algorithm: "HS512" });
  assert.equal((await call("get", "/api/v1/org/templates", { token: hs512 })).status, 401);
});

test("database operators in any input are refused, not run", async () => {
  const login = await call("post", "/api/v1/user/user-login", { body: { email: { $ne: null }, password: { $ne: null } } });
  assert.equal(login.status, 400, login.text);
  assert.equal(login.body.token, undefined);
  assert.equal((await call("get", "/api/v1/org/templates?org_id[$ne]=1", { token: session })).status, 400);
  assert.equal((await call("post", "/api/v1/contact", { token: session, body: { contact_name: "x", nested: { deep: [{ $where: "1" }] } } })).status, 400);
  const proto = await call("post", "/api/v1/contact", { token: session, body: JSON.parse('{"__proto__": {"admin": true}}') });
  assert.equal(proto.status, 400);
});

test("wrong passwords lock the sign-in name, whether or not the account exists", async () => {
  for (const email of ["superadmin@test.local", "nobody@test.local"]) {
    for (let i = 0; i < 3; i++) assert.equal((await call("post", "/api/v1/user/user-login", { body: { email, password: "Wrong@1234" } })).status, 400);
    const locked = await call("post", "/api/v1/user/user-login", { body: { email, password: "Wrong@1234" } });
    assert.equal(locked.status, 429, email);
    assert.equal(locked.body.code, "ACCOUNT_LOCKED");
    // The right password doesn't get past the lock either, and the lock says nothing about the account.
    const right = await call("post", "/api/v1/user/user-login", { body: { email, password: "Super@1234" } });
    assert.equal(right.status, 429, email);
  }
  // Another device or address doesn't skip it.
  assert.equal((await call("post", "/api/v1/user/user-login", { ip: "10.40.9.9", body: { email: "superadmin@test.local", password: "Super@1234" } })).status, 429);
  // The lock ends by itself.
  await mongoose.model("LoginAttempt").updateMany({}, { $set: { locked_until: new Date(Date.now() - 1000) } });
  assert.equal((await call("post", "/api/v1/user/user-login", { body: { email: "superadmin@test.local", password: "Super@1234" } })).status, 200);
});

test("files are private: only a fresh signed link opens one", async () => {
  const dir = path.join(fileLinks.ROOT, "invoice");
  fs.mkdirSync(dir, { recursive: true });
  const name = `hardening-${Date.now()}.txt`;
  fs.writeFileSync(path.join(dir, name), "private invoice");
  try {
    assert.equal((await call("get", `/uploads/invoice/${name}`)).status, 403, "no link");
    assert.equal((await call("get", `/uploads/invoice/${name}?exp=9999999999&sig=${"a".repeat(64)}`)).status, 403, "made-up signature");
    assert.equal((await call("get", `/api/v1/files/link?path=invoice/${name}`)).status, 401, "making a link needs a sign-in");

    const made = await call("get", `/api/v1/files/link?path=uploads/invoice/${name}`, { token: session });
    assert.equal(made.status, 200, made.text);
    const opened = await call("get", made.body.data.url);
    assert.equal(opened.status, 200);
    assert.equal(opened.text, "private invoice");
    assert.equal(opened.headers["x-content-type-options"], "nosniff");

    // The link is for that file only, and runs out.
    const other = `other-${Date.now()}.txt`;
    fs.writeFileSync(path.join(dir, other), "someone else's");
    try {
      const query = made.body.data.url.split("?")[1];
      assert.equal((await call("get", `/uploads/invoice/${other}?${query}`)).status, 403, "a link for another file");
      const stale = fileLinks.sign(`invoice/${name}`, Date.now() - 3600 * 1000);
      assert.equal((await call("get", stale.url)).status, 403, "expired");
    } finally {
      fs.rmSync(path.join(dir, other), { force: true });
    }

    for (const bad of ["../package.json", "invoice/../../package.json", "%2e%2e/package.json", "invoice/nope.txt", ""]) {
      assert.equal((await call("get", `/api/v1/files/link?path=${bad}`, { token: session })).status, 404, bad);
    }
    assert.equal(fileLinks.relOf("../../etc/passwd"), null);
    assert.equal(fileLinks.relOf("invoice/..%2f..%2fapp.js"), null);
  } finally {
    fs.rmSync(path.join(dir, name), { force: true });
  }
});

test("browsers are told to keep nothing and load nothing from elsewhere", async () => {
  const res = await call("get", "/api-health");
  assert.equal(res.headers["x-powered-by"], undefined);
  const api = await call("get", "/api/v1/org/templates", { token: session });
  assert.equal(api.headers["x-content-type-options"], "nosniff");
  assert.equal(api.headers["x-frame-options"], "SAMEORIGIN");
  assert.match(api.headers["content-security-policy"], /default-src 'none'/);
  assert.match(api.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(api.headers["cache-control"], "no-store");
});

test("only the app's own origins may call the API from a browser", () => {
  const prod = originMatchers({ NODE_ENV: "production", FRONTEND_URL: "https://app.example.com, https://*.preview.example.com" });
  assert.equal(isOriginAllowed("https://app.example.com", prod), true);
  assert.equal(isOriginAllowed("https://pr-4.preview.example.com", prod), true);
  assert.equal(isOriginAllowed("http://localhost:3000", prod), false, "no developer origin in production");
  assert.equal(isOriginAllowed("https://evil.example.com", prod), false);
  assert.equal(isOriginAllowed("https://app.example.com.evil.com", prod), false);
  assert.equal(isOriginAllowed("https://x.y.preview.example.com", prod), false, "a wildcard covers one label");
  assert.equal(isOriginAllowed("http://localhost:3000", originMatchers({ NODE_ENV: "development" })), true);
});

test("a browser from a stranger's site is not given the API's answers", async () => {
  const res = await call("get", "/api-health", { headers: { Origin: "https://evil.example.com" } });
  assert.equal(res.headers["access-control-allow-origin"], undefined);
  const pre = await call("options", "/api/v1/org/templates", { headers: { Origin: "https://evil.example.com", "Access-Control-Request-Method": "GET" } });
  assert.equal(pre.headers["access-control-allow-origin"], undefined);
});

test("long errors never reach the caller", async () => {
  const res = await call("get", "/api/v1/no-such-route", { token: session });
  assert.equal(res.status, 404);
  assert.deepEqual(Object.keys(res.body).sort(), ["message", "status"]);
});

test("a value the database can't use is a 400, not a server error", async () => {
  const res = await call("get", "/api/v1/employee/not-an-id?org_id=1", { token: session });
  assert.ok(res.status >= 400 && res.status < 500, `${res.status} ${res.text}`);
});
