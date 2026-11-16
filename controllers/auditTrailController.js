// GET /audit-trail?org_id=&page=&limit=&entity=&actor=&from=&to=   the edit log of an organisation
// GET /audit-trail/verify?org_id=                                   whether the log is complete and untouched
const ST_CODES = require("../helpers/statusCodeHelpers");
const { AuditEntry, verify } = require("../helpers/auditTrail");

const bad = (res, message) => res.status(ST_CODES.BAD_REQUEST).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || "")) ? String(req.query.org_id) : null);
const day = (v) => {
  const m = String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 ? d : null;
};

class AuditTrailController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org };
      if (req.query.entity) q.entity = String(req.query.entity).slice(0, 60);
      if (req.query.actor) q.actor_name = new RegExp(String(req.query.actor).slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const from = req.query.from ? day(req.query.from) : null;
      const to = req.query.to ? day(req.query.to) : null;
      if ((req.query.from && !from) || (req.query.to && !to)) return bad(res, "Dates must be valid (YYYY-MM-DD)");
      if (from || to) q.at = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: new Date(to.getTime() + 86400000) } : {}) };
      const page = Math.max(parseInt(req.query.page) || 1, 1);
      const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
      const [rows, total] = await Promise.all([
        AuditEntry.find(q).sort({ seq: -1 }).skip((page - 1) * limit).limit(limit).select("-prev_hash -hash -__v").lean(),
        AuditEntry.countDocuments(q),
      ]);
      res.status(ST_CODES.OK).json({ status: true, data: rows, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
    } catch (error) {
      console.error("audit trail list error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't load the audit trail" });
    }
  }

  async verify(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      res.status(ST_CODES.OK).json({ status: true, data: await verify(org) });
    } catch (error) {
      console.error("audit trail verify error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't check the audit trail" });
    }
  }
}

module.exports = new AuditTrailController();
