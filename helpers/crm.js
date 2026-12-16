// Small shared pieces of the CRM controllers: pipeline stages, safe errors,
// safe updates and the per-record-type permission check.
const mongoose = require("mongoose");
const commonHelper = require("./commonHelpers");
const ST_CODES = require("./statusCodeHelpers");
const rbac = require("./rbac");

const DEFAULT_STAGES = [
  { name: "New", order: 1, win_probability: 10 },
  { name: "Qualified", order: 2, win_probability: 25 },
  { name: "Proposal", order: 3, win_probability: 50 },
  { name: "Negotiation", order: 4, win_probability: 75 },
  { name: "Won", order: 5, win_probability: 100, is_won: true },
  { name: "Lost", order: 6, win_probability: 0, is_lost: true },
];

// The organisation's stages in order, creating the default set on first use.
const stagesFor = async (admin_id, organization_id) => {
  const Stage = mongoose.model("PipelineStage");
  const query = { admin_id, organization_id, deleted_at: null };
  let stages = await Stage.find(query).sort({ order: 1 }).lean();
  if (stages.length) return stages;
  for (const s of DEFAULT_STAGES) {
    const stage_id = await commonHelper.generateUniqueId(Stage, "stage_id", 3, "ST");
    await Stage.create({ stage_id, admin_id, organization_id, ...s });
  }
  return Stage.find(query).sort({ order: 1 }).lean();
};

// The caller's own message only; database and code details stay in the log.
const serverError = (res, where, error) => {
  console.error(`CRM ${where} error:`, error);
  return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Something went wrong" });
};

// Only the listed fields of a request body; anything else (owner, organisation,
// ids, deleted_at, audit names) can't be changed by the caller.
const pick = (body, fields) => Object.fromEntries(fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Whether the signed-in user may do `action` on leads or deals.
const allowed = (res, entityType, action) => {
  if (res.user?.role === "superadmin") return true;
  return rbac.canDo(res.user, entityType === "deal" ? "deals" : "leads", action);
};

module.exports = { DEFAULT_STAGES, stagesFor, serverError, pick, escapeRegex, allowed };
