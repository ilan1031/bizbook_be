// Cost centres: tag invoices, bills and expenses with a department, branch or
// project, then see profit for each.
//   GET    /cost-centres?org_id=
//   POST   /cost-centres  { org_id, name, code? }
//   PATCH  /cost-centres/:id  { name?, code?, active? }
//   DELETE /cost-centres/:id          only while nothing is tagged with it
//   PUT    /cost-centres/assign  { org_id, module: invoice|bill|expense, record_id, centre_id|null }
//   GET    /cost-centres/assignment?org_id=&module=&record_id=
//   GET    /cost-centres/report?org_id=&from=YYYY-MM-DD&to=YYYY-MM-DD
// The report adds up what is tagged: sales (before tax) less bills and expenses
// (before tax). Nothing is posted; it is a view over the documents.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { CostCentre, CostAssignment } = require("../model/businessFeaturesSchema");

const MODULES = ["invoice", "bill", "expense"];
const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const cents = (n) => Math.round(Number(n || 0) * 100);
const parseDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
};
// Invoice dates are kept as text (YYYY-MM-DD...), the others as real dates.
const dayOf = (v) => {
  if (v instanceof Date) return v;
  const m = String(v ?? "").match(/^(d{4})-(d{2})-(d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const validCode = (c) => c === "" || /^[A-Z0-9-]{2,10}$/.test(c);

// How to find a document and read its date and before-tax amount.
const SOURCES = {
  invoice: {
    model: "Invoice", key: "invoice_id", label: "invoice_number", date: "date", kind: "income",
    filter: (org) => ({ organization_id: { $in: [org, Number(org)] }, deleted_at: null, status: { $nin: ["draft", "Draft", "void", "Void"] } }),
    amount: (d) => d.sub_total ?? d.total,
  },
  bill: {
    model: "PO_bill", key: "bill_number", label: "bill_number", date: "billDate", kind: "cost",
    filter: (org) => ({ organization_id: Number(org), status_type: { $nin: ["DRAFT", "VOID", "draft", "void"] } }),
    amount: (d) => d.subtotal ?? d.total,
  },
  expense: {
    model: "Expense", key: "expense_id", label: "expense_id", date: "date", kind: "cost",
    filter: (org) => ({ organization_id: Number(org), is_deleted: { $ne: true } }),
    amount: (d) => d.tot_amount ?? d.tot_amount_with_tax,
  },
};

class CostCentreController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await CostCentre.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ name: 1 }).lean();
      const counts = await CostAssignment.aggregate([{ $match: { organization_id: org } }, { $group: { _id: "$centre_id", n: { $sum: 1 } } }]);
      const byId = new Map(counts.map((c) => [c._id, c.n]));
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map((r) => ({ ...r, tagged: byId.get(String(r._id)) || 0 })) });
    } catch (e) {
      console.error("cost centre list error", e);
      return bad(res, "Couldn't load cost centres", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const name = clean(req.body?.name, 40);
      if (name.length < 2) return bad(res, "Give the cost centre a name (2 to 40 characters)");
      const code = clean(req.body?.code, 10).toUpperCase();
      if (!validCode(code)) return bad(res, "A code is 2 to 10 letters, numbers or dashes");
      if (await CostCentre.exists({ organization_id: org, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })) return bad(res, `There is already a cost centre called "${name}"`);
      if ((await CostCentre.countDocuments({ organization_id: org })) >= 100) return bad(res, "Up to 100 cost centres");
      const row = await CostCentre.create({ organization_id: org, admin_id: res.locals.user_id, name, code });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Cost centre added", data: row });
    } catch (e) {
      console.error("cost centre create error", e);
      return bad(res, "Couldn't add the cost centre", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async update(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Cost centre not found", ST_CODES.NOT_FOUND);
      const row = await CostCentre.findOne({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Cost centre not found", ST_CODES.NOT_FOUND);
      const b = req.body || {};
      if (b.name !== undefined) {
        const name = clean(b.name, 40);
        if (name.length < 2) return bad(res, "Give the cost centre a name (2 to 40 characters)");
        const clash = await CostCentre.findOne({ organization_id: org, _id: { $ne: row._id }, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }).lean();
        if (clash) return bad(res, `There is already a cost centre called "${name}"`);
        row.name = name;
      }
      if (b.code !== undefined) {
        const code = clean(b.code, 10).toUpperCase();
        if (!validCode(code)) return bad(res, "A code is 2 to 10 letters, numbers or dashes");
        row.code = code;
      }
      if (b.active !== undefined) row.active = b.active === true;
      await row.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: row });
    } catch (e) {
      console.error("cost centre update error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async remove(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Cost centre not found", ST_CODES.NOT_FOUND);
      if (await CostAssignment.exists({ organization_id: org, centre_id: req.params.id })) return bad(res, "Documents are tagged with this cost centre. Switch it off instead of deleting it.");
      const row = await CostCentre.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Cost centre not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("cost centre delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async assign(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const { module } = req.body || {};
      const record_id = clean(req.body?.record_id, 80);
      const src = SOURCES[module];
      if (!src) return bad(res, "Choose an invoice, bill or expense");
      if (!record_id) return bad(res, "Choose the document to tag");
      const doc = await mongoose.model(src.model).findOne({ ...src.filter(org), [src.key]: record_id }, { _id: 1 }).lean();
      if (!doc) return bad(res, "Document not found", ST_CODES.NOT_FOUND);
      const centre_id = req.body?.centre_id;
      if (centre_id === null || centre_id === "") {
        await CostAssignment.deleteOne({ organization_id: org, module, record_id });
        return res.status(ST_CODES.OK).json({ status: true, message: "Tag removed", data: null });
      }
      if (!mongoose.isValidObjectId(centre_id)) return bad(res, "Choose a cost centre");
      const centre = await CostCentre.findOne({ _id: centre_id, organization_id: org }).lean();
      if (!centre) return bad(res, "Choose a cost centre");
      if (!centre.active) return bad(res, "That cost centre is switched off");
      const row = await CostAssignment.findOneAndUpdate({ organization_id: org, module, record_id }, { $set: { centre_id: String(centre._id) } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
      return res.status(ST_CODES.OK).json({ status: true, message: "Tagged", data: row });
    } catch (e) {
      console.error("cost centre assign error", e);
      return bad(res, "Couldn't tag the document", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async assignment(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!SOURCES[req.query.module]) return bad(res, "Choose an invoice, bill or expense");
      const row = await CostAssignment.findOne({ organization_id: org, module: req.query.module, record_id: clean(req.query.record_id, 80) }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: row ? { centre_id: row.centre_id } : null });
    } catch (e) {
      console.error("cost centre assignment error", e);
      return bad(res, "Couldn't load", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async report(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const from = parseDay(req.query.from);
      const to = parseDay(req.query.to);
      if (!from || !to) return bad(res, "Pick a from and to date (YYYY-MM-DD)");
      if (from > to) return bad(res, "The from date is after the to date");
      const toEnd = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999);
      const centres = await CostCentre.find({ organization_id: org }).sort({ name: 1 }).lean();
      const rows = new Map(centres.map((c) => [String(c._id), { centre_id: String(c._id), name: c.name, code: c.code, income: 0, cost: 0 }]));
      const unassigned = { centre_id: null, name: "Not tagged", code: "", income: 0, cost: 0 };
      const tags = await CostAssignment.find({ organization_id: org }).lean();
      for (const [module, src] of Object.entries(SOURCES)) {
        const tagOf = new Map(tags.filter((t) => t.module === module).map((t) => [t.record_id, t.centre_id]));
        const all = await mongoose.model(src.model).find(src.filter(org)).lean();
        const docs = all.filter((d) => {
          const when = dayOf(d[src.date]);
          return when && when >= from && when <= toEnd;
        });
        for (const d of docs) {
          const row = rows.get(tagOf.get(String(d[src.key]))) || unassigned;
          row[src.kind === "income" ? "income" : "cost"] += cents(src.amount(d));
        }
      }
      const out = [...rows.values(), unassigned].map((r) => ({ ...r, income: r.income / 100, cost: r.cost / 100, profit: (r.income - r.cost) / 100 }));
      const sum = (f) => out.reduce((t, r) => t + Math.round(f(r) * 100), 0) / 100;
      return res.status(ST_CODES.OK).json({ status: true, data: { from: req.query.from, to: req.query.to, centres: out, totals: { income: sum((r) => r.income), cost: sum((r) => r.cost), profit: sum((r) => r.profit) } } });
    } catch (e) {
      console.error("cost centre report error", e);
      return bad(res, "Couldn't build the report", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new CostCentreController();
