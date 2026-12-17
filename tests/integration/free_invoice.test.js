// The free invoice generator: sign-up, sign-in, lockout, the limit of 3 (and the edit rule), isolation
// between two free accounts, the free token being refused on the main API (and the main token on the
// free API), validation and the used-email registry.
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_freeinv$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
process.env.RATE_LIMIT_USER_MAX = "100000";
process.env.RATE_LIMIT_IP_MAX = "100000";
process.env.FREE_INVOICE_SIGNUP_MAX = "100000";
process.env.FREE_INVOICE_LOGIN_MAX = "100000";
process.env.LOGIN_LOCK_MAX = "5";

const mongoose = require("mongoose");
const request = require("supertest");
const { gstinCheckChar } = require("../../helpers/fieldRules");

const realLog = console.log;
const realErr = console.error;
console.log = () => {};
console.error = () => {};

let app;
const BASE = "/api/v1/free-invoice";
const send = (method, url, { token, body, ip = "10.50.0.1" } = {}) => {
  let r = request(app)[method.toLowerCase()](url).set("X-Forwarded-For", ip);
  if (token) r = r.set("Authorization", `Bearer ${token}`);
  if (body !== undefined && method !== "GET") r = r.send(body);
  return r;
};
const PASS = "Invoice#2026ok";
const signup = (email, extra = {}) => send("POST", `${BASE}/signup`, { body: { email, password: PASS, agreeToTerms: true, ...extra } });
const gstin = (() => {
  const first = "33AAACB2902M1Z";
  return first + gstinCheckChar(first);
})();
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const invoice = (over = {}) => ({
  template: "modern",
  color: "#187C19",
  title: "Tax Invoice",
  invoiceNumber: "INV-1",
  invoiceDate: "2026-12-17",
  dueDate: "2026-12-31",
  seller: { name: "Priya Traders", address: "12 Market Road", state: "Tamil Nadu", gstin },
  buyer: { name: "Rao Exports", state: "Karnataka" },
  gstMode: "auto",
  items: [{ name: "Website design", hsn: "998314", quantity: 2, price: 1000, discountPercent: 10, gstRate: 18 }],
  extraCharges: [{ label: "Shipping", amount: 50 }],
  discountAmount: 0,
  roundOff: true,
  notes: "Thanks",
  terms: "15 days",
  bank: { accountName: "Priya Traders", accountNumber: "123456789012", ifsc: "SBIN0001234", upi: "shop@okhdfcbank" },
  ...over,
});
const save = (token, data) => send("POST", `${BASE}/invoices`, { token, body: { data } });

let alice, bob, aliceEmail;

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
});
test.after(async () => {
  console.log = realLog;
  console.error = realErr;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("sign-up needs only an email, a password and the terms tick", async () => {
  aliceEmail = "alice.free@example.com";
  const r = await signup(aliceEmail);
  assert.equal(r.status, 201, r.text);
  alice = r.body.token;
  assert.deepEqual(r.body.me, { email: aliceEmail, limit: 3, used: 0, remaining: 3 });
  assert.equal(r.body.me.password, undefined);
  assert.ok(!/\$2[aby]\$/.test(r.text), "a password hash was sent");
  const stored = await mongoose.model("FreeInvoiceAccount").findOne({ email: aliceEmail }).lean();
  assert.ok(stored.password.startsWith("$2"), "stored as bcrypt");
  assert.equal(stored.password.split("$")[2], "12", "bcrypt cost 12");
  // No main-app user was made, and no organisation.
  assert.equal(await mongoose.model("user").countDocuments({ email: aliceEmail }), 0);
  assert.equal((await send("POST", `${BASE}/signup`, { body: { email: aliceEmail, password: PASS, agreeToTerms: true } })).status, 409);
});

test("sign-up refuses a missing tick, a weak password and a bad email", async () => {
  assert.equal((await signup("x1@example.com", { agreeToTerms: false })).status, 400);
  assert.equal((await signup("x2@example.com", { agreeToTerms: undefined })).status, 400);
  assert.equal((await signup("x3@example.com", { password: "short1" })).status, 400);
  assert.equal((await signup("x4@example.com", { password: "onlyletterspassword" })).status, 400);
  assert.equal((await signup("not-an-email")).status, 400);
  assert.equal((await send("POST", `${BASE}/signup`, { body: { email: { $ne: null }, password: PASS, agreeToTerms: true } })).status, 400);
  assert.equal(await mongoose.model("FreeInvoiceAccount").countDocuments({ email: /^x\d@/ }), 0);
});

test("sign-in works, answers alike for a wrong password and an unknown email, and locks after repeated failures", async () => {
  const ok = await send("POST", `${BASE}/login`, { body: { email: aliceEmail, password: PASS } });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.body.token);
  const bad = await send("POST", `${BASE}/login`, { body: { email: aliceEmail, password: "wrong-pass-123" } });
  const ghost = await send("POST", `${BASE}/login`, { body: { email: "nobody@example.com", password: "wrong-pass-123" } });
  assert.equal(bad.status, 401);
  assert.equal(ghost.status, 401);
  assert.equal(bad.body.message, ghost.body.message);
  const t = "locky@example.com";
  assert.equal((await signup(t)).status, 201);
  for (let i = 0; i < 5; i++) await send("POST", `${BASE}/login`, { body: { email: t, password: "wrong-pass-123" } });
  const locked = await send("POST", `${BASE}/login`, { body: { email: t, password: PASS } });
  assert.equal(locked.status, 429, "even the right password is refused while locked");
});

test("the free token is refused by the main API, and a main token by the free API", async () => {
  for (const url of ["/api/v1/verify-token", "/api/v1/user/fetch/1", "/api/v1/contact", "/api/v1/invoices", "/api/v1/organization"]) {
    const r = await send("GET", url, { token: alice });
    assert.ok([401, 403, 404, 400].includes(r.status) && r.status !== 200, `${url} answered ${r.status}`);
  }
  const v = await send("GET", "/api/v1/verify-token", { token: alice });
  assert.equal(v.status, 401);
  const main = await send("POST", "/api/v1/user/user-login", { body: { email: "superadmin@test.local", password: "Super@1234" } });
  assert.ok(main.body.token, main.text);
  for (const [m, u] of [["GET", `${BASE}/me`], ["GET", `${BASE}/invoices`], ["POST", `${BASE}/invoices`], ["GET", `${BASE}/me/export`]]) {
    const r = await send(m, u, { token: main.body.token, body: { data: invoice() } });
    assert.equal(r.status, 401, `${m} ${u} answered ${r.status}`);
  }
  // A forged token with the right role but the wrong signature, and one for a missing account.
  const jwt = require("jsonwebtoken");
  const forged = jwt.sign({ fid: String(new mongoose.Types.ObjectId()), role: "free_invoice", aud: "free-invoice" }, "another-secret");
  assert.equal((await send("GET", `${BASE}/me`, { token: forged })).status, 401);
  const ghost = jwt.sign({ fid: String(new mongoose.Types.ObjectId()), role: "free_invoice", aud: "free-invoice" }, process.env.JWT_SECRET);
  assert.equal((await send("GET", `${BASE}/me`, { token: ghost })).status, 401);
  assert.equal((await send("GET", `${BASE}/me`)).status, 401);
});

test("totals: IGST across states, CGST+SGST within a state, none when off", () => {
  const { totals, cleanInvoice } = require("../../helpers/freeInvoice");
  const across = totals(cleanInvoice(invoice()));
  assert.equal(across.igst, 32400); // 2 x 1000 less 10% = 1800; 18% = 324
  assert.equal(across.total, 217400); // + 50 shipping
  const within = totals(cleanInvoice(invoice({ buyer: { name: "Local", state: "tamil nadu" } })));
  assert.equal(within.igst, 0);
  assert.equal(within.cgst + within.sgst, 32400);
  assert.equal(within.cgst, 16200);
  const none = totals(cleanInvoice(invoice({ gstMode: "none" })));
  assert.equal(none.total, 185000); // 1800 + 50
});

test("saving does not count; the first download counts; downloading again is free", async () => {
  const s = await save(alice, invoice());
  assert.equal(s.status, 201, s.text);
  const id = s.body.invoice.id;
  assert.equal(s.body.me.used, 0);
  assert.equal(s.body.invoice.total_paise, 217400);
  const d1 = await send("POST", `${BASE}/invoices/${id}/download`, { token: alice });
  assert.equal(d1.status, 200, d1.text);
  assert.equal(d1.body.me.used, 1);
  assert.equal(d1.body.me.remaining, 2);
  const d2 = await send("POST", `${BASE}/invoices/${id}/download`, { token: alice });
  assert.equal(d2.body.me.used, 1, "same invoice again costs nothing");
  // Editing an invoice that counted is free; the count stays at 1.
  const e = await send("PUT", `${BASE}/invoices/${id}`, { token: alice, body: { data: invoice({ notes: "Edited" }) } });
  assert.equal(e.status, 200, e.text);
  assert.equal(e.body.me.used, 1);
  await send("POST", `${BASE}/invoices/${id}/download`, { token: alice });
  assert.equal((await send("GET", `${BASE}/me`, { token: alice })).body.me.used, 1);
  // The count survives signing in again.
  const again = await send("POST", `${BASE}/login`, { body: { email: aliceEmail, password: PASS } });
  assert.equal(again.body.me.used, 1);
  alice = again.body.token;
  // Parallel downloads of one new invoice count once.
  const n = await save(alice, invoice({ invoiceNumber: "INV-2" }));
  const rs = await Promise.all([1, 2, 3, 4].map(() => send("POST", `${BASE}/invoices/${n.body.invoice.id}/download`, { token: alice })));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal((await send("GET", `${BASE}/me`, { token: alice })).body.me.used, 2);
});

test("the limit of 3 holds: a 4th invoice cannot be saved or downloaded", async () => {
  const n = await save(alice, invoice({ invoiceNumber: "INV-3" }));
  assert.equal(n.status, 201, n.text);
  assert.equal((await send("POST", `${BASE}/invoices/${n.body.invoice.id}/download`, { token: alice })).status, 200);
  assert.equal((await send("GET", `${BASE}/me`, { token: alice })).body.me.remaining, 0);
  const fourth = await save(alice, invoice({ invoiceNumber: "INV-4" }));
  assert.equal(fourth.status, 403);
  assert.equal(fourth.body.code, "LIMIT_REACHED");
  // Deleting a counted invoice gives nothing back.
  const list = await send("GET", `${BASE}/invoices`, { token: alice });
  assert.equal(list.body.invoices.length, 3);
  await send("DELETE", `${BASE}/invoices/${list.body.invoices[0].id}`, { token: alice });
  assert.equal((await send("GET", `${BASE}/me`, { token: alice })).body.me.used, 3);
  assert.equal((await save(alice, invoice({ invoiceNumber: "INV-5" }))).status, 403);
});

test("drafts cannot pile up beyond the free invoices left", async () => {
  const t = (await signup("drafty@example.com")).body.token;
  for (let i = 0; i < 3; i++) assert.equal((await save(t, invoice({ invoiceNumber: `D-${i}` }))).status, 201);
  assert.equal((await save(t, invoice({ invoiceNumber: "D-3" }))).status, 403);
});

test("an invoice that counted can only be edited a fixed number of times", async () => {
  const t = (await signup("editor@example.com")).body.token;
  const id = (await save(t, invoice())).body.invoice.id;
  await send("POST", `${BASE}/invoices/${id}/download`, { token: t });
  let last;
  for (let i = 0; i < 11; i++) last = await send("PUT", `${BASE}/invoices/${id}`, { token: t, body: { data: invoice({ notes: `v${i}` }) } });
  assert.equal(last.status, 403);
  assert.equal(last.body.code, "EDIT_LIMIT");
  // Saving a draft (not yet counted) is not limited.
  const d = (await save(t, invoice({ invoiceNumber: "E-2" }))).body.invoice.id;
  for (let i = 0; i < 12; i++) assert.equal((await send("PUT", `${BASE}/invoices/${d}`, { token: t, body: { data: invoice({ notes: `d${i}` }) } })).status, 200);
});

test("one free account can never read, change, count or delete another's invoices", async () => {
  bob = (await signup("bob.free@example.com")).body.token;
  const mine = (await save(bob, invoice({ invoiceNumber: "BOB-1", seller: { name: "Bob Only Co" } }))).body.invoice.id;
  assert.equal((await send("GET", `${BASE}/invoices/${mine}`, { token: alice })).status, 404);
  assert.equal((await send("PUT", `${BASE}/invoices/${mine}`, { token: alice, body: { data: invoice() } })).status, 404);
  assert.equal((await send("POST", `${BASE}/invoices/${mine}/download`, { token: alice })).status, 404);
  assert.equal((await send("DELETE", `${BASE}/invoices/${mine}`, { token: alice })).status, 404);
  assert.ok(!(await send("GET", `${BASE}/invoices`, { token: alice })).text.includes("Bob Only Co"));
  assert.ok(!(await send("GET", `${BASE}/me/export`, { token: alice })).text.includes("Bob Only Co"));
  assert.equal((await send("GET", `${BASE}/invoices/${mine}`, { token: bob })).status, 200);
  assert.equal((await send("GET", `${BASE}/invoices/not-an-id`, { token: bob })).status, 404);
});

test("bad input is refused with a plain message", async () => {
  const bad = async (data, re) => {
    const r = await save(bob, data);
    assert.equal(r.status, 400, JSON.stringify(data).slice(0, 80) + " -> " + r.text);
    if (re) assert.match(r.body.message, re);
    assert.ok(!/node_modules|mongo|\.js:|stack/i.test(r.body.message), "no internals in " + r.body.message);
  };
  await bad(invoice({ seller: { name: "A", gstin: "33AAACB2902M1Z9" } }), /gstin/i);
  await bad(invoice({ seller: { name: "A", pan: "12345" } }), /pan/i);
  await bad(invoice({ items: [{ name: "x", quantity: -1, price: 1 }] }), /quantity/i);
  await bad(invoice({ items: [{ name: "x", quantity: 1, price: "abc" }] }), /rate|price/i);
  await bad(invoice({ items: [{ name: "x", quantity: 1, price: 1, gstRate: 150 }] }), /gst/i);
  await bad(invoice({ items: Array.from({ length: 51 }, () => ({ name: "x", quantity: 1, price: 1 })) }), /50 lines/);
  await bad(invoice({ extraCharges: Array.from({ length: 6 }, () => ({ label: "x", amount: 1 })) }));
  await bad(invoice({ template: "fancy" }));
  await bad(invoice({ color: "red" }));
  await bad(invoice({ invoiceDate: "2026-02-30" }));
  await bad(invoice({ logo: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" }), /PNG or JPG/);
  await bad(invoice({ logo: "data:image/png;base64,AAAA" }), /PNG or JPG/); // not really a picture
  await bad(invoice({ logo: "data:image/png;base64," + Buffer.alloc(160 * 1024, 1).toString("base64") }), /PNG or JPG|big/);
  await bad(invoice({ bank: { ifsc: "nope" } }), /ifsc/i);
  assert.equal((await send("POST", `${BASE}/invoices`, { token: bob, body: { data: invoice({ items: [{ name: "x", quantity: 1, price: 1e12 }] }) } })).status, 400);
  assert.equal((await send("POST", `${BASE}/invoices`, { token: bob, body: { data: "text" } })).status, 400);
  assert.equal((await send("POST", `${BASE}/invoices`, { token: bob, body: { data: { items: { $ne: 1 } } } })).status, 400);
  // Too large a body is refused outright.
  const huge = await send("POST", `${BASE}/invoices`, { token: bob, body: { data: invoice({ logo: "data:image/png;base64," + "A".repeat(700 * 1024) }) } });
  assert.equal(huge.status, 413);
});

test("a small PNG logo is accepted, HTML in text is stripped, and nothing is public", async () => {
  const r = await save(bob, invoice({ invoiceNumber: "BOB-2", logo: PNG, notes: "Hello <script>alert(1)</script><b>bold</b>", seller: { name: "Bob & Sons" } }));
  assert.equal(r.status, 201, r.text);
  const got = await send("GET", `${BASE}/invoices/${r.body.invoice.id}`, { token: bob });
  assert.equal(got.body.invoice.data.logo, PNG);
  assert.ok(!/<script|<b>|<\/b>/.test(got.body.invoice.data.notes), got.body.invoice.data.notes);
  assert.ok(!/<|>/.test(got.body.invoice.data.notes));
  assert.equal((await send("GET", `${BASE}/invoices/${r.body.invoice.id}`)).status, 401);
});

test("the used-email registry keeps the count after an account is removed, for spelling variants too", async () => {
  const e = "vary.addr@gmail.com";
  const t = (await signup(e)).body.token;
  const id = (await save(t, invoice())).body.invoice.id;
  await send("POST", `${BASE}/invoices/${id}/download`, { token: t });
  // Support removes the account on request.
  const { FreeInvoiceAccount, FreeInvoice, FreeInvoiceRegistry } = require("../../model/freeInvoiceModels");
  const acc = await FreeInvoiceAccount.findOne({ email: e }).lean();
  await FreeInvoice.deleteMany({ account: acc._id });
  await FreeInvoiceAccount.deleteOne({ _id: acc._id });
  assert.equal(await FreeInvoiceRegistry.countDocuments({ key: acc.email_key }), 1, "the registry row stays");
  const back = await signup(e);
  assert.equal(back.status, 201);
  assert.equal(back.body.me.used, 1, "signing up again does not give the free invoices back");
  // Other spellings of the same address are the same person.
  const twin = await signup("varyaddr+promo@googlemail.com");
  assert.equal(twin.status, 409);
  const reg = await FreeInvoiceRegistry.findOne({ key: acc.email_key }).lean();
  assert.ok(!JSON.stringify(reg).includes("vary"), "the registry holds no readable address");
});

test("export lists only my own data, without secrets", async () => {
  const r = await send("GET", `${BASE}/me/export`, { token: bob });
  assert.equal(r.status, 200);
  assert.equal(r.body.account.email, "bob.free@example.com");
  assert.ok(!/password|\$2[aby]\$/.test(r.text));
  assert.ok(r.body.invoices.length >= 2);
  // There is no way for a user to delete the account.
  assert.equal((await send("DELETE", `${BASE}/me`, { token: bob })).status, 404);
});
test("a download needs the invoice complete", async () => {
  const t = (await signup("incomplete@example.com")).body.token;
  const s = await save(t, invoice({ buyer: { name: "" } }));
  assert.equal(s.status, 201, s.text);
  const d = await send("POST", `${BASE}/invoices/${s.body.invoice.id}/download`, { token: t });
  assert.equal(d.status, 400);
  assert.equal(d.body.code, "INCOMPLETE");
  assert.equal((await send("GET", `${BASE}/me`, { token: t })).body.me.used, 0, "an incomplete invoice is not counted");
});
