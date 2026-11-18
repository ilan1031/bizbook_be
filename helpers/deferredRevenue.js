// Deferred revenue: money received for work done later (an annual contract, a
// prepaid subscription) sits in Unearned Revenue, then is recognised as sales a
// month at a time. A schedule lists the monthly entries; each one is posted, on
// its date, as: debit Unearned Revenue, credit Sales.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const commonHelper = require("./commonHelpers");

const money = (n) => commonHelper.formatRupee(n);

// Splits `total` rupees into `months` monthly amounts, in paise so they add up
// exactly: the odd paise land on the first entries.
const split = (total, months) => {
  const paise = Math.round(total * 100);
  const base = Math.floor(paise / months);
  const extra = paise - base * months;
  return Array.from({ length: months }, (_, i) => (base + (i < extra ? 1 : 0)) / 100);
};

// Dates one month apart that keep the start's day of the month where they can.
const datesFrom = (start, months) => {
  const first = dayjs(start);
  return Array.from({ length: months }, (_, i) => {
    const moved = first.add(i, "month");
    return moved.date(Math.min(first.date(), moved.daysInMonth())).format("YYYY-MM-DD");
  });
};

// Posts the due, unposted entries of one schedule. Returns { posted, stopped }.
const runOne = async (schedule, today = dayjs().format("YYYY-MM-DD")) => {
  const Schedule = mongoose.model("DeferredSchedule");
  const Journal = mongoose.model("Journal");
  const lock = await mongoose.model("PeriodLock").findOne({ organization_id: schedule.organization_id, admin_id: schedule.admin_id }).select("locked_until").lean();
  const lockedUntil = lock?.locked_until ? dayjs(lock.locked_until).format("YYYY-MM-DD") : "";
  let posted = 0;
  let stopped = "";
  for (const entry of schedule.entries) {
    if (entry.journal_id || entry.date > today) continue;
    if (lockedUntil && entry.date <= lockedUntil) {
      stopped = `The books are locked up to ${dayjs(lockedUntil).format("DD-MM-YYYY")}, so the entry for ${dayjs(entry.date).format("DD-MM-YYYY")} wasn't posted`;
      break;
    }
    const journal_id = await commonHelper.generateUniqueId(Journal, "journal_id", 5, "JL");
    const line = (id, name, side) => ({ coa_account_id: id, coa_account_name: name, creditOrDebit: side, amount: entry.amount, amount_formatted: money(entry.amount) });
    await Journal.create({
      organization_id: schedule.organization_id, admin_id: schedule.admin_id, journal_id, journal_date: new Date(`${entry.date}T00:00:00`), journal_date_formatted: commonHelper.formatDateString(entry.date),
      total_amount: entry.amount, total_amount_formatted: money(entry.amount), type: "Manual Journal", reference_number: `DEF-${schedule.name}`.slice(0, 40), notes: `Revenue recognised: ${schedule.name}`.slice(0, 200),
      line_items: [line(schedule.deferral_account_id, schedule.deferral_account_name, "Debit"), line(schedule.revenue_account_id, schedule.revenue_account_name, "Credit")], posting_status: "posted",
    });
    await Schedule.updateOne({ _id: schedule._id, "entries._id": entry._id }, { $set: { "entries.$.journal_id": journal_id, "entries.$.posted_at": new Date() } });
    posted += 1;
  }
  const fresh = await Schedule.findById(schedule._id).lean();
  const done = fresh.entries.every((e) => e.journal_id);
  await Schedule.updateOne({ _id: schedule._id }, { $set: { last_error: stopped, ...(done ? { status: "completed" } : {}) } });
  return { posted, stopped, completed: done };
};

const runAll = async (today) => {
  const Schedule = mongoose.model("DeferredSchedule");
  const date = today || dayjs().format("YYYY-MM-DD");
  const due = await Schedule.find({ status: "active", entries: { $elemMatch: { journal_id: "", date: { $lte: date } } } }).lean();
  const summary = [];
  for (const s of due) {
    try {
      summary.push({ id: String(s._id), name: s.name, ...(await runOne(s, date)) });
    } catch (error) {
      console.error("deferred revenue error", s.name, error);
      await Schedule.updateOne({ _id: s._id }, { $set: { last_error: String(error?.message || error).slice(0, 200) } }).catch(() => {});
      summary.push({ id: String(s._id), name: s.name, error: String(error?.message || error) });
    }
  }
  return summary;
};

module.exports = { split, datesFrom, runOne, runAll };
