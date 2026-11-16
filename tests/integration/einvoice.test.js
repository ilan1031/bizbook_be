// E-invoice (IRP) file: only complete B2B invoices, with correct tax maths.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_einvoice$2");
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
const rules = require("../../helpers/fieldRules");

const realLog = console.log;
console.log = () => {};

let app;
let token;
let org;
let adminId;
const IP = "10.9.1.2";
const call = (method, url, body) => {
  const r = request(app)[method](url).set("X-Forwarded-For", IP).set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};
const day = (n = 0) => dayjs().add(n, "day").format("YYYY-MM-DD");
const gstin = (body14) => body14 + rules.gstinCheckChar(body14);
const SELLER = gstin("33AAACB2902M1Z");
const BUYER_KA = gstin("29AAPFU0939F1Z");
const BUYER_TN = gstin("33AABCT1332L1Z");
let n = 0;
const invoice = (extra = {}) => {
  n += 1;
  return mongoose.model("Invoice").create({
    organization_id: Number(org), admin_id: adminId, invoice_id: `EI${n}`, invoice_number: `EINV-${n}`, customer_id: "CU-E1", customer_name: "Buyer Co", gst_no: BUYER_KA, place_of_supply: "Karnataka",
    date: day(-2), status: "sent", total: 11800, balance: 11800,
    line_items: [{ name: "Microconcrete", unit: "Bag", quantity: 10, rate: 1000, hsn_or_sac: "38245090", gst_rate: 18, taxable_amount: 10000 }],
    ...extra,
  });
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
  const o = await call("post", "/api/v1/org/create-organisation", { organizationName: "E-Invoice Test Pvt Ltd", country: "India", state: "Tamil Nadu", industry_name: "Retail", gst_in: SELLER });
  org = String(o.body.data?.organization_id);
  assert.ok(org, JSON.stringify(o.body));
  await call("put", `/api/v1/organization/${org}`, { first_street: "12 Anna Salai", city: "Chennai", zip: "600002" });
  await mongoose.model("Contact").create({ contact_id: "CU-E1", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Buyer Co", billing_address: { address: "5 Park Road", city: "Bengaluru", zip: "560001", state: "Karnataka" } });
});

test.after(async () => {
  console.log = realLog;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const list = async () => (await call("get", `/api/v1/einvoice?org_id=${org}`)).body.data;
const file = (ids) => call("get", `/api/v1/einvoice/export?org_id=${org}&invoice_ids=${ids}`);

test("only B2B invoices are listed, with what each still needs", async () => {
  const ok = await invoice();
  await invoice({ gst_no: "" }); // a consumer sale
  await invoice({ status: "draft" });
  await invoice({ date: day(-200) });
  const bad = await invoice({ invoice_number: "0-bad number!" });
  const rows = await list();
  assert.deepEqual(rows.map((r) => r.invoice_id).sort(), [ok.invoice_id, bad.invoice_id].sort());
  assert.equal(rows.find((r) => r.invoice_id === ok.invoice_id).ready, true);
  assert.deepEqual(rows.find((r) => r.invoice_id === bad.invoice_id).missing, ["an invoice number of up to 16 letters, digits, / or -"]);
});

test("the file has the IRP structure and the tax split is right for inter-state sales", async () => {
  const r = await file("EI1");
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers["content-disposition"], /e-invoices-/);
  const [inv] = JSON.parse(r.text);
  assert.equal(inv.Version, "1.1");
  assert.deepEqual(inv.TranDtls, { TaxSch: "GST", SupTyp: "B2B", RegRev: "N", IgstOnIntra: "N" });
  assert.deepEqual(inv.DocDtls, { Typ: "INV", No: "EINV-1", Dt: dayjs().subtract(2, "day").format("DD/MM/YYYY") });
  assert.equal(inv.SellerDtls.Gstin, SELLER);
  assert.equal(inv.SellerDtls.Stcd, "33");
  assert.equal(inv.SellerDtls.Pin, 600002);
  assert.equal(inv.BuyerDtls.Gstin, BUYER_KA);
  assert.equal(inv.BuyerDtls.Pos, "29");
  assert.equal(inv.BuyerDtls.Pin, 560001);
  const item = inv.ItemList[0];
  assert.deepEqual([item.SlNo, item.HsnCd, item.IsServc, item.Unit, item.Qty, item.AssAmt, item.GstRt, item.IgstAmt, item.CgstAmt, item.SgstAmt, item.TotItemVal], ["1", "38245090", "N", "BAG", 10, 10000, 18, 1800, 0, 0, 11800]);
  assert.deepEqual(inv.ValDtls, { AssVal: 10000, CgstVal: 0, SgstVal: 0, IgstVal: 1800, RndOffAmt: 0, TotInvVal: 11800 });
});

test("a same-state sale splits the tax into CGST and SGST, services are flagged, rounding is carried", async () => {
  await mongoose.model("Contact").create({ contact_id: "CU-E2", organization_id: org, admin_id: adminId, contact_type: "Customer", contact_name: "Local Buyer", billing_address: { address: "9 Mount Road", city: "Chennai", zip: "600006", state: "Tamil Nadu" } });
  const inv = await invoice({
    customer_id: "CU-E2", gst_no: BUYER_TN, place_of_supply: "Tamil Nadu", total: 5900.4,
    line_items: [{ name: "Consulting", unit: "Hrs", quantity: 1, rate: 5000, hsn_or_sac: "998313", gst_rate: 18, taxable_amount: 5000 }],
  });
  const [out] = JSON.parse((await file(inv.invoice_id)).text);
  const item = out.ItemList[0];
  assert.equal(item.IsServc, "Y");
  assert.deepEqual([item.IgstAmt, item.CgstAmt, item.SgstAmt, item.TotItemVal], [0, 450, 450, 5900]);
  assert.deepEqual(out.ValDtls, { AssVal: 5000, CgstVal: 450, SgstVal: 450, IgstVal: 0, RndOffAmt: 0.4, TotInvVal: 5900.4 });
});

test("an invoice that is not ready, or whose lines do not add up, is explained and not exported", async () => {
  const bad = await invoice({ invoice_number: "BAD NO" });
  const r = await file(bad.invoice_id);
  assert.equal(r.status, 400);
  assert.match(r.body.message, /BAD NO: needs an invoice number/);
  const nohsn = await invoice({ line_items: [{ name: "Thing", unit: "Nos", quantity: 1, rate: 100, hsn_or_sac: "", gst_rate: 18, taxable_amount: 100 }], total: 118 });
  assert.match((await file(nohsn.invoice_id)).body.message, /HSN\/SAC on every line/);
  const off = await invoice({ total: 20000 });
  assert.match((await file(off.invoice_id)).body.message, /line items add up to ₹11800/);
  const consumer = await invoice({ gst_no: "" });
  assert.match((await file(consumer.invoice_id)).body.message, /no valid GSTIN/);
  assert.equal((await file("NOPE")).status, 400);
  assert.equal((await call("get", `/api/v1/einvoice/export?org_id=${org}`)).status, 400);
});

test("the e-invoice file is a view permission of its own", () => {
  const only = (a) => ({ role: "user", permissions: { eInvoice: a } });
  assert.equal(rbac.checkApiAccess(only(["view"]), "GET", "/api/v1/einvoice/export"), null);
  assert.ok(rbac.checkApiAccess({ role: "user", permissions: { ewayBills: ["view"] } }, "GET", "/api/v1/einvoice"));
});
