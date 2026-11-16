// Customer credit limits: the most a customer may owe at any time. An invoice
// that would take them over is held back when it is marked as sent.
//   GET /credit-limits?org_id=                                list limits with what each customer owes now
//   PUT /credit-limits/:customer_id  { org_id, limit }        set or change; limit 0 removes it
//   GET /credit-limits/check?org_id=&customer_id=&amount=     what would happen if this much more were billed
// "Owes now" is the unpaid balance of the customer's sent invoices. Unapplied
// advances and credit notes are not netted off; apply them to invoices first.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { CreditLimit } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const cents = (n) => Math.round(Number(n || 0) * 100);
const amountOf = (v) => {
  const ok = typeof v === "number" ? Number.isFinite(v) : /^\d+(\.\d{1,2})?$/.test(String(v ?? "").trim());
  const n = Number(v);
  return ok && n >= 0 && n <= 1e11 ? Math.round(n * 100) / 100 : null;
};

// Unpaid balance of a customer's live invoices, optionally leaving one out.
const outstandingOf = async (org, customer_id, exceptInvoiceId) => {
  const docs = await mongoose.model("Invoice").find({ organization_id: { $in: [org, Number(org)] }, customer_id, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void", "paid", "Paid"] } }, { invoice_id: 1, balance: 1, total: 1 }).lean();
  return docs.filter((d) => String(d.invoice_id) !== String(exceptInvoiceId || "")).reduce((t, d) => t + cents(d.balance ?? d.total), 0) / 100;
};

class CreditLimitController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await CreditLimit.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ customer_name: 1 }).lean();
      const data = [];
      for (const r of rows) {
        const owes = await outstandingOf(org, r.customer_id);
        data.push({ customer_id: r.customer_id, customer_name: r.customer_name, limit: r.limit, outstanding: owes, available: Math.round((r.limit - owes) * 100) / 100, over: owes > r.limit });
      }
      return res.status(ST_CODES.OK).json({ status: true, data });
    } catch (e) {
      console.error("credit limit list error", e);
      return bad(res, "Couldn't load credit limits", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async set(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const limit = amountOf(req.body?.limit);
      if (limit === null) return bad(res, "Enter the limit in rupees (0 or more, up to 2 decimals), or 0 to remove it");
      const customer_id = String(req.params.customer_id || "");
      const contact = await mongoose.model("Contact").findOne({ contact_id: customer_id, contact_type: "Customer", organization_id: org, deleted_at: null }).lean();
      if (!contact) return bad(res, "Customer not found", ST_CODES.NOT_FOUND);
      if (limit === 0) {
        await CreditLimit.deleteOne({ organization_id: org, customer_id });
        return res.status(ST_CODES.OK).json({ status: true, message: "Credit limit removed", data: null });
      }
      const row = await CreditLimit.findOneAndUpdate({ organization_id: org, customer_id }, { $set: { admin_id: res.locals.user_id, customer_name: contact.contact_name, limit } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
      return res.status(ST_CODES.OK).json({ status: true, message: "Credit limit saved", data: { customer_id, limit: row.limit } });
    } catch (e) {
      console.error("credit limit set error", e);
      return bad(res, "Couldn't save the credit limit", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async check(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const customer_id = String(req.query.customer_id || "");
      const amount = req.query.amount === undefined ? 0 : amountOf(req.query.amount);
      if (!customer_id || amount === null) return bad(res, "Send customer_id and an amount");
      const row = await CreditLimit.findOne({ organization_id: org, customer_id }).lean();
      const owes = await outstandingOf(org, customer_id);
      if (!row) return res.status(ST_CODES.OK).json({ status: true, data: { has_limit: false, outstanding: owes, allowed: true } });
      const after = Math.round((owes + amount) * 100) / 100;
      return res.status(ST_CODES.OK).json({ status: true, data: { has_limit: true, limit: row.limit, outstanding: owes, after, available: Math.round((row.limit - owes) * 100) / 100, allowed: after <= row.limit } });
    } catch (e) {
      console.error("credit limit check error", e);
      return bad(res, "Couldn't check", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new CreditLimitController();
module.exports.outstandingOf = outstandingOf;
