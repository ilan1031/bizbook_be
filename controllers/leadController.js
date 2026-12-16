const mongoose = require("mongoose");
const { Readable } = require("stream");
const csv = require("csv-parser");
const LeadCollection = mongoose.model("Lead");
const ContactCollection = mongoose.model("Contact");
const queryHelper = require("../helpers/query");
const commonHelper = require("../helpers/commonHelpers");
const ST_CODES = require("../helpers/statusCodeHelpers");
const crm = require("../helpers/crm");
const { plainText } = require("../helpers/sanitize");
const { logActivity } = require("./crmActivityController");

const MAX_IMPORT_ROWS = 2000;

class LeadController {
  // Create a lead (manual)
  async createLead(req, res) {
    try {
      const bData = req.body;
      const { organization_id } = bData;
      const admin_id = res.locals.user_id;

      if (!admin_id || !organization_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({
          status: false,
          message: "Missing required parameters: organization_id is mandatory.",
        });
      }
      if (!bData.name && !bData.company_name) {
        return res.status(ST_CODES.BAD_REQUEST).json({
          status: false,
          message: "Lead name or company name is required.",
        });
      }

      const lead_id = await commonHelper.generateUniqueId(LeadCollection, "lead_id", 4, "LD");

      const payload = {
        lead_id,
        admin_id,
        organization_id: String(organization_id),
        name: bData.name,
        email: bData.email,
        phone: bData.phone,
        company_name: bData.company_name,
        designation: bData.designation,
        source: bData.source || "manual",
        status: bData.status || "new",
        assigned_to: bData.assigned_to,
        assigned_to_name: bData.assigned_to_name,
        tags: Array.isArray(bData.tags) ? bData.tags : [],
        notes: plainText(bData.notes, 2000),
        custom_fields: bData.custom_fields || {},
        created_by_actor_id: res.locals.actor_id,
        created_by_actor_name: res.locals.actor_name,
      };

      const created = await queryHelper.insertData(LeadCollection, payload);
      if (!created.status) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: created.msg });
      }
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Lead created", data: created.msg });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  // Mine existing Contacts into leads (bulk, idempotent on source_contact_id)
  async importFromContacts(req, res) {
    try {
      const { organization_id, contact_ids } = req.body;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id is mandatory." });
      }

      const contactQuery = { admin_id, organization_id: String(organization_id), deleted_at: null };
      if (Array.isArray(contact_ids) && contact_ids.length) contactQuery.contact_id = { $in: contact_ids };

      const contacts = await ContactCollection.find(contactQuery).lean();
      let createdCount = 0;
      for (const c of contacts) {
        const exists = await LeadCollection.findOne({ organization_id: String(organization_id), source_contact_id: c.contact_id, deleted_at: null });
        if (exists) continue;
        const lead_id = await commonHelper.generateUniqueId(LeadCollection, "lead_id", 4, "LD");
        await LeadCollection.create({
          lead_id,
          admin_id,
          organization_id: String(organization_id),
          name: c.contact_name,
          email: c.email,
          phone: c.phone || c.mobile,
          company_name: c.company_name,
          source: "contact_import",
          source_contact_id: c.contact_id,
          created_by_actor_id: res.locals.actor_id,
          created_by_actor_name: res.locals.actor_name,
        });
        createdCount += 1;
      }

      return res.status(ST_CODES.OK).json({ status: true, message: `${createdCount} lead(s) created from contacts.`, data: { createdCount } });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  // Bulk CSV import. The organisation must be in the query string: the sign-in
  // check runs before the upload is parsed, so it can't see a form field.
  async bulkImportLeads(req, res) {
    try {
      const { organization_id } = req.query;
      const admin_id = res.locals.user_id;
      if (!admin_id || !organization_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id is mandatory." });
      }
      if (!req.file) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "No file uploaded" });
      }

      const rows = await new Promise((resolve, reject) => {
        const out = [];
        Readable.from([req.file.buffer])
          .pipe(csv({ mapHeaders: ({ header }) => header.replace(/^\uFEFF/, "").trim() }))
          .on("data", (data) => out.push(data))
          .on("end", () => resolve(out))
          .on("error", reject);
      });
      if (rows.length > MAX_IMPORT_ROWS) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: `Import at most ${MAX_IMPORT_ROWS} rows at a time.` });
      }

      let createdCount = 0;
      for (const row of rows) {
        const name = row.name || row.Name || row.contact_name;
        const email = row.email || row.Email;
        if (!name && !email) continue;
        const lead_id = await commonHelper.generateUniqueId(LeadCollection, "lead_id", 4, "LD");
        await LeadCollection.create({
          lead_id,
          admin_id,
          organization_id: String(organization_id),
          name: plainText(name, 120),
          email: plainText(email, 160),
          phone: plainText(row.phone || row.Phone, 40),
          company_name: plainText(row.company_name || row.Company || row.company, 160),
          source: "csv_import",
          created_by_actor_id: res.locals.actor_id,
          created_by_actor_name: res.locals.actor_name,
        });
        createdCount += 1;
      }
      return res.status(ST_CODES.OK).json({ status: true, message: `${createdCount} lead(s) imported.`, data: { createdCount, totalRows: rows.length } });
    } catch (error) {
      return crm.serverError(res, "lead import", error);
    }
  }

  async getLeads(req, res) {
    try {
      let { limit = 20, page = 1, status, assigned_to, search } = req.query;
      const { organization_id } = req.query;
      const admin_id = res.locals.user_id;

      if (!admin_id || !organization_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "organization_id is mandatory." });
      }
      limit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 500);
      page = Math.max(parseInt(page, 10) || 1, 1);

      const query = { admin_id, organization_id: String(organization_id), deleted_at: null };
      if (status) query.status = status;
      if (assigned_to) query.assigned_to = assigned_to;
      if (search) {
        const re = new RegExp(crm.escapeRegex(String(search).trim().slice(0, 100)), "i");
        query.$or = [{ name: re }, { email: re }, { company_name: re }, { phone: re }];
      }

      const sort = { createdAt: -1 };
      const results = await queryHelper.findData(LeadCollection, query, {}, sort, limit, page);
      const total = await queryHelper.countDocuments(LeadCollection, query);

      return res.status(ST_CODES.OK).json({
        status: true,
        message: results?.status && results.msg.length ? "Leads retrieved." : "No leads found.",
        total,
        data: results?.status ? results.msg : [],
      });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async getLeadById(req, res) {
    try {
      const { lead_id } = req.params;
      const { organization_id } = req.query;
      const admin_id = res.locals.user_id;
      if (!lead_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const lead = await LeadCollection.findOne({ lead_id, admin_id, organization_id: String(organization_id), deleted_at: null }).lean();
      if (!lead) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Lead not found." });
      return res.status(ST_CODES.OK).json({ status: true, message: "Lead retrieved.", data: lead });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async updateLead(req, res) {
    try {
      const { lead_id, organization_id, ...rest } = req.body;
      const admin_id = res.locals.user_id;
      if (!lead_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const changes = crm.pick(rest, ["name", "email", "phone", "company_name", "designation", "status", "source", "assigned_to", "assigned_to_name", "tags", "notes", "custom_fields"]);
      if (changes.notes !== undefined) changes.notes = plainText(changes.notes, 2000);

      const updated = await queryHelper.updateData(
        LeadCollection,
        { lead_id, admin_id, organization_id: String(organization_id), deleted_at: null },
        changes
      );
      if (!updated.status) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: updated.msg });
      return res.status(ST_CODES.OK).json({ status: true, message: "Lead updated.", data: updated.msg });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  async deleteLead(req, res) {
    try {
      const { lead_id, organization_id } = req.body;
      const admin_id = res.locals.user_id;
      if (!lead_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }
      const deleted = await queryHelper.softDeleteData(LeadCollection, { lead_id, admin_id, organization_id: String(organization_id) });
      if (!deleted.status) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: deleted.msg });
      return res.status(ST_CODES.OK).json({ status: true, message: "Lead deleted." });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }

  // Convert a lead into a Deal
  async convertLead(req, res) {
    try {
      const { lead_id, organization_id, title, value, currency, stage_id, expected_close_date } = req.body;
      const admin_id = res.locals.user_id;
      if (!lead_id || !organization_id || !admin_id) {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Missing required parameters." });
      }

      const lead = await LeadCollection.findOne({ lead_id, admin_id, organization_id: String(organization_id), deleted_at: null });
      if (!lead) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Lead not found." });
      if (lead.status === "converted") {
        return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Lead already converted." });
      }

      const stages = await crm.stagesFor(admin_id, String(organization_id));
      const stage = stage_id ? stages.find((s) => s.stage_id === stage_id) : stages[0];
      if (!stage) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: "Unknown pipeline stage." });

      const DealCollection = mongoose.model("Deal");
      const deal_id = await commonHelper.generateUniqueId(DealCollection, "deal_id", 4, "DL");
      const deal = await DealCollection.create({
        deal_id,
        admin_id,
        organization_id: String(organization_id),
        lead_id,
        title: title || lead.company_name || lead.name || "New Deal",
        value: value || 0,
        currency: currency || "INR",
        stage_id: stage.stage_id,
        probability: stage.win_probability,
        expected_close_date,
        assigned_to: lead.assigned_to,
        assigned_to_name: lead.assigned_to_name,
        created_by_actor_id: res.locals.actor_id,
        created_by_actor_name: res.locals.actor_name,
      });

      lead.status = "converted";
      lead.converted_to_deal_id = deal.deal_id;
      lead.converted_at = new Date();
      await lead.save();

      await logActivity({
        admin_id,
        organization_id: String(organization_id),
        entity_type: "lead",
        entity_id: lead_id,
        type: "stage_change",
        body: `Converted to deal ${deal.deal_id}`,
        created_by_actor_id: res.locals.actor_id,
        created_by_actor_name: res.locals.actor_name,
      });

      return res.status(ST_CODES.CREATED).json({ status: true, message: "Lead converted to deal.", data: deal });
    } catch (error) {
      return crm.serverError(res, "request", error);
    }
  }
}

module.exports = new LeadController();
