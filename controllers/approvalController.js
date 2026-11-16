// Approval workflows: a document over a set amount needs sign-off first.
//   GET  /approvals/rules?org_id=
//   PUT  /approvals/rules/:module  { org_id, enabled, min_amount, approver_ids[], allow_self_approval }
//   POST /approvals  { org_id, module, record_id, record_label?, amount, note? }     ask for approval
//   GET  /approvals?org_id=&status=&to_decide=1&mine=1
//   GET  /approvals/check?org_id=&module=&record_id=                                   is it needed / approved yet
//   POST /approvals/:id/decide  { org_id, decision: approved|rejected, comment? }
//   DELETE /approvals/:id?org_id=                                                      withdraw a pending request
// The organisation's owner can always approve. Nobody approves their own
// request unless the rule allows it.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { ApprovalRule, ApprovalRequest } = require("../model/businessFeaturesSchema");

const MODULES = ["invoice", "bill", "expense", "purchaseorder", "creditnote", "payment"];
const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const money = (v) => {
  const n = typeof v === "number" ? v : /^\d+(\.\d{1,2})?$/.test(String(v ?? "").trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1e11 ? Math.round(n * 100) / 100 : null;
};
const actorOf = (res) => ({ id: String(res.locals.actor_id || res.locals.user_id), name: res.locals.actor_name || "" });
const isOwner = (res) => String(res.locals.actor_id || res.locals.user_id) === String(res.locals.user_id);
const canDecide = (rule, res, request) => {
  const me = actorOf(res).id;
  if (me === request.requested_by && !rule?.allow_self_approval) return false;
  return isOwner(res) || Boolean(rule?.approver_ids?.includes(me));
};

class ApprovalController {
  async listRules(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await ApprovalRule.find({ organization_id: org, admin_id: res.locals.user_id }).lean();
      const byModule = new Map(rows.map((r) => [r.module, r]));
      const data = MODULES.map((m) => byModule.get(m) || { module: m, enabled: false, min_amount: 0, approver_ids: [], allow_self_approval: false });
      return res.status(ST_CODES.OK).json({ status: true, data });
    } catch (e) {
      console.error("approval rules error", e);
      return bad(res, "Couldn't load the rules", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async saveRule(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const module = req.params.module;
      if (!MODULES.includes(module)) return bad(res, "Unknown document type");
      const b = req.body || {};
      const min = b.min_amount === undefined ? 0 : money(b.min_amount);
      if (min === null) return bad(res, "Enter the amount from which approval is needed (0 or more, up to 2 decimals)");
      const approvers = [...new Set((Array.isArray(b.approver_ids) ? b.approver_ids : []).map(String))];
      if (approvers.length > 20 || approvers.some((a) => !mongoose.isValidObjectId(a))) return bad(res, "Choose approvers from your team");
      if (approvers.length && (await mongoose.model("user").countDocuments({ _id: { $in: approvers } })) !== approvers.length) return bad(res, "Choose approvers from your team");
      const enabled = b.enabled === true;
      const rule = await ApprovalRule.findOneAndUpdate(
        { organization_id: org, module },
        { $set: { admin_id: res.locals.user_id, enabled, min_amount: min, approver_ids: approvers, allow_self_approval: b.allow_self_approval === true } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).lean();
      return res.status(ST_CODES.OK).json({ status: true, message: "Rule saved", data: rule });
    } catch (e) {
      console.error("approval rule save error", e);
      return bad(res, "Couldn't save the rule", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async request(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      if (!MODULES.includes(b.module)) return bad(res, "Unknown document type");
      const record_id = clean(b.record_id, 80);
      if (!record_id) return bad(res, "Choose the document to send for approval");
      const amount = money(b.amount);
      if (amount === null) return bad(res, "Enter the document's amount");
      const rule = await ApprovalRule.findOne({ organization_id: org, module: b.module }).lean();
      if (!rule?.enabled) return bad(res, "Approval isn't switched on for this document type");
      if (amount < rule.min_amount) return bad(res, `No approval needed below ₹${rule.min_amount}`);
      if (await ApprovalRequest.exists({ organization_id: org, module: b.module, record_id, status: { $in: ["pending", "approved"] } })) {
        return bad(res, "This document is already waiting for approval or approved");
      }
      const me = actorOf(res);
      const row = await ApprovalRequest.create({
        organization_id: org, admin_id: res.locals.user_id, module: b.module, record_id, record_label: clean(b.record_label, 80),
        amount, note: clean(b.note, 500), requested_by: me.id, requested_by_name: me.name,
      });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Sent for approval", data: row });
    } catch (e) {
      console.error("approval request error", e);
      return bad(res, "Couldn't send for approval", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org, admin_id: res.locals.user_id };
      if (["pending", "approved", "rejected", "cancelled"].includes(req.query.status)) q.status = req.query.status;
      if (req.query.mine === "1") q.requested_by = actorOf(res).id;
      const rows = await ApprovalRequest.find(q).sort({ createdAt: -1 }).limit(300).lean();
      const rules = new Map((await ApprovalRule.find({ organization_id: org }).lean()).map((r) => [r.module, r]));
      let data = rows.map((r) => ({ ...r, can_decide: r.status === "pending" && canDecide(rules.get(r.module), res, r) }));
      if (req.query.to_decide === "1") data = data.filter((r) => r.can_decide);
      return res.status(ST_CODES.OK).json({ status: true, data });
    } catch (e) {
      console.error("approval list error", e);
      return bad(res, "Couldn't load approvals", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async check(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const module = String(req.query.module || "");
      if (!MODULES.includes(module)) return bad(res, "Unknown document type");
      const amount = req.query.amount === undefined ? 0 : money(req.query.amount);
      if (amount === null) return bad(res, "amount must be a number");
      const rule = await ApprovalRule.findOne({ organization_id: org, module }).lean();
      const needed = Boolean(rule?.enabled && amount >= rule.min_amount);
      const last = await ApprovalRequest.findOne({ organization_id: org, module, record_id: clean(req.query.record_id, 80) }).sort({ createdAt: -1 }).lean();
      const status = last?.status || "none";
      return res.status(ST_CODES.OK).json({ status: true, data: { required: needed, status, cleared: !needed || status === "approved" } });
    } catch (e) {
      console.error("approval check error", e);
      return bad(res, "Couldn't check", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async decide(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Request not found", ST_CODES.NOT_FOUND);
      const decision = req.body?.decision;
      if (!["approved", "rejected"].includes(decision)) return bad(res, "Choose approve or reject");
      const comment = clean(req.body?.comment, 500);
      if (decision === "rejected" && comment.length < 3) return bad(res, "Say why it is rejected");
      const request = await ApprovalRequest.findOne({ _id: req.params.id, organization_id: org });
      if (!request) return bad(res, "Request not found", ST_CODES.NOT_FOUND);
      if (request.status !== "pending") return bad(res, `This request is already ${request.status}`);
      const rule = await ApprovalRule.findOne({ organization_id: org, module: request.module }).lean();
      if (!canDecide(rule, res, request)) {
        const mine = actorOf(res).id === request.requested_by;
        return bad(res, mine ? "You can't approve your own request" : "You aren't an approver for this document type", ST_CODES.FORBIDDEN);
      }
      const me = actorOf(res);
      Object.assign(request, { status: decision, decided_by: me.id, decided_by_name: me.name, decided_at: new Date(), comment });
      await request.save();
      return res.status(ST_CODES.OK).json({ status: true, message: decision === "approved" ? "Approved" : "Rejected", data: request });
    } catch (e) {
      console.error("approval decide error", e);
      return bad(res, "Couldn't record the decision", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async withdraw(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Request not found", ST_CODES.NOT_FOUND);
      const request = await ApprovalRequest.findOne({ _id: req.params.id, organization_id: org });
      if (!request) return bad(res, "Request not found", ST_CODES.NOT_FOUND);
      if (request.status !== "pending") return bad(res, `This request is already ${request.status}`);
      if (request.requested_by !== actorOf(res).id && !isOwner(res)) return bad(res, "Only the person who asked can withdraw it", ST_CODES.FORBIDDEN);
      request.status = "cancelled";
      await request.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Withdrawn", data: request });
    } catch (e) {
      console.error("approval withdraw error", e);
      return bad(res, "Couldn't withdraw", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new ApprovalController();
