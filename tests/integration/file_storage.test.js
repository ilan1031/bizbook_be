const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_filestore$2");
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
let bToken;
let org;
let org2;
const IP = "10.9.0.7";
const USER = { companyName: "Key Co", email: "files.a@test.local", password: "Good@1234", phoneNumber: "9123456783", agreeToTerms: true };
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
  const B = { companyName: "Files B", email: "files.b@test.local", password: "Good@1234", phoneNumber: "9123456784", agreeToTerms: true };
  await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).send(B);
  const ub = await mongoose.model("user").findOne({ email: B.email }).lean();
  await call("patch", `/api/v1/admin/users/${ub._id}`, { status: "active", permissions: { customers: ["view"] } }, saToken);
  const lb = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: B.email, password: B.password });
  bToken = lb.body.token;
  assert.ok(bToken, JSON.stringify(lb.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});



const fs = require("fs");
const path = require("path");
const fileLinks = require("../../helpers/fileLinks");
const fileStore = require("../../helpers/fileStore");

const put = (rel, text = "doc") => {
  const full = path.join(fileLinks.ROOT, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  return full;
};
const link = (rel, tok) => call("get", `/api/v1/files/link?path=${encodeURIComponent(rel)}`, undefined, tok);

test("a file goes to ImageKit as a private file, is removed from disk, and only its owner gets a link", async () => {
  process.env.IMAGEKIT_PUBLIC_KEY = "pub";
  process.env.IMAGEKIT_PRIVATE_KEY = "priv";
  process.env.IMAGEKIT_URL_ENDPOINT = "https://ik.example.com/acct";
  const calls = [];
  fileStore.useClient({
    upload: async (o) => calls.push(o),
    url: ({ path: p, signed, expireSeconds }) => `https://ik.example.com/acct${p}?signed=${signed}&e=${expireSeconds}`,
  });
  try {
    const rel = `invoice/store-${Date.now()}.pdf`;
    const full = put(rel, "pdf bytes");
    const owner = String((await mongoose.model("user").findOne({ email: USER.email }).lean())._id);
    await fileStore.received({ res: { locals: { user_id: owner } } }, { path: full });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].isPrivateFile, true);
    assert.equal(calls[0].useUniqueFileName, false);
    assert.equal(calls[0].fileName, path.basename(rel));
    assert.equal(calls[0].folder, "/bizbooks/uploads/invoice");
    assert.equal(fs.existsSync(full), false, "no copy left on the server's disk");

    const mine = await link(rel, userToken);
    assert.equal(mine.status, 200, mine.text);
    assert.match(mine.body.data.url, /^https:\/\/ik\.example\.com\/acct\/bizbooks\/uploads\/invoice\/store-.*signed=true/);
    assert.equal((await link(rel, bToken)).status, 404, "another business gets nothing");
    assert.equal((await link(rel, saToken)).status, 200, "the superadmin can");
  } finally {
    fileStore.useClient(null);
    delete process.env.IMAGEKIT_PUBLIC_KEY;
    delete process.env.IMAGEKIT_PRIVATE_KEY;
    delete process.env.IMAGEKIT_URL_ENDPOINT;
  }
});

test("when ImageKit fails the file stays on disk and is still served to its owner only", async () => {
  process.env.IMAGEKIT_PUBLIC_KEY = "pub";
  process.env.IMAGEKIT_PRIVATE_KEY = "priv";
  process.env.IMAGEKIT_URL_ENDPOINT = "https://ik.example.com/acct";
  fileStore.useClient({ upload: async () => { throw new Error("down"); }, url: () => "x" });
  const realErr = console.error;
  console.error = () => {};
  try {
    const rel = `quotation/keep-${Date.now()}.pdf`;
    const full = put(rel);
    const owner = String((await mongoose.model("user").findOne({ email: USER.email }).lean())._id);
    await fileStore.received({ res: { locals: { user_id: owner } } }, { path: full });
    assert.equal(fs.existsSync(full), true, "kept");
    const mine = await link(rel, userToken);
    assert.equal(mine.status, 200, mine.text);
    assert.match(mine.body.data.url, /^\/uploads\/quotation\//);
    assert.equal((await link(rel, bToken)).status, 404);
    fs.rmSync(full, { force: true });
  } finally {
    console.error = realErr;
    fileStore.useClient(null);
    delete process.env.IMAGEKIT_PUBLIC_KEY;
    delete process.env.IMAGEKIT_PRIVATE_KEY;
    delete process.env.IMAGEKIT_URL_ENDPOINT;
  }
});

test("a file uploaded before owners were recorded belongs to whoever's record mentions it", async () => {
  const owner = await mongoose.model("user").findOne({ email: USER.email }).lean();
  const name = `legacy-${Date.now()}.png`;
  const rel = `invoice/${name}`;
  const full = put(rel);
  try {
    assert.equal((await link(rel, userToken)).status, 404, "nobody's record mentions it yet");
    await mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: owner._id, invoice_id: "LEG-1", invoice_number: "LEG-1", customer_id: "C", date: "2026-01-01", status: "draft", total: 1, balance: 1, documents: name });
    assert.equal((await link(rel, userToken)).status, 200);
    assert.equal((await link(rel, bToken)).status, 404);
  } finally {
    fs.rmSync(full, { force: true });
  }
});

test("data-protection requests: ask, see only your own, and the superadmin answers", async () => {
  const none = await call("post", "/api/v1/privacy/requests", { type: "nonsense" });
  assert.equal(none.status, 400);
  assert.equal((await call("post", "/api/v1/privacy/requests", { type: "erasure", note: "x" })).status, 400, "say what to erase");
  const made = await call("post", "/api/v1/privacy/requests", { type: "access", note: "All of it" });
  assert.equal(made.status, 201, made.text);
  assert.equal((await call("post", "/api/v1/privacy/requests", { type: "access" })).status, 400, "one open request of a kind");
  assert.equal((await call("get", "/api/v1/privacy/requests")).body.data.length, 1);
  assert.equal((await call("get", "/api/v1/privacy/requests", undefined, bToken)).body.data.length, 0, "not someone else's");
  assert.equal((await call("get", "/api/v1/admin/privacy-requests")).status, 403, "users can't see the queue");
  const queue = await call("get", "/api/v1/admin/privacy-requests?status=open", undefined, saToken);
  assert.equal(queue.status, 200, queue.text);
  const id = queue.body.data[0]._id;
  assert.equal((await call("patch", `/api/v1/admin/privacy-requests/${id}`, { status: "done" }, saToken)).status, 400, "a reply is needed");
  const done = await call("patch", `/api/v1/admin/privacy-requests/${id}`, { status: "done", response: "Export sent." }, saToken);
  assert.equal(done.status, 200, done.text);
  assert.ok(done.body.data.closed_at);
});

test("the export holds your records, never anyone else's and never a secret", async () => {
  const mine = await call("get", "/api/v1/privacy/export");
  assert.equal(mine.status, 200, mine.text.slice(0, 200));
  assert.equal(mine.body.account.email, USER.email);
  assert.ok(Object.keys(mine.body.data).length > 0);
  assert.equal(/"password"|"login_otp"|"allowed_ips"/.test(mine.text), false);
  assert.equal(mine.text.includes("files.b@test.local"), false);
});
