// Recurring journal entries.
//   GET    /recurring-journals?org_id=
//   POST   /recurring-journals  { org_id, name, frequency, start_date, end_date?, lines: [{ account_id, side: Debit|Credit, amount }], notes? }
//   PATCH  /recurring-journals/:id   { name?, active?, end_date?, notes? }   (the lines and dates are fixed once made)
//   POST   /recurring-journals/:id/run  { org_id }    post what is due now
//   DELETE /recurring-journals/:id?org_id=
// A daily job posts the due entries (helpers/recurringJournals.js).
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const runner = require("../helpers/recurringJournals");
const { RecurringJournal } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const validDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = dayjs(new Date(+m[1], +m[2] - 1, +m[3]));
  return d.year() === +m[1] && d.month() === +m[2] - 1 && d.date() === +m[3];
};
const amountOk = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1e11 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

class RecurringJournalController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await RecurringJournal.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ name: 1 }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map((r) => ({ ...r, amount: r.lines.filter((l) => l.side === "Debit").reduce((t, l) => t + Math.round(l.amount * 100), 0) / 100 })) });
    } catch (e) {
      console.error("recurring journal list error", e);
      return bad(res, "Couldn't load recurring entries", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      const name = clean(b.name, 60);
      if (name.length < 2) return bad(res, "Give it a name (2 to 60 characters)");
      if (!["weekly", "monthly", "quarterly", "yearly"].includes(b.frequency)) return bad(res, "Choose weekly, monthly, quarterly or yearly");
      if (!validDay(b.start_date)) return bad(res, "Pick a real start date");
      if (b.end_date && (!validDay(b.end_date) || b.end_date < b.start_date)) return bad(res, "The end date must be a real date on or after the start");
      if (b.start_date < dayjs().subtract(2, "year").format("YYYY-MM-DD")) return bad(res, "The start date can be at most 2 years back");
      if (!Array.isArray(b.lines) || b.lines.length < 2 || b.lines.length > 20) return bad(res, "An entry needs 2 to 20 lines");
      const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: org }).lean();
      const accounts = new Map((coa?.chart_of_accounts || []).map((a) => [a.account_id, a]));
      let debit = 0;
      let credit = 0;
      const lines = [];
      for (const l of b.lines) {
        const acc = accounts.get(String(l?.account_id));
        if (!acc) return bad(res, "A line uses an account that isn't in your chart of accounts");
        if (!["Debit", "Credit"].includes(l.side)) return bad(res, "Each line is a Debit or a Credit");
        if (!amountOk(l.amount)) return bad(res, "Each amount is more than 0, with up to 2 decimals");
        if (l.side === "Debit") debit += Math.round(l.amount * 100);
        else credit += Math.round(l.amount * 100);
        lines.push({ account_id: acc.account_id, account_name: acc.account_name, side: l.side, amount: l.amount });
      }
      if (debit !== credit) return bad(res, `Debits (₹${debit / 100}) and credits (₹${credit / 100}) must be equal`);
      if (!lines.some((l) => l.side === "Debit") || !lines.some((l) => l.side === "Credit")) return bad(res, "An entry needs at least one debit and one credit");
      if (await RecurringJournal.exists({ organization_id: org, name })) return bad(res, `There is already one called "${name}"`);
      const row = await RecurringJournal.create({ organization_id: org, admin_id: res.locals.user_id, name, frequency: b.frequency, next_date: b.start_date, anchor_day: dayjs(b.start_date).date(), end_date: b.end_date || "", lines, notes: clean(b.notes, 300) });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Recurring entry added", data: row });
    } catch (e) {
      console.error("recurring journal create error", e);
      return bad(res, "Couldn't add it", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async update(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const row = await RecurringJournal.findOne({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const b = req.body || {};
      if (b.name !== undefined) {
        const name = clean(b.name, 60);
        if (name.length < 2) return bad(res, "Give it a name (2 to 60 characters)");
        if (await RecurringJournal.exists({ organization_id: org, name, _id: { $ne: row._id } })) return bad(res, `There is already one called "${name}"`);
        row.name = name;
      }
      if (b.end_date !== undefined) {
        if (b.end_date && (!validDay(b.end_date) || b.end_date < row.next_date)) return bad(res, "The end date must be a real date on or after the next entry");
        row.end_date = b.end_date || "";
      }
      if (b.notes !== undefined) row.notes = clean(b.notes, 300);
      if (b.active !== undefined) {
        row.active = b.active === true;
        if (row.active) row.last_error = "";
      }
      await row.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: row });
    } catch (e) {
      console.error("recurring journal update error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async runNow(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const row = await RecurringJournal.findOne({ _id: req.params.id, organization_id: org }).lean();
      if (!row) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      if (!row.active) return bad(res, "Switch it on first");
      const out = await runner.runOne(row);
      if (out.stopped) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: out.stopped, data: out });
      return res.status(ST_CODES.OK).json({ status: true, message: out.posted ? `${out.posted} entr${out.posted === 1 ? "y" : "ies"} posted` : "Nothing is due yet", data: out });
    } catch (e) {
      console.error("recurring journal run error", e);
      return bad(res, "Couldn't post the entries", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async remove(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const row = await RecurringJournal.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted. Entries already posted stay in your books." });
    } catch (e) {
      console.error("recurring journal delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new RecurringJournalController();
