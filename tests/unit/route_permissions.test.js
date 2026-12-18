// Permission coverage: every route is read from the route files, and a user with
// no permissions at all must be refused on all of them, except the short list of
// routes that are about the person's own sign-in, profile and organisations. A new
// route that nobody gated shows up here as a failure.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const rbac = require("../../helpers/rbac");

const routesDir = path.join(__dirname, "../../routes");
const SCOPES = ["company", "personal"];

const readRoutes = () => {
  const out = [];
  for (const file of fs.readdirSync(routesDir)) {
    const src = fs.readFileSync(path.join(routesDir, file), "utf8");
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)) {
      const lineStart = src.lastIndexOf("\n", m.index) + 1;
      if (/^\s*\/\//.test(src.slice(lineStart, m.index + 5))) continue; // commented out
      const raw = m[2];
      const scoped = raw.includes("${base}");
      for (const scope of scoped ? SCOPES : [null]) {
        const route = scoped ? raw.replace("${base}", `/wealth/${scope}`) : raw;
        out.push({ file, method: m[1].toUpperCase(), path: `/api/v1${route}`.replace(/:[A-Za-z_]+/g, "x") });
      }
    }
  }
  return out;
};

// Routes any signed-in person may call: sign-in and sign-up, reading and updating
// their own profile (field by field inside the controller), creating and listing
// their own organisations, and the customer portal's own calls.
const OPEN = new Set([
  "POST /api/v1/org/create-organisation",
  "GET /api/v1/org/templates",
  "GET /api/v1/org/doc-overrides",
  "POST /api/v1/org/get-organisation",
  "GET /api/v1/organization/x",
  "POST /api/v1/organization/update-default-status",
  "POST /api/v1/user/user-register",
  "POST /api/v1/user/user-login",
  "POST /api/v1/user/verify-login-otp",
  "GET /api/v1/user/me",
  "GET /api/v1/user/profile",
  "PATCH /api/v1/user/profile",
  "POST /api/v1/client/change-password",
  "GET /api/v1/user/fetch/x",
  "POST /api/v1/user/get-admin",
  "POST /api/v1/client/register",
  "POST /api/v1/client/login",
  "GET /api/v1/client/invite-status",
  "POST /api/v1/client/forgot-password",
  "POST /api/v1/client/reset-password",
  "GET /api/v1/client/fetch/x",
  "POST /api/v1/verifyEmail",
  "GET /api/v1/verify-token",
  // Connecting AI apps: each handler checks the Connect AI apps permission and
  // only ever touches the signed-in person's (or their own team's) connections.
  "GET /api/v1/connect/request/x",
  "POST /api/v1/connect/request/x/approve",
  "POST /api/v1/connect/request/x/deny",
  "GET /api/v1/connect/apps",
  "DELETE /api/v1/connect/apps/x",
]);

test("every route is refused to a user with no permissions, apart from the person's own account routes", () => {
  const routes = readRoutes();
  assert.ok(routes.length > 300, `read ${routes.length} routes`);
  const nobody = { role: "user", permissions: {} };
  const open = routes.filter((r) => rbac.checkApiAccess(nobody, r.method, r.path) === null).map((r) => `${r.method} ${r.path}`);
  const unexpected = [...new Set(open)].filter((r) => !OPEN.has(r));
  assert.deepEqual(unexpected, [], `routes open to everyone that nobody listed: ${unexpected.join(", ")}`);
});

test("the superadmin's own routes are closed to ordinary users", () => {
  const nobody = { role: "user", permissions: { invoices: ["view", "create", "edit", "delete"] } };
  for (const [method, p] of [
    ["GET", "/api/v1/admin/users"],
    ["GET", "/api/v1/admin/accounts"],
    ["GET", "/api/v1/admin/accounts/x"],
    ["GET", "/api/v1/admin/access-log"],
    ["PATCH", "/api/v1/admin/users/x"],
  ]) {
    assert.ok(rbac.checkApiAccess(nobody, method, p), `${method} ${p} must be refused`);
  }
  assert.equal(rbac.checkApiAccess({ role: "superadmin", permissions: {} }, "GET", "/api/v1/admin/accounts"), null);
});

test("each new area is gated by its own page, so granting one page opens nothing else", () => {
  const only = (page, actions) => ({ role: "user", permissions: { [page]: actions } });
  const cases = [
    ["investments", ["view"], "GET", "/api/v1/wealth/company/investments", "GET", "/api/v1/wealth/personal/investments"],
    ["personalWealth", ["view"], "GET", "/api/v1/wealth/personal/investments", "GET", "/api/v1/wealth/company/investments"],
    ["cashForecast", ["view"], "GET", "/api/v1/wealth/company/forecast", "GET", "/api/v1/wealth/company/investments"],
    ["paymentLinks", ["view"], "GET", "/api/v1/payment-links", "GET", "/api/v1/reminders"],
    ["paymentReminders", ["view"], "GET", "/api/v1/reminders", "GET", "/api/v1/payment-links"],
    ["receipts", ["view"], "GET", "/api/v1/receipts", "GET", "/api/v1/payment-links"],
    ["warehouses", ["view"], "GET", "/api/v1/inventory/warehouses", "GET", "/api/v1/inventory/transfers"],
    ["batchTracking", ["view"], "GET", "/api/v1/inventory/batches", "GET", "/api/v1/inventory/warehouses"],
    ["exchangeRates", ["view"], "GET", "/api/v1/currencies/rates", "GET", "/api/v1/budgets"],
  ];
  for (const [page, actions, m1, p1, m2, p2] of cases) {
    assert.equal(rbac.checkApiAccess(only(page, actions), m1, p1), null, `${page} opens ${p1}`);
    assert.ok(rbac.checkApiAccess(only(page, actions), m2, p2), `${page} must not open ${p2}`);
  }
});
