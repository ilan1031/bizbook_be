const mongoose = require("mongoose");
const DealCollection = mongoose.model("Deal");
const PipelineStageCollection = mongoose.model("PipelineStage");
const queryHelper = require("../helpers/query");
const commonHelper = require("../helpers/commonHelpers");
const ST_CODES = require("../helpers/statusCodeHelpers");
const crm = require("../helpers/crm");
const { logActivity } = require("./crmActivityController");

class DealController {
  async createDeal(req, res) {
    try {
      const bData = req.body;
      const { organization_id } = bData;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id || !bData.title) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id and title are mandatory." });
      }
      const stages = await crm.stagesFor(admin_id, String(organization_id));
      const stage = bData.stage_id ? stages.find((s) => s.stage_id === bData.stage_id) : stages[0];
      if (!stage) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Unknown pipeline stage." });
      const deal_id = await commonHelper.generateUniqueId(DealCollection, "deal_id", 4, "DL");
      const deal = await DealCollection.create({
        deal_id,
        admin_id,
        organization_id: String(organization_id),
        lead_id: bData.lead_id,
        contact_id: bData.contact_id,
        title: bData.title,
        value: bData.value || 0,
        currency: bData.currency || "INR",
        stage_id: stage.stage_id,
        probability: bData.probability || stage.win_probability,
        expected_close_date: bData.expected_close_date,
        assigned_to: bData.assigned_to,
        assigned_to_name: bData.assigned_to_name,
        tags: Array.isArray(bData.tags) ? bData.tags : [],
        created_by_actor_id: res.locals.actor_id,
        created_by_actor_name: res.locals.actor_name,
      });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Deal created.", data: deal });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async getDeals(req, res) {
    try {
      let { limit = 50, page = 1, stage_id, status, assigned_to } = req.query;
      const { organization_id } = req.query;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id is mandatory." });
      }
      limit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
      page = Math.max(parseInt(page, 10) || 1, 1);

      const query = { admin_id, organization_id: String(organization_id), deleted_at: null };
      if (stage_id) query.stage_id = stage_id;
      if (status) query.status = status;
      if (assigned_to) query.assigned_to = assigned_to;

      const results = await queryHelper.findData(DealCollection, query, {}, { createdAt: -1 }, limit, page);
      const total = await queryHelper.countDocuments(DealCollection, query);
      return res.status(ST_CODES.OK).json({
        status: true,
        message: results?.status && results.msg.length ? "Deals retrieved." : "No deals found.",
        total,
        data: results?.status ? results.msg : [],
      });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async getDealById(req, res) {
    try {
      const { deal_id } = req.params;
      const { organization_id } = req.query;
      const admin_id = res.locals.user_id;
      if (!deal_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const deal = await DealCollection.findOne({ deal_id, admin_id, organization_id: String(organization_id), deleted_at: null }).lean();
      if (!deal) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Deal not found." });
      return res.status(ST_CODES.OK).json({ status: true, message: "Deal retrieved.", data: deal });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async updateDeal(req, res) {
    try {
      const { deal_id, organization_id, ...rest } = req.body;
      const admin_id = res.locals.user_id;
      if (!deal_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      // The stage is changed through /deals/stage, which also sets won/lost.
      const changes = crm.pick(rest, ["title", "value", "currency", "expected_close_date", "assigned_to", "assigned_to_name", "tags", "contact_id", "lost_reason", "custom_fields"]);
      const updated = await queryHelper.updateData(
        DealCollection,
        { deal_id, admin_id, organization_id: String(organization_id), deleted_at: null },
        changes
      );
      if (!updated.status) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: updated.msg });
      return res.status(ST_CODES.OK).json({ status: true, message: "Deal updated.", data: updated.msg });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  // Drag-to-column on the Kanban board
  async updateStage(req, res) {
    try {
      const { deal_id, organization_id, stage_id } = req.body;
      const admin_id = res.locals.user_id;
      if (!deal_id || !organization_id || !stage_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const org = String(organization_id);
      const stage = await PipelineStageCollection.findOne({ stage_id, admin_id, organization_id: org, deleted_at: null }).lean();
      if (!stage) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Stage not found." });

      const update = { stage_id, probability: stage.win_probability };
      if (stage.is_won) {
        update.status = "won";
        update.won_at = new Date();
      } else if (stage.is_lost) {
        update.status = "lost";
        update.lost_at = new Date();
      } else {
        update.status = "open";
      }

      const updated = await DealCollection.findOneAndUpdate(
        { deal_id, admin_id, organization_id: org, deleted_at: null },
        { $set: update },
        { new: true }
      );
      if (!updated) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Deal not found." });

      await logActivity({
        admin_id,
        organization_id: org,
        entity_type: "deal",
        entity_id: deal_id,
        type: "stage_change",
        body: `Moved to ${stage.name}`,
        created_by_actor_id: res.locals.actor_id,
        created_by_actor_name: res.locals.actor_name,
      });

      return res.status(ST_CODES.OK).json({ status: true, message: "Deal stage updated.", data: updated });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async deleteDeal(req, res) {
    try {
      const { deal_id, organization_id } = req.body;
      const admin_id = res.locals.user_id;
      if (!deal_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const deleted = await queryHelper.softDeleteData(DealCollection, { deal_id, admin_id, organization_id: String(organization_id) });
      if (!deleted.status) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: deleted.msg });
      return res.status(ST_CODES.OK).json({ status: true, message: "Deal deleted." });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }
}

module.exports = new DealController();
