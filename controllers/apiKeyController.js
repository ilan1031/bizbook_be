// API keys: read-only access to an organisation's data for other software
// (spreadsheets, dashboards, BI tools).
//   GET    /api-keys?org_id=
//   POST   /api-keys  { org_id, name, days: 30|90|365 }   -> { key } shown once
//   DELETE /api-keys/:id?org_id=                          revoke
// A key is a signed token for the account that made it, limited to one
// organisation and to GET requests. It works as `Authorization: Bearer <key>`,
// follows that account's own page permissions, and stops the moment it is
// revoked, expires, or the account's password changes. Keys can't make new
// keys, and a superadmin account can't have one.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { ApiKey } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const DAYS = [30, 90, 365];
const MAX_ACTIVE = 10;

class ApiKeyController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await ApiKey.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ createdAt: -1 }).lean();
      const now = Date.now();
      const data = rows.map((k) => ({ _id: k._id, name: k.name, hint: k.hint, created_at: k.createdAt, expires_at: k.expires_at, last_used_at: k.last_used_at, status: k.revoked_at ? "revoked" : new Date(k.expires_at).getTime() <= now ? "expired" : "active" }));
      return res.status(ST_CODES.OK).json({ status: true, data });
    } catch (e) {
      console.error("api key list error", e);
      return bad(res, "Couldn't load API keys", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (res.locals.is_superadmin) return bad(res, "A superadmin account can't have API keys", ST_CODES.FORBIDDEN);
      const name = String(req.body?.name ?? "").trim().slice(0, 40);
      if (name.length < 2) return bad(res, "Give the key a name (2 to 40 characters), e.g. the tool that will use it");
      const days = Number(req.body?.days ?? 90);
      if (!DAYS.includes(days)) return bad(res, "Choose 30, 90 or 365 days");
      const active = await ApiKey.countDocuments({ organization_id: org, admin_id: res.locals.user_id, revoked_at: null, expires_at: { $gt: new Date() } });
      if (active >= MAX_ACTIVE) return bad(res, `You can have up to ${MAX_ACTIVE} active keys. Revoke one first.`);
      const jti = crypto.randomBytes(16).toString("hex");
      const expires_at = new Date(Date.now() + days * 86400000);
      const key = jwt.sign({ userId: String(res.locals.user_id), role: "admin", api_key: jti, api_org: org, iat_ms: Date.now() }, process.env.JWT_SECRET, { expiresIn: `${days}d` });
      const row = await ApiKey.create({ organization_id: org, admin_id: res.locals.user_id, name, jti, hint: key.slice(-6), expires_at, created_by: res.locals.actor_name || "" });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Copy the key now: it won't be shown again.", data: { _id: row._id, name, expires_at, key } });
    } catch (e) {
      console.error("api key create error", e);
      return bad(res, "Couldn't create the key", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async revoke(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Key not found", ST_CODES.NOT_FOUND);
      const row = await ApiKey.findOneAndUpdate({ _id: req.params.id, organization_id: org, admin_id: res.locals.user_id, revoked_at: null }, { $set: { revoked_at: new Date() } }, { new: true }).lean();
      if (!row) return bad(res, "Key not found, or already revoked", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Key revoked" });
    } catch (e) {
      console.error("api key revoke error", e);
      return bad(res, "Couldn't revoke the key", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new ApiKeyController();
