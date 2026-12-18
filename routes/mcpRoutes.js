// The MCP endpoint (streamable HTTP) AI assistants call. Stateless: every
// request carries its access token and is checked again.
const express = require("express");
const rateLimit = require("express-rate-limit");
const { createMcpHandler } = require("@modelcontextprotocol/server");
const { toNodeHandler } = require("@modelcontextprotocol/node");
const ai = require("../helpers/aiConnect");
const { buildServer } = require("../helpers/aiTools");
const { originMatchers, isOriginAllowed } = require("../helpers/hostingConfig");
const { AiGrant } = require("../model/aiConnectSchema");

const router = express.Router();
const allowedOrigins = originMatchers();

// A browser page from somewhere else may not talk to this endpoint.
router.use((req, res, next) => {
  if (!isOriginAllowed(req.get("origin"), allowedOrigins)) return res.status(403).json({ error: "forbidden_origin" });
  next();
});

const unauthorized = (req, res, sentToken) => {
  const base = ai.publicBase(req);
  const parts = [`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`, `scope="${ai.SCOPES.join(" ")}"`];
  if (sentToken) parts.unshift('error="invalid_token"');
  res.set("WWW-Authenticate", `Bearer ${parts.join(", ")}`).status(401).json({ error: "invalid_token", error_description: "Sign in to BizBooks to connect." });
};

const signedIn = async (req, res, next) => {
  try {
    if (!ai.publicBase(req)) return res.status(503).json({ error: "temporarily_unavailable", error_description: "AI connections aren't configured on this server (PUBLIC_API_URL)." });
    const header = req.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const live = token ? await ai.grantForToken(token) : null;
    if (!live) return unauthorized(req, res, Boolean(token));
    req.live = live;
    AiGrant.updateOne({ _id: live.grant._id }, { $set: { last_used_at: new Date() } }).catch(() => {});
    req.auth = { token, clientId: live.grant.client_id, scopes: live.grant.scopes, extra: { ...live, port: req.socket.localPort } };
    next();
  } catch (error) {
    next(error);
  }
};

const perConnection = rateLimit({
  windowMs: 60 * 1000,
  limit: () => parseInt(process.env.AI_RATE_LIMIT_MAX, 10) || 60,
  keyGenerator: (req) => String(req.live.grant._id),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "rate_limited", error_description: "Too many requests. Please wait a minute." },
});

const handler = createMcpHandler((ctx) => buildServer(ctx.authInfo.extra), {
  legacy: "stateless", // assistants on earlier protocol versions
  onerror: (error) => console.error("MCP error:", error.message),
});
const node = toNodeHandler(handler);

router.all("/", signedIn, perConnection, (req, res, next) => {
  node(req, res, req.method === "POST" ? req.body : undefined).catch(next);
});

module.exports = router;
