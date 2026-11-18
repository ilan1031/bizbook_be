// Holds back a document until it has been approved, when the organisation has
// switched on an approval rule for that kind of document.
//
// A route middleware (like the period lock): it refuses before anything is
// saved. With no rule, or a rule that is off, or an amount under the rule's
// limit, it does nothing at all. An approval is for the amount that was asked
// about: if the document's total changes afterwards it needs approving again.
const mongoose = require("mongoose");
const ST_CODES = require("./statusCodeHelpers");

const orgOf = (req) => req.query?.org_id || req.query?.organization_id || req.body?.org_id || req.body?.organization_id;
const cents = (n) => Math.round(Number(n || 0) * 100);

// resolve(req, org) -> { record_id, amount } to check, or null to let it through.
const gate = (module, resolve) => async (req, res, next) => {
  try {
    const org = orgOf(req);
    if (!org || !/^\d+$/.test(String(org))) return next();
    const rule = await mongoose.model("ApprovalRule").findOne({ organization_id: String(org), module }).lean();
    if (!rule?.enabled) return next();
    const rec = await resolve(req, String(org));
    if (!rec || !rec.record_id) return next();
    if (cents(rec.amount) < cents(rule.min_amount)) return next();
    const approved = await mongoose.model("ApprovalRequest").findOne({ organization_id: String(org), module, record_id: String(rec.record_id), status: "approved" }).sort({ decided_at: -1 }).lean();
    if (approved && cents(approved.amount) === cents(rec.amount)) return next();
    const changed = Boolean(approved);
    return res.status(ST_CODES.FORBIDDEN).json({
      status: false,
      success: false,
      code: "APPROVAL_REQUIRED",
      message: changed
        ? "This document's amount changed after it was approved. Send it for approval again."
        : "This document needs approval first. Send it for approval from its page.",
    });
  } catch (error) {
    // A failure of the gate itself must not let an unapproved document through.
    console.log("approval gate error", error);
    return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, success: false, message: "Couldn't check approval. Please try again." });
  }
};

// Sending an invoice (its status becomes "sent") needs its approval.
const invoiceSend = gate("invoice", async (req, org) => {
  if (req.body?.status !== "sent") return null;
  const id = req.query?.invoice_id;
  if (!id) return null;
  const doc = await mongoose.model("Invoice").findOne({ organization_id: { $in: [org, Number(org)] }, invoice_id: String(id), deleted_at: null }).select("total").lean();
  return doc ? { record_id: id, amount: doc.total } : null;
});

// Opening a bill from draft needs its approval.
const billOpen = gate("bill", async (req, org) => {
  const id = req.query?.bill_id;
  if (!id) return null;
  const doc = await mongoose.model("PO_bill").findOne({ organization_id: Number(org), bill_number: String(id) }).select("total").lean();
  return doc ? { record_id: id, amount: doc.total } : null;
});

// Opening or issuing a purchase order from draft needs its approval.
const poOpen = gate("purchaseorder", async (req, org) => {
  const id = req.query?.po_id;
  if (!id || !["open", "issued"].includes(req.query?.status)) return null;
  const doc = await mongoose.model("Purchase_Order").findOne({ org_id: org, purchase_number: String(id) }).select("total").lean();
  return doc ? { record_id: id, amount: doc.total } : null;
});

// A credit note is held in draft until approved: making it open needs approval.
const creditNoteOpen = gate("creditnote", async (req, org) => {
  if (!String(req.originalUrl).includes("/credit-notes")) return null;
  if (req.body?.status !== "open") return null;
  const id = req.params?.id;
  if (!id) return null;
  const doc = await mongoose.model("Credit_note").findOne({ organization_id: org, credit_number: String(id) }).select("total").lean();
  return doc ? { record_id: id, amount: doc.total } : null;
});

// Creating or editing a credit note straight into "open" would skip approval, so
// when a rule is on it stays a draft and is opened through the status route.
const creditNoteCreate = async (req, res, next) => {
  try {
    if (!String(req.originalUrl).includes("/credit-notes")) return next();
    const org = req.query?.org_id;
    if (!org || !/^\d+$/.test(String(org))) return next();
    const rule = await mongoose.model("ApprovalRule").findOne({ organization_id: String(org), module: "creditnote" }).lean();
    if (!rule?.enabled) return next();
    if (req.method === "POST") req.body = { ...(req.body || {}), status: "draft" };
    else if (req.body?.status === "open") req.body = { ...req.body, status: undefined };
    return next();
  } catch (error) {
    console.log("credit note gate error", error);
    return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, success: false, message: "Couldn't check approval. Please try again." });
  }
};

// Sending an invoice must not take the customer over their credit limit.
const creditLimit = async (req, res, next) => {
  try {
    if (req.body?.status !== "sent") return next();
    const org = orgOf(req);
    const id = req.query?.invoice_id;
    if (!org || !/^\d+$/.test(String(org)) || !id) return next();
    const inv = await mongoose.model("Invoice").findOne({ organization_id: { $in: [String(org), Number(org)] }, invoice_id: String(id), deleted_at: null }).select("customer_id total").lean();
    if (!inv?.customer_id) return next();
    const row = await mongoose.model("CreditLimit").findOne({ organization_id: String(org), customer_id: String(inv.customer_id) }).lean();
    if (!row) return next();
    const owes = await require("../controllers/creditLimitController").outstandingOf(String(org), String(inv.customer_id), id);
    const after = Math.round((owes + Number(inv.total || 0)) * 100) / 100;
    if (after <= row.limit) return next();
    return res.status(ST_CODES.FORBIDDEN).json({
      status: false,
      success: false,
      code: "CREDIT_LIMIT_EXCEEDED",
      message: `This would take ${row.customer_name || "the customer"} to ₹${after.toLocaleString("en-IN")}, over their credit limit of ₹${row.limit.toLocaleString("en-IN")} (they owe ₹${owes.toLocaleString("en-IN")} now). Raise the limit or collect payment first.`,
    });
  } catch (error) {
    console.log("credit limit gate error", error);
    return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, success: false, message: "Couldn't check the credit limit. Please try again." });
  }
};

module.exports = { gate, invoiceSend, billOpen, poOpen, creditNoteOpen, creditNoteCreate, creditLimit };
