// AI assistants: OAuth sign-in and the MCP tools, driven by the real MCP client.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

const base = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/bizbooks_test";
process.env.DB_Coll = base.replace(/\/([^/?]+)(\?|$)/, "/$1_aiconnect$2");
process.env.JWT_SECRET = "test-secret-0123456789-abcdef";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY = "1";
process.env.SUPERADMIN_EMAIL = "superadmin@test.local";
process.env.SUPERADMIN_PASSWORD = "Super@1234";
process.env.SUPERADMIN_MOBILE = "9000000001";
process.env.LOGIN_OTP_ENABLED = "false";
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
process.env.FRONTEND_URL = "http://localhost:3000";
process.env.PUBLIC_API_URL = "";
process.env.RENDER_EXTERNAL_URL = "";
process.env.AI_RATE_LIMIT_MAX = "1000";

const mongoose = require("mongoose");
const request = require("supertest");
const { Client, StreamableHTTPClientTransport } = require("@modelcontextprotocol/client");

const realLog = console.log;
console.log = () => {};

let app;
let server;
let url;
let saToken;
const users = {};
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

const api = (method, path, body, token, ip = "10.60.0.1") => {
  let r = request(server)[method](path).set("X-Forwarded-For", ip);
  if (token) r = r.set("Authorization", `Bearer ${token}`);
  return body === undefined ? r : r.send(body);
};

// A business user with one organisation, a customer, a vendor and an item.
const makeUser = async (key, n, permissions, extra = {}) => {
  const ip = `10.60.0.${n}`;
  const person = { companyName: `AI ${key}`, email: `ai.${key}@test.local`, password: "Good@1234", phoneNumber: `91234567${80 + n}`, agreeToTerms: true };
  assert.equal((await api("post", "/api/v1/user/user-register", person, null, ip)).status, 201);
  const id = String((await mongoose.model("user").findOne({ email: person.email }).lean())._id);
  const grant = await api("patch", `/api/v1/admin/users/${id}`, { status: "active", permissions, ...extra }, saToken);
  assert.equal(grant.status, 200, grant.text);
  const token = (await api("post", "/api/v1/user/user-login", { email: person.email, password: person.password }, null, ip)).body.token;
  assert.ok(token);
  const o = await api("post", "/api/v1/org/create-organisation", { organizationName: `${key} Traders`, country: "India", state: "Tamil Nadu", industry_name: "Retail" }, token, ip);
  const org = String(o.body.data.organization_id);
  const u = (users[key] = { id, token, org, ip, email: person.email });
  return u;
};

const addData = async (u, tag) => {
  const contact = (type, name, state) =>
    api("post", "/api/v1/contact", { organization_id: u.org, contact_type: type, contact_name: name, company_name: `${name} Ltd`, place_of_contact: state, contact_persons: [{ first_name: "A", email: `${type}@t.local`, is_primary_contact: true }] }, u.token, u.ip);
  u.customer = (await contact("Customer", `${tag} Customer`, "Kerala")).body.data.contact_id;
  u.vendor = (await contact("Vendor", `${tag} Vendor`, "Tamil Nadu")).body.data.contact_id;
  const item = await api("post", `/api/v1/items/newitems?organization_id=${u.org}`, { organization_id: u.org, name: `${tag} Widget`, item_name: `${tag} Widget`, rate: 100, purchase_rate: 60, gst_rate: 18, item_type: "goods", unit: "pcs" }, u.token, u.ip);
  u.item = item.body.data.item_id;
  assert.ok(u.customer && u.vendor && u.item, item.text);
};

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
};

const register = async (redirect = CLAUDE) => api("post", "/oauth/register", { client_name: "Claude", redirect_uris: [redirect] });

const startAuthorize = async (clientId, challenge, more = {}) => {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", ...more });
  return api("get", `/oauth/authorize?${q}`);
};

const exchange = (body) => request(server).post("/oauth/token").type("form").send(body);

// The whole sign-in, as the assistant and the person do it.
const connect = async (u, { drafts = true, org = u.org } = {}) => {
  const client = (await register()).body.client_id;
  const { verifier, challenge } = pkce();
  const a = await startAuthorize(client, challenge);
  assert.equal(a.status, 302, a.text);
  const requestId = new URL(a.headers.location).searchParams.get("request");
  const yes = await api("post", `/api/v1/connect/request/${requestId}/approve`, { organization_id: org, allow_drafts: drafts }, u.token, u.ip);
  assert.equal(yes.status, 200, yes.text);
  const back = new URL(yes.body.data.redirect_to);
  assert.equal(back.searchParams.get("state"), "xyz");
  const code = back.searchParams.get("code");
  const t = await exchange({ grant_type: "authorization_code", code, client_id: client, redirect_uri: CLAUDE, code_verifier: verifier });
  assert.equal(t.status, 200, t.text);
  return { client, code, verifier, access: t.body.access_token, refresh: t.body.refresh_token, scope: t.body.scope };
};

const mcp = async (access) => {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  return client;
};
const use = async (client, name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: Boolean(r.isError), text: r.content?.[0]?.text || "", data: r.structuredContent };
};
const ok = async (client, name, args) => {
  const r = await use(client, name, args);
  assert.equal(r.error, false, `${name}: ${r.text}`);
  return r.data;
};

const ALL = { aiConnect: ["view"], customers: ["view", "create"], vendors: ["view", "create"], items: ["view", "create"], invoices: ["view", "create"], quotes: ["view", "create"], salesOrders: ["view", "create"], purchaseOrders: ["view", "create"], bills: ["view", "create"] };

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
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = `http://127.0.0.1:${server.address().port}`;
  saToken = (await api("post", "/api/v1/user/user-login", { email: "superadmin@test.local", password: "Super@1234" })).body.token;
  assert.ok(saToken);
  await addData(await makeUser("alpha", 2, ALL), "Alpha");
  await addData(await makeUser("beta", 3, ALL), "Beta");
});

test.after(async () => {
  console.log = realLog;
  server.closeAllConnections();
  server.close();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test("discovery and the 401 tell an assistant where to sign in", async () => {
  const no = await api("post", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(no.status, 401);
  assert.match(no.headers["www-authenticate"], /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/);
  const prm = await api("get", "/.well-known/oauth-protected-resource/mcp");
  assert.equal(prm.body.resource, `${url}/mcp`);
  const as = await api("get", "/.well-known/oauth-authorization-server");
  assert.deepEqual(as.body.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.body.client_id_metadata_document_supported, true);
  const evil = await request(server).post("/mcp").set("Origin", "https://evil.example").send({});
  assert.equal(evil.status, 403);
});

test("only known apps can register or receive a sign-in, and PKCE is required", async () => {
  for (const bad of ["https://evil.example/cb", "http://claude.ai/api/mcp/auth_callback", "https://claude.ai.evil.example/api/mcp/auth_callback", "javascript:alert(1)"]) {
    assert.equal((await register(bad)).status, 400, bad);
  }
  const client = (await register()).body.client_id;
  const { challenge } = pkce();
  const elsewhere = await startAuthorize(client, challenge, { redirect_uri: "http://localhost:5000/cb" });
  assert.equal(elsewhere.status, 400);
  const plain = await startAuthorize(client, challenge, { code_challenge_method: "plain" });
  assert.equal(plain.status, 302);
  assert.match(plain.headers.location, /^https:\/\/claude\.ai\/.*error=invalid_request/);
});

test("a client metadata document is read only from known hosts", async () => {
  const ai = require("../../helpers/aiConnect");
  const real = ai.io.fetchMetadata;
  const asked = [];
  ai.io.fetchMetadata = async (u) => {
    asked.push(u);
    return { client_id: u, client_name: "Claude Code", redirect_uris: ["http://localhost/callback"] };
  };
  try {
    const { challenge } = pkce();
    const good = await startAuthorize("https://claude.ai/oauth/claude-code-client-metadata", challenge, { redirect_uri: "http://localhost:3118/callback" });
    assert.equal(good.status, 302, good.text);
    const bad = await startAuthorize("https://169.254.169.254/latest", challenge);
    assert.equal(bad.status, 400);
    assert.equal(asked.length, 1);
  } finally {
    ai.io.fetchMetadata = real;
  }
});

test("codes and refresh tokens work once", async () => {
  const c = await connect(users.alpha);
  const again = await exchange({ grant_type: "authorization_code", code: c.code, client_id: c.client, redirect_uri: CLAUDE, code_verifier: c.verifier });
  assert.equal(again.body.error, "invalid_grant");
  // ...and a replayed code ends the connection it made.
  assert.equal((await api("post", "/mcp", {}, c.access)).status, 401);

  const d = await connect(users.alpha);
  const next = await exchange({ grant_type: "refresh_token", refresh_token: d.refresh, client_id: d.client });
  assert.equal(next.status, 200, next.text);
  assert.notEqual(next.body.refresh_token, d.refresh);
  const reused = await exchange({ grant_type: "refresh_token", refresh_token: d.refresh, client_id: d.client });
  assert.equal(reused.body.error, "invalid_grant");
  const stored = await mongoose.model("AiToken").find({}).lean();
  assert.ok(stored.length && stored.every((t) => /^[a-f0-9]{64}$/.test(t.hash)), "only hashes are stored");
  // An access token is not a website session.
  assert.equal((await api("get", `/api/v1/invoices?org_id=${users.alpha.org}`, undefined, next.body.access_token)).status, 401);
});

test("the assistant finds records and creates all five drafts", async () => {
  const u = users.alpha;
  const c = await mcp((await connect(u)).access);
  const tools = (await c.listTools()).tools.map((t) => t.name);
  for (const t of ["create_invoice", "create_quote", "create_sales_order", "create_purchase_order", "create_bill", "search_items", "get_document"]) assert.ok(tools.includes(t), t);
  assert.ok(!tools.some((t) => /delete|send|pay|update/.test(t)), tools.join());

  assert.equal((await ok(c, "get_business")).organisation, "alpha Traders");
  const found = await ok(c, "search_customers", { query: "alpha" });
  assert.equal(found.customers[0].id, u.customer);
  assert.ok(!JSON.stringify(found).includes("Beta"));
  assert.equal((await ok(c, "search_vendors", {})).vendors[0].id, u.vendor);
  assert.equal((await ok(c, "search_items", { query: "widget" })).items[0].gst_rate, 18);

  const sales = { customer_id: u.customer, line_items: [{ item_id: u.item, quantity: 2 }] };
  const buy = { vendor_id: u.vendor, line_items: [{ item_id: u.item, quantity: 3 }] };
  const expected = { invoice: 236, quote: 236, sales_order: 236, purchase_order: 212.4, bill: 212.4 };
  for (const [type, total] of Object.entries(expected)) {
    const made = await ok(c, `create_${type}`, type === "bill" || type === "purchase_order" ? buy : sales);
    assert.equal(made.status, "draft", type);
    assert.equal(made.total, total, type);
    assert.ok(made.link.startsWith("http://localhost:3000/") && made.link.endsWith(encodeURIComponent(made.id)), made.link);
    const got = await ok(c, "get_document", { type, id: made.id });
    assert.equal(got.lines.length, 1, type);
    assert.match(String(got.status).toLowerCase(), /draft/, type);
    const listed = await ok(c, "list_recent_documents", { type });
    assert.ok(listed.documents.some((d) => d.id === made.id), `${type} list`);
  }
  // Drafts stay out of the books.
  const posted = await mongoose.model("Journal").find({ organization_id: u.org, posting_status: { $ne: "draft" } }).lean().catch(() => []);
  assert.equal(posted.length, 0);

  // A retry makes no second copy.
  const before = await mongoose.model("Invoice").countDocuments({ organization_id: u.org });
  assert.ok((await ok(c, "create_invoice", sales)).already_created);
  assert.equal(await mongoose.model("Invoice").countDocuments({ organization_id: u.org }), before);

  // The audit trail says which app did it.
  await new Promise((r) => setTimeout(r, 300));
  const entry = await mongoose.model("audit_entry").findOne({ organization_id: u.org, via: "Claude" }).lean();
  assert.ok(entry, "audit entry");
  assert.match(entry.actor_name, /via Claude/);
  assert.equal((await require("../../helpers/auditTrail").verify(u.org)).ok, true);
  await c.close();
});

test("another organisation's data is refused", async () => {
  const a = users.alpha;
  const b = users.beta;
  const cb = await mcp((await connect(b)).access);
  const theirs = await mongoose.model("Invoice").findOne({ organization_id: a.org }).lean();
  for (const [name, args] of [
    ["create_invoice", { customer_id: a.customer, line_items: [{ name: "x", quantity: 1, rate: 1, gst_rate: 0 }] }],
    ["create_bill", { vendor_id: a.vendor, line_items: [{ name: "x", quantity: 1, rate: 1, gst_rate: 0 }] }],
    ["create_quote", { customer_id: b.customer, line_items: [{ item_id: a.item, quantity: 1 }] }],
    ["get_document", { type: "invoice", id: theirs.invoice_id }],
  ]) {
    const r = await use(cb, name, args);
    assert.equal(r.error, true, `${name}: ${r.text}`);
    assert.ok(!r.text.includes("Alpha"), r.text);
  }
  await cb.close();
  // Nor can B connect an assistant to A's organisation.
  const client = (await register()).body.client_id;
  const a1 = await startAuthorize(client, pkce().challenge);
  const id = new URL(a1.headers.location).searchParams.get("request");
  assert.equal((await api("post", `/api/v1/connect/request/${id}/approve`, { organization_id: a.org }, b.token, b.ip)).status, 403);
});

test("read only means no create tools", async () => {
  const granted = await connect(users.alpha, { drafts: false });
  assert.equal(granted.scope, "bizbooks.read");
  const c = await mcp(granted.access);
  const tools = (await c.listTools()).tools.map((t) => t.name);
  assert.ok(tools.includes("search_customers") && !tools.some((t) => t.startsWith("create_")), tools.join());
  await c.close();
});

test("the person's own permissions, limits and period lock apply", async () => {
  const u = await makeUser("gamma", 4, { aiConnect: ["view"], customers: ["view", "create"], vendors: ["view", "create"], items: ["view", "create"], invoices: ["view", "create"], quotes: ["view"], periodLock: ["view", "edit"] });
  await addData(u, "Gamma");
  const c = await mcp((await connect(u)).access);
  const sales = { customer_id: u.customer, line_items: [{ item_id: u.item, quantity: 1 }] };
  const quote = await use(c, "create_quote", sales);
  assert.equal(quote.error, true);
  assert.match(quote.text, /permission/i);

  const sa = (body) => api("patch", `/api/v1/admin/users/${u.id}`, body, saToken);
  const used = await require("../../model/createEventSchema").countDocuments({ user_id: u.id });
  assert.equal((await sa({ limits: { per_day: used + 1 } })).status, 200);
  await ok(c, "create_invoice", sales);
  const over = await use(c, "create_invoice", { ...sales, notes: "second" });
  assert.equal(over.error, true, over.text);
  assert.match(over.text, /limit/i);
  await sa({ limits: {} });

  const lock = await api("put", `/api/v1/period-lock?org_id=${u.org}`, { org_id: u.org, locked_until: new Date().toISOString().slice(0, 10) }, u.token, u.ip);
  assert.equal(lock.status, 200, lock.text);
  const locked = await use(c, "create_invoice", { ...sales, date: "2020-01-05", notes: "locked period" });
  assert.equal(locked.error, true, locked.text);
  assert.match(locked.text, /lock|closed/i);
  await c.close();
});

test("the connection ends when it is switched off, disconnected, revoked or the password changes", async () => {
  const u = await makeUser("delta", 5, ALL);
  const dead = async (access) => (await api("post", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, access)).status === 401;
  const sa = (permissions) => api("patch", `/api/v1/admin/users/${u.id}`, { permissions }, saToken);

  // Switched off: no consent, and existing tokens stop.
  const first = await connect(u);
  await sa({ invoices: ["view"] });
  assert.ok(await dead(first.access), "switch off");
  const client = (await register()).body.client_id;
  const a = await startAuthorize(client, pkce().challenge);
  const id = new URL(a.headers.location).searchParams.get("request");
  const info = await api("get", `/api/v1/connect/request/${id}`, undefined, u.token, u.ip);
  assert.match(info.body.data.blocked, /isn't switched on/);
  assert.equal((await api("post", `/api/v1/connect/request/${id}/approve`, { organization_id: u.org }, u.token, u.ip)).status, 403);
  await sa(ALL);

  // Disconnected on the Connected apps screen.
  const second = await connect(u);
  const list = await api("get", "/api/v1/connect/apps", undefined, u.token, u.ip);
  assert.equal(list.body.data.apps.length, 1);
  assert.equal((await api("delete", `/api/v1/connect/apps/${list.body.data.apps[0].id}`, undefined, users.alpha.token, users.alpha.ip)).status, 404);
  assert.equal((await api("delete", `/api/v1/connect/apps/${list.body.data.apps[0].id}`, undefined, u.token, u.ip)).status, 200);
  assert.ok(await dead(second.access), "disconnected");

  // Revoked by the app.
  const third = await connect(u);
  await request(server).post("/oauth/revoke").type("form").send({ token: third.refresh, client_id: third.client });
  assert.ok(await dead(third.access), "revoked");

  // Expired.
  const fourth = await connect(u);
  await mongoose.model("AiToken").updateMany({}, { $set: { expires_at: new Date(Date.now() - 1000) } });
  assert.ok(await dead(fourth.access), "expired");

  // Password changed.
  const fifth = await connect(u);
  await mongoose.model("user").updateOne({ _id: u.id }, { $set: { password_changed_at: new Date(Date.now() + 1000) } });
  assert.ok(await dead(fifth.access), "password");
});
