// Retainer invoices: money a customer pays before the work is billed.
//   GET  /retainers?org_id=&status=&customer_id=
//   GET  /retainers/:number?org_id=
//   POST /retainers  { org_id, customer_id, date, amount, description?, status?: draft|sent }
//   POST /retainers/:number/payments  { org_id, amount, date, account_id, reference? }
//        Dr bank/cash, Cr Unearned Revenue (the money is owed back in goods or services).
//   POST /retainers/:number/apply  { org_id, date, applications: [{ invoice_id, amount }] }
//        Dr Unearned Revenue, Cr Accounts Receivable, and the invoice's balance drops.
//   POST /retainers/:number/void  only while nothing has been received
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const commonHelper = require("../helpers/commonHelpers");
const { toPaise, fromPaise } = require("../helpers/accountingHelper");
const { Retainer } = require("../model/businessFeaturesSchema");

const UNEARNED = { id: "AC_024", name: "Unearned Revenue" };
const RECEIVABLE = { id: "AC_019", name: "Accounts Receivable" };
const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const money = (n) => commonHelper.formatRupee(n);
const rupees = (v) => {
  const ok = typeof v === "number" ? Number.isFinite(v) : /^\d+(\.\d{1,2})?$/.test(String(v ?? "").trim());
  const n = Number(v);
  return ok && n > 0 && n <= 1e10 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? n : null;
};
const parseDate = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
};
const orgIds = (org) => [String(org), Number(org)];
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const newJournalId = () => commonHelper.generateUniqueId(mongoose.model("Journal"), "journal_id", 5, "JL");
const present = (r) => ({ ...r, unused: fromPaise(toPaise(r.received) - toPaise(r.applied)), due: fromPaise(toPaise(r.amount) - toPaise(r.received)) });
const line = (acc, side, amount) => ({ coa_account_id: acc.id, coa_account_name: acc.name, creditOrDebit: side, amount, amount_formatted: money(amount) });

const journalOf = (r, journal_id, date, type, lines, amount, admin_id) => ({
  organization_id: String(r.organization_id), admin_id, journal_id, journal_date: date,
  journal_date_formatted: commonHelper.formatDateString(date), total_amount: amount, total_amount_formatted: money(amount),
  type, reference_number: r.retainer_number, customer_name: r.customer_name, line_items: lines, posting_status: "posted",
});

const statusOf = (r) => {
  if (r.status === "void") return "void";
  const rec = toPaise(r.received);
  if (rec === 0) return r.status === "draft" ? "draft" : "sent";
  if (toPaise(r.applied) >= toPaise(r.amount)) return "applied";
  return rec >= toPaise(r.amount) ? "paid" : "partially paid";
};

class RetainerController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org, admin_id: res.locals.user_id };
      if (req.query.status) q.status = String(req.query.status);
      if (req.query.customer_id) q.customer_id = String(req.query.customer_id);
      const rows = await Retainer.find(q).sort({ date: -1, _id: -1 }).limit(500).lean();
      const live = rows.filter((r) => r.status !== "void");
      const sum = (f) => fromPaise(live.reduce((t, r) => t + toPaise(f(r)), 0));
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map(present), totals: { received: sum((r) => r.received), unused: sum((r) => r.received - r.applied) } });
    } catch (e) {
      console.error("retainer list error", e);
      return bad(res, "Couldn't load retainer invoices", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async get(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = await Retainer.findOne({ organization_id: org, retainer_number: req.params.number }).lean();
      if (!r) return bad(res, "Retainer invoice not found", ST_CODES.NOT_FOUND);
      const invoices = await mongoose.model("Invoice").find(
        { organization_id: { $in: orgIds(org) }, customer_id: r.customer_id, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void", "paid", "Paid"] } },
        { invoice_id: 1, invoice_number: 1, total: 1, balance: 1, due_date: 1 }
      ).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: { ...present(r), open_invoices: invoices.filter((i) => Number(i.balance ?? i.total) > 0) } });
    } catch (e) {
      console.error("retainer get error", e);
      return bad(res, "Couldn't load the retainer invoice", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      const amount = rupees(b.amount);
      if (amount === null) return bad(res, "Enter the retainer amount (more than 0, up to 2 decimals)");
      const date = parseDate(b.date);
      if (!date) return bad(res, "Pick a valid date");
      const contact = await mongoose.model("Contact").findOne({ contact_id: String(b.customer_id || ""), contact_type: "Customer", organization_id: org, deleted_at: null }).lean();
      if (!contact) return bad(res, "Choose a customer");
      const retainer_number = await commonHelper.generateUniqueId(Retainer, "retainer_number", 5, "RET");
      const row = await Retainer.create({
        organization_id: org, admin_id: res.locals.user_id, retainer_number, customer_id: contact.contact_id, customer_name: contact.contact_name,
        date, amount, description: clean(b.description, 500), status: b.status === "sent" ? "sent" : "draft",
      });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Retainer invoice created", data: present(row.toObject()) });
    } catch (e) {
      console.error("retainer create error", e);
      return bad(res, "Couldn't create the retainer invoice", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async receive(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      const amount = rupees(b.amount);
      if (amount === null) return bad(res, "Enter the amount received (more than 0, up to 2 decimals)");
      const date = parseDate(b.date);
      if (!date) return bad(res, "Pick a valid date");
      let out;
      await mongoose.connection.transaction(async (session) => {
        const r = await Retainer.findOne({ organization_id: org, retainer_number: req.params.number }, null, { session });
        if (!r) throw fail("Retainer invoice not found", 404);
        if (r.status === "void") throw fail("This retainer invoice is void");
        if (toPaise(amount) > toPaise(r.amount) - toPaise(r.received)) throw fail(`Only ${money(fromPaise(toPaise(r.amount) - toPaise(r.received)))} is still due on this retainer invoice`);
        const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: org }).lean();
        const account = (coa?.chart_of_accounts || []).find((a) => a.account_id === b.account_id);
        if (!account || !["cash", "bank"].includes(account.account_type)) throw fail("Choose a cash or bank account");
        const journal_id = await newJournalId();
        await mongoose.model("Journal").create(
          [journalOf(r, journal_id, date, "Retainer Payment", [line({ id: account.account_id, name: account.account_name }, "Debit", amount), line(UNEARNED, "Credit", amount)], amount, res.locals.user_id)],
          { session }
        );
        r.payments.push({ amount, date, account_id: account.account_id, account_name: account.account_name, reference: clean(b.reference, 100), journal_id });
        r.received = fromPaise(toPaise(r.received) + toPaise(amount));
        r.status = statusOf(r);
        await r.save({ session });
        out = r;
      });
      return res.status(ST_CODES.OK).json({ status: true, message: "Payment recorded", data: present(out.toObject()) });
    } catch (e) {
      if (e.status) return bad(res, e.message, e.status);
      console.error("retainer receive error", e);
      return bad(res, "Couldn't record the payment", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async apply(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const date = parseDate(req.body?.date);
      if (!date) return bad(res, "Pick a valid date");
      const asked = (Array.isArray(req.body?.applications) ? req.body.applications : []).map((a) => ({ id: String(a?.invoice_id || ""), amount: rupees(a?.amount) }));
      if (!asked.length || asked.some((a) => !a.id || a.amount === null)) return bad(res, "Enter an amount for each invoice");
      if (new Set(asked.map((a) => a.id)).size !== asked.length) return bad(res, "List each invoice once");
      let out;
      await mongoose.connection.transaction(async (session) => {
        const r = await Retainer.findOne({ organization_id: org, retainer_number: req.params.number }, null, { session });
        if (!r) throw fail("Retainer invoice not found", 404);
        if (r.status === "void") throw fail("This retainer invoice is void");
        const total = asked.reduce((t, a) => t + toPaise(a.amount), 0);
        const unused = toPaise(r.received) - toPaise(r.applied);
        if (total > unused) throw fail(`Only ${money(fromPaise(unused))} of the money received is unused`);
        const Invoice = mongoose.model("Invoice");
        const journal_id = await newJournalId();
        for (const a of asked) {
          const filter = { organization_id: { $in: orgIds(org) }, invoice_id: a.id, customer_id: r.customer_id, deleted_at: null };
          const inv = await Invoice.findOne(filter, null, { session });
          if (!inv || ["draft", "void", "paid"].includes(String(inv.status).toLowerCase())) throw fail("That invoice isn't open for this customer");
          const due = toPaise(inv.balance ?? inv.total);
          if (toPaise(a.amount) > due) throw fail(`${inv.invoice_number} has only ${money(fromPaise(due))} due`);
          const left = due - toPaise(a.amount);
          await Invoice.updateOne(filter, { $set: { balance: fromPaise(left), balance_formatted: money(fromPaise(left)), status: left === 0 ? "paid" : "partially paid", status_formatted: left === 0 ? "Paid" : "Partially Paid" }, $inc: { credits_applied: a.amount } }, { session });
          r.applications.push({ invoice_id: inv.invoice_id, invoice_number: inv.invoice_number, amount: a.amount, date, journal_id });
        }
        const amount = fromPaise(total);
        await mongoose.model("Journal").create(
          [journalOf(r, journal_id, date, "Retainer Applied", [line(UNEARNED, "Debit", amount), line(RECEIVABLE, "Credit", amount)], amount, res.locals.user_id)],
          { session }
        );
        r.applied = fromPaise(toPaise(r.applied) + total);
        r.status = statusOf(r);
        await r.save({ session });
        out = r;
      });
      return res.status(ST_CODES.OK).json({ status: true, message: "Applied to the invoices", data: present(out.toObject()) });
    } catch (e) {
      if (e.status) return bad(res, e.message, e.status);
      console.error("retainer apply error", e);
      return bad(res, "Couldn't apply the retainer", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async void(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = await Retainer.findOne({ organization_id: org, retainer_number: req.params.number });
      if (!r) return bad(res, "Retainer invoice not found", ST_CODES.NOT_FOUND);
      if (r.status === "void") return bad(res, "Already void");
      if (r.payments.length || r.applications.length) return bad(res, "Money has been received on this retainer invoice, so it can't be voided");
      r.status = "void";
      await r.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Voided", data: present(r.toObject()) });
    } catch (e) {
      console.error("retainer void error", e);
      return bad(res, "Couldn't void", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new RetainerController();
