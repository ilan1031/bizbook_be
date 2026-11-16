// Outgoing webhooks: signed, filtered by event, safe addresses only.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const crypto = require("crypto");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_webhooks$2");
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
const hooks = require("../../helpers/webhooks");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let receiver;
let port;
let status = 200;
const received = [];
const IP = "10.9.0.6";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

test.before(async () => {
  receiver = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.statusCode = status;
      res.end("ok");
    });
  });
  await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
  port = receiver.address().port;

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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Hook Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  receiver.close();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("addresses are checked: https only, and nothing private", async () => {
  assert.equal(await hooks.checkUrl("https://example.com/hook").then((e) => (e && /found/.test(e) ? null : e)), null, "a public https address is fine (or merely unreachable here)");
  assert.match(await hooks.checkUrl("http://example.com/hook"), /https/);
  assert.match(await hooks.checkUrl("not a url"), /full web address/);
  assert.match(await hooks.checkUrl("https://user:pw@example.com/"), /username/);
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) assert.equal(hooks.isPrivateIp(ip), true, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) assert.equal(hooks.isPrivateIp(ip), false, ip);
  assert.match(await hooks.checkUrl("https://127.0.0.1/hook"), /private/);
  assert.match(await hooks.checkUrl("https://[::1]/hook"), /private/);
  const r = await call("post", "/api/v1/webhooks", { org_id: org, webhook_url: "https://169.254.169.254/latest", events: ["*"] });
  assert.equal(r.status, 400);
});

test("events are validated", async () => {
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
  const url = `http://127.0.0.1:${port}/hook`;
  for (const events of [[], ["nonsense"], ["invoices.explode"], ["spaceship.create"], "invoices.create", [`invoices.create`, 5]]) {
    assert.equal((await call("post", "/api/v1/webhooks", { org_id: org, webhook_url: url, events })).status, 400, JSON.stringify(events));
  }
  assert.equal((await call("post", "/api/v1/webhooks", { org_id: org, webhook_url: "ftp://x", events: ["*"] })).status, 400);
});

test("a change is announced, signed, and only to endpoints that asked for it", async () => {
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
  const url = `http://127.0.0.1:${port}/hook`;
  const made = await call("post", "/api/v1/webhooks", { org_id: org, webhook_url: url, events: ["cheques.create"] });
  assert.equal(made.status, 201, made.text);
  const secret = made.body.data.secret;
  assert.match(secret, /^whsec_/);
  const listed = await call("get", `/api/v1/webhooks?org_id=${org}`);
  assert.equal(JSON.stringify(listed.body.data).includes(secret), false, "the secret is never listed");
  assert.ok(listed.body.available_events.includes("invoices.create"));

  received.length = 0;
  // An unrelated change: not asked for.
  await call("post", "/api/v1/org/exchange-rates", { org_id: org });
  const chq = await call("post", "/api/v1/cheques", { org_id: org, direction: "received", party: "Hook Buyer", cheque_number: "123456", bank: "HDFC", amount: 1000, cheque_date: new Date().toISOString().slice(0, 10) });
  assert.equal(chq.status, 201, chq.text);
  assert.ok(await until(() => received.length >= 1), "delivery arrived");
  const got = received[0];
  const payload = JSON.parse(got.body);
  assert.equal(payload.event, "cheques.create");
  assert.equal(payload.organization_id, org);
  assert.equal(payload.path, "/api/v1/cheques");
  assert.ok(payload.id && payload.occurred_at);
  assert.equal(JSON.stringify(payload).includes("Hook Buyer"), false, "no document data in the message");
  const expected = `sha256=${crypto.createHmac("sha256", secret).update(got.body).digest("hex")}`;
  assert.equal(got.headers["x-bizbooks-signature"], expected);
  assert.equal(got.headers["x-bizbooks-event"], "cheques.create");

  const before = received.length;
  const patch = await call("patch", `/api/v1/cheques/${chq.body.data._id}`, { org_id: org, note: "n" });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(received.length, before, `cheques.edit (${patch.status}) was not subscribed`);
  const failed = await call("post", "/api/v1/cheques", { org_id: org, direction: "received", party: "", cheque_number: "1" });
  assert.equal(failed.status, 400);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(received.length, before, "a refused change announces nothing");

  const deliveries = await call("get", `/api/v1/webhooks/${made.body.data._id}/deliveries?org_id=${org}`);
  assert.equal(deliveries.body.data[0].ok, true);
  assert.equal(deliveries.body.data[0].status_code, 200);
});

test("a test ping reports the result, and a receiver that keeps failing is switched off", async () => {
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
  const url = `http://127.0.0.1:${port}/hook`;
  const made = await call("post", "/api/v1/webhooks", { org_id: org, webhook_url: url, events: ["*"] });
  const id = made.body.data._id;
  status = 200;
  const ok = await call("post", `/api/v1/webhooks/${id}/test`, { org_id: org });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.ok, true);
  assert.equal(JSON.parse(received.at(-1).body).event, "ping");

  status = 500;
  for (let i = 0; i < hooks.MAX_FAILURES; i++) assert.equal((await call("post", `/api/v1/webhooks/${id}/test`, { org_id: org })).body.data.ok, false);
  const row = await mongoose.model("WebhookEndpoint").findById(id).lean();
  assert.equal(row.active, false, "switched off after repeated failures");
  assert.match(row.last_status, /500/);
  status = 200;
  const back = await call("patch", `/api/v1/webhooks/${id}`, { org_id: org, active: true });
  assert.equal(back.body.data.failures, 0);
  assert.equal((await call("delete", `/api/v1/webhooks/${id}?org_id=${org}`)).status, 200);
  assert.equal((await call("post", `/api/v1/webhooks/${id}/test`, { org_id: org })).status, 404);
});

test("the page permission controls who manages webhooks", () => {
  const only = (a) => ({ role: "user", permissions: { webhooks: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/webhooks"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "POST", "/api/v1/webhooks"));
  assert.equal(rbac.checkApiAccess(only(["view", "edit"]), "PATCH", "/api/v1/webhooks/x"), null);
  assert.ok(rbac.checkApiAccess({ role: "user", permissions: { invoices: ["view"] } }, "GET", "/api/v1/webhooks"));
});
