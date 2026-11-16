// Multi-organisation view: one account that runs several businesses sees them
// side by side.
//   GET /consolidated/summary?from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]
// For each organisation of the signed-in account: sales, purchases, expenses
// (before tax) in the period, and what is owed to and by it right now. Totals
// are only added up within one currency, never across different ones.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const cents = (n) => Math.round(Number(n || 0) * 100);
const parseDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
};
// Invoice dates are text; the others are real dates.
const dayOf = (v) => {
  if (v instanceof Date) return v;
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

class ConsolidatedController {
  async summary(req, res) {
    try {
      const from = parseDay(req.query.from);
      const to = parseDay(req.query.to);
      if (!from || !to) return bad(res, "Pick a from and to date (YYYY-MM-DD)");
      if (from > to) return bad(res, "The from date is after the to date");
      const end = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999);
      const inRange = (v) => {
        const d = dayOf(v);
        return d && d >= from && d <= end;
      };
      const orgs = await mongoose.model("Organization").find({ admin_id: res.locals.user_id }).sort({ organization_id: 1 }).lean();
      const rows = [];
      for (const o of orgs) {
        const id = Number(o.organization_id);
        const invoices = await mongoose.model("Invoice").find({ organization_id: { $in: [String(id), id] }, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void"] } }, { date: 1, sub_total: 1, total: 1, balance: 1, status: 1 }).lean();
        const bills = await mongoose.model("PO_bill").find({ organization_id: id, status_type: { $nin: ["DRAFT", "VOID", "draft", "void"] } }, { billDate: 1, subtotal: 1, total: 1, due_amt: 1, status_type: 1 }).lean();
        const expenses = await mongoose.model("Expense").find({ organization_id: id, is_deleted: { $ne: true } }, { date: 1, tot_amount: 1 }).lean();
        const sales = invoices.filter((i) => inRange(i.date)).reduce((t, i) => t + cents(i.sub_total ?? i.total), 0);
        const purchases = bills.filter((b) => inRange(b.billDate)).reduce((t, b) => t + cents(b.subtotal ?? b.total), 0);
        const spent = expenses.filter((e) => inRange(e.date)).reduce((t, e) => t + cents(e.tot_amount), 0);
        const receivable = invoices.filter((i) => !["paid", "Paid"].includes(i.status)).reduce((t, i) => t + Math.max(0, cents(i.balance ?? i.total)), 0);
        const payable = bills.filter((b) => !["PAID", "paid"].includes(b.status_type)).reduce((t, b) => t + Math.max(0, cents(b.due_amt ?? b.total)), 0);
        rows.push({
          organization_id: String(o.organization_id), name: o.org_name || "", currency: o.currency_code || "INR",
          sales: sales / 100, purchases: purchases / 100, expenses: spent / 100, profit: (sales - purchases - spent) / 100,
          receivable: receivable / 100, payable: payable / 100,
        });
      }
      const byCurrency = {};
      for (const r of rows) {
        const t = (byCurrency[r.currency] ||= { organisations: 0, sales: 0, purchases: 0, expenses: 0, profit: 0, receivable: 0, payable: 0 });
        t.organisations += 1;
        for (const k of ["sales", "purchases", "expenses", "profit", "receivable", "payable"]) t[k] = (cents(t[k]) + cents(r[k])) / 100;
      }
      if (req.query.format === "csv") {
        const cols = ["organization_id", "name", "currency", "sales", "purchases", "expenses", "profit", "receivable", "payable"];
        const lines = [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))];
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="consolidated-${req.query.from}-to-${req.query.to}.csv"`);
        return res.status(ST_CODES.OK).send(lines.join("\n"));
      }
      return res.status(ST_CODES.OK).json({ status: true, data: { from: req.query.from, to: req.query.to, organisations: rows, totals_by_currency: byCurrency } });
    } catch (e) {
      console.error("consolidated summary error", e);
      return bad(res, "Couldn't build the summary", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new ConsolidatedController();
