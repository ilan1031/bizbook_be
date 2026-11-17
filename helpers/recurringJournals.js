// Recurring journal entries: a template that posts the same entry every week,
// month, quarter or year (rent, depreciation, loan interest, accruals).
//
// Each day the ones that have come due are posted, dated on their due date, and
// move on to the next one. A template that was switched off or missed days
// catches up, at most 12 entries a run. It stops, with the reason saved, when
// the books are locked for a due date or an account has gone, rather than skip it.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const commonHelper = require("./commonHelpers");

const MAX_CATCH_UP = 12;
const STEP = { weekly: [1, "week"], monthly: [1, "month"], quarterly: [3, "month"], yearly: [1, "year"] };
const money = (n) => commonHelper.formatRupee(n);

// The date after `date` for a frequency. Monthly ones keep the day of the
// month where they can (the 31st lands on a month end, then returns to the 31st
// via `anchorDay`).
const nextAfter = (date, frequency, anchorDay) => {
  const [n, unit] = STEP[frequency];
  const moved = dayjs(date).add(n, unit);
  if (unit === "week") return moved.format("YYYY-MM-DD");
  const day = Math.min(anchorDay || dayjs(date).date(), moved.daysInMonth());
  return moved.date(day).format("YYYY-MM-DD");
};

// Posts every due entry of one template. Returns { posted, stopped }.
const runOne = async (tpl, today = dayjs().format("YYYY-MM-DD")) => {
  const RJ = mongoose.model("RecurringJournal");
  const Journal = mongoose.model("Journal");
  let posted = 0;
  let next = tpl.next_date;
  const anchor = tpl.anchor_day || dayjs(tpl.next_date).date();
  const lock = await mongoose.model("PeriodLock").findOne({ organization_id: tpl.organization_id, admin_id: tpl.admin_id }).select("locked_until").lean();
  const lockedUntil = lock?.locked_until ? dayjs(lock.locked_until).format("YYYY-MM-DD") : "";
  const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: tpl.organization_id }).lean();
  const have = new Set((coa?.chart_of_accounts || []).map((a) => a.account_id));
  let stopped = "";
  while (next <= today && (!tpl.end_date || next <= tpl.end_date) && posted < MAX_CATCH_UP) {
    if (lockedUntil && next <= lockedUntil) {
      stopped = `The books are locked up to ${dayjs(lockedUntil).format("DD-MM-YYYY")}, so the entry for ${dayjs(next).format("DD-MM-YYYY")} wasn't posted`;
      break;
    }
    if (tpl.lines.some((l) => !have.has(l.account_id))) {
      stopped = "An account in this entry no longer exists";
      break;
    }
    const total = tpl.lines.filter((l) => l.side === "Debit").reduce((t, l) => t + Math.round(l.amount * 100), 0) / 100;
    const journal_id = await commonHelper.generateUniqueId(Journal, "journal_id", 5, "JL");
    await Journal.create({
      organization_id: tpl.organization_id, admin_id: tpl.admin_id, journal_id, journal_date: new Date(`${next}T00:00:00`), journal_date_formatted: commonHelper.formatDateString(next),
      total_amount: total, total_amount_formatted: money(total), type: "Manual Journal", reference_number: `REC-${tpl.name}`.slice(0, 40), notes: `Recurring: ${tpl.name}`.slice(0, 200),
      line_items: tpl.lines.map((l) => ({ coa_account_id: l.account_id, coa_account_name: l.account_name, creditOrDebit: l.side, amount: l.amount, amount_formatted: money(l.amount) })), posting_status: "posted",
    });
    posted += 1;
    next = nextAfter(next, tpl.frequency, anchor);
  }
  const finished = tpl.end_date && next > tpl.end_date;
  await RJ.updateOne(
    { _id: tpl._id },
    { $set: { next_date: next, last_error: stopped, ...(posted ? { last_run_at: new Date() } : {}), ...(finished ? { active: false } : {}) }, $inc: { runs: posted } }
  );
  return { posted, stopped, next_date: next, finished: Boolean(finished) };
};

const runAll = async (today) => {
  const RJ = mongoose.model("RecurringJournal");
  const due = await RJ.find({ active: true, next_date: { $lte: today || dayjs().format("YYYY-MM-DD") } }).lean();
  const summary = [];
  for (const tpl of due) {
    try {
      summary.push({ id: String(tpl._id), name: tpl.name, ...(await runOne(tpl, today)) });
    } catch (error) {
      console.error("recurring journal error", tpl.name, error);
      await RJ.updateOne({ _id: tpl._id }, { $set: { last_error: String(error?.message || error).slice(0, 200) } }).catch(() => {});
      summary.push({ id: String(tpl._id), name: tpl.name, error: String(error?.message || error) });
    }
  }
  return summary;
};

module.exports = { runOne, runAll, nextAfter, MAX_CATCH_UP };
