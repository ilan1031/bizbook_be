// A little after midnight each day, the recurring journal entries that have
// come due are posted. See helpers/recurringJournals.js.
const cron = require("node-cron");
const { runAll } = require("../helpers/recurringJournals");

cron.schedule("30 0 * * *", async () => {
  try {
    const summary = await runAll();
    console.log(`[${new Date().toISOString()}] Recurring journals: ${summary.length} template(s) processed`);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Recurring journals failed:`, error);
  }
});
