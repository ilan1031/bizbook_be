// Units of measure: the shared list, who may change it, and tenant isolation;
// plus the Send Email switch.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_units$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";

const mongoose = require("mongoose");
const request = require("supertest");
const rbac = require("../../helpers/rbac");
const unitController = require("../../controllers/unitController");

const realLog = console.log;
console.log = () => {};

let app;

test.before(async () => {
  const conn = await mongoose.createConnection(process.env.DB_Coll).asPromise();
  await conn.dropDatabase();
  await conn.close();
  app = require("../../app");
  for (let i = 0; i < 100 && mongoose.connection.readyState !== 1; i++) await new Promise((r) => setTimeout(r, 100));
  await mongoose.model("CustomUnit").init();
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

// Calls a handler as one account, the way the auth middleware sets it up.
const run = async (handler, account, { body, params } = {}) => {
  const out = {};
  const res = {
    locals: { user_id: account },
    status(c) { out.status = c; return this; },
    json(b) { out.body = b; return this; },
  };
  await handler({ body: body || {}, params: params || {} }, res);
  return out;
};

const a = new mongoose.Types.ObjectId();
const b = new mongoose.Types.ObjectId();

test("add, list, duplicates and bad input", async () => {
  const made = await run(unitController.create, a, { body: { name: "  Bundle ", code: "bdl" } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.data.value, "bdl");
  for (const body of [{ name: "bundle" }, { name: "Other", code: "BDL" }, { name: "bdl" }]) {
    assert.equal((await run(unitController.create, a, { body })).status, 409, JSON.stringify(body));
  }
  for (const body of [{}, { name: "x".repeat(31) }, { name: "ok", code: "y".repeat(11) }, { name: "<script>" }, { name: { $ne: "" } }, { name: "Pieces" }]) {
    assert.equal((await run(unitController.create, a, { body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await run(unitController.list, a)).body.data.length, 1);
});

test("each account has its own list", async () => {
  const mine = (await run(unitController.list, a)).body.data[0];
  assert.equal((await run(unitController.list, b)).body.data.length, 0);
  assert.equal((await run(unitController.remove, b, { params: { id: mine.id } })).status, 404);
  assert.equal((await run(unitController.create, b, { body: { name: "Bundle" } })).status, 201);
});

test("a unit used by an item stays", async () => {
  const mine = (await run(unitController.list, a)).body.data[0];
  const Item = mongoose.model("Item");
  await Item.create({ admin_id: a, name: "Rod", unit: "bdl" });
  assert.equal((await run(unitController.remove, a, { params: { id: mine.id } })).status, 409);
  await Item.deleteMany({ admin_id: a });
  assert.equal((await run(unitController.remove, a, { params: { id: mine.id } })).status, 200);
});

test("the routes need a sign-in", async () => {
  for (const [method, url] of [["get", "/api/v1/units"], ["post", "/api/v1/units"], ["delete", "/api/v1/units/abc"]]) {
    const r = await request(app)[method](url);
    assert.ok([401, 403].includes(r.status), `${method} ${url} ${r.status}`);
  }
});

test("permissions: units and send email", () => {
  const user = (permissions) => ({ role: "user", permissions });
  const invoicesOnly = user({ invoices: ["view", "create", "edit"] });
  assert.equal(rbac.checkApiAccess(invoicesOnly, "GET", "/api/v1/units"), null, "no Items or Inventory needed");
  assert.ok(rbac.checkApiAccess(invoicesOnly, "POST", "/api/v1/units"));
  assert.ok(rbac.checkApiAccess(user({}), "GET", "/api/v1/units"));
  const adder = user({ units: ["view", "create"] });
  assert.equal(rbac.checkApiAccess(adder, "POST", "/api/v1/units"), null);
  assert.ok(rbac.checkApiAccess(adder, "DELETE", "/api/v1/units/1"));

  const mailer = user({ invoices: ["view", "create", "edit"], statements: ["view", "create"], sendEmail: ["view"] });
  for (const url of ["/api/v1/email/send", "/api/v1/email/po-email/send", "/api/v1/email/po-email/resend/1", "/api/v1/statements/customer/1/email"]) {
    assert.ok(rbac.checkApiAccess(user({ invoices: ["view", "create", "edit"], statements: ["view", "create"] }), "POST", url), url);
    assert.equal(rbac.checkApiAccess(mailer, "POST", url), null, url);
    assert.equal(rbac.checkApiAccess({ role: "superadmin" }, "POST", url), null, url);
  }
});
