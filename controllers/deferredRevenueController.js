// Deferred revenue schedules.
//   GET    /deferred-revenue?org_id=
//   POST   /deferred-revenue  { org_id, name, total, months, start_date, deferral_account_id?, revenue_account_id? }
//   POST   /deferred-revenue/:id/run  { org_id }     post what is due now
//   POST   /deferred-revenue/:id/cancel  { org_id }  stop the entries not yet posted (those posted stay)
// The money must already be in the deferral account (Unearned Revenue by
// default), for example from a customer advance or a retainer. Each month
// moves a share of it to Sales. A daily job posts what is due.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const engine = require("../helpers/deferredRevenue");
const { DeferredSchedule } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const validDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = dayjs(new Date(+m[1], +m[2] - 1, +m[3]));
  return d.year() === +m[1] && d.month() === +m[2] - 1 && d.date() === +m[3];
};
const view = (s) => {
  const posted = s.entries.filter((e) => e.journal_id);
  const cents = (list) => list.reduce((t, e) => t + Math.round(e.amount * 100), 0) / 100;
  return { ...s, recognised: cents(posted), remaining: cents(s.entries.filter((e) => !e.journal_id)), entries_posted: posted.length };
};

class DeferredRevenueController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await DeferredSchedule.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ createdAt: -1 }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map(view) });
    } catch (e) {
      console.error("deferred list error", e);
      return bad(res, "Couldn't load schedules", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      const name = clean(b.name, 60);
      if (name.length < 2) return bad(res, "Give the schedule a name (2 to 60 characters)");
      const ok = typeof b.total === "number" && Number.isFinite(b.total) && b.total > 0 && b.total <= 1e10 && Math.abs(b.total * 100 - Math.round(b.total * 100)) < 1e-6;
      if (!ok) return bad(res, "Enter the total to recognise (more than 0, up to 2 decimals)");
      if (!Number.isInteger(b.months) || b.months < 2 || b.months > 60) return bad(res, "Spread it over 2 to 60 months");
      if (!validDay(b.start_date)) return bad(res, "Pick a real start date");
      if (b.start_date < dayjs().subtract(2, "year").format("YYYY-MM-DD")) return bad(res, "The start date can be at most 2 years back");
      const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: org }).lean();
      const accounts = new Map((coa?.chart_of_accounts || []).map((a) => [a.account_id, a]));
      const deferral = accounts.get(String(b.deferral_account_id || "AC_024"));
      const revenue = accounts.get(String(b.revenue_account_id || "AC_046"));
      if (!deferral) return bad(res, "Choose the account holding the money received in advance");
      if (!revenue) return bad(res, "Choose the sales account to recognise it in");
      if (deferral.account_id === revenue.account_id) return bad(res, "The two accounts must be different");
      if (["cash", "bank"].includes(deferral.account_type) || ["cash", "bank"].includes(revenue.account_type)) return bad(res, "Choose liability and income accounts, not bank or cash");
      if (await DeferredSchedule.exists({ organization_id: org, name })) return bad(res, `There is already a schedule called "${name}"`);
      const amounts = engine.split(b.total, b.months);
      const dates = engine.datesFrom(b.start_date, b.months);
      const row = await DeferredSchedule.create({
        organization_id: org, admin_id: res.locals.user_id, name, total: b.total, deferral_account_id: deferral.account_id, deferral_account_name: deferral.account_name,
        revenue_account_id: revenue.account_id, revenue_account_name: revenue.account_name, entries: dates.map((date, i) => ({ date, amount: amounts[i] })),
      });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Schedule added", data: view(row.toObject()) });
    } catch (e) {
      console.error("deferred create error", e);
      return bad(res, "Couldn't add the schedule", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async run(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const row = await DeferredSchedule.findOne({ _id: req.params.id, organization_id: org }).lean();
      if (!row) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      if (row.status !== "active") return bad(res, `This schedule is ${row.status}`);
      const out = await engine.runOne(row);
      if (out.stopped) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: out.stopped, data: out });
      return res.status(ST_CODES.OK).json({ status: true, message: out.posted ? `${out.posted} entr${out.posted === 1 ? "y" : "ies"} posted` : "Nothing is due yet", data: out });
    } catch (e) {
      console.error("deferred run error", e);
      return bad(res, "Couldn't post the entries", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async cancel(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const row = await DeferredSchedule.findOneAndUpdate({ _id: req.params.id, organization_id: org, status: "active" }, { $set: { status: "cancelled" } }, { new: true }).lean();
      if (!row) return bad(res, "Not found, or it is no longer active", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Cancelled. Entries already posted stay in your books.", data: view(row) });
    } catch (e) {
      console.error("deferred cancel error", e);
      return bad(res, "Couldn't cancel", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new DeferredRevenueController();
