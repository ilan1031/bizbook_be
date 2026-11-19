const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_masking$2");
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
const IP = "10.9.0.6";
const USER = { companyName: "Key Co", email: "mask.user@test.local", password: "Good@1234", phoneNumber: "9123456782", agreeToTerms: true };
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


const { maskValue, maskDeep, dropMasked } = require("../../middleware/maskData");
const FULL_PHONE = "9876543210";

test("masking keeps the last few characters and nothing else", () => {
  assert.equal(maskValue("ABCDE1234F", 4), "\u2022".repeat(6) + "234F");
  assert.equal(maskValue("1234", 4), "\u2022\u2022\u2022\u2022");
  assert.equal(maskValue("", 4), "");
  const out = maskDeep({ name: "A", pan: "ABCDE1234F", nested: [{ account_number: "123456789012", phone: "9876543210" }], total: 5, when: new Date(0) });
  assert.equal(out.name, "A");
  assert.equal(out.total, 5);
  assert.ok(!JSON.stringify(out).includes("ABCDE1234F") && !JSON.stringify(out).includes("123456789012") && !JSON.stringify(out).includes("9876543210"));
  assert.ok(out.nested[0].account_number.endsWith("9012"));
});

test("a masked value that comes back in a form is dropped, so it never overwrites the real one", () => {
  const body = { pan: "\u2022\u2022\u2022\u2022\u2022\u2022234F", phone: "9000000000", lines: [{ account_number: "\u2022\u2022\u20229012", note: "x" }] };
  dropMasked(body);
  assert.equal("pan" in body, false);
  assert.equal(body.phone, "9000000000");
  assert.equal("account_number" in body.lines[0], false);
  assert.equal(body.lines[0].note, "x");
});

test("the owner sees full details; an API key gets them masked by the server", async () => {
  const owner = await mongoose.model("user").findOneAndUpdate({ email: USER.email }, { $set: { "permissions.customers": ["view", "create", "edit", "delete"] } }, { new: true }).lean();
  const id = "CU-MASK1";
  await mongoose.model("Contact").create({ contact_id: id, organization_id: org, admin_id: owner._id, contact_type: "Customer", contact_name: "Masked Buyer", phone: FULL_PHONE });
  const mine = await call("get", `/api/v1/contact/${id}?organization_id=${org}`);
  assert.equal(mine.status, 200, mine.text);
  assert.ok(mine.text.includes(FULL_PHONE), "the owner sees the whole number");
  const key = (await call("post", "/api/v1/api-keys", { org_id: org, name: "Reader", days: 30 })).body.data.key;
  const theirs = await call("get", `/api/v1/contact/${id}?organization_id=${org}`, undefined, key, "203.0.113.9");
  assert.equal(theirs.status, 200, theirs.text);
  assert.ok(theirs.text.includes("Masked Buyer"), "the rest of the record is there");
  assert.equal(theirs.text.includes(FULL_PHONE), false, "the full number never leaves the server");
  assert.ok(theirs.text.includes("\u2022") || theirs.text.includes("\u2022"));
});
