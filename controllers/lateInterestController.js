// Late-payment interest on overdue invoices (simple interest, after a grace period):
//   GET /receivables/late-interest?org_id=&rate=18&grace=0&as_of=YYYY-MM-DD[&format=csv]
// interest = balance x rate% / 365 x days overdue beyond the grace days. The rate
// defaults to 18% a year (the usual wording on Indian invoices). This is a statement of
// what is owed in interest: it posts nothing and changes no invoice.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");

const bad = (res, message) => res.status(ST_CODES.BAD_REQUEST).json({ status: false, message });
const parseDay = (v) => {
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  let y, mo, d;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{2})-(\d{2})-(\d{4})$/))) [d, mo, y] = [+m[1], +m[2], +m[3]];
  else return null;
  const date = dayjs(new Date(y, mo - 1, d));
  return date.year() === y && date.month() === mo - 1 && date.date() === d ? date : null;
};

class LateInterestController {
  async report(req, res) {
    try {
      const org = String(req.query.org_id || "");
      if (!/^\d+$/.test(org)) return bad(res, "Organization ID is required");
      const rate = req.query.rate === undefined || req.query.rate === "" ? 18 : Number(req.query.rate);
      if (!Number.isFinite(rate) || rate <= 0 || rate > 100) return bad(res, "The yearly rate must be more than 0 and at most 100 percent");
      const grace = req.query.grace === undefined || req.query.grace === "" ? 0 : Number(req.query.grace);
      if (!Number.isInteger(grace) || grace < 0 || grace > 365) return bad(res, "Grace days must be a whole number from 0 to 365");
      const asOf = req.query.as_of ? parseDay(req.query.as_of) : dayjs();
      if (!asOf) return bad(res, "as_of must be a valid date");
      const today = asOf.startOf("day");
      const invoices = await mongoose
        .model("Invoice")
        .find({ organization_id: Number(org), admin_id: res.locals.user_id, status: { $nin: ["draft", "Draft", "void", "Void"] }, balance: { $gt: 0 } })
        .select("invoice_number customer_name customer_id due_date date balance")
        .lean();
      const rows = [];
      for (const inv of invoices) {
        const due = parseDay(inv.due_date) || parseDay(inv.date);
        if (!due) continue;
        const overdue = today.diff(due.startOf("day"), "day");
        const chargeable = overdue - grace;
        if (chargeable <= 0) continue;
        const balanceP = Math.round(inv.balance * 100);
        const interestP = Math.round((balanceP * (rate / 100) * chargeable) / 365);
        rows.push({ invoice_number: inv.invoice_number, customer_name: inv.customer_name || "", due_date: due.format("YYYY-MM-DD"), days_overdue: overdue, chargeable_days: chargeable, balance: balanceP / 100, interest: interestP / 100 });
      }
      rows.sort((a, b) => b.interest - a.interest);
      const byCustomer = new Map();
      for (const r of rows) {
        const row = byCustomer.get(r.customer_name) || { customer_name: r.customer_name, invoices: 0, balance: 0, interest: 0 };
        row.invoices += 1;
        row.balance = Math.round((row.balance + r.balance) * 100) / 100;
        row.interest = Math.round((row.interest + r.interest) * 100) / 100;
        byCustomer.set(r.customer_name, row);
      }
      if (req.query.format === "csv") {
        const cols = ["invoice_number", "customer_name", "due_date", "days_overdue", "chargeable_days", "balance", "interest"];
        const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
        res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="late-interest-${today.format("YYYY-MM-DD")}.csv"` });
        return res.status(ST_CODES.OK).send([cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n"));
      }
      res.status(ST_CODES.OK).json({
        status: true,
        data: {
          as_of: today.format("YYYY-MM-DD"), rate, grace, invoices: rows, customers: [...byCustomer.values()].sort((a, b) => b.interest - a.interest),
          totals: { invoices: rows.length, balance: Math.round(rows.reduce((t, r) => t + r.balance * 100, 0)) / 100, interest: Math.round(rows.reduce((t, r) => t + r.interest * 100, 0)) / 100 },
          note: "Simple interest on the unpaid balance, from the due date plus any grace days. Nothing is posted: bill it as you see fit.",
        },
      });
    } catch (error) {
      console.error("late interest error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't work out the interest" });
    }
  }
}

module.exports = new LateInterestController();
