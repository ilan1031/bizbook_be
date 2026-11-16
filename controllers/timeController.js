// Projects and time tracking: log hours against a project, see what is unbilled,
// and record which invoice it went on.
//   GET    /time/projects?org_id=[&status=]            with hours and unbilled amount for each
//   POST   /time/projects  { org_id, name, customer_id?, billing: hourly|fixed, hourly_rate?, fixed_fee?, budget_hours? }
//   PATCH  /time/projects/:id   (same fields, plus status)
//   DELETE /time/projects/:id   only a project with no time logged
//   GET    /time/entries?org_id=&project_id=&from=&to=&billed=0|1
//   POST   /time/entries  { org_id, project_id, date, hours, note?, billable? }
//   PATCH  /time/entries/:id    not once billed
//   DELETE /time/entries/:id    not once billed
//   POST   /time/bill  { org_id, project_id, invoice_id, entry_ids? }   marks unbilled billable time as billed on an invoice
// Money is not posted here: invoice the customer as usual, then mark the time billed.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { Project, TimeEntry } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (v, max = 1e8) => {
  if (v === undefined || v === null || v === "") return 0;
  const ok = typeof v === "number" ? Number.isFinite(v) : /^\d+(\.\d{1,2})?$/.test(String(v).trim());
  const n = Number(v);
  return ok && n >= 0 && n <= max ? Math.round(n * 100) / 100 : null;
};
const validDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = dayjs(new Date(+m[1], +m[2] - 1, +m[3]));
  return d.year() === +m[1] && d.month() === +m[2] - 1 && d.date() === +m[3];
};
const quarterHours = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 24 && Math.round(v * 4) === v * 4;

// Hours and what is unbilled, per project.
const summarise = (project, entries) => {
  const mine = entries.filter((e) => e.project_id === String(project._id));
  const sum = (list) => list.reduce((t, e) => t + Math.round(e.hours * 100), 0) / 100;
  const billable = mine.filter((e) => e.billable);
  const unbilled = billable.filter((e) => !e.billed_invoice);
  const unbilledHours = sum(unbilled);
  return {
    total_hours: sum(mine), billable_hours: sum(billable), unbilled_hours: unbilledHours,
    unbilled_amount: project.billing === "hourly" ? (Math.round(unbilledHours * 100) * cents(project.hourly_rate)) / 10000 : 0,
    budget_used_percent: project.budget_hours > 0 ? Math.round((sum(mine) / project.budget_hours) * 1000) / 10 : null,
  };
};

const readProject = async (org, b, partial) => {
  const v = {};
  if (!partial || b.name !== undefined) {
    const name = clean(b.name, 80);
    if (name.length < 2) return { error: "Give the project a name (2 to 80 characters)" };
    v.name = name;
  }
  if (b.customer_id !== undefined) {
    if (b.customer_id === "" || b.customer_id === null) Object.assign(v, { customer_id: "", customer_name: "" });
    else {
      const c = await mongoose.model("Contact").findOne({ contact_id: String(b.customer_id), contact_type: "Customer", organization_id: org, deleted_at: null }).lean();
      if (!c) return { error: "Choose one of your customers" };
      Object.assign(v, { customer_id: c.contact_id, customer_name: c.contact_name });
    }
  }
  if (b.billing !== undefined) {
    if (!["hourly", "fixed"].includes(b.billing)) return { error: "Billing is hourly or fixed" };
    v.billing = b.billing;
  }
  for (const [key, label] of [["hourly_rate", "The hourly rate"], ["fixed_fee", "The fixed fee"]]) {
    if (b[key] !== undefined) {
      const n = money(b[key]);
      if (n === null) return { error: `${label} must be an amount in rupees (0 or more, up to 2 decimals)` };
      v[key] = n;
    }
  }
  if (b.budget_hours !== undefined) {
    const n = money(b.budget_hours, 100000);
    if (n === null) return { error: "Budget hours must be 0 or more" };
    v.budget_hours = n;
  }
  if (b.status !== undefined) {
    if (!["active", "completed", "archived"].includes(b.status)) return { error: "Status is active, completed or archived" };
    v.status = b.status;
  }
  if (!partial && (v.billing || "hourly") === "hourly" && !(v.hourly_rate > 0)) return { error: "Enter the hourly rate" };
  if (!partial && v.billing === "fixed" && !(v.fixed_fee > 0)) return { error: "Enter the fixed fee" };
  return { values: v };
};

class TimeController {
  async listProjects(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org, admin_id: res.locals.user_id };
      if (["active", "completed", "archived"].includes(req.query.status)) q.status = req.query.status;
      const [projects, entries] = await Promise.all([Project.find(q).sort({ name: 1 }).lean(), TimeEntry.find({ organization_id: org }).lean()]);
      return res.status(ST_CODES.OK).json({ status: true, data: projects.map((p) => ({ ...p, ...summarise(p, entries) })) });
    } catch (e) {
      console.error("projects list error", e);
      return bad(res, "Couldn't load projects", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async createProject(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = await readProject(org, req.body || {}, false);
      if (r.error) return bad(res, r.error);
      if (await Project.exists({ organization_id: org, name: new RegExp(`^${r.values.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })) return bad(res, `There is already a project called "${r.values.name}"`);
      const row = await Project.create({ organization_id: org, admin_id: res.locals.user_id, ...r.values });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Project added", data: row });
    } catch (e) {
      console.error("project create error", e);
      return bad(res, "Couldn't add the project", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async updateProject(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Project not found", ST_CODES.NOT_FOUND);
      const r = await readProject(org, req.body || {}, true);
      if (r.error) return bad(res, r.error);
      const row = await Project.findOneAndUpdate({ _id: req.params.id, organization_id: org }, { $set: r.values }, { new: true }).lean();
      if (!row) return bad(res, "Project not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: row });
    } catch (e) {
      console.error("project update error", e);
      return bad(res, e?.code === 11000 ? "There is already a project with that name" : "Couldn't save", e?.code === 11000 ? ST_CODES.BAD_REQUEST : ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async removeProject(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Project not found", ST_CODES.NOT_FOUND);
      if (await TimeEntry.exists({ organization_id: org, project_id: req.params.id })) return bad(res, "Time has been logged on this project. Archive it instead.");
      const row = await Project.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Project not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("project delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async listEntries(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org };
      if (req.query.project_id) q.project_id = String(req.query.project_id);
      if (req.query.from) {
        if (!validDay(req.query.from)) return bad(res, "from must be a real date (YYYY-MM-DD)");
        q.date = { ...(q.date || {}), $gte: req.query.from };
      }
      if (req.query.to) {
        if (!validDay(req.query.to)) return bad(res, "to must be a real date (YYYY-MM-DD)");
        q.date = { ...(q.date || {}), $lte: req.query.to };
      }
      if (req.query.billed === "1") q.billed_invoice = { $ne: "" };
      if (req.query.billed === "0") q.billed_invoice = "";
      const rows = await TimeEntry.find(q).sort({ date: -1, createdAt: -1 }).limit(500).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows, total_hours: rows.reduce((t, e) => t + Math.round(e.hours * 100), 0) / 100 });
    } catch (e) {
      console.error("time list error", e);
      return bad(res, "Couldn't load time entries", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async logTime(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      if (!mongoose.isValidObjectId(b.project_id)) return bad(res, "Choose a project");
      const project = await Project.findOne({ _id: b.project_id, organization_id: org }).lean();
      if (!project) return bad(res, "Choose a project");
      if (project.status !== "active") return bad(res, "Time can only be logged on an active project");
      if (!validDay(b.date)) return bad(res, "Pick a real date");
      if (b.date > dayjs().format("YYYY-MM-DD")) return bad(res, "Time can't be logged for a future date");
      if (!quarterHours(b.hours)) return bad(res, "Hours must be more than 0 and at most 24, in quarter hours (0.25)");
      const me = String(res.locals.actor_id || res.locals.user_id);
      const day = await TimeEntry.find({ organization_id: org, logged_by: me, date: b.date }, { hours: 1 }).lean();
      if (day.reduce((t, e) => t + e.hours, 0) + b.hours > 24) return bad(res, "That would be more than 24 hours on one day");
      const row = await TimeEntry.create({ organization_id: org, admin_id: res.locals.user_id, project_id: String(project._id), date: b.date, hours: b.hours, note: clean(b.note, 300), billable: b.billable !== false, logged_by: me, logged_by_name: res.locals.actor_name || "" });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Time logged", data: row });
    } catch (e) {
      console.error("time log error", e);
      return bad(res, "Couldn't log the time", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async editTime(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Entry not found", ST_CODES.NOT_FOUND);
      const row = await TimeEntry.findOne({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Entry not found", ST_CODES.NOT_FOUND);
      if (row.billed_invoice) return bad(res, `This time was billed on ${row.billed_invoice} and can't be changed`);
      const b = req.body || {};
      if (b.date !== undefined) {
        if (!validDay(b.date) || b.date > dayjs().format("YYYY-MM-DD")) return bad(res, "Pick a real date that is not in the future");
        row.date = b.date;
      }
      if (b.hours !== undefined) {
        if (!quarterHours(b.hours)) return bad(res, "Hours must be more than 0 and at most 24, in quarter hours (0.25)");
        row.hours = b.hours;
      }
      if (b.note !== undefined) row.note = clean(b.note, 300);
      if (b.billable !== undefined) row.billable = b.billable === true;
      const day = await TimeEntry.find({ organization_id: org, logged_by: row.logged_by, date: row.date, _id: { $ne: row._id } }, { hours: 1 }).lean();
      if (day.reduce((t, e) => t + e.hours, 0) + row.hours > 24) return bad(res, "That would be more than 24 hours on one day");
      await row.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: row });
    } catch (e) {
      console.error("time edit error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async removeTime(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Entry not found", ST_CODES.NOT_FOUND);
      const row = await TimeEntry.findOne({ _id: req.params.id, organization_id: org }).lean();
      if (!row) return bad(res, "Entry not found", ST_CODES.NOT_FOUND);
      if (row.billed_invoice) return bad(res, `This time was billed on ${row.billed_invoice} and can't be deleted`);
      await TimeEntry.deleteOne({ _id: row._id });
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("time delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async markBilled(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      if (!mongoose.isValidObjectId(b.project_id)) return bad(res, "Choose a project");
      const project = await Project.findOne({ _id: b.project_id, organization_id: org }).lean();
      if (!project) return bad(res, "Choose a project");
      const invoice = await mongoose.model("Invoice").findOne({ organization_id: { $in: [org, Number(org)] }, invoice_id: String(b.invoice_id || ""), deleted_at: null, status: { $nin: ["void", "Void"] } }).lean();
      if (!invoice) return bad(res, "Choose an invoice from this organisation");
      if (project.customer_id && invoice.customer_id !== project.customer_id) return bad(res, "That invoice is for a different customer than the project");
      const q = { organization_id: org, project_id: String(project._id), billable: true, billed_invoice: "" };
      if (Array.isArray(b.entry_ids)) {
        if (!b.entry_ids.length || b.entry_ids.some((i) => !mongoose.isValidObjectId(i))) return bad(res, "Choose the time to mark as billed");
        q._id = { $in: b.entry_ids };
      }
      const entries = await TimeEntry.find(q).lean();
      if (!entries.length) return bad(res, "There is no unbilled time to mark");
      if (Array.isArray(b.entry_ids) && entries.length !== new Set(b.entry_ids).size) return bad(res, "Some of that time is already billed or isn't billable");
      await TimeEntry.updateMany({ _id: { $in: entries.map((e) => e._id) } }, { $set: { billed_invoice: invoice.invoice_number, billed_at: new Date() } });
      const hours = entries.reduce((t, e) => t + Math.round(e.hours * 100), 0) / 100;
      return res.status(ST_CODES.OK).json({ status: true, message: `${hours} hours marked as billed on ${invoice.invoice_number}`, data: { invoice_number: invoice.invoice_number, hours, entries: entries.length, amount: project.billing === "hourly" ? (Math.round(hours * 100) * cents(project.hourly_rate)) / 10000 : 0 } });
    } catch (e) {
      console.error("time bill error", e);
      return bad(res, "Couldn't mark the time as billed", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new TimeController();
