// A little after midnight each day, the recurring journal entries that have
// come due are posted. See helpers/recurringJournals.js.
const cron = require("node-cron");
const cronLock = require("../helpers/cronLock");
const { runAll } = require("../helpers/recurringJournals");
const deferred = require("../helpers/deferredRevenue");

cron.schedule("30 0 * * *", cronLock.once("recurring-journals", async () => {
  try {
    const summary = await runAll();
    console.log(`[${new Date().toISOString()}] Recurring journals: ${summary.length} template(s) processed`);
    const recognised = await deferred.runAll();
    console.log(`[${new Date().toISOString()}] Deferred revenue: ${recognised.length} schedule(s) processed`);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Recurring journals failed:`, error);
  }
}));
