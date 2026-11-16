// GSTR-1 and GSTR-3B prepared from the books for a month.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_gstret$2");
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
// A registered customer in Karnataka (state 29), with its real check letter.
const CTIN = "29AAPFU0939F1Z" + rules.gstinCheckChar("29AAPFU0939F1Z");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const IP = "10.8.0.1";
const call = (method, url, body, tok = token) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${tok}`);
  return body === undefined ? r : r.send(body);
};
const thisMonth = dayjs().format("YYYY-MM");
const day = (n) => dayjs().startOf("month").add(n, "day").format("YYYY-MM-DD");
let n = 0;
const line = (taxable, rate, tax, hsn = "9983", extra = {}) => ({ name: "Item", quantity: 1, rate: taxable, unit: "NOS", hsn_or_sac: hsn, gst_rate: rate, taxable_amount: taxable, gst_amount: tax, ...extra });
const invoice = (extra) => {
  n += 1;
  return mongoose.model("Invoice").create({ organization_id: Number(org), admin_id: adminId, invoice_id: `G${n}`, invoice_number: `GST-${String(n).padStart(3, "0")}`, customer_name: "Buyer", date: day(2), status: "sent", total: 0, balance: 0, ...extra });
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "GST Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail", gst_in: "33AAACB2902M1Z0" });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  // A registered customer in another state (IGST).
  await invoice({ gst_no: CTIN, place_of_supply: "Karnataka", supply_type: "inter", total: 118000, igst_total: 18000, gst_total: 18000, line_items: [line(100000, 18, 18000, "9983", { igst_amount: 18000 })] });
  // Unregistered, same state (CGST + SGST).
  await invoice({ place_of_supply: "Tamil Nadu", supply_type: "intra", total: 59000, cgst_total: 4500, sgst_total: 4500, gst_total: 9000, line_items: [line(50000, 18, 9000, "9983", { cgst_amount: 4500, sgst_amount: 4500 })] });
  // Unregistered, other state, over ₹2.5 lakh: listed invoice by invoice.
  await invoice({ place_of_supply: "Kerala", supply_type: "inter", total: 354000, igst_total: 54000, gst_total: 54000, line_items: [line(300000, 18, 54000, "8471", { igst_amount: 54000 })] });
  // Nil rated.
  await invoice({ place_of_supply: "Tamil Nadu", supply_type: "intra", total: 10000, line_items: [line(10000, 0, 0, "0901")] });
  // Not in this month, and a draft.
  await invoice({ date: dayjs().startOf("month").add(1, "month").format("YYYY-MM-DD"), place_of_supply: "Tamil Nadu", total: 1180, cgst_total: 90, sgst_total: 90, line_items: [line(1000, 18, 180, "9983", { cgst_amount: 90, sgst_amount: 90 })] });
  await invoice({ status: "draft", place_of_supply: "Tamil Nadu", total: 1180, line_items: [line(1000, 18, 180)] });
  // Purchases with input tax credit.
  await mongoose.model("PO_bill").create({ bill_number: "GB-1", organization_id: Number(org), admin_id: adminId, vendor_id: new mongoose.Types.ObjectId(), billDate: new Date(day(3)), status_type: "OPEN", total: 7000, balance: 7000, igst_total: 5000, cgst_total: 1000, sgst_total: 1000, gst_total: 7000 });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("GSTR-1 sorts the month's sales into registered, large, small and nil-rated", async () => {
  const r = await call("get", `/api/v1/reports/gstr1?org_id=${org}&period=${thisMonth}`);
  assert.equal(r.status, 200, r.text);
  const d = r.body.data;
  assert.equal(d.gstin, "33AAACB2902M1Z0");
  assert.equal(d.totals.invoices, 4, "next month's invoice and the draft are left out");
  assert.equal(d.totals.taxable, 460000);
  assert.equal(d.totals.igst, 72000);
  assert.equal(d.totals.cgst, 4500);
  assert.equal(d.totals.sgst, 4500);

  assert.equal(d.b2b.length, 1);
  assert.equal(d.b2b[0].ctin, CTIN);
  assert.equal(d.b2b[0].pos, "29");
  assert.equal(d.b2b[0].taxable, 100000);
  assert.equal(d.b2cl.length, 1);
  assert.equal(d.b2cl[0].taxable, 300000);
  assert.equal(d.b2cl[0].pos, "32");

  const intra18 = d.b2cs.find((x) => x.sply_ty === "INTRA" && x.rate === 18);
  assert.equal(intra18.taxable, 50000);
  assert.equal(intra18.cgst, 4500);
  const nil = d.b2cs.find((x) => x.rate === 0);
  assert.equal(nil.taxable, 10000);

  const hsn = Object.fromEntries(d.hsn.map((h) => [h.hsn, h]));
  assert.equal(hsn["9983"].taxable, 150000);
  assert.equal(hsn["8471"].igst, 54000);
  assert.equal(hsn["0901"].rate, 0);
  assert.equal(d.documents.count, 4);
  assert.deepEqual(d.warnings, []);
  assert.ok(d.notes.length >= 2);
});

test("it also comes in the shape the GST portal's offline tool reads", async () => {
  const p = (await call("get", `/api/v1/reports/gstr1?org_id=${org}&period=${thisMonth}`)).body.data.portal_json;
  assert.equal(p.gstin, "33AAACB2902M1Z0");
  assert.equal(p.fp, dayjs().format("MMYYYY"));
  assert.equal(p.b2b[0].ctin, CTIN);
  const inv = p.b2b[0].inv[0];
  assert.equal(inv.val, 118000);
  assert.equal(inv.pos, "29");
  assert.equal(inv.rchrg, "N");
  assert.deepEqual(inv.itms[0].itm_det, { rt: 18, txval: 100000, iamt: 18000, camt: 0, samt: 0, csamt: 0 });
  assert.ok(p.b2cs.every((x) => x.typ === "OE"));
  assert.equal(p.hsn.data.length, 3);
  assert.equal(p.doc_issue.doc_det[0].docs[0].totnum, 4);
});

test("a section can be downloaded as CSV", async () => {
  const r = await call("get", `/api/v1/reports/gstr1?org_id=${org}&period=${thisMonth}&format=csv&section=b2b`);
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /text\/csv/);
  assert.match(r.headers["content-disposition"], /gstr1-b2b-/);
  const lines = r.text.split("\n");
  assert.equal(lines[0], "ctin,customer,inum,idt,val,pos,rate,taxable,igst,cgst,sgst");
  assert.ok(lines[1].startsWith(`${CTIN},Buyer,GST-001,`), lines[1]);
  assert.equal((await call("get", `/api/v1/reports/gstr1?org_id=${org}&period=${thisMonth}&format=csv&section=nope`)).status, 400);
});

test("GSTR-3B sets output tax against input credit", async () => {
  const r = await call("get", `/api/v1/reports/gstr3b?org_id=${org}&period=${thisMonth}`);
  assert.equal(r.status, 200, r.text);
  const d = r.body.data;
  assert.deepEqual(d.outward["3.1(a) taxable supplies"], { taxable: 450000, igst: 72000, cgst: 4500, sgst: 4500 });
  assert.deepEqual(d.outward["3.1(c) nil rated and exempt"], { taxable: 10000 });
  assert.deepEqual(d.itc["4(A)(5) all other ITC"], { igst: 5000, cgst: 1000, sgst: 1000 });
  assert.deepEqual(d.payment.igst, { tax: 72000, itc: 5000, payable: 67000, carried_forward: 0 });
  assert.deepEqual(d.payment.cgst, { tax: 4500, itc: 1000, payable: 3500, carried_forward: 0 });
  assert.equal(d.total_payable, 74000);
  assert.deepEqual(d.to_unregistered_interstate, [{ pos: "32", taxable: 300000, igst: 54000 }]);
});

test("credit left over is carried forward, not paid", async () => {
  const emptyMonth = dayjs().subtract(2, "month").format("YYYY-MM");
  const r = await call("get", `/api/v1/reports/gstr3b?org_id=${org}&period=${emptyMonth}`);
  assert.equal(r.body.data.total_payable, 0);
  assert.equal(r.body.data.payment.igst.payable, 0);
  const g = await call("get", `/api/v1/reports/gstr1?org_id=${org}&period=${emptyMonth}`);
  assert.equal(g.body.data.totals.invoices, 0);
  assert.equal(g.body.data.documents.count, 0);
});

test("a missing GSTIN or a bad period is explained", async () => {
  assert.equal((await call("get", `/api/v1/reports/gstr1?org_id=${org}&period=2026-13`)).status, 400);
  assert.equal((await call("get", `/api/v1/reports/gstr3b?org_id=${org}&period=Nov`)).status, 400);
  assert.equal((await call("get", "/api/v1/reports/gstr1")).status, 400);
  await call("put", `/api/v1/organization/${org}`, { gst_in: "" });
  const r = await call("get", `/api/v1/reports/gstr1?org_id=${org}&period=${thisMonth}`);
  assert.match(r.body.data.warnings[0], /Add your GSTIN/);
});

test("the returns follow the GST Returns permission", () => {
  assert.ok(rbac.CATALOG.some((p) => p.key === "gstReturns"));
  const u = { role: "user", permissions: { gstReturns: ["view"] } };
  assert.equal(rbac.checkApiAccess(u, "GET", "/api/v1/reports/gstr1"), null);
  assert.equal(rbac.checkApiAccess(u, "GET", "/api/v1/reports/gstr3b"), null);
  assert.ok(rbac.checkApiAccess({ role: "user", permissions: { gstSummary: ["view"] } }, "GET", "/api/v1/reports/gstr1"));
  assert.ok(rbac.checkApiAccess(u, "GET", "/api/v1/reports/gst-summary"));
});
