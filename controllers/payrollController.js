// Payroll: staff pay details, and a monthly pay run with a payslip for each person.
//   GET    /payroll/staff?org_id=
//   POST   /payroll/staff   { org_id, name, designation?, pan?, uan?, basic, hra?, other_allowances?, pf_enabled?, esi_enabled?, professional_tax?, tds? }
//   PATCH  /payroll/staff/:id   (same fields, plus active)
//   DELETE /payroll/staff/:id   only someone who is in no pay run
//   GET    /payroll/runs?org_id=
//   POST   /payroll/runs  { org_id, month: "YYYY-MM", paid_days?: { staff_id: days } }   makes or remakes a draft
//   GET    /payroll/runs/:month?org_id=[&format=csv]
//   POST   /payroll/runs/:month/finalize   locks the month
//   DELETE /payroll/runs/:month?org_id=    only a draft
// The pay run is a register: it works out each payslip and the statutory totals
// (PF, ESI, professional tax, TDS) to pay over. It does not post to the books;
// record the salary payment as an expense or journal.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { compute } = require("../helpers/payrollMath");
const { PayrollStaff, PayrollRun } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const rupees = (v, max = 1e7) => {
  if (v === undefined || v === null || v === "") return 0;
  const ok = typeof v === "number" ? Number.isFinite(v) : /^\d+(\.\d{1,2})?$/.test(String(v).trim());
  const n = Number(v);
  return ok && n >= 0 && n <= max ? Math.round(n * 100) / 100 : null;
};
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const UAN = /^\d{12}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const cents = (n) => Math.round(Number(n || 0) * 100);

// Reads and checks the pay fields; returns { error } or { values } holding only what was sent.
const readStaff = (b, partial) => {
  const v = {};
  if (!partial || b.name !== undefined) {
    const name = clean(b.name, 80);
    if (name.length < 2) return { error: "Enter the person's name (2 to 80 characters)" };
    v.name = name;
  }
  if (b.designation !== undefined) v.designation = clean(b.designation, 60);
  if (b.pan !== undefined) {
    const pan = clean(b.pan, 10).toUpperCase();
    if (pan && !PAN.test(pan)) return { error: "A PAN is 5 letters, 4 digits and a letter, like ABCDE1234F" };
    v.pan = pan;
  }
  if (b.uan !== undefined) {
    const uan = clean(b.uan, 12);
    if (uan && !UAN.test(uan)) return { error: "A UAN is 12 digits" };
    v.uan = uan;
  }
  for (const [key, label] of [["basic", "Basic pay"], ["hra", "HRA"], ["other_allowances", "Other allowances"], ["tds", "TDS"]]) {
    if (!partial && key === "basic" && (b.basic === undefined || b.basic === "")) return { error: "Enter the monthly basic pay" };
    if (b[key] !== undefined) {
      const n = rupees(b[key]);
      if (n === null) return { error: `${label} must be an amount in rupees (0 or more, up to 2 decimals)` };
      if (key === "basic" && n <= 0) return { error: "Basic pay must be more than 0" };
      v[key] = n;
    }
  }
  if (b.professional_tax !== undefined) {
    const n = rupees(b.professional_tax, 2500);
    if (n === null || n > 300) return { error: "Professional tax is a monthly amount of ₹300 or less" };
    v.professional_tax = n;
  }
  for (const key of ["pf_enabled", "esi_enabled", "active"]) {
    if (b[key] !== undefined) {
      if (typeof b[key] !== "boolean") return { error: `${key} must be true or false` };
      v[key] = b[key];
    }
  }
  return { values: v };
};

const totalsOf = (lines) => {
  const sum = (k) => lines.reduce((t, l) => t + cents(l[k]), 0) / 100;
  return {
    staff: lines.length, gross: sum("gross"), net_pay: sum("net_pay"), total_deductions: sum("total_deductions"),
    pf_employee: sum("pf_employee"), pf_employer: sum("pf_employer"), esi_employee: sum("esi_employee"), esi_employer: sum("esi_employer"),
    professional_tax: sum("professional_tax"), tds: sum("tds"),
    pf_payable: (cents(sum("pf_employee")) + cents(sum("pf_employer"))) / 100,
    esi_payable: (cents(sum("esi_employee")) + cents(sum("esi_employer"))) / 100,
    cost_to_company: (cents(sum("gross")) + cents(sum("pf_employer")) + cents(sum("esi_employer"))) / 100,
  };
};
const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

class PayrollController {
  async listStaff(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await PayrollStaff.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ name: 1 }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("payroll staff list error", e);
      return bad(res, "Couldn't load staff", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async createStaff(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const r = readStaff(req.body || {}, false);
      if (r.error) return bad(res, r.error);
      if ((await PayrollStaff.countDocuments({ organization_id: org })) >= 500) return bad(res, "Up to 500 people");
      const row = await PayrollStaff.create({ organization_id: org, admin_id: res.locals.user_id, ...r.values });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Added", data: row });
    } catch (e) {
      console.error("payroll staff create error", e);
      return bad(res, "Couldn't add the person", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async updateStaff(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Person not found", ST_CODES.NOT_FOUND);
      const r = readStaff(req.body || {}, true);
      if (r.error) return bad(res, r.error);
      const row = await PayrollStaff.findOneAndUpdate({ _id: req.params.id, organization_id: org }, { $set: r.values }, { new: true }).lean();
      if (!row) return bad(res, "Person not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved (draft pay runs keep their figures until you remake them)", data: row });
    } catch (e) {
      console.error("payroll staff update error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async removeStaff(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Person not found", ST_CODES.NOT_FOUND);
      if (await PayrollRun.exists({ organization_id: org, "lines.staff_id": String(req.params.id) })) return bad(res, "This person is in a pay run. Mark them inactive instead.");
      const row = await PayrollStaff.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Person not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("payroll staff delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async listRuns(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await PayrollRun.find({ organization_id: org, admin_id: res.locals.user_id }, { lines: 0 }).sort({ month: -1 }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("payroll runs list error", e);
      return bad(res, "Couldn't load pay runs", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async makeRun(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const month = String(req.body?.month || "");
      if (!MONTH.test(month)) return bad(res, "Choose a month (YYYY-MM)");
      if (month > dayjs().format("YYYY-MM")) return bad(res, "A pay run can't be made for a future month");
      const existing = await PayrollRun.findOne({ organization_id: org, month }).lean();
      if (existing?.status === "finalized") return bad(res, "This month is finalized and can't be changed");
      const daysInMonth = dayjs(`${month}-01`).daysInMonth();
      const given = req.body?.paid_days && typeof req.body.paid_days === "object" && !Array.isArray(req.body.paid_days) ? req.body.paid_days : {};
      const staff = await PayrollStaff.find({ organization_id: org, admin_id: res.locals.user_id, active: true }).sort({ name: 1 }).lean();
      if (!staff.length) return bad(res, "Add the people you pay first");
      const known = new Set(staff.map((s) => String(s._id)));
      for (const [id, days] of Object.entries(given)) {
        if (!known.has(id)) return bad(res, "Paid days were given for someone who isn't on the payroll");
        if (typeof days !== "number" || !Number.isFinite(days) || days < 0 || days > daysInMonth || Math.round(days * 2) !== days * 2) {
          return bad(res, `Paid days must be between 0 and ${daysInMonth}, in whole or half days`);
        }
      }
      const lines = staff.map((s) => ({ staff_id: String(s._id), name: s.name, designation: s.designation, pan: s.pan, uan: s.uan, ...compute(s, given[String(s._id)] ?? daysInMonth, daysInMonth) }));
      const run = await PayrollRun.findOneAndUpdate(
        { organization_id: org, month },
        { $set: { admin_id: res.locals.user_id, status: "draft", lines, totals: totalsOf(lines) } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).lean();
      return res.status(ST_CODES.OK).json({ status: true, message: `Pay run for ${month} is ready to review`, data: run });
    } catch (e) {
      console.error("payroll make run error", e);
      return bad(res, "Couldn't make the pay run", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async getRun(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!MONTH.test(req.params.month)) return bad(res, "Choose a month (YYYY-MM)");
      const run = await PayrollRun.findOne({ organization_id: org, month: req.params.month }).lean();
      if (!run) return bad(res, "No pay run for this month", ST_CODES.NOT_FOUND);
      if (req.query.format === "csv") {
        const cols = ["name", "paid_days", "basic", "hra", "other_allowances", "gross", "pf_employee", "esi_employee", "professional_tax", "tds", "total_deductions", "net_pay", "pf_employer", "esi_employer"];
        const lines = [cols.join(",")];
        for (const l of run.lines) lines.push(cols.map((c) => csvCell(l[c])).join(","));
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="payroll-${run.month}.csv"`);
        return res.status(ST_CODES.OK).send(lines.join("\n"));
      }
      return res.status(ST_CODES.OK).json({ status: true, data: run });
    } catch (e) {
      console.error("payroll get run error", e);
      return bad(res, "Couldn't load the pay run", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async finalize(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!MONTH.test(req.params.month)) return bad(res, "Choose a month (YYYY-MM)");
      const run = await PayrollRun.findOneAndUpdate(
        { organization_id: org, month: req.params.month, status: "draft" },
        { $set: { status: "finalized", finalized_at: new Date(), finalized_by: res.locals.actor_name || "" } },
        { new: true }
      ).lean();
      if (!run) {
        const exists = await PayrollRun.exists({ organization_id: org, month: req.params.month });
        return bad(res, exists ? "This month is already finalized" : "No pay run for this month", exists ? ST_CODES.BAD_REQUEST : ST_CODES.NOT_FOUND);
      }
      return res.status(ST_CODES.OK).json({ status: true, message: "Finalized: this month is now locked", data: run });
    } catch (e) {
      console.error("payroll finalize error", e);
      return bad(res, "Couldn't finalize", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async removeRun(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!MONTH.test(req.params.month)) return bad(res, "Choose a month (YYYY-MM)");
      const run = await PayrollRun.findOneAndDelete({ organization_id: org, month: req.params.month, status: "draft" });
      if (!run) return bad(res, (await PayrollRun.exists({ organization_id: org, month: req.params.month })) ? "A finalized pay run can't be deleted" : "No pay run for this month", ST_CODES.BAD_REQUEST);
      return res.status(ST_CODES.OK).json({ status: true, message: "Draft deleted" });
    } catch (e) {
      console.error("payroll delete run error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new PayrollController();
