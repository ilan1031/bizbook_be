// Shared rules for connecting AI assistants: addresses, which apps may receive a
// sign-in, tokens, and whether a connection may still be used.
const crypto = require("crypto");
const mongoose = require("mongoose");
const { AiClient, AiGrant, AiToken } = require("../model/aiConnectSchema");
const teamAccess = require("./teamAccess");
const { ownerCeiling, intersect } = require("./teamRoles");

const PERMISSION = "aiConnect";
const SCOPE_READ = "bizbooks.read";
const SCOPE_WRITE = "bizbooks.write";
const SCOPES = [SCOPE_READ, SCOPE_WRITE];

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000; // idle: each use issues a new one

// --- addresses ---------------------------------------------------------

const trim = (s) => String(s || "").trim().replace(/\/+$/, "");

// Where this API is reached from outside. Render sets RENDER_EXTERNAL_URL itself;
// PUBLIC_API_URL overrides it (a custom domain). In production nothing is taken
// from the request, so a forged Host header can't move the sign-in elsewhere.
const publicBase = (req) => {
  const set = trim(process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL);
  if (set) return set;
  if (process.env.NODE_ENV === "production") return null;
  return `${req.protocol}://${req.get("host")}`;
};

// The website, where the consent page is.
const siteBase = () =>
  String(process.env.FRONTEND_URL || "")
    .split(",")
    .map(trim)
    .find((u) => u && !u.includes("*")) || (process.env.NODE_ENV === "production" ? null : "http://localhost:3000");

// --- redirect addresses ------------------------------------------------

// Only these apps (and programs on the person's own computer) may receive a
// sign-in. More can be allowed with AI_CONNECT_REDIRECTS (comma separated,
// a trailing * matches the rest of the path).
const KNOWN_APPS = [
  { name: "Claude", uri: "https://claude.ai/api/mcp/auth_callback" },
  { name: "Claude", uri: "https://claude.com/api/mcp/auth_callback" },
  { name: "ChatGPT", uri: "https://chatgpt.com/connector_platform_oauth_redirect" },
  { name: "ChatGPT", uri: "https://chatgpt.com/connector/oauth/*" },
  { name: "Gemini", uri: "https://gemini.google.com/*" },
  { name: "Antigravity", uri: "https://antigravity.google/oauth-callback" },
  { name: "Antigravity", uri: "https://antigravity.google.com/oauth/callback" },
];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const parseUri = (value) => {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    return url.hash || url.username || url.password ? null : url;
  } catch {
    return null;
  }
};
const isLoopbackUri = (url) => url.protocol === "http:" && LOOPBACK.has(url.hostname);

// { app } for an address that may receive a code, else null. `app` is null for a
// program on the person's computer.
const redirectInfo = (value) => {
  const url = parseUri(value);
  if (!url) return null;
  if (isLoopbackUri(url)) return { app: null, host: "this computer" };
  if (url.protocol !== "https:") return null;
  const extra = String(process.env.AI_CONNECT_REDIRECTS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((uri) => ({ name: null, uri }));
  const match = [...KNOWN_APPS, ...extra].find((a) => (a.uri.endsWith("*") ? url.href.startsWith(a.uri.slice(0, -1)) : url.href === a.uri));
  return match ? { app: match.name, host: url.host } : null;
};

// Exact match, except that a program on this computer picks its port each time.
const sameRedirect = (registered, asked) => {
  if (registered === asked) return true;
  const a = parseUri(registered);
  const b = parseUri(asked);
  return Boolean(a && b && isLoopbackUri(a) && isLoopbackUri(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search);
};

// --- clients -----------------------------------------------------------

// Client ID metadata documents are fetched only from these hosts, so nobody can
// make this server request an address of their choosing.
const CIMD_HOSTS = new Set(["claude.ai", "claude.com", "chatgpt.com", "antigravity.google"]);

const fetchMetadata = async (url) => {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`metadata ${res.status}`);
  const text = await res.text();
  if (text.length > 20000) throw new Error("metadata too large");
  return JSON.parse(text);
};
// Replaceable in tests.
const io = { fetchMetadata };

const cleanName = (s) =>
  String(s || "")
    .replace(/[^\p{L}\p{N} ._()-]/gu, "")
    .trim()
    .slice(0, 60);

const findClient = async (clientId) => {
  if (typeof clientId !== "string" || !clientId || clientId.length > 300) return null;
  const url = clientId.startsWith("https://") ? parseUri(clientId) : null;
  if (!url) return AiClient.findOne({ client_id: clientId }).lean();
  if (!CIMD_HOSTS.has(url.host)) return null;
  try {
    const doc = await io.fetchMetadata(url.href);
    if (doc?.client_id !== clientId || !Array.isArray(doc.redirect_uris)) return null;
    const client = { client_id: clientId, client_name: cleanName(doc.client_name), redirect_uris: doc.redirect_uris.filter((u) => typeof u === "string").slice(0, 20), source: "cimd" };
    await AiClient.updateOne({ client_id: clientId }, { $set: client }, { upsert: true });
    return client;
  } catch (error) {
    console.error("client metadata could not be read:", error.message);
    return AiClient.findOne({ client_id: clientId }).lean();
  }
};

// The name shown to the person. A registered app may call itself anything, so
// for the known apps the name comes from where the sign-in is sent.
const appName = (client, redirectUri) => {
  const info = redirectInfo(redirectUri);
  if (info?.app) return info.app;
  const own = client?.client_name || "An app";
  return info?.host === "this computer" ? `${own} (on your computer)` : own;
};

// --- tokens ------------------------------------------------------------

const randomSecret = (prefix) => `${prefix}${crypto.randomBytes(32).toString("base64url")}`;
const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const pkceChallenge = (verifier) => crypto.createHash("sha256").update(String(verifier)).digest("base64url");

const issueTokens = async (grantId) => {
  const access = randomSecret("bzk_at_");
  const refresh = randomSecret("bzk_rt_");
  await AiToken.insertMany([
    { hash: sha256(access), grant_id: grantId, kind: "access", expires_at: new Date(Date.now() + ACCESS_TTL_MS) },
    { hash: sha256(refresh), grant_id: grantId, kind: "refresh", expires_at: new Date(Date.now() + REFRESH_TTL_MS) },
  ]);
  return { access, refresh, expiresIn: ACCESS_TTL_MS / 1000 };
};

const revokeGrant = async (grantId, reason) => {
  await AiGrant.updateOne({ _id: grantId, revoked_at: null }, { $set: { revoked_at: new Date(), revoked_reason: reason } });
  await AiToken.deleteMany({ grant_id: grantId });
};

// --- may this person use it, for this organisation? --------------------

// { user, org, member } when the person may connect assistants to the
// organisation today, else { reason }. The same rules as signing in: active
// account, the superadmin's switch, and for a team member their role (never more
// than the organisation's admin has).
const access = async (userId, organizationId) => {
  const Users = mongoose.model("user");
  const user = await Users.findById(userId).lean();
  if (!user) return { reason: "The account no longer exists." };
  if (user.role === "superadmin") return { reason: "The superadmin account can't connect AI apps." };
  if (user.status !== "active") return { reason: "The account isn't active." };
  const org = await mongoose.model("Organization").findOne({ organization_id: Number(organizationId) }).lean();
  if (!org) return { reason: "The organisation no longer exists." };

  const membership = await teamAccess.membershipOf(user._id);
  let permissions = user.permissions || {};
  if (membership) {
    if (teamAccess.membershipBlock(membership) || String(membership.organization_id) !== String(org.organization_id)) {
      return { reason: "You no longer have access to this organisation." };
    }
    const owner = await Users.findById(org.admin_id).lean();
    if (!owner || owner.status !== "active") return { reason: "This organisation's account isn't active." };
    const role = await teamAccess.resolveRole(membership.organization_id, membership.role_id);
    if (!role) return { reason: "Your team role has been removed." };
    permissions = intersect(role.permissions, ownerCeiling(owner));
  } else if (String(org.admin_id) !== String(user._id)) {
    return { reason: "You no longer have access to this organisation." };
  }
  if (!(permissions[PERMISSION] || []).includes("view")) {
    return { reason: "Connecting AI apps isn't switched on for your account. Ask your administrator." };
  }
  return { user, org, member: Boolean(membership) };
};

// The organisations a person can offer to an assistant (the consent page).
const organisationsFor = async (userId) => {
  const Org = mongoose.model("Organization");
  const membership = await teamAccess.membershipOf(userId);
  const orgs = membership
    ? await Org.find({ organization_id: membership.organization_id }).lean()
    : await Org.find({ admin_id: userId }).sort({ organization_id: 1 }).lean();
  return orgs.map((o) => ({ organization_id: String(o.organization_id), name: o.org_name }));
};

// A live connection, or null. A connection that can never be used again (password
// changed, removed from the team, switched off...) is revoked on the way.
const liveGrant = async (grantId) => {
  const grant = await AiGrant.findById(grantId).lean();
  if (!grant || grant.revoked_at) return null;
  const who = await access(grant.user_id, grant.organization_id);
  const after = (date) => date && new Date(date).getTime() > new Date(grant.authorized_at).getTime();
  const reason = who.reason || (after(who.user.password_changed_at) && "The password was changed.") || (after(who.user.team_session_cutoff) && "Removed from the team.");
  if (reason) {
    await revokeGrant(grant._id, reason);
    return null;
  }
  return { grant, user: who.user, org: who.org };
};

// The connection an access token belongs to, or null.
const grantForToken = async (token) => {
  if (typeof token !== "string" || !token.startsWith("bzk_at_")) return null;
  const row = await AiToken.findOne({ hash: sha256(token), kind: "access" }).lean();
  if (!row || row.expires_at.getTime() <= Date.now()) return null;
  return liveGrant(row.grant_id);
};

module.exports = {
  PERMISSION,
  SCOPE_READ,
  SCOPE_WRITE,
  SCOPES,
  publicBase,
  siteBase,
  parseUri,
  redirectInfo,
  sameRedirect,
  findClient,
  appName,
  cleanName,
  io,
  randomSecret,
  sha256,
  pkceChallenge,
  issueTokens,
  revokeGrant,
  access,
  organisationsFor,
  liveGrant,
  grantForToken,
};
