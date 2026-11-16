// E-way bills: keep the transport details of an invoice and export the invoices as
// the JSON file the e-way bill portal's bulk upload reads. BizBooks prepares the
// file; generating the bill and its number is done on the government portal.
//   GET /eway-bills?org_id=                           invoices above the e-way bill limit, and what each still needs
//   PUT /eway-bills/:invoice_id  { org_id, trans_mode, vehicle_number, distance_km, ... }
//   GET /eway-bills/export?org_id=&invoice_ids=a,b    the bulk-upload JSON (only complete invoices)
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { stateCode } = require("../helpers/gstHelper");
const rules = require("../helpers/fieldRules");
const EwayDetail = require("../model/ewayDetailSchema");

const LIMIT_PAISE = 50000 * 100; // goods worth more than ₹50,000 need an e-way bill
const MODE_CODE = { road: 1, rail: 2, air: 3, ship: 4 };
const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const dmy = (d) => dayjs(d).format("DD/MM/YYYY");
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

// What an invoice still lacks before it can go in the file.
const missingFor = (inv, detail, org, contact) => {
  const out = [];
  if (!org?.gst_in || rules.validate("gstin", org.gst_in)) out.push("your GSTIN");
  if (!org?.zip) out.push("your PIN code");
  if (!detail) out.push("transport details");
  else {
    if (detail.trans_mode === "road" && !detail.vehicle_number && !detail.transporter_id) out.push("a vehicle number or a transporter");
    if (!(detail.distance_km > 0)) out.push("the distance");
  }
  const ship = contact?.shipping_address?.zip || contact?.billing_address?.zip;
  if (!ship) out.push("the customer's PIN code");
  return out;
};

class EwayBillController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const since = dayjs().subtract(60, "day").startOf("day");
      const [organisation, invoices, details] = await Promise.all([
        mongoose.model("Organization").findOne({ organization_id: Number(org) }, { gst_in: 1, zip: 1 }).lean(),
        mongoose.model("Invoice").find({ organization_id: Number(org), admin_id: res.locals.user_id, status: { $nin: ["draft", "Draft", "void", "Void"] } }).select("invoice_id invoice_number date customer_id customer_name total").lean(),
        EwayDetail.find({ organization_id: org }).lean(),
      ]);
      const byInvoice = new Map(details.map((d) => [d.invoice_id, d]));
      const contacts = await mongoose.model("Contact").find({ organization_id: { $in: [org, Number(org)] }, contact_id: { $in: [...new Set(invoices.map((i) => i.customer_id))] } }, { contact_id: 1, shipping_address: 1, billing_address: 1 }).lean();
      const byContact = new Map(contacts.map((c) => [c.contact_id, c]));
      const rows = invoices
        .filter((i) => Math.round((i.total || 0) * 100) > LIMIT_PAISE)
        .filter((i) => {
          const d = parseDay(i.date);
          return d && !d.isBefore(since);
        })
        .map((i) => {
          const detail = byInvoice.get(i.invoice_id) || null;
          const missing = missingFor(i, detail, organisation, byContact.get(i.customer_id));
          return { invoice_id: i.invoice_id, invoice_number: i.invoice_number, date: parseDay(i.date).format("YYYY-MM-DD"), customer_name: i.customer_name || "", total: i.total, detail, missing, ready: missing.length === 0 };
        })
        .sort((a, b) => b.date.localeCompare(a.date));
      res.status(ST_CODES.OK).json({ status: true, data: rows, limit: LIMIT_PAISE / 100 });
    } catch (error) {
      console.error("eway list error", error);
      return bad(res, "Couldn't load e-way bills", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async save(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const invoice = await mongoose.model("Invoice").findOne({ organization_id: Number(org), admin_id: res.locals.user_id, invoice_id: String(req.params.invoice_id) }, { invoice_id: 1 }).lean();
      if (!invoice) return bad(res, "Invoice not found", ST_CODES.NOT_FOUND);
      const b = req.body || {};
      const mode = b.trans_mode || "road";
      if (!MODE_CODE[mode]) return bad(res, "Choose road, rail, air or ship");
      const vehicleType = b.vehicle_type === "odc" ? "odc" : "regular";
      let vehicle = String(b.vehicle_number || "").trim().toUpperCase().replace(/[\s-]/g, "");
      if (vehicle) {
        const problem = rules.validate("vehicle", vehicle);
        if (problem) return bad(res, `Vehicle number: ${problem}`);
      }
      const distance = Number(b.distance_km);
      if (!Number.isInteger(distance) || distance < 1 || distance > 4000) return bad(res, "The distance must be a whole number of kilometres from 1 to 4000");
      let transporterId = String(b.transporter_id || "").trim().toUpperCase();
      if (transporterId) {
        const problem = rules.validate("gstin", transporterId);
        if (problem) return bad(res, `Transporter GSTIN: ${problem}`);
      }
      if (mode === "road" && !vehicle && !transporterId) return bad(res, "By road, give the vehicle number or the transporter's GSTIN");
      let docDate = null;
      if (b.trans_doc_date) {
        docDate = parseDay(b.trans_doc_date);
        if (!docDate) return bad(res, "Enter a valid transport document date");
      }
      const set = { admin_id: res.locals.user_id, trans_mode: mode, vehicle_number: vehicle, vehicle_type: vehicleType, distance_km: distance, transporter_name: String(b.transporter_name || "").trim().slice(0, 120), transporter_id: transporterId, trans_doc_no: String(b.trans_doc_no || "").trim().slice(0, 30), trans_doc_date: docDate ? docDate.toDate() : null };
      const row = await EwayDetail.findOneAndUpdate({ organization_id: org, invoice_id: invoice.invoice_id }, { $set: set }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
      res.status(ST_CODES.OK).json({ status: true, data: row });
    } catch (error) {
      console.error("eway save error", error);
      return bad(res, "Couldn't save the transport details", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async exportFile(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const ids = String(req.query.invoice_ids || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
      if (!ids.length) return bad(res, "Choose at least one invoice");
      const organisation = await mongoose.model("Organization").findOne({ organization_id: Number(org) }).lean();
      if (!organisation?.gst_in || rules.validate("gstin", organisation.gst_in)) return bad(res, "Add a valid GSTIN under Organisation details first");
      const invoices = await mongoose.model("Invoice").find({ organization_id: Number(org), admin_id: res.locals.user_id, invoice_id: { $in: ids }, status: { $nin: ["draft", "Draft", "void", "Void"] } }).lean();
      const found = new Set(invoices.map((i) => i.invoice_id));
      const unknown = ids.filter((i) => !found.has(i));
      if (unknown.length) return bad(res, `Not an issued invoice: ${unknown.join(", ")}`);
      const details = new Map((await EwayDetail.find({ organization_id: org, invoice_id: { $in: ids } }).lean()).map((d) => [d.invoice_id, d]));
      const contacts = new Map((await mongoose.model("Contact").find({ organization_id: { $in: [org, Number(org)] }, contact_id: { $in: [...new Set(invoices.map((i) => i.customer_id))] } }).lean()).map((c) => [c.contact_id, c]));
      const fromState = String(stateCode(organisation.gst_in) || stateCode(organisation.state) || "").padStart(2, "0");
      const problems = [];
      const bills = [];
      for (const inv of invoices) {
        const detail = details.get(inv.invoice_id);
        const contact = contacts.get(inv.customer_id);
        const missing = missingFor(inv, detail, organisation, contact);
        if (missing.length) {
          problems.push(`${inv.invoice_number}: needs ${missing.join(", ")}`);
          continue;
        }
        const addr = contact?.shipping_address?.zip ? contact.shipping_address : contact.billing_address;
        const toState = String(stateCode(inv.place_of_supply) || stateCode(inv.gst_no) || stateCode(addr?.state) || fromState).padStart(2, "0");
        const inter = Number(inv.igst_total) > 0 || toState !== fromState;
        const lines = (inv.line_items || []).map((l) => {
          const rate = Number(l.gst_rate) || 0;
          const taxable = Number(l.taxable_amount) || (Number(l.quantity) || 0) * (Number(l.rate) || 0);
          return {
            productName: String(l.name || l.item_name || "Item").slice(0, 100), productDesc: String(l.description || l.name || "").slice(0, 100), hsnCode: Number(String(l.hsn_or_sac || "").replace(/\D/g, "")) || 0,
            quantity: Number(l.quantity) || 0, qtyUnit: String(l.unit || "NOS").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "NOS", taxableAmount: Math.round(taxable * 100) / 100,
            sgstRate: inter ? 0 : rate / 2, cgstRate: inter ? 0 : rate / 2, igstRate: inter ? rate : 0, cessRate: 0,
          };
        });
        const taxable = lines.reduce((t, l) => t + Math.round(l.taxableAmount * 100), 0);
        const mainHsn = [...lines].sort((a, b) => b.taxableAmount - a.taxableAmount)[0]?.hsnCode || 0;
        bills.push({
          userGstin: organisation.gst_in, supplyType: "O", subSupplyType: 1, subSupplyDesc: "", docType: "INV", docNo: inv.invoice_number, docDate: dmy(parseDay(inv.date)),
          fromGstin: organisation.gst_in, fromTrdName: organisation.org_name, fromAddr1: String(organisation.first_street || "").slice(0, 120), fromAddr2: String(organisation.second_street || "").slice(0, 120),
          fromPlace: organisation.city || "", fromPincode: Number(organisation.zip) || 0, fromStateCode: Number(fromState), actFromStateCode: Number(fromState),
          toGstin: inv.gst_no && !rules.validate("gstin", inv.gst_no) ? inv.gst_no : "URP", toTrdName: inv.customer_name || "", toAddr1: String(addr?.address || addr?.street1 || "").slice(0, 120), toAddr2: String(addr?.street2 || "").slice(0, 120),
          toPlace: addr?.city || "", toPincode: Number(addr?.zip) || 0, toStateCode: Number(toState), actToStateCode: Number(toState),
          transactionType: 1, totalValue: taxable / 100, cgstValue: inter ? 0 : Number(inv.cgst_total) || 0, sgstValue: inter ? 0 : Number(inv.sgst_total) || 0, igstValue: inter ? Number(inv.igst_total) || 0 : 0, cessValue: 0, totInvValue: Number(inv.total) || 0,
          transporterId: detail.transporter_id, transporterName: detail.transporter_name, transDocNo: detail.trans_doc_no, transMode: String(MODE_CODE[detail.trans_mode]), transDistance: String(detail.distance_km),
          transDocDate: detail.trans_doc_date ? dmy(detail.trans_doc_date) : "", vehicleNo: detail.vehicle_number, vehicleType: detail.vehicle_type === "odc" ? "O" : "R", mainHsnCode: mainHsn, itemList: lines,
        });
      }
      if (problems.length) return res.status(ST_CODES.BAD_REQUEST).json({ status: false, message: problems.join("; "), problems });
      res.set({ "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="eway-bills-${dayjs().format("YYYY-MM-DD")}.json"` });
      return res.status(ST_CODES.OK).send(JSON.stringify({ version: "1.0.0621", billLists: bills }, null, 2));
    } catch (error) {
      console.error("eway export error", error);
      return bad(res, "Couldn't prepare the file", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new EwayBillController();
