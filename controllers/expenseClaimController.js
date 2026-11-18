// Expense claims: an employee's out-of-pocket spending, paid back after sign-off.
//   GET  /expense-claims?org_id=&status=
//   POST /expense-claims  { org_id, employee_name, title, lines: [{ date, description, account_id, amount }] }
//   POST /expense-claims/:id/approve  { org_id }              Dr each expense account, Cr Employee Reimbursements
//   POST /expense-claims/:id/reject   { org_id, reason }
//   POST /expense-claims/:id/pay      { org_id, account_id, date? }   Dr Employee Reimbursements, Cr bank/cash
//   POST /expense-claims/:id/cancel   { org_id }              only while still submitted
// Who may approve follows the "expense" approval rule: the owner and the listed
// approvers; nobody approves their own claim unless the rule allows it.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const commonHelper = require("../helpers/commonHelpers");
const { ExpenseClaim, ApprovalRule } = require("../model/businessFeaturesSchema");

const OWED = "AC_021"; // Employee Reimbursements
const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const actorOf = (res) => ({ id: String(res.locals.actor_id || res.locals.user_id), name: res.locals.actor_name || "" });
const isOwner = (res) => String(res.locals.actor_id || res.locals.user_id) === String(res.locals.user_id);
const validDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = dayjs(new Date(+m[1], +m[2] - 1, +m[3]));
  return d.year() === +m[1] && d.month() === +m[2] - 1 && d.date() === +m[3];
};
const cents = (n) => Math.round(Number(n) * 100);
const accountsOf = async (org) => {
  const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: org }).lean();
  return new Map((coa?.chart_of_accounts || []).map((a) => [a.account_id, a]));
};
const lockedUntil = async (org, admin) => {
  const lock = await mongoose.model("PeriodLock").findOne({ organization_id: org, admin_id: admin }).select("locked_until").lean();
  return lock?.locked_until ? dayjs(lock.locked_until).format("YYYY-MM-DD") : "";
};
const post = async (claim, day, lines, ref, notes) => {
  const Journal = mongoose.model("Journal");
  const journal_id = await commonHelper.generateUniqueId(Journal, "journal_id", 5, "JL");
  const total = lines.filter((l) => l.creditOrDebit === "Debit").reduce((t, l) => t + cents(l.amount), 0) / 100;
  await Journal.create({
    organization_id: claim.organization_id, admin_id: claim.admin_id, journal_id, journal_date: new Date(`${day}T00:00:00`), journal_date_formatted: commonHelper.formatDateString(day),
    total_amount: total, total_amount_formatted: commonHelper.formatRupee(total), type: "Manual Journal", reference_number: ref.slice(0, 40), notes: notes.slice(0, 200),
    line_items: lines.map((l) => ({ ...l, amount_formatted: commonHelper.formatRupee(l.amount) })), posting_status: "posted",
  });
  return journal_id;
};
const line = (id, name, side, amount) => ({ coa_account_id: id, coa_account_name: name, creditOrDebit: side, amount });

class ExpenseClaimController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org, admin_id: res.locals.user_id };
      if (["submitted", "approved", "rejected", "paid", "cancelled"].includes(req.query.status)) q.status = req.query.status;
      if (req.query.mine === "1") q.requested_by = actorOf(res).id;
      const rows = await ExpenseClaim.find(q).sort({ createdAt: -1 }).limit(300).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("expense claims list error", e);
      return bad(res, "Couldn't load claims", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      const employee = clean(b.employee_name, 60);
      const title = clean(b.title, 80);
      if (employee.length < 2) return bad(res, "Enter the employee's name");
      if (title.length < 2) return bad(res, "Give the claim a title");
      if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 50) return bad(res, "Add 1 to 50 expense lines");
      const accounts = await accountsOf(org);
      const lines = [];
      for (const [i, l] of b.lines.entries()) {
        const n = i + 1;
        if (!validDay(l?.date)) return bad(res, `Line ${n}: pick a real date`);
        if (l.date > dayjs().format("YYYY-MM-DD")) return bad(res, `Line ${n}: the date can't be in the future`);
        if (typeof l.amount !== "number" || !Number.isFinite(l.amount) || l.amount <= 0 || l.amount > 1e8 || Math.abs(l.amount * 100 - cents(l.amount)) > 1e-6) return bad(res, `Line ${n}: enter an amount above 0 with up to 2 decimals`);
        const acc = accounts.get(String(l.account_id || ""));
        if (!acc || !["expense", "cost_of_goods_sold", "other_expense"].includes(acc.account_type)) return bad(res, `Line ${n}: choose an expense account`);
        const description = clean(l.description, 200);
        if (!description) return bad(res, `Line ${n}: say what it was for`);
        lines.push({ date: l.date, description, account_id: acc.account_id, account_name: acc.account_name, amount: l.amount });
      }
      const total = lines.reduce((t, l) => t + cents(l.amount), 0) / 100;
      const me = actorOf(res);
      const claim_number = await commonHelper.generateUniqueId(ExpenseClaim, "claim_number", 5, "EC");
      const row = await ExpenseClaim.create({ organization_id: org, admin_id: res.locals.user_id, claim_number, employee_name: employee, title, lines, total, requested_by: me.id, requested_by_name: me.name });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Claim submitted", data: row });
    } catch (e) {
      console.error("expense claim create error", e);
      return bad(res, "Couldn't submit the claim", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async load(req, res) {
    const org = orgOf(req);
    if (!org) return bad(res, "Organization ID is required"), null;
    const claim = await ExpenseClaim.findOne({ organization_id: org, claim_number: String(req.params.id), admin_id: res.locals.user_id });
    if (!claim) return bad(res, "Claim not found", ST_CODES.NOT_FOUND), null;
    return { org, claim };
  }

  async approve(req, res) {
    try {
      const got = await this.load(req, res);
      if (!got) return;
      const { org, claim } = got;
      if (claim.status !== "submitted") return bad(res, `This claim is already ${claim.status}`);
      const rule = await ApprovalRule.findOne({ organization_id: org, module: "expense" }).lean();
      const me = actorOf(res);
      if (me.id === claim.requested_by && !rule?.allow_self_approval) return bad(res, "You can't approve your own claim", ST_CODES.FORBIDDEN);
      if (!isOwner(res) && !rule?.approver_ids?.includes(me.id)) return bad(res, "You aren't an approver for expenses", ST_CODES.FORBIDDEN);
      const day = dayjs().format("YYYY-MM-DD");
      const lock = await lockedUntil(org, claim.admin_id);
      if (lock && day <= lock) return bad(res, `The books are locked up to ${dayjs(lock).format("DD-MM-YYYY")}`);
      const accounts = await accountsOf(org);
      const owed = accounts.get(OWED);
      if (!owed) return bad(res, "The Employee Reimbursements account is missing");
      const byAccount = new Map();
      for (const l of claim.lines) byAccount.set(l.account_id, { name: l.account_name, paise: (byAccount.get(l.account_id)?.paise || 0) + cents(l.amount) });
      const debits = [...byAccount.entries()].map(([id, v]) => line(id, v.name, "Debit", v.paise / 100));
      const journal_id = await post(claim, day, [...debits, line(OWED, owed.account_name, "Credit", claim.total)], `CLM-${claim.claim_number}`, `Expense claim ${claim.claim_number}: ${claim.title}`);
      Object.assign(claim, { status: "approved", decided_by: me.id, decided_by_name: me.name, decided_at: new Date(), approve_journal_id: journal_id });
      await claim.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Approved. It is now owed to the employee.", data: claim });
    } catch (e) {
      console.error("expense claim approve error", e);
      return bad(res, "Couldn't approve the claim", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async reject(req, res) {
    try {
      const got = await this.load(req, res);
      if (!got) return;
      const { org, claim } = got;
      if (claim.status !== "submitted") return bad(res, `This claim is already ${claim.status}`);
      const reason = clean(req.body?.reason, 300);
      if (reason.length < 3) return bad(res, "Say why it is rejected");
      const rule = await ApprovalRule.findOne({ organization_id: org, module: "expense" }).lean();
      const me = actorOf(res);
      if (me.id === claim.requested_by && !rule?.allow_self_approval) return bad(res, "You can't decide your own claim", ST_CODES.FORBIDDEN);
      if (!isOwner(res) && !rule?.approver_ids?.includes(me.id)) return bad(res, "You aren't an approver for expenses", ST_CODES.FORBIDDEN);
      Object.assign(claim, { status: "rejected", decided_by: me.id, decided_by_name: me.name, decided_at: new Date(), reject_reason: reason });
      await claim.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Rejected", data: claim });
    } catch (e) {
      console.error("expense claim reject error", e);
      return bad(res, "Couldn't reject the claim", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async pay(req, res) {
    try {
      const got = await this.load(req, res);
      if (!got) return;
      const { org, claim } = got;
      if (claim.status !== "approved") return bad(res, claim.status === "paid" ? "This claim is already paid" : "Only an approved claim can be paid");
      const day = req.body?.date === undefined ? dayjs().format("YYYY-MM-DD") : req.body.date;
      if (!validDay(day)) return bad(res, "Pick a real payment date");
      if (day > dayjs().format("YYYY-MM-DD")) return bad(res, "The payment date can't be in the future");
      if (day < dayjs(claim.decided_at).format("YYYY-MM-DD")) return bad(res, "The payment can't be dated before the approval");
      const lock = await lockedUntil(org, claim.admin_id);
      if (lock && day <= lock) return bad(res, `The books are locked up to ${dayjs(lock).format("DD-MM-YYYY")}`);
      const accounts = await accountsOf(org);
      const from = accounts.get(String(req.body?.account_id || ""));
      if (!from || !["cash", "bank"].includes(from.account_type)) return bad(res, "Choose the cash or bank account it was paid from");
      const owed = accounts.get(OWED);
      const journal_id = await post(claim, day, [line(OWED, owed.account_name, "Debit", claim.total), line(from.account_id, from.account_name, "Credit", claim.total)], `CLM-${claim.claim_number}`, `Paid expense claim ${claim.claim_number}: ${claim.employee_name}`);
      Object.assign(claim, { status: "paid", pay_journal_id: journal_id, paid_from_id: from.account_id, paid_on: day });
      await claim.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Marked as paid", data: claim });
    } catch (e) {
      console.error("expense claim pay error", e);
      return bad(res, "Couldn't record the payment", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async cancel(req, res) {
    try {
      const got = await this.load(req, res);
      if (!got) return;
      const { claim } = got;
      if (claim.status !== "submitted") return bad(res, `This claim is already ${claim.status}`);
      if (actorOf(res).id !== claim.requested_by && !isOwner(res)) return bad(res, "Only whoever submitted a claim can withdraw it", ST_CODES.FORBIDDEN);
      claim.status = "cancelled";
      await claim.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Claim withdrawn", data: claim });
    } catch (e) {
      console.error("expense claim cancel error", e);
      return bad(res, "Couldn't withdraw the claim", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new ExpenseClaimController();
