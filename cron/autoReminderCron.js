// Every morning at 9:00 (server time) the organisations that switched on
// automatic payment reminders have them sent. See helpers/autoReminders.js.
const cron = require("node-cron");
const cronLock = require("../helpers/cronLock");
const { runAll } = require("../helpers/autoReminders");

cron.schedule("0 9 * * *", cronLock.once("auto-reminders", async () => {
  try {
    const summary = await runAll();
    console.log(`[${new Date().toISOString()}] Automatic payment reminders: ${summary.length} organisation(s) processed`);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Automatic payment reminders failed:`, error);
  }
}));
