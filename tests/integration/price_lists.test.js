// Price lists: customer-specific rates.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_pricelists$2");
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
let token;
let org;
let adminId;
const IP = "10.9.1.7";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const item = {};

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
  adminId = (await mongoose.model("user").findOne({ role: "superadmin" }).lean())._id;
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Price Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  const C = mongoose.model("Contact");
  for (const [id, name] of [["CU-P1", "Dealer One"], ["CU-P2", "Dealer Two"], ["CU-P3", "Walk In"]]) await C.create({ contact_id: id, organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: name });
  for (const [key, name, rate] of [["a", "Microconcrete", 1000], ["b", "Sealer", 400]]) {
    const r = await call("post", "/api/v1/items/newitems", { organization_id: org, item_type: "goods", can_be_sold: true, track_inventory: false, name, item_name: name, rate });
    assert.ok(r.status < 300, r.text);
    item[key] = await mongoose.model("Item").findOne({ organization_id: org, name }).lean();
  }
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const list = (b = {}) => call("post", "/api/v1/price-lists", { org_id: org, name: "Dealer prices", percent: -10, items: [{ item_id: item.b.item_id, rate: 350 }], ...b });
const rate = (customer, it) => call("get", `/api/v1/price-lists/rate?org_id=${org}&customer_id=${customer}&item_id=${it.item_id}`);
let id;

test("lists are checked", async () => {
  for (const bad of [{ name: "x" }, { percent: -91 }, { percent: 501 }, { percent: "abc" }, { items: [{ item_id: "NOPE", rate: 1 }] }, { items: [{ item_id: item.a.item_id, rate: -1 }] }, { items: [{ item_id: item.a.item_id, rate: "1.234" }] }, { items: [{ item_id: item.a.item_id, rate: 1 }, { item_id: item.a.item_id, rate: 2 }] }]) {
    assert.equal((await list(bad)).status, 400, JSON.stringify(bad));
  }
  const ok = await list();
  assert.equal(ok.status, 201, ok.text);
  id = ok.body.data._id;
  assert.equal((await list({ name: "dealer PRICES" })).status, 400, "the same name in another case");
});

test("customers are put on a list, and only one list each", async () => {
  const put = (listId, ids) => call("put", `/api/v1/price-lists/${listId}/customers`, { org_id: org, customer_ids: ids });
  assert.equal((await put(id, ["CU-P1", "NOPE"])).status, 400, "not a customer of this business");
  assert.equal((await put(id, ["CU-P1", "CU-P2"])).status, 200);
  const other = await list({ name: "Premium", percent: 5, items: [] });
  assert.equal((await put(other.body.data._id, ["CU-P2"])).status, 200);
  const lists = (await call("get", `/api/v1/price-lists?org_id=${org}`)).body.data;
  assert.deepEqual(lists.find((l) => l.name === "Dealer prices").customer_ids, ["CU-P1"], "Dealer Two moved to the other list");
  assert.deepEqual(lists.find((l) => l.name === "Premium").customer_ids, ["CU-P2"]);
});

test("the rate is the list's own rate, else the item's rate moved by the percent, else the item's rate", async () => {
  const own = (await rate("CU-P1", item.b)).body.data;
  assert.deepEqual([own.rate, own.source, own.price_list], [350, "price_list", "Dealer prices"]);
  const moved = (await rate("CU-P1", item.a)).body.data;
  assert.deepEqual([moved.rate, moved.base_rate, moved.source], [900, 1000, "price_list"]);
  assert.equal((await rate("CU-P2", item.a)).body.data.rate, 1050, "the Premium list adds 5%");
  const plain = (await rate("CU-P3", item.a)).body.data;
  assert.deepEqual([plain.rate, plain.source], [1000, "item"], "no list, the normal rate");
  assert.equal((await rate("", item.a)).body.data.rate, 1000);
  assert.equal((await call("get", `/api/v1/price-lists/rate?org_id=${org}&customer_id=CU-P1&item_id=NOPE`)).status, 404);
});

test("a switched-off list is ignored, and a deleted one goes", async () => {
  assert.equal((await call("patch", `/api/v1/price-lists/${id}`, { org_id: org, active: false })).status, 200);
  assert.equal((await rate("CU-P1", item.a)).body.data.rate, 1000);
  assert.equal((await call("patch", `/api/v1/price-lists/${id}`, { org_id: org, active: true, percent: -20, items: [] })).status, 200);
  assert.equal((await rate("CU-P1", item.a)).body.data.rate, 800);
  assert.equal((await call("delete", `/api/v1/price-lists/${id}?org_id=${org}`)).status, 200);
  assert.equal((await rate("CU-P1", item.a)).body.data.rate, 1000);
});

test("anyone who writes sales documents can read a rate, but managing lists is its own permission", () => {
  const as = (perms) => ({ role: "user", permissions: perms });
  assert.equal(rbac.checkApiAccess(as({ invoices: ["view", "create"] }), "GET", "/api/v1/price-lists/rate"), null);
  assert.equal(rbac.checkApiAccess(as({ quotes: ["view"] }), "GET", "/api/v1/price-lists/rate"), null);
  assert.ok(rbac.checkApiAccess(as({ invoices: ["view", "create"] }), "GET", "/api/v1/price-lists"));
  assert.ok(rbac.checkApiAccess(as({ bills: ["view"] }), "GET", "/api/v1/price-lists/rate"));
  assert.equal(rbac.checkApiAccess(as({ priceLists: ["view", "edit"] }), "PUT", "/api/v1/price-lists/x/customers"), null);
  assert.ok(rbac.checkApiAccess(as({ priceLists: ["view"] }), "POST", "/api/v1/price-lists"));
});
