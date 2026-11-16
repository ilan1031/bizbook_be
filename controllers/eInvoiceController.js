// E-invoicing: prepare B2B invoices as the JSON file the government's Invoice
// Registration Portal (IRP) bulk-upload accepts (schema version 1.1). BizBooks
// builds and checks the file; the IRN and QR code are issued by the portal.
//   GET /einvoice?org_id=                          B2B invoices of the last 90 days and what each still needs
//   GET /einvoice/export?org_id=&invoice_ids=a,b   the upload file (only complete invoices)
// Only invoices to a buyer with a valid GSTIN are listed: others are not B2B.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { stateCode } = require("../helpers/gstHelper");
const rules = require("../helpers/fieldRules");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const DOC_NO = /^[A-Za-z0-9][A-Za-z0-9/-]{0,15}$/;
const PIN = /^[1-9]\d{5}$/;
const cents = (n) => Math.round(Number(n || 0) * 100);
const r2 = (p) => p / 100;
const dmy = (d) => d.format("DD/MM/YYYY");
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
const validGstin = (g) => Boolean(g) && !rules.validate("gstin", g);
const hsnOf = (l) => String(l.hsn_or_sac || "").replace(/\D/g, "");
const unitOf = (l) => String(l.unit || "NOS").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "NOS";
const addrOf = (c) => (c?.billing_address?.zip ? c.billing_address : c?.shipping_address) || {};

const missingFor = (inv, org, contact) => {
  const out = [];
  if (!validGstin(org?.gst_in)) out.push("your GSTIN");
  if (!org?.first_street || !org?.city) out.push("your address");
  if (!PIN.test(String(org?.zip || ""))) out.push("your PIN code");
  if (!DOC_NO.test(String(inv.invoice_number || ""))) out.push("an invoice number of up to 16 letters, digits, / or -");
  const a = addrOf(contact);
  if (!(a.address || a.street1) || !a.city) out.push("the customer's address");
  if (!PIN.test(String(a.zip || ""))) out.push("the customer's PIN code");
  const lines = inv.line_items || [];
  if (!lines.length) out.push("line items");
  else if (lines.some((l) => !/^\d{4,8}$/.test(hsnOf(l)))) out.push("a 4 to 8 digit HSN/SAC on every line");
  return out;
};

class EInvoiceController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const since = dayjs().subtract(90, "day").startOf("day");
      const [organisation, invoices] = await Promise.all([
        mongoose.model("Organization").findOne({ organization_id: Number(org) }).lean(),
        mongoose.model("Invoice").find({ organization_id: Number(org), admin_id: res.locals.user_id, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void"] } }).lean(),
      ]);
      const b2b = invoices.filter((i) => validGstin(i.gst_no)).filter((i) => {
        const d = parseDay(i.date);
        return d && !d.isBefore(since);
      });
      const contacts = new Map((await mongoose.model("Contact").find({ organization_id: { $in: [org, Number(org)] }, contact_id: { $in: [...new Set(b2b.map((i) => i.customer_id))] } }).lean()).map((c) => [c.contact_id, c]));
      const rows = b2b
        .map((i) => {
          const missing = missingFor(i, organisation, contacts.get(i.customer_id));
          return { invoice_id: i.invoice_id, invoice_number: i.invoice_number, date: parseDay(i.date).format("YYYY-MM-DD"), customer_name: i.customer_name || "", gstin: i.gst_no, total: i.total, missing, ready: missing.length === 0 };
        })
        .sort((a, b) => b.date.localeCompare(a.date));
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("einvoice list error", e);
      return bad(res, "Couldn't load e-invoices", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async exportFile(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const ids = String(req.query.invoice_ids || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
      if (!ids.length) return bad(res, "Choose at least one invoice");
      const organisation = await mongoose.model("Organization").findOne({ organization_id: Number(org) }).lean();
      const invoices = await mongoose.model("Invoice").find({ organization_id: Number(org), admin_id: res.locals.user_id, invoice_id: { $in: ids }, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void"] } }).lean();
      const found = new Set(invoices.map((i) => i.invoice_id));
      const unknown = ids.filter((i) => !found.has(i));
      if (unknown.length) return bad(res, `Not an issued invoice: ${unknown.join(", ")}`);
      const notB2b = invoices.filter((i) => !validGstin(i.gst_no)).map((i) => i.invoice_number);
      if (notB2b.length) return bad(res, `${notB2b.join(", ")}: the customer has no valid GSTIN, so e-invoicing doesn't apply`);
      const contacts = new Map((await mongoose.model("Contact").find({ organization_id: { $in: [org, Number(org)] }, contact_id: { $in: [...new Set(invoices.map((i) => i.customer_id))] } }).lean()).map((c) => [c.contact_id, c]));
      const sellerState = String(stateCode(organisation?.gst_in) || "").padStart(2, "0");
      const problems = [];
      const out = [];
      for (const inv of invoices) {
        const contact = contacts.get(inv.customer_id);
        const missing = missingFor(inv, organisation, contact);
        if (missing.length) {
          problems.push(`${inv.invoice_number}: needs ${missing.join(", ")}`);
          continue;
        }
        const a = addrOf(contact);
        const buyerState = String(stateCode(inv.gst_no) || "").padStart(2, "0");
        const pos = String(stateCode(inv.place_of_supply) || buyerState).padStart(2, "0");
        const inter = pos !== sellerState;
        let ass = 0, cgst = 0, sgst = 0, igst = 0, tot = 0;
        const items = inv.line_items.map((l, idx) => {
          const rate = Number(l.gst_rate) || 0;
          const qty = Number(l.quantity) || 0;
          const taxable = cents(Number(l.taxable_amount) || qty * (Number(l.rate) || 0));
          const gross = cents(qty * (Number(l.rate) || 0));
          const taxIgst = inter ? Math.round((taxable * rate) / 100) : 0;
          const taxHalf = inter ? 0 : Math.round((taxable * rate) / 200);
          const total = taxable + taxIgst + taxHalf * 2;
          ass += taxable; cgst += taxHalf; sgst += taxHalf; igst += taxIgst; tot += total;
          return {
            SlNo: String(idx + 1), PrdDesc: String(l.description || l.name || l.item_name || "Item").slice(0, 300), IsServc: hsnOf(l).startsWith("99") ? "Y" : "N", HsnCd: hsnOf(l),
            Qty: qty, Unit: unitOf(l), UnitPrice: qty ? r2(Math.round(gross / qty)) : 0, TotAmt: r2(gross), Discount: r2(Math.max(0, gross - taxable)), AssAmt: r2(taxable), GstRt: rate,
            IgstAmt: r2(taxIgst), CgstAmt: r2(taxHalf), SgstAmt: r2(taxHalf), TotItemVal: r2(total),
          };
        });
        const invTotal = cents(inv.total);
        const rounding = invTotal - tot;
        if (Math.abs(rounding) > 100) {
          problems.push(`${inv.invoice_number}: the line items add up to ₹${r2(tot)} but the invoice total is ₹${r2(invTotal)}. Check the lines`);
          continue;
        }
        out.push({
          Version: "1.1",
          TranDtls: { TaxSch: "GST", SupTyp: "B2B", RegRev: "N", IgstOnIntra: "N" },
          DocDtls: { Typ: "INV", No: inv.invoice_number, Dt: dmy(parseDay(inv.date)) },
          SellerDtls: { Gstin: organisation.gst_in, LglNm: String(organisation.org_name || "").slice(0, 100), ...(organisation.trade_name ? { TrdNm: String(organisation.trade_name).slice(0, 100) } : {}), Addr1: String(organisation.first_street).slice(0, 100), ...(organisation.second_street ? { Addr2: String(organisation.second_street).slice(0, 100) } : {}), Loc: String(organisation.city).slice(0, 50), Pin: Number(organisation.zip), Stcd: sellerState },
          BuyerDtls: { Gstin: inv.gst_no, LglNm: String(inv.customer_name || contact?.contact_name || "").slice(0, 100), Pos: pos, Addr1: String(a.address || a.street1).slice(0, 100), Loc: String(a.city).slice(0, 50), Pin: Number(a.zip), Stcd: buyerState },
          ItemList: items,
          ValDtls: { AssVal: r2(ass), CgstVal: r2(cgst), SgstVal: r2(sgst), IgstVal: r2(igst), RndOffAmt: r2(rounding), TotInvVal: r2(invTotal) },
        });
      }
      if (problems.length) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: problems.join("; "), problems });
      res.set({ "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="e-invoices-${dayjs().format("YYYY-MM-DD")}.json"` });
      return res.status(ST_CODES.OK).send(JSON.stringify(out, null, 2));
    } catch (e) {
      console.error("einvoice export error", e);
      return bad(res, "Couldn't prepare the file", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new EInvoiceController();
