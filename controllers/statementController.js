// Statements of account: what was billed, what was paid and credited, and what
// is owed, between two dates, with a running balance.
//   GET  /statements/customer/:customer_id?org_id=&from=&to=[&format=csv]
//   POST /statements/customer/:customer_id/email  { org_id, from, to }     emails it to the customer
//   GET  /statements/vendor/:vendor_id?org_id=&from=&to=[&format=csv]
// For a customer, invoices add to the balance and payments received and credit
// notes reduce it. For a vendor it is what we owe: bills add, payments made and
// vendor credits reduce. Drafts, voids and deleted payments are left out. It
// reads the documents; it posts nothing.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const mailer = require("../helpers/mailer");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const cents = (n) => Math.round(Number(n || 0) * 100);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
};
// Invoice and payment dates are kept as text; the rest as real dates.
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
const money = (n) => `₹${(Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// events: [{ date, type, number, debit, credit (paise), note }]
const build = (party, events, fromStr, toStr) => {
  const from = parseDay(fromStr);
  const to = parseDay(toStr);
  const dated = events.filter((e) => e.date);
  const net = (e) => e.debit - e.credit;
  const opening = dated.filter((e) => e.date < from).reduce((t, e) => t + net(e), 0);
  const order = { Invoice: 0, Bill: 0, "Credit note": 1, "Vendor credit": 1, Payment: 2 };
  const inRange = dated.filter((e) => e.date >= from && e.date <= to).sort((a, b) => a.date - b.date || order[a.type] - order[b.type] || String(a.number).localeCompare(String(b.number)));
  let running = opening;
  const rows = inRange.map((e) => {
    running += net(e);
    return { date: ymd(e.date), type: e.type, number: e.number || "", note: e.note || "", debit: e.debit / 100, credit: e.credit / 100, balance: running / 100 };
  });
  return {
    party,
    from: fromStr,
    to: toStr,
    opening_balance: opening / 100,
    rows,
    totals: { billed: inRange.reduce((t, e) => t + e.debit, 0) / 100, received: inRange.reduce((t, e) => t + e.credit, 0) / 100 },
    closing_balance: running / 100,
  };
};

const toCsv = (data) => {
  const lines = [["date", "type", "number", "note", "debit", "credit", "balance"].join(","), ["", "Opening balance", "", "", "", "", data.opening_balance].join(",")];
  for (const r of data.rows) lines.push([r.date, r.type, r.number, r.note, r.debit, r.credit, r.balance].map(csvCell).join(","));
  lines.push(["", "Closing balance", "", "", "", "", data.closing_balance].join(","));
  return lines.join("\n");
};

const range = (req) => {
  const from = parseDay(req.query.from ?? req.body?.from);
  const to = parseDay(req.query.to ?? req.body?.to);
  if (!from || !to) return { error: "Pick a from and to date (YYYY-MM-DD)" };
  if (from > to) return { error: "The from date is after the to date" };
  return { from: req.query.from ?? req.body.from, to: req.query.to ?? req.body.to };
};

const customerEvents = async (org, id) => {
  const events = [];
  const invoices = await mongoose.model("Invoice").find({ organization_id: { $in: [org, Number(org)] }, customer_id: id, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void"] } }).lean();
  for (const i of invoices) events.push({ date: dayOf(i.date), type: "Invoice", number: i.invoice_number, debit: cents(i.total), credit: 0 });
  const payments = await mongoose.model("CustomerPayment").find({ organization_id: org, customer_id: id, is_deleted: { $ne: true }, deleted_at: null }).lean();
  for (const p of payments) events.push({ date: dayOf(p.date), type: "Payment", number: p.payment_number, debit: 0, credit: cents(p.amount), note: p.payment_mode || "" });
  const credits = await mongoose.model("Credit_note").find({ organization_id: org, contact_id: id, status: { $in: ["open", "closed"] } }).lean();
  for (const c of credits) events.push({ date: dayOf(c.date), type: "Credit note", number: c.credit_number, debit: 0, credit: cents(c.total) });
  return events;
};

const vendorEvents = async (org, id) => {
  const events = [];
  const bills = await mongoose.model("PO_bill").find({ organization_id: Number(org), vendor_id: id, status_type: { $nin: ["DRAFT", "VOID", "draft", "void"] } }).lean();
  for (const b of bills) events.push({ date: dayOf(b.billDate), type: "Bill", number: b.bill_number, debit: cents(b.total), credit: 0 });
  const payments = await mongoose.model("Payment").find({ organization_id: org, contact_id: id, is_deleted: { $ne: true }, deleted_at: null }).lean();
  for (const p of payments) events.push({ date: dayOf(p.date), type: "Payment", number: p.reference_number || "", debit: 0, credit: cents(p.amount) });
  const credits = await mongoose.model("Vendor_credit").find({ organization_id: org, contact_id: String(id), status: { $in: ["open", "closed"] } }).lean();
  for (const c of credits) events.push({ date: dayOf(c.date), type: "Vendor credit", number: c.credit_number, debit: 0, credit: cents(c.total) });
  return events;
};

const sendFile = (res, data, fileId) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="statement-${fileId}-${data.from}-to-${data.to}.csv"`.replace(/[^\x20-\x7e]/g, "_"));
  return res.status(ST_CODES.OK).send(toCsv(data));
};

class StatementController {
  async customer(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = range(req);
      if (r.error) return bad(res, r.error);
      const id = String(req.params.customer_id || "");
      const contact = await mongoose.model("Contact").findOne({ contact_id: id, contact_type: "Customer", organization_id: org, deleted_at: null }).lean();
      if (!contact) return bad(res, "Customer not found", ST_CODES.NOT_FOUND);
      const built = build({ id, name: contact.contact_name, email: contact.email || "" }, await customerEvents(org, id), r.from, r.to);
      // Kept under the original key for the existing page.
      const data = { customer: { customer_id: id, name: contact.contact_name, email: contact.email || "" }, ...built };
      if (req.query.format === "csv") return sendFile(res, data, id);
      return res.status(ST_CODES.OK).json({ status: true, data });
    } catch (e) {
      console.error("statement error", e);
      return bad(res, "Couldn't build the statement", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async vendor(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = range(req);
      if (r.error) return bad(res, r.error);
      const id = String(req.params.vendor_id || "");
      if (!mongoose.isValidObjectId(id)) return bad(res, "Vendor not found", ST_CODES.NOT_FOUND);
      const contact = await mongoose.model("Contact").findOne({ _id: id, contact_type: "Vendor", organization_id: org, deleted_at: null }).lean();
      if (!contact) return bad(res, "Vendor not found", ST_CODES.NOT_FOUND);
      const built = build({ id, name: contact.contact_name, email: contact.email || "" }, await vendorEvents(org, id), r.from, r.to);
      const data = { vendor: { vendor_id: id, name: contact.contact_name }, ...built };
      if (req.query.format === "csv") return sendFile(res, data, id);
      return res.status(ST_CODES.OK).json({ status: true, data });
    } catch (e) {
      console.error("vendor statement error", e);
      return bad(res, "Couldn't build the statement", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async emailCustomer(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = range(req);
      if (r.error) return bad(res, r.error);
      if (!mailer.canSendMail()) return bad(res, "Email isn't set up, so statements can't be sent.");
      const id = String(req.params.customer_id || "");
      const contact = await mongoose.model("Contact").findOne({ contact_id: id, contact_type: "Customer", organization_id: org, deleted_at: null }).lean();
      if (!contact) return bad(res, "Customer not found", ST_CODES.NOT_FOUND);
      const to = String(contact.email || "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return bad(res, "This customer has no email address");
      const data = build({ id, name: contact.contact_name, email: to }, await customerEvents(org, id), r.from, r.to);
      const orgDoc = await mongoose.model("Organization").findOne({ organization_id: org }, { org_name: 1 }).lean();
      const orgName = orgDoc?.org_name || "Your supplier";
      const e = mailer.escapeHtml;
      const rowsHtml = data.rows.map((x) => `<tr><td>${e(x.date)}</td><td>${e(x.type)}</td><td>${e(x.number)}</td><td align="right">${x.debit ? e(money(x.debit)) : ""}</td><td align="right">${x.credit ? e(money(x.credit)) : ""}</td><td align="right">${e(money(x.balance))}</td></tr>`).join("");
      const body = `<p>Hi ${e(contact.contact_name)},</p><p>Here is your statement of account from ${e(data.from)} to ${e(data.to)}.</p>
<table cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:13px" border="1"><tr><th>Date</th><th>Type</th><th>No.</th><th>Billed</th><th>Paid / credited</th><th>Balance</th></tr>
<tr><td colspan="5"><b>Opening balance</b></td><td align="right">${e(money(data.opening_balance))}</td></tr>${rowsHtml}
<tr><td colspan="5"><b>Closing balance</b></td><td align="right"><b>${e(money(data.closing_balance))}</b></td></tr></table>
<p>${data.closing_balance > 0 ? `The amount outstanding is <b>${e(money(data.closing_balance))}</b>.` : "Nothing is outstanding."} Thank you,<br>${e(orgName)}</p>`;
      const text = `Statement of account ${data.from} to ${data.to}\nOpening balance: ${money(data.opening_balance)}\nClosing balance: ${money(data.closing_balance)}\n\n${orgName}`;
      const sent = await mailer.sendMail({ to, fromName: orgName, subject: `Statement of account from ${orgName}`, text, html: mailer.layout(`Statement of account`, body) });
      if (!sent.ok) return bad(res, String(sent.error || "Couldn't send the statement"), ST_CODES.INTERNAL_SERVER_ERROR);
      return res.status(ST_CODES.OK).json({ status: true, message: `Statement sent to ${to}`, data: { to, closing_balance: data.closing_balance } });
    } catch (e) {
      console.error("statement email error", e);
      return bad(res, "Couldn't send the statement", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new StatementController();
