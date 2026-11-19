// Data-protection requests (India's DPDP Act): see my data, correct it, erase it.
//   POST /privacy/requests  { type: access|correction|erasure|withdraw-consent, note }
//   GET  /privacy/requests                 the signed-in account's own requests
//   GET  /privacy/export                   everything held under this account, as JSON
//   GET  /admin/privacy-requests?status=   (superadmin) every request
//   PATCH /admin/privacy-requests/:id  { status: open|in-progress|done|refused, response }
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");

const TYPES = ["access", "correction", "erasure", "withdraw-consent"];
const STATUSES = ["open", "in-progress", "done", "refused"];

const schema = new mongoose.Schema(
  {
    admin_id: { type: String, required: true, index: true },
    email: { type: String, default: "" },
    type: { type: String, enum: TYPES, required: true },
    note: { type: String, default: "" },
    status: { type: String, enum: STATUSES, default: "open" },
    response: { type: String, default: "" },
    due_at: { type: Date, required: true },
    closed_at: { type: Date, default: null },
  },
  { timestamps: true }
);
const PrivacyRequest = mongoose.models.PrivacyRequest || mongoose.model("PrivacyRequest", schema);

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, success: false, message });
const clean = (v, max) => String(v ?? "").trim().slice(0, max);

// Never part of an export, whichever collection they sit in.
const SECRET_FIELDS = new Set(["password", "login_otp", "allowed_ips", "sign_in_code_log", "secret", "key_hash", "jti", "token"]);
const MAX_PER_COLLECTION = 20000;
const EXCLUDED_MODELS = new Set(["user", "LoginAttempt", "ApiKey", "PrivacyRequest", "CronRun", "FileOwner", "WebhookDelivery"]);

const strip = (value, depth = 0) => {
  if (depth > 12 || value === null || typeof value !== "object" || value instanceof Date || value instanceof mongoose.Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((v) => strip(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) if (!SECRET_FIELDS.has(k)) out[k] = strip(v, depth + 1);
  return out;
};

class PrivacyController {
  async create(req, res) {
    try {
      const type = String(req.body?.type || "");
      if (!TYPES.includes(type)) return bad(res, "Choose what you are asking for");
      const note = clean(req.body?.note, 1000);
      if ((type === "correction" || type === "erasure") && note.length < 5) return bad(res, "Say what you want corrected or erased");
      const owner = String(res.locals.actor_id || res.locals.user_id);
      if (await PrivacyRequest.exists({ admin_id: owner, type, status: { $in: ["open", "in-progress"] } })) return bad(res, "You already have an open request of this kind");
      const row = await PrivacyRequest.create({ admin_id: owner, email: clean(res.user?.email, 120), type, note, due_at: new Date(Date.now() + 30 * 86400000) });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Request received. We reply within 7 days and resolve within 30.", data: row });
    } catch (e) {
      console.error("privacy request error", e);
      return bad(res, "Couldn't record the request", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async mine(req, res) {
    const rows = await PrivacyRequest.find({ admin_id: String(res.locals.actor_id || res.locals.user_id) }).sort({ createdAt: -1 }).limit(100).lean();
    return res.status(ST_CODES.OK).json({ status: true, data: rows });
  }

  async export(req, res) {
    try {
      const adminId = String(res.locals.user_id);
      const ids = [adminId, ...(mongoose.isValidObjectId(adminId) ? [new mongoose.Types.ObjectId(adminId)] : [])];
      const me = await mongoose.model("user").findById(adminId).select("email mobile company_name createdAt").lean();
      const out = { exported_at: new Date().toISOString(), account: me ? strip(me) : null, data: {} };
      for (const name of mongoose.modelNames()) {
        if (EXCLUDED_MODELS.has(name)) continue;
        const model = mongoose.model(name);
        if (!model.schema.path("admin_id")) continue;
        const rows = await model.collection.find({ admin_id: { $in: ids } }).limit(MAX_PER_COLLECTION).toArray();
        if (rows.length) out.data[name] = rows.map((r) => strip(r));
      }
      res.setHeader("Content-Disposition", 'attachment; filename="bizbooks-my-data.json"');
      return res.status(ST_CODES.OK).json(out);
    } catch (e) {
      console.error("privacy export error", e);
      return bad(res, "Couldn't prepare the export", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async adminList(req, res) {
    const q = STATUSES.includes(req.query.status) ? { status: req.query.status } : {};
    const rows = await PrivacyRequest.find(q).sort({ createdAt: -1 }).limit(300).lean();
    return res.status(ST_CODES.OK).json({ status: true, data: rows });
  }

  async adminUpdate(req, res) {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const status = String(req.body?.status || "");
      if (!STATUSES.includes(status)) return bad(res, "Unknown status");
      const response = clean(req.body?.response, 1000);
      if ((status === "done" || status === "refused") && response.length < 3) return bad(res, "Write the reply the person will receive");
      const row = await PrivacyRequest.findByIdAndUpdate(req.params.id, { $set: { status, response, closed_at: ["done", "refused"].includes(status) ? new Date() : null } }, { new: true }).lean();
      if (!row) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Updated", data: row });
    } catch (e) {
      console.error("privacy update error", e);
      return bad(res, "Couldn't update the request", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new PrivacyController();
