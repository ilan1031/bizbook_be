const mongoose = require("mongoose");
const PipelineStageCollection = mongoose.model("PipelineStage");
const commonHelper = require("../helpers/commonHelpers");
const ST_CODES = require("../helpers/statusCodeHelpers");
const crm = require("../helpers/crm");

class PipelineStageController {
  // Returns this org's stages, seeding the defaults on first use.
  async getStages(req, res) {
    try {
      const { organization_id } = req.query;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id is mandatory." });
      }
      const stages = await crm.stagesFor(admin_id, String(organization_id));

      return res.status(ST_CODES.OK).json({ status: true, message: "Stages retrieved.", data: stages });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async createStage(req, res) {
    try {
      const { organization_id, name, order, win_probability } = req.body;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id || !name) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id and name are mandatory." });
      }
      const stage_id = await commonHelper.generateUniqueId(PipelineStageCollection, "stage_id", 3, "ST");
      const stage = await PipelineStageCollection.create({
        stage_id,
        admin_id,
        organization_id: String(organization_id),
        name,
        order: order || 0,
        win_probability: win_probability || 0,
      });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Stage created.", data: stage });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async updateStage(req, res) {
    try {
      const { stage_id, organization_id, ...rest } = req.body;
      const admin_id = res.locals.user_id;
      if (!stage_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const changes = crm.pick(rest, ["name", "order", "win_probability", "is_won", "is_lost"]);
      const updated = await PipelineStageCollection.findOneAndUpdate(
        { stage_id, admin_id, organization_id: String(organization_id) },
        { $set: changes },
        { new: true }
      );
      if (!updated) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Stage not found." });
      return res.status(ST_CODES.OK).json({ status: true, message: "Stage updated.", data: updated });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async deleteStage(req, res) {
    try {
      const { stage_id, organization_id } = req.body;
      const admin_id = res.locals.user_id;
      if (!stage_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const DealCollection = mongoose.model("Deal");
      const inUse = await DealCollection.countDocuments({ stage_id, organization_id: String(organization_id), deleted_at: null, status: "open" });
      if (inUse > 0) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: `Cannot delete: ${inUse} open deal(s) are in this stage.` });
      }
      await PipelineStageCollection.findOneAndUpdate(
        { stage_id, admin_id, organization_id: String(organization_id) },
        { $set: { deleted_at: new Date() } }
      );
      return res.status(ST_CODES.OK).json({ status: true, message: "Stage deleted." });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }
}

module.exports = new PipelineStageController();
