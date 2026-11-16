// Late-payment interest, post-dated cheques and e-way bill export.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_premium1$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
process.env.RAZORPAY_KEY_ID = "";
process.env.RAZORPAY_KEY_SECRET = "";

const mongoose = require("mongoose");
const request = require("supertest");
const dayjs = require("dayjs");
const rbac = require("../../helpers/rbac");
const rules = require("../../helpers/fieldRules");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const IP = "10.9.0.1";
const call = (method, url, body, tok = token) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
  return body === undefined ? r : r.send(body);
};
const day = (n) => dayjs().add(n, "day").format("YYYY-MM-DD");
const TRANSPORTER = "27AAPFU0939F1Z" + rules.gstinCheckChar("27AAPFU0939F1Z");
let n = 0;
const invoice = (extra) => {
  n += 1;
  return mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: adminId, invoice_id: `P${n}`, invoice_number: `PRM-${n}`, customer_id: "CU-P1", customer_name: "Premium Buyer", date: day(-5), status: "sent", total: 1000, balance: 1000, ...extra });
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
  token = res.body.token;
  assert.ok(token, JSON.stringify(res.body));
  adminId = (await mongoose.model("user").findOne({ role: "superadmin" }).lean())._id;
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "Premium Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail", gst_in: "33AAACB2902M1Z0" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  await call("put", `/api/v1/organization/${org}`, { first_street: "12 Anna Salai", city: "Chennai", zip: "600002" });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("late-payment interest is simple interest on the unpaid balance after the grace days", async () => {
  await invoice({ due_date: day(-40), balance: 36500, total: 36500 }); // 40 days overdue
  await invoice({ due_date: day(-10), balance: 10000, total: 10000, customer_name: "Other Buyer" });
  await invoice({ due_date: day(5), balance: 99999, total: 99999 }); // not yet due
  await invoice({ due_date: day(-100), balance: 0, total: 5000 }); // paid
  await invoice({ due_date: day(-100), balance: 5000, total: 5000, status: "draft" });
  const r = await call("get", `/api/v1/receivables/late-interest?org_id=${org}`);
  assert.equal(r.status, 200, r.text);
  const d = r.body.data;
  assert.equal(d.rate, 18);
  assert.equal(d.invoices.length, 2);
  const big = d.invoices.find((i) => i.invoice_number === "PRM-1");
  assert.equal(big.days_overdue, 40);
  assert.equal(big.interest, 720, "36500 x 18% / 365 x 40 days");
  assert.equal(d.totals.interest, 720 + 49.32);
  assert.equal(d.customers[0].customer_name, "Premium Buyer");

  const grace = (await call("get", `/api/v1/receivables/late-interest?org_id=${org}&rate=12&grace=30`)).body.data;
  assert.equal(grace.invoices.length, 1, "the 10-day-late invoice is inside the grace period");
  assert.equal(grace.invoices[0].chargeable_days, 10);
  assert.equal(grace.invoices[0].interest, 120);
  const csv = await call("get", `/api/v1/receivables/late-interest?org_id=${org}&format=csv`);
  assert.match(csv.headers["content-type"], /text\/csv/);
  assert.equal(csv.text.split("\n")[0], "invoice_number,customer_name,due_date,days_overdue,chargeable_days,balance,interest");
  for (const q of ["rate=0", "rate=101", "grace=-1", "grace=1.5", "as_of=2026-02-30"]) assert.equal((await call("get", `/api/v1/receivables/late-interest?org_id=${org}&${q}`)).status, 400, q);
});

const cheque = (extra) => call("post", "/api/v1/cheques", { org_id: org, direction: "received", party: "Premium Buyer", cheque_number: "004512", bank: "HDFC", amount: 25000, cheque_date: day(10), reference: "PRM-1", ...extra });

test("a post-dated cheque is recorded, can't be deposited early, and moves through its statuses", async () => {
  const r = await cheque();
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.data.post_dated, true);
  assert.equal(r.body.data.days_to_date, 10);
  const id = r.body.data._id;
  assert.equal((await cheque()).status, 400, "the same cheque twice");
  const early = await call("patch", `/api/v1/cheques/${id}`, { org_id: org, status: "deposited" });
  assert.equal(early.status, 400);
  assert.match(early.body.message, /post-dated/);
  // Bring the date forward (still pending, so the date can change), then deposit.
  assert.equal((await call("patch", `/api/v1/cheques/${id}`, { org_id: org, cheque_date: day(0) })).status, 200);
  assert.equal((await call("patch", `/api/v1/cheques/${id}`, { org_id: org, status: "cleared" })).status, 400, "pending can't jump to cleared");
  const dep = await call("patch", `/api/v1/cheques/${id}`, { org_id: org, status: "deposited" });
  assert.equal(dep.status, 200, dep.text);
  assert.deepEqual(dep.body.data.can_move_to, ["cleared", "bounced"]);
  assert.equal((await call("delete", `/api/v1/cheques/${id}?org_id=${org}`)).status, 400, "only a pending cheque can be deleted");
  const bounced = await call("patch", `/api/v1/cheques/${id}`, { org_id: org, status: "bounced", note: "Insufficient funds" });
  assert.equal(bounced.body.data.status, "bounced");
  assert.equal(bounced.body.data.history.length, 3);
  assert.equal(bounced.body.data.history[2].note, "Insufficient funds");
  assert.equal((await call("patch", `/api/v1/cheques/${id}`, { org_id: org, status: "pending" })).status, 200, "a bounced cheque can be presented again");
});

test("cheques are checked, filtered and totalled", async () => {
  for (const bad of [{ direction: "sideways" }, { party: "" }, { cheque_number: "12" }, { cheque_number: "ABCD12" }, { amount: 0 }, { amount: 10.123 }, { cheque_date: "2026-02-30" }, { cheque_date: day(-200) }]) {
    assert.equal((await cheque({ cheque_number: "009999", ...bad })).status, 400, JSON.stringify(bad));
  }
  await cheque({ direction: "issued", party: "Steel Supplies", cheque_number: "778899", bank: "SBI", amount: 12000, cheque_date: day(3) });
  await cheque({ cheque_number: "112233", amount: 5000, cheque_date: day(-1) });
  const all = await call("get", `/api/v1/cheques?org_id=${org}`);
  assert.equal(all.body.data.length, 3);
  assert.equal(all.body.totals.to_receive, 30000);
  assert.equal(all.body.totals.to_pay, 12000);
  assert.equal((await call("get", `/api/v1/cheques?org_id=${org}&direction=issued`)).body.data.length, 1);
  assert.equal((await call("get", `/api/v1/cheques?org_id=${org}&due=overdue`)).body.data.length, 1);
  assert.equal((await call("get", `/api/v1/cheques?org_id=${org}&due=week`)).body.data.length, 2, "the issued one in 3 days and the received one dated today");
});

test("e-way bill details are checked and the bulk-upload file is built for complete invoices only", async () => {
  await mongoose.model("Contact").create({ contact_id: "CU-P1", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Premium Buyer", shipping_address: { address: "5 Park Road", city: "Bengaluru", zip: "560001", state: "Karnataka" } });
  const big = await invoice({ invoice_number: "EWB-1", invoice_id: "E1", total: 118000, gst_no: "", place_of_supply: "Karnataka", supply_type: "inter", igst_total: 18000, line_items: [{ name: "Microconcrete", unit: "Bag", quantity: 10, rate: 10000, hsn_or_sac: "38245090", gst_rate: 18, taxable_amount: 100000, gst_amount: 18000, igst_amount: 18000 }] });
  await invoice({ invoice_number: "EWB-SMALL", invoice_id: "E2", total: 20000, line_items: [] });
  const list = await call("get", `/api/v1/eway-bills?org_id=${org}`);
  assert.equal(list.status, 200, list.text);
  const row = list.body.data.find((x) => x.invoice_id === "E1");
  assert.ok(row, "an invoice over ₹50,000 is listed");
  assert.ok(!list.body.data.some((x) => x.invoice_id === "E2"), "a small one isn't");
  assert.equal(row.ready, false);
  assert.ok(row.missing.includes("transport details"));

  const put = (b) => call("put", `/api/v1/eway-bills/${big.invoice_id}`, { org_id: org, distance_km: 350, vehicle_number: "tn 09 ab 1234", ...b });
  assert.equal((await put({ distance_km: 0 })).status, 400);
  assert.equal((await put({ distance_km: 5000 })).status, 400);
  assert.equal((await put({ vehicle_number: "1234" })).status, 400);
  assert.equal((await put({ transporter_id: "33AAACB2902M1Z5" })).status, 400);
  assert.equal((await put({ vehicle_number: "", transporter_id: "" })).status, 400, "by road it needs a vehicle or a transporter");
  assert.equal((await put({ trans_mode: "teleport" })).status, 400);
  const ok = await put({ transporter_name: "Fast Cargo", transporter_id: TRANSPORTER });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.data.vehicle_number, "TN09AB1234");
  assert.equal((await call("put", "/api/v1/eway-bills/NOPE", { org_id: org, distance_km: 10, vehicle_number: "TN09AB1234" })).status, 404);

  assert.equal((await call("get", `/api/v1/eway-bills?org_id=${org}`)).body.data.find((x) => x.invoice_id === "E1").ready, true);
  const file = await call("get", `/api/v1/eway-bills/export?org_id=${org}&invoice_ids=E1`);
  assert.equal(file.status, 200, file.text);
  assert.match(file.headers["content-disposition"], /eway-bills-/);
  const json = JSON.parse(file.text);
  assert.equal(json.version, "1.0.0621");
  const b = json.billLists[0];
  assert.equal(b.docNo, "EWB-1");
  assert.equal(b.supplyType, "O");
  assert.equal(b.userGstin, "33AAACB2902M1Z0");
  assert.equal(b.fromStateCode, 33);
  assert.equal(b.toStateCode, 29);
  assert.equal(b.toPincode, 560001);
  assert.equal(b.toGstin, "URP", "an unregistered buyer");
  assert.equal(b.totalValue, 100000);
  assert.equal(b.igstValue, 18000);
  assert.equal(b.totInvValue, 118000);
  assert.equal(b.transMode, "1");
  assert.equal(b.transDistance, "350");
  assert.equal(b.vehicleNo, "TN09AB1234");
  assert.equal(b.itemList[0].hsnCode, 38245090);
  assert.equal(b.itemList[0].igstRate, 18);
  assert.equal(b.itemList[0].cgstRate, 0);
  assert.equal(b.itemList[0].qtyUnit, "BAG");
  assert.equal(b.docDate, dayjs().subtract(5, "day").format("DD/MM/YYYY"));
});

test("an incomplete invoice is explained, not exported", async () => {
  await invoice({ invoice_number: "EWB-2", invoice_id: "E3", total: 90000, line_items: [] });
  const r = await call("get", `/api/v1/eway-bills/export?org_id=${org}&invoice_ids=E3`);
  assert.equal(r.status, 400);
  assert.match(r.body.message, /EWB-2: needs transport details/);
  assert.equal((await call("get", `/api/v1/eway-bills/export?org_id=${org}&invoice_ids=NOPE`)).status, 400);
  assert.equal((await call("get", `/api/v1/eway-bills/export?org_id=${org}`)).status, 400);
});

test("each feature follows its own permission", () => {
  const only = (page, a) => ({ role: "user", permissions: { [page]: a } });
  assert.equal(rbac.checkApiAccess(only("cheques", ["view"]), "GET", "/api/v1/cheques"), null);
  assert.ok(rbac.checkApiAccess(only("cheques", ["view"]), "POST", "/api/v1/cheques"));
  assert.ok(rbac.checkApiAccess(only("cheques", ["view", "create"]), "PATCH", "/api/v1/cheques/x"));
  assert.equal(rbac.checkApiAccess(only("lateInterest", ["view"]), "GET", "/api/v1/receivables/late-interest"), null);
  assert.ok(rbac.checkApiAccess(only("cheques", ["view"]), "GET", "/api/v1/receivables/late-interest"));
  assert.equal(rbac.checkApiAccess(only("ewayBills", ["view"]), "GET", "/api/v1/eway-bills/export"), null);
  assert.ok(rbac.checkApiAccess(only("ewayBills", ["view"]), "PUT", "/api/v1/eway-bills/E1"));
  assert.equal(rbac.checkApiAccess(only("ewayBills", ["view", "edit"]), "PUT", "/api/v1/eway-bills/E1"), null);
});
