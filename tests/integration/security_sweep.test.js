// Walks every route the API has and checks, for all of them:
//   - nothing is reachable without signing in (except a short list of public routes)
//   - another business can't reach this one's data, whichever way it names the organisation
//   - no response carries a password hash, sign-in code or secret
//   - bad input never crashes a route (no 500)
const test = require("node:test");
const assert = require("node:assert/strict");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_sweep$2");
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
process.env.AUTH_RATE_LIMIT_MAX = "100000";

const mongoose = require("mongoose");
const request = require("supertest");
const rbac = require("../../helpers/rbac");

const realLog = console.log;
const realErr = console.error;
console.log = () => {};
console.error = () => {};

let app;
let tokenA;
let tokenB;
let orgA;
let orgB;
const A_IP = "10.30.0.1";
const B_IP = "10.30.0.2";
const MARK = "SECRETMARKERALPHA";

// Routes that are meant to be open to anyone. Anything else must refuse a caller with no token.
const PUBLIC = [
  /^\/api-health$/,
  /^\/api\/v1\/user\/(user-register|user-login|verify-login-otp|fetch\/)/,
  /^\/api\/v1\/client\/(register|login|invite-status|forgot-password|reset-password|fetch\/)/,
  /^\/api\/v1\/team\/(invite|accept-invite)$/,
  /^\/api\/v1\/verifyEmail$/,
  /^\/api\/v1\/organization\/:organization_id$/,
  /^\/api\/v1\/webhooks\/razorpay$/,
  /^\/api\/v1\/free-invoice\/(signup|login)$/, // the free invoice generator's own sign-up and sign-in
];

const mountOf = (layer) => {
  const src = layer.regexp.source;
  if (src === "^\\/?(?=\\/|$)") return "";
  return src.replace(/^\^/, "").replace(/\\\/\?\(\?=\\\/\|\$\)$/, "").replace(/\\\//g, "/").replace(/\\\./g, ".");
};
const collect = (stack, prefix = "", out = []) => {
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) out.push({ method: method.toUpperCase(), path: (prefix + layer.route.path).replace(/\/+/g, "/") });
    } else if (layer.name === "router" && layer.handle?.stack) {
      collect(layer.handle.stack, prefix + mountOf(layer), out);
    }
  }
  return out;
};
const concrete = (p) => p.replace(/:[A-Za-z_]+\??/g, "1").replace(/\*/g, "x");

const send = (method, url, { token, ip, body } = {}) => {
  let r = request(app)[method.toLowerCase()](url).set("X-Forwarded-For", ip || A_IP);
  if (token) r = r.set("Authorization", `Bearer ${token}`);
  if (body !== undefined && method !== "GET") r = r.send(body);
  return r;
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
  const l = await send("POST", "/api/v1/user/user-login", { body: { email: "superadmin@test.local", password: "Super@1234" } });
  tokenA = l.body.token;
  assert.ok(tokenA, l.text);
  const o = await send("POST", "/api/v1/org/create-organisation", { token: tokenA, body: { organizationName: "Sweep Seller A", country: "India", state: "Tamil Nadu", industry_name: "IT" } });
  orgA = String(o.body.data?.organization_id);
  assert.ok(orgA, o.text);

  const B = { companyName: "Sweep B", email: "sweepb@test.local", password: "Bpass@1234", phoneNumber: "9123456781", country: "India", state: "Kerala", agreeToTerms: true };
  await send("POST", "/api/v1/user/user-register", { ip: B_IP, body: B });
  const bId = String((await mongoose.model("user").findOne({ email: B.email }).lean())._id);
  // B may do everything its role allows, so that only tenant isolation can stop it.
  const permissions = Object.fromEntries(rbac.PAGES.map((p) => [p.key, p.actions]));
  await send("PATCH", `/api/v1/admin/users/${bId}`, { token: tokenA, body: { status: "active", permissions } });
  const bl = await send("POST", "/api/v1/user/user-login", { ip: B_IP, body: { email: B.email, password: B.password } });
  tokenB = bl.body.token;
  assert.ok(tokenB, bl.text);
  const ob = await send("POST", "/api/v1/org/create-organisation", { token: tokenB, ip: B_IP, body: { organizationName: "Sweep Seller B", country: "India", state: "Kerala", industry_name: "IT" } });
  orgB = String(ob.body.data?.organization_id);
  assert.ok(orgB, ob.text);

  // Data in A that B must never see.
  await send("POST", "/api/v1/contact", {
    token: tokenA,
    body: { organization_id: orgA, contact_type: "Customer", contact_name: MARK, company_name: MARK, place_of_contact: "Tamil Nadu", contact_persons: [{ first_name: "Mark", email: "mark@test.local", is_primary_contact: true }] },
  });
  await mongoose.model("Item").create({ organization_id: orgA, admin_id: (await mongoose.model("user").findOne({ role: "superadmin" }).lean())._id, name: MARK, item_name: MARK, selling_price: 10 }).catch(() => {});
});

test.after(async () => {
  console.log = realLog;
  console.error = realErr;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const routes = () => collect(app._router.stack).filter((r) => r.path.startsWith("/api") && !/^\/api-docs/.test(r.path));

test("the sweep sees the whole API", () => {
  const all = routes();
  assert.ok(all.length > 400, `only ${all.length} routes found`);
});

test("nothing is reachable without signing in, apart from the public routes", async () => {
  const open = [];
  for (const r of routes()) {
    if (PUBLIC.some((p) => p.test(r.path))) continue;
    const res = await send(r.method, concrete(r.path) + "?org_id=" + orgA, { body: {} });
    if (res.status < 400 || res.status >= 500) open.push(`${r.method} ${r.path} -> ${res.status}`);
  }
  assert.deepEqual(open, [], `reachable without a token:\n${open.join("\n")}`);
});

test("another business gets nothing of this one, however it names the organisation", async () => {
  const leaks = [];
  const names = ["org_id", "organization_id", "orgId", "organisation_id", "organisationId"];
  for (const r of routes()) {
    if (PUBLIC.some((p) => p.test(r.path))) continue;
    for (const name of names) {
      const url = `${concrete(r.path)}?${name}=${orgA}`;
      const res = await send(r.method, url, { token: tokenB, ip: B_IP, body: { [name]: orgA } });
      if (res.text.includes(MARK)) leaks.push(`${r.method} ${r.path} (${name}) shows the other business's data`);
      else if (res.status < 300 && /^\/api\/v1\/(org|organisation)\//.test(r.path) === false && ["org_id", "organization_id"].includes(name) && r.method !== "GET") leaks.push(`${r.method} ${r.path} (${name}) was accepted for another business`);
    }
  }
  assert.deepEqual(leaks, [], leaks.join("\n"));
});

test("no response carries a password hash, a sign-in code or a secret", async () => {
  const bad = /"(password|login_otp|otp_hash|code_hash|password_hash|secret|api_secret|private_key|reset_token|token_hash)"\s*:/i;
  const found = [];
  const as = [[tokenA, A_IP, orgA], [tokenB, B_IP, orgB]];
  for (const [token, ip, org] of as) {
    for (const r of routes().filter((x) => x.method === "GET")) {
      if (PUBLIC.some((p) => p.test(r.path))) continue;
      const res = await send("GET", `${concrete(r.path)}?org_id=${org}&organization_id=${org}`, { token, ip });
      const hit = res.text.match(bad);
      if (hit) found.push(`GET ${r.path}: ${hit[0]}`);
    }
  }
  assert.deepEqual([...new Set(found)], [], found.join("\n"));
});

test("routes survive empty and odd input without crashing", async () => {
  const crashed = [];
  const odd = [{}, { id: { $ne: null } }, { name: "x".repeat(5000) }, { line_items: "x", status: [] }];
  for (const r of routes()) {
    if (PUBLIC.some((p) => p.test(r.path)) || /export|download|pdf|logout|email|reminder|webhooks/.test(r.path)) continue;
    for (const body of odd) {
      const res = await send(r.method, `${concrete(r.path)}?org_id=${orgB}`, { token: tokenB, ip: B_IP, body });
      if (res.status >= 500) crashed.push(`${r.method} ${r.path} -> ${res.status}`);
    }
  }
  assert.deepEqual([...new Set(crashed)], [], crashed.join("\n"));
});
