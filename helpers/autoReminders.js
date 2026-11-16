// Automatic payment reminders: each morning, every organisation that has them
// switched on emails the customers whose invoice is exactly N days from its due
// date for each N the organisation chose (e.g. 3 days before, 1, 7 and 14 days
// late). It uses the same message, log and 24-hour cooldown as the manual
// reminders, so nobody is nagged twice and every attempt is on record.
const mongoose = require("mongoose");
const mailer = require("./mailer");

const MAX_PER_ORG = 200;

// Runs one organisation's schedule. Returns { sent, skipped, failed }.
const runOne = async (schedule) => {
  const { internals } = require("../controllers/paymentReminderController");
  const ReminderLog = require("../model/reminderLogSchema");
  const out = { sent: 0, skipped: 0, failed: 0 };
  if (!schedule.enabled || !schedule.days?.length) return out;
  if (!mailer.canSendMail()) return { ...out, skipped: -1 };
  const org = Number(schedule.organization_id);
  const orgDoc = await mongoose.model("Organization").findOne({ organization_id: org }, { org_name: 1 }).lean();
  const orgName = orgDoc?.org_name || "Your supplier";
  const open = await internals.openInvoices(org, schedule.admin_id);
  const now = Date.now();
  let count = 0;
  for (const inv of open) {
    // days_past_due is positive when late, negative before the due date.
    if (!schedule.days.includes(inv.days_past_due)) continue;
    if (!inv.email || (inv.last_reminded && now - new Date(inv.last_reminded).getTime() < internals.COOLDOWN_MS)) {
      out.skipped += 1;
      continue;
    }
    if (count >= MAX_PER_ORG) break;
    count += 1;
    const r = await mailer.sendMail({ to: inv.email, fromName: orgName, ...internals.message(inv, orgName) });
    await ReminderLog.create({
      organization_id: org, admin_id: schedule.admin_id, invoice_ref: inv._id, invoice_number: inv.invoice_number, customer_name: inv.customer_name,
      to: inv.email, days_past_due: inv.days_past_due, balance: inv.balance, ok: Boolean(r.ok), auto: true, error: r.ok ? "" : String(r.error || ""),
    });
    if (r.ok) out.sent += 1;
    else out.failed += 1;
  }
  return out;
};

// Every enabled organisation. One failing organisation does not stop the rest.
const runAll = async () => {
  const AutoReminder = mongoose.model("AutoReminder");
  const schedules = await AutoReminder.find({ enabled: true }).lean();
  const summary = [];
  for (const s of schedules) {
    try {
      const r = await runOne(s);
      await AutoReminder.updateOne({ _id: s._id }, { $set: { last_run_at: new Date(), last_run_sent: Math.max(0, r.sent) } });
      summary.push({ organization_id: s.organization_id, ...r });
    } catch (error) {
      console.error("auto reminder error for org", s.organization_id, error);
      summary.push({ organization_id: s.organization_id, error: String(error?.message || error) });
    }
  }
  return summary;
};

module.exports = { runOne, runAll };
