// The signed-in side of connecting AI assistants: the consent page and the
// Connected apps screen. Needs a normal session (and the aiConnect switch).
const express = require("express");
const authMiddleware = require("../middleware/userMiddleware");
const { AiAuthRequest, AiClient, AiCode, AiGrant } = require("../model/aiConnectSchema");
const ai = require("../helpers/aiConnect");

const router = express.Router();

const handle = (fn) => (req, res, next) => fn(req, res).catch(next);
const fail = (res, status, message) => res.status(status).json({ status: false, message });

const findRequest = async (id) => (/^[A-Za-z0-9_-]{20,100}$/.test(String(id)) ? AiAuthRequest.findOne({ request_id: id, expires_at: { $gt: new Date() } }).lean() : null);
const EXPIRED = "This connection request has expired. Start again from the app.";

router.get(
  "/connect/request/:id",
  authMiddleware,
  handle(async (req, res) => {
    const request = await findRequest(req.params.id);
    if (!request) return fail(res, 404, EXPIRED);
    const client = await AiClient.findOne({ client_id: request.client_id }).lean();
    const userId = res.locals.actor_id;
    const organisations = [];
    let blocked = "Create an organisation first.";
    for (const org of await ai.organisationsFor(userId)) {
      const who = await ai.access(userId, org.organization_id);
      if (who.reason) blocked = who.reason;
      else organisations.push(org);
    }
    res.json({
      status: true,
      data: {
        app_name: ai.appName(client, request.redirect_uri),
        sends_to: ai.redirectInfo(request.redirect_uri)?.host || "",
        can_write: request.scopes.includes(ai.SCOPE_WRITE),
        organisations,
        blocked: organisations.length ? null : blocked,
        account: res.locals.actor_name,
      },
    });
  })
);

const backTo = (request, params, base) => {
  const url = new URL(request.redirect_uri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (request.state) url.searchParams.set("state", request.state);
  url.searchParams.set("iss", base);
  return url.href;
};

router.post(
  "/connect/request/:id/approve",
  authMiddleware,
  handle(async (req, res) => {
    const request = await findRequest(req.params.id);
    if (!request) return fail(res, 404, EXPIRED);
    const userId = res.locals.actor_id;
    const orgId = String(req.body?.organization_id || "");
    if (!/^\d+$/.test(orgId)) return fail(res, 400, "Choose an organisation.");
    const who = await ai.access(userId, orgId);
    if (who.reason) return fail(res, 403, who.reason);
    const write = req.body?.allow_drafts === true && request.scopes.includes(ai.SCOPE_WRITE);
    const scopes = write ? [ai.SCOPE_READ, ai.SCOPE_WRITE] : [ai.SCOPE_READ];

    // One answer per request.
    const claimed = await AiAuthRequest.findOneAndDelete({ request_id: request.request_id });
    if (!claimed) return fail(res, 404, EXPIRED);
    const client = await AiClient.findOne({ client_id: request.client_id }).lean();
    const grant = await AiGrant.create({
      user_id: userId,
      organization_id: orgId,
      client_id: request.client_id,
      app_name: ai.appName(client, request.redirect_uri),
      redirect_host: ai.redirectInfo(request.redirect_uri)?.host || "",
      scopes,
      authorized_at: new Date(),
    });
    const code = ai.randomSecret("bzk_code_");
    await AiCode.create({
      hash: ai.sha256(code),
      grant_id: grant._id,
      client_id: request.client_id,
      redirect_uri: request.redirect_uri,
      code_challenge: request.code_challenge,
      expires_at: new Date(Date.now() + 60 * 1000),
    });
    res.json({ status: true, data: { redirect_to: backTo(request, { code }, ai.publicBase(req)) } });
  })
);

router.post(
  "/connect/request/:id/deny",
  authMiddleware,
  handle(async (req, res) => {
    const request = await findRequest(req.params.id);
    if (!request) return fail(res, 404, EXPIRED);
    await AiAuthRequest.deleteOne({ request_id: request.request_id });
    res.json({ status: true, data: { redirect_to: backTo(request, { error: "access_denied" }, ai.publicBase(req)) } });
  })
);

// Your own connections; an organisation's owner also sees their team's.
const visibleTo = async (userId) => {
  const owned = (await require("mongoose").model("Organization").find({ admin_id: userId }, { organization_id: 1 }).lean()).map((o) => String(o.organization_id));
  return { revoked_at: null, $or: [{ user_id: userId }, { organization_id: { $in: owned } }] };
};

router.get(
  "/connect/apps",
  authMiddleware,
  handle(async (req, res) => {
    const userId = res.locals.actor_id;
    const rows = await AiGrant.find(await visibleTo(userId)).sort({ createdAt: -1 }).limit(200).lean();
    const mongoose = require("mongoose");
    const users = await mongoose.model("user").find({ _id: { $in: rows.map((r) => r.user_id) } }, { email: 1 }).lean();
    const orgs = await mongoose.model("Organization").find({ organization_id: { $in: rows.map((r) => Number(r.organization_id)) } }, { organization_id: 1, org_name: 1 }).lean();
    const emailOf = new Map(users.map((u) => [String(u._id), u.email]));
    const orgOf = new Map(orgs.map((o) => [String(o.organization_id), o.org_name]));
    const base = ai.publicBase(req);
    res.json({
      status: true,
      data: {
        server_url: base ? `${base}/mcp` : null,
        apps: rows.map((r) => ({
          id: String(r._id),
          app_name: r.app_name,
          organisation: orgOf.get(r.organization_id) || r.organization_id,
          connected_by: emailOf.get(String(r.user_id)) || "",
          mine: String(r.user_id) === String(userId),
          can_write: r.scopes.includes(ai.SCOPE_WRITE),
          connected_at: r.authorized_at,
          last_used_at: r.last_used_at || null,
        })),
      },
    });
  })
);

router.delete(
  "/connect/apps/:id",
  authMiddleware,
  handle(async (req, res) => {
    if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return fail(res, 404, "Connection not found.");
    const grant = await AiGrant.findOne({ _id: req.params.id, ...(await visibleTo(res.locals.actor_id)) }).lean();
    if (!grant) return fail(res, 404, "Connection not found.");
    await ai.revokeGrant(grant._id, "Disconnected in BizBooks.");
    res.json({ status: true, message: "Disconnected." });
  })
);

module.exports = router;
