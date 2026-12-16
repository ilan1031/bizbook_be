// CRM: leads, deals, stages and the timeline work for a normal user with the
// CRM pages switched on, stay private to the business, and obey page permissions.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_crm$2");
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
const realErr = console.error;
console.log = () => {};
console.error = () => {};

let app;
let saToken;
let token;
let userId;
let org;
const IP = "10.50.0.1";
const call = (method, url, body, tok = token) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
  return body === undefined ? r : r.send(body);
};
const grant = (permissions) => call("patch", `/api/v1/admin/users/${userId}`, { status: "active", permissions }, saToken);
const FULL = { leads: ["view", "create", "edit", "delete", "convert"], deals: ["view", "create", "edit", "delete"] };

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
  const U = { companyName: "CRM Co", email: "crm@test.local", password: "Good@1234", phoneNumber: "9123400001", agreeToTerms: true };
  await request(app).post("/api/v1/user/user-register").set("X-Forwarded-For", IP).send(U);
  userId = String((await mongoose.model("user").findOne({ email: U.email }).lean())._id);
  await grant(FULL);
  const l = await request(app).post("/api/v1/user/user-login").set("X-Forwarded-For", IP).send({ email: U.email, password: U.password });
  token = l.body.token;
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "CRM Org", country: "India", state: "Tamil Nadu", industry_name: "IT" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, o.text);
});

test.after(async () => {
  console.log = realLog;
  console.error = realErr;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("a normal user with the CRM pages can create, search, edit and convert a lead, and see the deal on the board", async () => {
  const made = await call("post", "/api/v1/crm/leads", { organization_id: org, name: "Asha (Retail)", company_name: "Asha Stores", email: "asha@example.com" });
  assert.equal(made.status, 201, made.text);
  const id = made.body.data.lead_id;

  const found = await call("get", `/api/v1/crm/leads?organization_id=${org}&search=${encodeURIComponent("(Retail)")}`);
  assert.equal(found.status, 200, found.text);
  assert.equal(found.body.total, 1);

  const edited = await call("put", "/api/v1/crm/leads", { organization_id: org, lead_id: id, status: "qualified", deleted_at: new Date().toISOString() });
  assert.equal(edited.status, 200, edited.text);
  assert.equal(edited.body.data.status, "qualified");
  assert.equal(edited.body.data.deleted_at, null, "only editable fields change");

  const stages = await call("get", `/api/v1/crm/pipeline-stages?organization_id=${org}`);
  assert.equal(stages.status, 200, stages.text);
  assert.equal(stages.body.data.length, 6);

  const conv = await call("post", `/api/v1/crm/leads/${id}/convert`, { organization_id: org, value: 5000 });
  assert.equal(conv.status, 201, conv.text);
  assert.equal(conv.body.data.stage_id, stages.body.data[0].stage_id, "a converted deal lands in the first stage");
  const deals = await call("get", `/api/v1/crm/deals?organization_id=${org}&status=open`);
  assert.equal(deals.body.total, 1);

  const bad = await call("post", "/api/v1/crm/deals", { organization_id: org, title: "X", stage_id: "ST-nope" });
  assert.equal(bad.status, 400);

  const moved = await call("patch", "/api/v1/crm/deals/stage", { organization_id: org, deal_id: conv.body.data.deal_id, stage_id: stages.body.data[4].stage_id });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.data.status, "won");

  const note = await call("post", "/api/v1/crm/activities", { organization_id: org, entity_type: "deal", entity_id: conv.body.data.deal_id, body: "Called" });
  assert.equal(note.status, 201, note.text);
  const timeline = await call("get", `/api/v1/crm/timeline?organization_id=${org}&entity_type=deal&entity_id=${conv.body.data.deal_id}`);
  assert.equal(timeline.status, 200, timeline.text);
  assert.ok(timeline.body.data.length >= 2);
});

test("CSV import reads the upload and takes the organisation from the query only", async () => {
  const csv = "﻿name,email,phone\nRavi,ravi@example.com,9876500000\nMeena,,9876500001\n,,\n";
  const ok = await request(app).post(`/api/v1/crm/leads/import/csv?organization_id=${org}`).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`).attach("file", Buffer.from(csv), "leads.csv");
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.data.createdCount, 2);
  const noOrg = await request(app).post("/api/v1/crm/leads/import/csv").set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`).field("organization_id", org).attach("file", Buffer.from(csv), "leads.csv");
  assert.equal(noOrg.status, 400);
  const wrongType = await request(app).post(`/api/v1/crm/leads/import/csv?organization_id=${org}`).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`).attach("file", Buffer.from("x"), "leads.exe");
  assert.equal(wrongType.status, 400);
});

test("page permissions: without them the CRM is closed; a leads-only user can't read a deal", async () => {
  await grant({ home: ["view"] });
  assert.equal((await call("get", `/api/v1/crm/leads?organization_id=${org}`)).status, 403);
  assert.equal((await call("get", `/api/v1/crm/deals?organization_id=${org}`)).status, 403);
  await grant({ leads: ["view"] });
  assert.equal((await call("get", `/api/v1/crm/leads?organization_id=${org}`)).status, 200);
  assert.equal((await call("post", "/api/v1/crm/leads", { organization_id: org, name: "No" })).status, 403);
  assert.equal((await call("get", `/api/v1/crm/timeline?organization_id=${org}&entity_type=deal&entity_id=DL-1`)).status, 403);
  await grant(FULL);
});

test("another organisation's CRM is refused", async () => {
  const res = await call("get", "/api/v1/crm/leads?organization_id=1");
  assert.equal(res.status, 403, res.text);
});

test("the CRM pages in the catalog only point at screens that exist", () => {
  for (const key of ["crmKnowledgeBase", "crmAgent"]) assert.equal(rbac.PAGES.find((p) => p.key === key).planned, true);
});
