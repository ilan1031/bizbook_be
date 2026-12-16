const mongoose = require("mongoose");
const CrmActivityCollection = mongoose.model("CrmActivity");
const EmailLogCollection = mongoose.model("EmailLog");
const queryHelper = require("../helpers/query");
const commonHelper = require("../helpers/commonHelpers");
const ST_CODES = require("../helpers/statusCodeHelpers");
const crm = require("../helpers/crm");
const { plainText } = require("../helpers/sanitize");

// Internal helper other CRM controllers call directly (not an HTTP handler).
// Writes one timeline entry; failures are logged but never thrown, so a
// logging problem can't break the caller's primary action.
async function logActivity(fields) {
  try {
    const activity_id = await commonHelper.generateUniqueId(CrmActivityCollection, "activity_id", 5, "AC");
    return await CrmActivityCollection.create({ activity_id, ...fields });
  } catch (error) {
    console.error("logActivity Error:", error.message);
    return null;
  }
}

class CrmActivityController {
  async createActivity(req, res) {
    try {
      const { organization_id, entity_type, entity_id, type, body, due_date } = req.body;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id || !entity_type || !entity_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      if (!["lead", "deal"].includes(entity_type)) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "entity_type must be lead or deal." });
      if (type && !["note", "call", "meeting", "followup_task"].includes(type)) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Unknown activity type." });
      if (!crm.allowed(res, entity_type, "create")) return res.status(ST_CODES.FORBIDDEN).json({ status: false, message: "You don't have permission to add to this record." });
      const created = await logActivity({
        admin_id,
        organization_id: String(organization_id),
        entity_type,
        entity_id,
        type: type || "note",
        body: plainText(body, 2000),
        due_date,
        created_by_actor_id: res.locals.actor_id,
        created_by_actor_name: res.locals.actor_name,
      });
      if (!created) return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Could not create activity." });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Activity logged.", data: created });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async completeTask(req, res) {
    try {
      const { activity_id, organization_id } = req.body;
      const admin_id = res.locals.user_id;
      if (!activity_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const found = await CrmActivityCollection.findOne({ activity_id, admin_id, organization_id: String(organization_id), deleted_at: null }).lean();
      if (!found) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Activity not found." });
      if (!crm.allowed(res, found.entity_type, "edit")) return res.status(ST_CODES.FORBIDDEN).json({ status: false, message: "You don't have permission to change this record." });
      const updated = await queryHelper.updateData(
        CrmActivityCollection,
        { activity_id, admin_id, organization_id: String(organization_id) },
        { completed_at: new Date() }
      );
      if (!updated.status) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: updated.msg });
      return res.status(ST_CODES.OK).json({ status: true, message: "Task completed.", data: updated.msg });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async deleteActivity(req, res) {
    try {
      const { activity_id, organization_id } = req.body;
      const admin_id = res.locals.user_id;
      if (!activity_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const found = await CrmActivityCollection.findOne({ activity_id, admin_id, organization_id: String(organization_id), deleted_at: null }).lean();
      if (!found) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Activity not found." });
      if (!crm.allowed(res, found.entity_type, "delete")) return res.status(ST_CODES.FORBIDDEN).json({ status: false, message: "You don't have permission to change this record." });
      const deleted = await queryHelper.softDeleteData(CrmActivityCollection, { activity_id, admin_id, organization_id: String(organization_id) });
      if (!deleted.status) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: deleted.msg });
      return res.status(ST_CODES.OK).json({ status: true, message: "Activity deleted." });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  // Merged conversation timeline: CRM activities + CRM messages (WhatsApp/in-app) + CRM emails (EmailLog)
  async getTimeline(req, res) {
    try {
      const { organization_id, entity_type, entity_id } = req.query;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id || !entity_type || !entity_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id, entity_type and entity_id are required." });
      }
      if (!["lead", "deal"].includes(entity_type)) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "entity_type must be lead or deal." });
      if (!crm.allowed(res, entity_type, "view")) return res.status(ST_CODES.FORBIDDEN).json({ status: false, message: "You don't have permission to view this record." });
      const org = String(organization_id);

      const CrmMessageCollection = mongoose.model("CrmMessage");
      const emailOrderType = entity_type === "deal" ? "crm_deal" : "crm_lead";

      const [activities, messages, emails] = await Promise.all([
        CrmActivityCollection.find({ admin_id, organization_id: org, entity_type, entity_id, deleted_at: null }).sort({ createdAt: -1 }).lean(),
        CrmMessageCollection.find({ admin_id, organization_id: org, entity_type, entity_id, deleted_at: null }).sort({ createdAt: -1 }).lean(),
        EmailLogCollection.find({ organization_id: org, order_type: emailOrderType, order_id: entity_id }).sort({ created_at: -1 }).lean(),
      ]);

      const timeline = [
        ...activities.map((a) => ({ kind: "activity", ...a, created_at: a.createdAt })),
        ...messages.map((m) => ({ kind: "message", ...m, created_at: m.createdAt })),
        ...emails.map((e) => ({ kind: "email", ...e })),
      ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

      return res.status(ST_CODES.OK).json({ status: true, message: "Timeline retrieved.", data: timeline });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }
}

module.exports = Object.assign(new CrmActivityController(), { logActivity });
