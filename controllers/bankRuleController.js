// Bank rules: sort bank statement lines automatically. A rule says "when the
// description contains X, it is Y": for example "Zomato" money out is Meals.
//   GET    /bank-rules?org_id=
//   POST   /bank-rules  { org_id, name, contains, direction: in|out|any, category_account_id, account_id? }
//   PATCH  /bank-rules/:id   { name?, contains?, direction?, category_account_id?, account_id?, active? }
//   DELETE /bank-rules/:id?org_id=
//   POST   /bank-rules/apply  { org_id, account_id?, dry_run? }    dry_run is true unless you send false
// Applying looks at the lines still unmatched. The first rule (oldest first)
// that fits a line wins. For each, it posts an entry between the bank account
// and the category account (money out: category debited; money in: category
// credited), and the line is marked matched to it. Lines dated in a closed
// period are left alone. Nothing is changed in a dry run.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const commonHelper = require("../helpers/commonHelpers");
const { postingStatusFor } = require("../helpers/accountingHelper");
const { BankRule } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const Tx = () => mongoose.model("BankTransaction");
const money = (n) => commonHelper.formatRupee(n);
const isBank = (a) => ["cash", "bank"].includes(a?.account_type);
const accountsOf = async (org) => {
  const coa = await mongoose.model("Chart_of_account").findOne({ organization_id: String(org) }).lean();
  return new Map((coa?.chart_of_accounts || []).map((a) => [a.account_id, a]));
};
const fits = (rule, tx) =>
  rule.active &&
  (!rule.account_id || rule.account_id === tx.account_id) &&
  (rule.direction === "any" || (rule.direction === "in" ? tx.amount > 0 : tx.amount < 0)) &&
  String(tx.description || "").toLowerCase().includes(rule.contains.toLowerCase());

const readRule = async (org, b, partial) => {
  const v = {};
  const accounts = await accountsOf(org);
  if (!partial || b.name !== undefined) {
    const name = clean(b.name, 60);
    if (name.length < 2) return { error: "Give the rule a name (2 to 60 characters)" };
    v.name = name;
  }
  if (!partial || b.contains !== undefined) {
    const contains = clean(b.contains, 60);
    if (contains.length < 2) return { error: "Enter the words to look for in the description (2 to 60 characters)" };
    v.contains = contains;
  }
  if (b.direction !== undefined) {
    if (!["in", "out", "any"].includes(b.direction)) return { error: "Direction is in, out or any" };
    v.direction = b.direction;
  }
  if (!partial || b.category_account_id !== undefined) {
    const cat = accounts.get(String(b.category_account_id || ""));
    if (!cat) return { error: "Choose the account these lines belong to" };
    if (isBank(cat)) return { error: "Choose an income, expense or other account, not a bank or cash account" };
    v.category_account_id = cat.account_id;
    v.category_account_name = cat.account_name;
  }
  if (b.account_id !== undefined) {
    if (b.account_id === "") v.account_id = "";
    else {
      const acc = accounts.get(String(b.account_id));
      if (!isBank(acc)) return { error: "Choose a bank or cash account, or leave it for all of them" };
      v.account_id = acc.account_id;
    }
  }
  if (b.active !== undefined) v.active = b.active === true;
  return { values: v };
};

class BankRuleController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await BankRule.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ createdAt: 1 }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("bank rule list error", e);
      return bad(res, "Couldn't load bank rules", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = await readRule(org, req.body || {}, false);
      if (r.error) return bad(res, r.error);
      if ((await BankRule.countDocuments({ organization_id: org })) >= 200) return bad(res, "Up to 200 rules");
      const row = await BankRule.create({ organization_id: org, admin_id: res.locals.user_id, direction: "any", ...r.values });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Rule added", data: row });
    } catch (e) {
      console.error("bank rule create error", e);
      return bad(res, "Couldn't add the rule", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async update(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Rule not found", ST_CODES.NOT_FOUND);
      const r = await readRule(org, req.body || {}, true);
      if (r.error) return bad(res, r.error);
      const row = await BankRule.findOneAndUpdate({ _id: req.params.id, organization_id: org }, { $set: r.values }, { new: true }).lean();
      if (!row) return bad(res, "Rule not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: row });
    } catch (e) {
      console.error("bank rule update error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async remove(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Rule not found", ST_CODES.NOT_FOUND);
      const row = await BankRule.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Rule not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("bank rule delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async apply(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const dry = req.body?.dry_run !== false;
      const admin_id = res.locals.user_id;
      const accounts = await accountsOf(org);
      if (req.body?.account_id && !isBank(accounts.get(String(req.body.account_id)))) return bad(res, "Choose a bank or cash account");
      const rules = await BankRule.find({ organization_id: org, admin_id, active: true }).sort({ createdAt: 1 }).lean();
      if (!rules.length) return bad(res, "Add a rule first");
      const q = { organization_id: org, admin_id, status: "unmatched" };
      if (req.body?.account_id) q.account_id = String(req.body.account_id);
      const txs = await Tx().find(q).sort({ date: 1, _id: 1 }).limit(1000).lean();
      const lock = await mongoose.model("PeriodLock").findOne({ organization_id: org, admin_id }).select("locked_until").lean();
      const lockedUntil = lock?.locked_until ? new Date(lock.locked_until) : null;
      const out = [];
      for (const tx of txs) {
        const rule = rules.find((r) => fits(r, tx));
        if (!rule) continue;
        const bank = accounts.get(tx.account_id);
        const cat = accounts.get(rule.category_account_id);
        const row = { transaction_id: String(tx._id), date: tx.date, description: tx.description, amount: tx.amount, rule: rule.name, category: rule.category_account_name, status: "planned", reason: "" };
        if (!bank || !cat) Object.assign(row, { status: "skipped", reason: "An account of this rule or line no longer exists" });
        else if (lockedUntil && new Date(tx.date) <= lockedUntil) Object.assign(row, { status: "skipped", reason: "The books are locked for this date" });
        else if (!dry) {
          try {
            const amount = Math.round(Math.abs(tx.amount) * 100) / 100;
            const out_ = tx.amount < 0;
            const line = (acc, side) => ({ coa_account_id: acc.account_id, coa_account_name: acc.account_name, creditOrDebit: side, amount, amount_formatted: money(amount) });
            const journal_id = await commonHelper.generateUniqueId(mongoose.model("Journal"), "journal_id", 5, "JL");
            await mongoose.connection.transaction(async (session) => {
              await mongoose.model("Journal").create(
                [{
                  organization_id: org, admin_id, journal_id, journal_date: tx.date, journal_date_formatted: commonHelper.formatDateString(tx.date),
                  total_amount: amount, total_amount_formatted: money(amount), type: "Bank Rule", reference_number: tx.reference || "", notes: `${rule.name}: ${tx.description || ""}`.slice(0, 200),
                  line_items: out_ ? [line(cat, "Debit"), line(bank, "Credit")] : [line(bank, "Debit"), line(cat, "Credit")], posting_status: postingStatusFor("posted"),
                }],
                { session }
              );
              const upd = await Tx().updateOne({ _id: tx._id, status: "unmatched" }, { $set: { status: "matched", matched_journal_id: journal_id, matched_at: new Date() } }, { session });
              if (upd.modifiedCount !== 1) throw new Error("The line changed while the rule was being applied");
            });
            row.status = "applied";
            row.journal_id = journal_id;
          } catch (e) {
            Object.assign(row, { status: "failed", reason: String(e?.message || "Couldn't post").slice(0, 160) });
          }
        }
        out.push(row);
      }
      const count = (s) => out.filter((r) => r.status === s).length;
      return res.status(ST_CODES.OK).json({
        status: true,
        message: dry ? `${count("planned")} line${count("planned") === 1 ? "" : "s"} would be sorted` : `${count("applied")} line${count("applied") === 1 ? "" : "s"} sorted`,
        data: { dry_run: dry, lines: out, summary: { planned: count("planned"), applied: count("applied"), skipped: count("skipped"), failed: count("failed"), unmatched_left: txs.length - out.length } },
      });
    } catch (e) {
      console.error("bank rule apply error", e);
      return bad(res, "Couldn't apply the rules", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new BankRuleController();
