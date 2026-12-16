// Nightly heuristic re-score of open leads: recency, source quality and
// activity count. Deliberately no LLM call here (bulk work would burn
// through the free-tier agent quota); on-demand qualitative scoring is a
// separate agent tool (crmAgentController's score_lead).
const cron = require("node-cron");
const mongoose = require("mongoose");
const cronLock = require("../helpers/cronLock");

const SOURCE_WEIGHT = {
  inbound_form: 30,
  inbound_email: 25,
  web_enrichment: 15,
  contact_import: 20,
  csv_import: 10,
  manual: 15,
};

async function scoreLeads() {
  const LeadCollection = mongoose.model("Lead");
  const CrmActivityCollection = mongoose.model("CrmActivity");

  const leads = await LeadCollection.find({ deleted_at: null, status: { $nin: ["converted", "lost"] } }).lean();
  let updated = 0;

  for (const lead of leads) {
    const activityCount = await CrmActivityCollection.countDocuments({
      organization_id: lead.organization_id,
      entity_type: "lead",
      entity_id: lead.lead_id,
      deleted_at: null,
    });

    const ageDays = (Date.now() - new Date(lead.createdAt).getTime()) / 86400000;
    const recencyScore = Math.max(0, 30 - ageDays); // fresher leads score higher
    const sourceScore = SOURCE_WEIGHT[lead.source] || 10;
    const activityScore = Math.min(40, activityCount * 5);

    const score = Math.round(Math.min(100, recencyScore + sourceScore + activityScore));
    if (score !== lead.score) {
      await LeadCollection.updateOne({ _id: lead._id }, { $set: { score } });
      updated += 1;
    }
  }
  return { total: leads.length, updated };
}

cron.schedule("30 2 * * *", cronLock.once("crm-lead-scoring", async () => {
  try {
    const summary = await scoreLeads();
    console.log(`[${new Date().toISOString()}] CRM lead scoring: ${summary.updated}/${summary.total} lead(s) re-scored`);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] CRM lead scoring failed:`, error);
  }
}));

module.exports = { scoreLeads };
