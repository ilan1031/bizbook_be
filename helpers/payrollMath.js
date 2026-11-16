// Monthly pay for one person, in paise so nothing drifts.
//
// Earnings are prorated by days worked: paid_days / days in the month (loss of
// pay for the rest). Then:
//   Provident fund   12% of basic, on at most ₹15,000 of basic (the statutory
//                    wage ceiling), for both employee and employer.
//   ESI              employee 0.75% and employer 3.25% of gross, rounded up to
//                    the next rupee, only when the month's gross is ₹21,000 or less.
//   Professional tax and TDS are the fixed monthly amounts set for the person.
// These are the standard Indian rates, written down here so they can be reviewed
// and changed in one place. The organisation's accountant should confirm them for
// their state and wage structure before relying on a payslip.
const PF_RATE = 0.12;
const PF_WAGE_CEILING = 1500000; // ₹15,000 in paise
const ESI_EMPLOYEE = 0.0075;
const ESI_EMPLOYER = 0.0325;
const ESI_GROSS_LIMIT = 2100000; // ₹21,000 in paise

const paise = (rupees) => Math.round(Number(rupees || 0) * 100);
const roundUpRupee = (p) => Math.ceil(p / 100 - 1e-9) * 100;

// staff: { basic, hra, other_allowances, pf_enabled, esi_enabled, professional_tax, tds } in rupees.
const compute = (staff, paidDays, daysInMonth) => {
  const factor = paidDays / daysInMonth;
  const basic = Math.round(paise(staff.basic) * factor);
  const hra = Math.round(paise(staff.hra) * factor);
  const other = Math.round(paise(staff.other_allowances) * factor);
  const gross = basic + hra + other;
  const pf = staff.pf_enabled ? Math.round(Math.min(basic, PF_WAGE_CEILING) * PF_RATE) : 0;
  const esiApplies = Boolean(staff.esi_enabled) && gross > 0 && gross <= ESI_GROSS_LIMIT;
  const esi = esiApplies ? roundUpRupee(gross * ESI_EMPLOYEE) : 0;
  const esiEmployer = esiApplies ? roundUpRupee(gross * ESI_EMPLOYER) : 0;
  const pt = gross > 0 ? paise(staff.professional_tax) : 0;
  const tds = gross > 0 ? paise(staff.tds) : 0;
  const deductions = pf + esi + pt + tds;
  const r = (p) => p / 100;
  return {
    paid_days: paidDays,
    days_in_month: daysInMonth,
    basic: r(basic), hra: r(hra), other_allowances: r(other), gross: r(gross),
    pf_employee: r(pf), esi_employee: r(esi), professional_tax: r(pt), tds: r(tds), total_deductions: r(deductions),
    net_pay: r(gross - deductions),
    pf_employer: r(pf), esi_employer: r(esiEmployer),
  };
};

module.exports = { compute, PF_RATE, PF_WAGE_CEILING, ESI_EMPLOYEE, ESI_EMPLOYER, ESI_GROSS_LIMIT };
