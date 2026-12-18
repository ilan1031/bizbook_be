// OAuth 2.1 for AI assistants: discovery, registration, the authorisation code
// flow with PKCE, token refresh and revocation. Public on purpose; the person
// signs in on the website's consent page (routes/aiConnectRoutes.js).
const express = require("express");
const rateLimit = require("express-rate-limit");
const { AiClient, AiAuthRequest, AiCode, AiGrant, AiToken } = require("../model/aiConnectSchema");
const ai = require("../helpers/aiConnect");

const router = express.Router();

const limiter = (limit) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "temporarily_unavailable", error_description: "Too many requests. Please try again later." },
  });
const registerLimit = limiter(100);
// The assistants call these from a few shared addresses, so the budget is large.
const tokenLimit = limiter(3000);
const authorizeLimit = limiter(300);

const oauthError = (res, error, description, status = 400) => res.status(status).json({ error, error_description: description });
const str = (v) => (typeof v === "string" ? v : "");
const handle = (fn) => (req, res, next) => fn(req, res).catch(next);

// Every route needs to know this server's public address.
router.use(["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/oauth"], (req, res, next) => {
  res.locals.base = ai.publicBase(req);
  if (!res.locals.base) return oauthError(res, "temporarily_unavailable", "AI connections aren't configured on this server (PUBLIC_API_URL).", 503);
  next();
});

const protectedResource = (req, res) => {
  const base = res.locals.base;
  res.json({
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: ai.SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "BizBooks",
  });
};
router.get("/.well-known/oauth-protected-resource", protectedResource);
router.get("/.well-known/oauth-protected-resource/mcp", protectedResource);

router.get("/.well-known/oauth-authorization-server", (req, res) => {
  const base = res.locals.base;
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    scopes_supported: ai.SCOPES,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
});

// Dynamic client registration (RFC 7591), public clients only.
router.post(
  "/oauth/register",
  registerLimit,
  handle(async (req, res) => {
    const uris = req.body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10) return oauthError(res, "invalid_redirect_uri", "Give 1 to 10 redirect_uris.");
    if (!uris.every((u) => ai.redirectInfo(u))) return oauthError(res, "invalid_redirect_uri", "A redirect address isn't one BizBooks allows.");
    const client = await AiClient.create({
      client_id: ai.randomSecret("bzk_client_"),
      client_name: ai.cleanName(req.body.client_name),
      redirect_uris: uris,
      source: "dcr",
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    res.status(201).json({
      client_id: client.client_id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.client_name,
      redirect_uris: client.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  })
);

// Step 1: check the request, remember it, and send the person to the consent page.
router.get(
  "/oauth/authorize",
  authorizeLimit,
  handle(async (req, res) => {
    const base = res.locals.base;
    const q = req.query;
    const client = await ai.findClient(str(q.client_id));
    const redirectUri = str(q.redirect_uri);
    // Until the address is known to be the app's own, nothing is sent to it.
    if (!client || !ai.redirectInfo(redirectUri) || !client.redirect_uris.some((u) => ai.sameRedirect(u, redirectUri))) {
      return res.status(400).type("text/plain").send("This sign-in request isn't valid: the app or its return address isn't recognised. Start again from the app.");
    }
    const back = (error, description) => {
      const url = new URL(redirectUri);
      url.searchParams.set("error", error);
      url.searchParams.set("error_description", description);
      if (str(q.state)) url.searchParams.set("state", str(q.state));
      url.searchParams.set("iss", base);
      res.redirect(302, url.href);
    };
    if (q.response_type !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
    if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(str(q.code_challenge))) {
      return back("invalid_request", "PKCE with S256 is required.");
    }
    if (q.resource && str(q.resource).replace(/\/+$/, "") !== `${base}/mcp`) return back("invalid_target", "Unknown resource.");
    if (str(q.state).length > 2000) return back("invalid_request", "state is too long.");
    const site = ai.siteBase();
    if (!site) return back("temporarily_unavailable", "The website address isn't configured.");

    const asked = str(q.scope).split(" ").filter((s) => ai.SCOPES.includes(s));
    const request = await AiAuthRequest.create({
      request_id: ai.randomSecret(""),
      client_id: client.client_id,
      redirect_uri: redirectUri,
      state: str(q.state),
      code_challenge: str(q.code_challenge),
      scopes: asked.length ? asked : ai.SCOPES,
      expires_at: new Date(Date.now() + 10 * 60 * 1000),
    });
    res.redirect(302, `${site}/connect-app?request=${request.request_id}`);
  })
);

const tokenResponse = (res, tokens, grant) =>
  res.set("Cache-Control", "no-store").json({
    access_token: tokens.access,
    token_type: "Bearer",
    expires_in: tokens.expiresIn,
    refresh_token: tokens.refresh,
    scope: grant.scopes.join(" "),
  });

router.post(
  "/oauth/token",
  tokenLimit,
  handle(async (req, res) => {
    const body = req.body || {};
    const clientId = str(body.client_id);
    if (body.resource && str(body.resource).replace(/\/+$/, "") !== `${res.locals.base}/mcp`) return oauthError(res, "invalid_target", "Unknown resource.");

    if (body.grant_type === "authorization_code") {
      const hash = ai.sha256(str(body.code));
      const code = await AiCode.findOneAndUpdate({ hash, used_at: null, expires_at: { $gt: new Date() } }, { $set: { used_at: new Date() } }).lean();
      if (!code) {
        // A code presented twice may have been stolen: end what it created.
        const used = await AiCode.findOne({ hash, used_at: { $ne: null } }).lean();
        if (used) await ai.revokeGrant(used.grant_id, "An authorisation code was used twice.");
        return oauthError(res, "invalid_grant", "The code is invalid or has expired.");
      }
      if (code.client_id !== clientId || code.redirect_uri !== str(body.redirect_uri) || ai.pkceChallenge(str(body.code_verifier)) !== code.code_challenge) {
        await ai.revokeGrant(code.grant_id, "The code exchange didn't match.");
        return oauthError(res, "invalid_grant", "The code doesn't match this request.");
      }
      const live = await ai.liveGrant(code.grant_id);
      if (!live) return oauthError(res, "invalid_grant", "This connection is no longer allowed.");
      await AiClient.updateOne({ client_id: clientId }, { $unset: { expires_at: 1 } });
      return tokenResponse(res, await ai.issueTokens(live.grant._id), live.grant);
    }

    if (body.grant_type === "refresh_token") {
      const row = await AiToken.findOne({ hash: ai.sha256(str(body.refresh_token)), kind: "refresh" }).lean();
      const grant = row && (await AiGrant.findById(row.grant_id).lean());
      if (!row || !grant || grant.client_id !== clientId || row.expires_at.getTime() <= Date.now()) {
        return oauthError(res, "invalid_grant", "The refresh token is invalid or has expired.");
      }
      // Each refresh token works once. A second use after a short grace means a
      // copy is in someone else's hands, so the whole connection ends.
      const claimed = await AiToken.findOneAndUpdate({ _id: row._id, used_at: null }, { $set: { used_at: new Date() } }).lean();
      if (!claimed) {
        if (Date.now() - new Date(row.used_at || Date.now()).getTime() > 60 * 1000) await ai.revokeGrant(grant._id, "An old refresh token was used again.");
        return oauthError(res, "invalid_grant", "The refresh token has already been used.");
      }
      const live = await ai.liveGrant(grant._id);
      if (!live) return oauthError(res, "invalid_grant", "This connection is no longer allowed.");
      return tokenResponse(res, await ai.issueTokens(live.grant._id), live.grant);
    }

    return oauthError(res, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  })
);

// RFC 7009: revoking either token ends the connection. Always answers 200.
router.post(
  "/oauth/revoke",
  tokenLimit,
  handle(async (req, res) => {
    const row = await AiToken.findOne({ hash: ai.sha256(str(req.body?.token)) }).lean();
    if (row) {
      const grant = await AiGrant.findById(row.grant_id).lean();
      if (grant && grant.client_id === str(req.body.client_id)) await ai.revokeGrant(grant._id, "Disconnected by the app.");
    }
    res.status(200).json({});
  })
);

module.exports = router;
