// Scheduled jobs run inside every server process. With more than one server
// (or a restart overlapping a deploy) each would run the same job, and a day's
// recurring invoices or reminders would go out twice. A job wrapped in once()
// first claims its time slot in the database; only the process that gets the
// claim runs it. Nothing about a job is reachable over HTTP.
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  { key: { type: String, required: true, unique: true }, at: { type: Date, default: Date.now }, expires_at: { type: Date, required: true } },
  { versionKey: false }
);
schema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
const CronRun = mongoose.models.CronRun || mongoose.model("CronRun", schema);

// The job's own name plus the current hour: a daily job gets one claim a day.
const once = (name, job) => async () => {
  const slot = new Date().toISOString().slice(0, 13);
  try {
    await CronRun.create({ key: `${name}:${slot}`, expires_at: new Date(Date.now() + 7 * 86400000) });
  } catch (error) {
    if (error?.code === 11000) return undefined; // another server has this run
    throw error;
  }
  try {
    return await job();
  } catch (error) {
    require("./alerts").notify("job-failed", `Scheduled job "${name}" failed`, error);
    throw error;
  }
};

module.exports = { once };
