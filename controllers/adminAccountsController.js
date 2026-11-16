// The superadmin's complete view of every account: who is on the platform, what
// each organisation holds, and a log of when the superadmin opened someone's
// books in view-only mode. None of this is visible to the account owners, and
// nothing here changes their data.
//   GET /admin/accounts?search=          every business user with headline numbers
//   GET /admin/accounts/:userId          one user: profile, limits, and each organisation's records and balances
//   GET /admin/access-log                when the superadmin opened accounts in view-only mode
// Opening an organisation as its owner sees it is the X-View-As-Org header
// (middleware/userMiddleware.js): read-only, and recorded by noteAccess below.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");

const WINDOW_MS = 10 * 60 * 1000;
const AccessLog =
  mongoose.models.superadmin_access_log ||
  mongoose.model(
    "superadmin_access_log",
    new mongoose.Schema(
      {
        viewer_id: { type: mongoose.Schema.Types.ObjectId, required: true },
        viewer_email: { type: String, default: "" },
        owner_id: { type: mongoose.Schema.Types.ObjectId, required: true },
        owner_email: { type: String, default: "" },
        organization_id: { type: String, required: true },
        org_name: { type: String, default: "" },
        first_path: { type: String, default: "" },
        ip: { type: String, default: "" },
        count: { type: Number, default: 1 },
        last_at: { type: Date, default: Date.now },
      },
      { timestamps: true }
    ).index({ viewer_id: 1, organization_id: 1, last_at: -1 })
  );

const m = (name) => mongoose.model(name);
const orgIds = (id) => ({ $in: [String(id), Number(id)] });
const OPEN_INVOICE = { status: { $nin: ["draft", "Draft", "void", "Void"] }, balance: { $gt: 0 } };
const OPEN_BILL = { status_type: { $nin: ["DRAFT", "VOID", "PAID"] }, balance: { $gt: 0 } };
const sum = async (model, match, field) => {
  const [r] = await m(model).aggregate([{ $match: match }, { $group: { _id: null, v: { $sum: `$${field}` } } }]);
  return Math.round((r?.v || 0) * 100) / 100;
};

// Called by the auth middleware when the superadmin opens an organisation.
// Once per ten minutes per organisation, so browsing doesn't fill the log.
const noteAccess = (viewer, owner, org, req) => {
  (async () => {
    const since = new Date(Date.now() - WINDOW_MS);
    const hit = await AccessLog.findOneAndUpdate(
      { viewer_id: viewer._id, organization_id: String(org.organization_id), last_at: { $gte: since } },
      { $inc: { count: 1 }, $set: { last_at: new Date() } }
    );
    if (!hit) {
      await AccessLog.create({
        viewer_id: viewer._id, viewer_email: viewer.email || "", owner_id: owner._id, owner_email: owner.email || "",
        organization_id: String(org.organization_id), org_name: org.org_name || "", first_path: String(req.originalUrl || "").split("?")[0].slice(0, 200),
        ip: String(req.ip || "").slice(0, 60),
      });
    }
  })().catch(() => {});
};

const orgSummary = async (org) => {
  const match = { organization_id: orgIds(org.organization_id) };
  const [invoices, bills, customers, vendors, expenses, items, journals, receivables, payables, invoiced, billed] = await Promise.all([
    m("Invoice").countDocuments(match),
    m("PO_bill").countDocuments(match),
    m("Contact").countDocuments({ ...match, contact_type: "Customer" }),
    m("Contact").countDocuments({ ...match, contact_type: "Vendor" }),
    m("Expense").countDocuments(match),
    m("Item").countDocuments(match),
    m("Journal").countDocuments(match),
    sum("Invoice", { ...match, ...OPEN_INVOICE }, "balance"),
    sum("PO_bill", { ...match, ...OPEN_BILL }, "balance"),
    sum("Invoice", { ...match, status: { $nin: ["draft", "Draft", "void", "Void"] } }, "total"),
    sum("PO_bill", { ...match, status_type: { $nin: ["DRAFT", "VOID"] } }, "total"),
  ]);
  return {
    organization_id: org.organization_id, org_name: org.org_name, gst_in: org.gst_in || "", state: org.state || "", created: org.createdAt,
    counts: { invoices, bills, customers, vendors, expenses, items, journals },
    totals: { invoiced, billed, receivables, payables },
  };
};

class AdminAccountsController {
  async list(req, res) {
    res.set("Cache-Control", "no-store");
    try {
      const search = String(req.query.search || "").trim().slice(0, 80);
      const q = { role: { $ne: "superadmin" } };
      if (search) {
        const re = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        q.$or = [{ email: re }, { company_name: re }, { mobile: re }];
      }
      const users = await m("user").find(q).select("email mobile company_name status last_login_at createdAt role").sort({ createdAt: -1 }).limit(300).lean();
      const ids = users.map((u) => u._id);
      const group = (model) => m(model).aggregate([{ $match: { admin_id: { $in: ids } } }, { $group: { _id: "$admin_id", n: { $sum: 1 } } }]);
      const [orgs, invoices, bills, contacts] = await Promise.all([group("Organization"), group("Invoice"), group("PO_bill"), group("Contact")]);
      const by = (rows) => new Map(rows.map((r) => [String(r._id), r.n]));
      const [o, i, b, c] = [by(orgs), by(invoices), by(bills), by(contacts)];
      res.status(ST_CODES.OK).json({
        status: true,
        data: users.map((u) => ({
          _id: u._id, email: u.email, mobile: u.mobile, company_name: u.company_name, status: u.status, last_login_at: u.last_login_at, created: u.createdAt,
          organisations: o.get(String(u._id)) || 0, invoices: i.get(String(u._id)) || 0, bills: b.get(String(u._id)) || 0, contacts: c.get(String(u._id)) || 0,
        })),
      });
    } catch (error) {
      console.error("admin accounts list error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't load accounts" });
    }
  }

  async detail(req, res) {
    res.set("Cache-Control", "no-store");
    try {
      if (!mongoose.isValidObjectId(req.params.userId)) return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Account not found" });
      const user = await m("user")
        .findById(req.params.userId)
        .select("email mobile company_name country state role status permissions limits ip_limit last_login_at createdAt approved_at")
        .lean();
      if (!user || user.role === "superadmin") return res.status(ST_CODES.NOT_FOUND).json({ status: false, message: "Account not found" });
      const orgs = await m("Organization").find({ admin_id: user._id }).sort({ createdAt: 1 }).lean();
      const organisations = [];
      for (const org of orgs) organisations.push(await orgSummary(org));
      res.status(ST_CODES.OK).json({ status: true, data: { user, organisations } });
    } catch (error) {
      console.error("admin account detail error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't load the account" });
    }
  }

  async accessLog(req, res) {
    res.set("Cache-Control", "no-store");
    try {
      const rows = await AccessLog.find({}).sort({ last_at: -1 }).limit(200).lean();
      res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (error) {
      console.error("admin access log error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't load the access log" });
    }
  }
}

module.exports = new AdminAccountsController();
module.exports.noteAccess = noteAccess;
module.exports.AccessLog = AccessLog;
