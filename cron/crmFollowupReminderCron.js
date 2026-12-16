// Every morning, surface CRM follow-up tasks (crmActivityModel entries of
// type "followup_task") that are due today or overdue and not yet
// completed. For now this just logs a per-organisation summary; a future
// pass can email/notify the assigned team member via helpers/mailer.js.
const cron = require("node-cron");
const mongoose = require("mongoose");
const cronLock = require("../helpers/cronLock");

async function collectDueFollowups() {
  const CrmActivityCollection = mongoose.model("CrmActivity");
  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);

  const due = await CrmActivityCollection.find({
    type: "followup_task",
    completed_at: null,
    deleted_at: null,
    due_date: { $lte: endOfToday },
  }).lean();

  const byOrg = due.reduce((acc, task) => {
    acc[task.organization_id] = (acc[task.organization_id] || 0) + 1;
    return acc;
  }, {});
  return { total: due.length, byOrg };
}

cron.schedule("0 8 * * *", cronLock.once("crm-followup-reminders", async () => {
  try {
    const summary = await collectDueFollowups();
    console.log(`[${new Date().toISOString()}] CRM follow-up reminders: ${summary.total} due task(s) across ${Object.keys(summary.byOrg).length} organisation(s)`);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] CRM follow-up reminders failed:`, error);
  }
}));

module.exports = { collectDueFollowups };
