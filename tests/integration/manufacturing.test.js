// Manufacturing: bills of materials and builds that move stock.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_manufacturing$2");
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
const dayjs = require("dayjs");
const rbac = require("../../helpers/rbac");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
const IP = "10.9.1.5";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const today = () => dayjs().format("YYYY-MM-DD");
const newItem = async (name, extra = {}) => {
  const r = await call("post", "/api/v1/items/newitems", { organization_id: org, item_type: "goods", can_be_sold: true, can_be_purchased: true, track_inventory: true, valuation_method: "average", name, item_name: name, ...extra });
  assert.ok(r.status < 300, r.text);
  return mongoose.model("Item").findOne({ organization_id: org, name }).lean();
};
const fresh = (id) => mongoose.model("Item").findOne({ item_id: id }).lean();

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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Make Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Manufacturing" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

let frame, glass, screw, service, bomId;

test("a bill of materials is checked against real, stock-tracked items", async () => {
  frame = await newItem("Wooden Frame", { opening_stock: 0, opening_stock_rate: 0 });
  glass = await newItem("Glass Pane", { opening_stock: 10, opening_stock_rate: 100 });
  screw = await newItem("Screw Pack", { opening_stock: 100, opening_stock_rate: 2 });
  service = await newItem("Assembly Labour", { item_type: "service", track_inventory: false });
  const make = (b) => call("post", "/api/v1/manufacturing/boms", { org_id: org, name: "Framed Picture", item_id: frame.item_id, components: [{ item_id: glass.item_id, quantity: 1 }, { item_id: screw.item_id, quantity: 4 }], ...b });
  for (const bad of [{ name: "x" }, { components: [] }, { item_id: "NOPE" }, { components: [{ item_id: "NOPE", quantity: 1 }] }, { components: [{ item_id: glass.item_id, quantity: 0 }] }, { components: [{ item_id: glass.item_id, quantity: 1.00001 }] },
    { components: [{ item_id: service.item_id, quantity: 1 }] }, { components: [{ item_id: glass.item_id, quantity: 1 }, { item_id: glass.item_id, quantity: 2 }] }, { components: [{ item_id: frame.item_id, quantity: 1 }] }, { item_id: service.item_id }]) {
    assert.equal((await make(bad)).status, 400, JSON.stringify(bad));
  }
  const ok = await make();
  assert.equal(ok.status, 201, ok.text);
  bomId = ok.body.data._id;
  assert.equal((await make()).status, 400, "same name twice");
  assert.equal((await call("get", `/api/v1/manufacturing/boms?org_id=${org}`)).body.data[0].builds, 0);
});

test("a build uses up the parts, adds the finished goods and costs them from the parts", async () => {
  const build = (b) => call("post", `/api/v1/manufacturing/boms/${bomId}/build`, { org_id: org, quantity: 3, date: today(), ...b });
  for (const bad of [{ quantity: 0 }, { quantity: "3" }, { date: "2026-02-30" }, { date: dayjs().add(2, "day").format("YYYY-MM-DD") }]) assert.equal((await build(bad)).status, 400, JSON.stringify(bad));
  const short = await build({ quantity: 11 });
  assert.equal(short.status, 400);
  assert.match(short.body.message, /Glass Pane \(need 11, have 10\)/);
  const done = await build();
  assert.equal(done.status, 201, done.text);
  assert.match(done.body.data.assembly_number, /^ASM-/);
  assert.equal(done.body.data.unit_cost, 108, "100 for the glass and 4 x 2 for the screws");
  assert.equal(done.body.data.total_cost, 324);
  assert.equal((await fresh(frame.item_id)).stock_qty, 3);
  assert.equal((await fresh(glass.item_id)).stock_qty, 7);
  assert.equal((await fresh(screw.item_id)).stock_qty, 88);
  const finished = await fresh(frame.item_id);
  assert.equal(finished.stock_value, 324, "the finished goods carry the value of the parts");
  assert.equal((await call("delete", `/api/v1/manufacturing/boms/${bomId}?org_id=${org}`)).status, 400, "it has been built");
  const b = (await call("get", `/api/v1/manufacturing/boms?org_id=${org}`)).body.data[0];
  assert.deepEqual([b.builds, b.units_built], [1, 3]);
  const ledger = await call("get", `/api/v1/inventory/items/${frame.item_id}/ledger?org_id=${org}`);
  assert.equal(ledger.status, 200);
});

test("a build can be undone only while the finished goods are still there", async () => {
  const list = (await call("get", `/api/v1/manufacturing/assemblies?org_id=${org}`)).body.data;
  assert.equal(list.length, 1);
  await mongoose.model("Item").updateOne({ item_id: frame.item_id }, { $set: { stock_qty: 1 } });
  const blocked = await call("delete", `/api/v1/manufacturing/assemblies/${list[0]._id}?org_id=${org}`);
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.message, /sold or used since/);
  await mongoose.model("Item").updateOne({ item_id: frame.item_id }, { $set: { stock_qty: 3 } });
  assert.equal((await call("delete", `/api/v1/manufacturing/assemblies/${list[0]._id}?org_id=${org}`)).status, 200);
  assert.equal((await fresh(glass.item_id)).stock_qty, 10, "the parts are back");
  assert.equal((await fresh(frame.item_id)).stock_qty, 0);
  assert.equal((await call("get", `/api/v1/manufacturing/assemblies?org_id=${org}`)).body.data.length, 0);
  assert.equal((await call("delete", `/api/v1/manufacturing/boms/${bomId}?org_id=${org}`)).status, 200, "never built now, so it can go");
});

test("manufacturing has its own permission", () => {
  const only = (a) => ({ role: "user", permissions: { manufacturing: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/manufacturing/boms"), null);
  assert.ok(rbac.checkApiAccess(only(["view"]), "POST", "/api/v1/manufacturing/boms/abc/build"));
  assert.equal(rbac.checkApiAccess(only(["view", "create"]), "POST", "/api/v1/manufacturing/boms/abc/build"), null);
});
