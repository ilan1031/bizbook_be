// Customer statement of account: what was billed, what was paid and credited,
// and what is owed, between two dates, with a running balance.
//   GET /statements/customer/:customer_id?org_id=&from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]
// Invoices add to the balance; payments received and credit notes reduce it.
// Drafts, voids and deleted payments are left out. It reads the documents; it
// posts nothing.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || "")) ? String(req.query.org_id) : null);
const cents = (n) => Math.round(Number(n || 0) * 100);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
};
// Invoice and payment dates are kept as text; credit notes as real dates.
const dayOf = (v) => {
  if (v instanceof Date) return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate());
};
const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // never let a spreadsheet run a cell as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

class StatementController {
  async customer(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const to = parseDay(req.query.to);
      const from = parseDay(req.query.from);
      if (!from || !to) return bad(res, "Pick a from and to date (YYYY-MM-DD)");
      if (from > to) return bad(res, "The from date is after the to date");
      const id = String(req.params.customer_id || "");
      const contact = await mongoose.model("Contact").findOne({ contact_id: id, contact_type: "Customer", organization_id: org, deleted_at: null }).lean();
      if (!contact) return bad(res, "Customer not found", ST_CODES.NOT_FOUND);

      const events = [];
      const invoices = await mongoose.model("Invoice").find({ organization_id: { $in: [org, Number(org)] }, customer_id: id, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void"] } }).lean();
      for (const i of invoices) events.push({ date: dayOf(i.date), type: "Invoice", number: i.invoice_number, debit: cents(i.total), credit: 0 });
      const payments = await mongoose.model("CustomerPayment").find({ organization_id: org, customer_id: id, is_deleted: { $ne: true }, deleted_at: null }).lean();
      for (const p of payments) events.push({ date: dayOf(p.date), type: "Payment", number: p.payment_number, debit: 0, credit: cents(p.amount), note: p.payment_mode || "" });
      const credits = await mongoose.model("Credit_note").find({ organization_id: org, contact_id: id, status: { $in: ["open", "closed"] } }).lean();
      for (const c of credits) events.push({ date: dayOf(c.date), type: "Credit note", number: c.credit_number, debit: 0, credit: cents(c.total) });

      const dated = events.filter((e) => e.date);
      const net = (e) => e.debit - e.credit;
      const opening = dated.filter((e) => e.date < from).reduce((t, e) => t + net(e), 0);
      const order = { Invoice: 0, "Credit note": 1, Payment: 2 };
      const inRange = dated.filter((e) => e.date >= from && e.date <= to).sort((a, b) => a.date - b.date || order[a.type] - order[b.type] || String(a.number).localeCompare(String(b.number)));
      let running = opening;
      const rows = inRange.map((e) => {
        running += net(e);
        return { date: ymd(e.date), type: e.type, number: e.number || "", note: e.note || "", debit: e.debit / 100, credit: e.credit / 100, balance: running / 100 };
      });
      const billed = inRange.reduce((t, e) => t + e.debit, 0);
      const received = inRange.reduce((t, e) => t + e.credit, 0);
      const data = {
        customer: { customer_id: id, name: contact.contact_name, email: contact.email || "" },
        from: req.query.from,
        to: req.query.to,
        opening_balance: opening / 100,
        rows,
        totals: { billed: billed / 100, received: received / 100 },
        closing_balance: running / 100,
      };
      if (req.query.format === "csv") {
        const lines = [["date", "type", "number", "note", "debit", "credit", "balance"].join(","), ["", "Opening balance", "", "", "", "", opening / 100].join(",")];
        for (const r of rows) lines.push([r.date, r.type, r.number, r.note, r.debit, r.credit, r.balance].map(csvCell).join(","));
        lines.push(["", "Closing balance", "", "", "", "", running / 100].join(","));
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="statement-${id}-${req.query.from}-to-${req.query.to}.csv"`.replace(/[^\x20-\x7e]/g, "_"));
        return res.status(ST_CODES.OK).send(lines.join("\n"));
      }
      return res.status(ST_CODES.OK).json({ status: true, data });
    } catch (e) {
      console.error("statement error", e);
      return bad(res, "Couldn't build the statement", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new StatementController();
