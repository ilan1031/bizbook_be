// Automatic payment reminders: settings, and a "run now" for testing.
//   GET  /reminders/auto?org_id=
//   PUT  /reminders/auto  { org_id, enabled, days: [-3, 1, 7, 14] }   days from the due date (negative = before)
//   POST /reminders/auto/run  { org_id }                              run this organisation's schedule now
const ST_CODES = require("../helpers/statusCodeHelpers");
const auto = require("../helpers/autoReminders");
const { AutoReminder } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const DEFAULT_DAYS = [1, 7, 14];

class AutoReminderController {
  async get(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const row = await AutoReminder.findOne({ organization_id: org }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: row ? { enabled: row.enabled, days: row.days, last_run_at: row.last_run_at, last_run_sent: row.last_run_sent } : { enabled: false, days: DEFAULT_DAYS, last_run_at: null, last_run_sent: 0 } });
    } catch (e) {
      console.error("auto reminder get error", e);
      return bad(res, "Couldn't load the settings", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async save(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const days = req.body?.days === undefined ? DEFAULT_DAYS : req.body.days;
      if (!Array.isArray(days) || days.length > 6 || days.some((d) => !Number.isInteger(d) || d < -30 || d > 90)) {
        return bad(res, "Choose up to 6 whole days between 30 days before and 90 days after the due date");
      }
      const unique = [...new Set(days)].sort((a, b) => a - b);
      const enabled = req.body?.enabled === true;
      if (enabled && unique.length === 0) return bad(res, "Choose at least one day to remind on");
      const row = await AutoReminder.findOneAndUpdate({ organization_id: org }, { $set: { admin_id: res.locals.user_id, enabled, days: unique } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
      return res.status(ST_CODES.OK).json({ status: true, message: enabled ? "Automatic reminders are on" : "Automatic reminders are off", data: { enabled: row.enabled, days: row.days } });
    } catch (e) {
      console.error("auto reminder save error", e);
      return bad(res, "Couldn't save the settings", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async run(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const row = await AutoReminder.findOne({ organization_id: org }).lean();
      if (!row?.enabled) return bad(res, "Switch automatic reminders on first");
      const out = await auto.runOne(row);
      if (out.skipped === -1) return bad(res, "Email isn't set up, so reminders can't be sent.");
      await AutoReminder.updateOne({ _id: row._id }, { $set: { last_run_at: new Date(), last_run_sent: out.sent } });
      return res.status(ST_CODES.OK).json({ status: true, message: `${out.sent} reminder${out.sent === 1 ? "" : "s"} sent`, data: out });
    } catch (e) {
      console.error("auto reminder run error", e);
      return bad(res, "Couldn't run the reminders", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new AutoReminderController();
