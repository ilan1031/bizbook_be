// GST returns prepared from the books, for a month:
//   GET /reports/gstr1?org_id=&period=YYYY-MM[&format=csv&section=b2b|b2cl|b2cs|hsn]
//   GET /reports/gstr3b?org_id=&period=YYYY-MM
// GSTR-1 lists outward supplies (registered customers invoice by invoice, unregistered
// ones in summary, HSN summary, documents issued) and also comes in the shape the
// GST portal's offline tool reads (portal_json). GSTR-3B summarises tax on sales,
// input tax credit on purchases and what is left to pay. Returns are prepared here
// and filed on the GST portal; nothing is sent to the government from BizBooks.
// Not included yet: credit notes against earlier invoices, exports with payment of tax,
// reverse charge, and amendments. The notes field says so on every response.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { stateCode } = require("../helpers/gstHelper");
const gstin = require("../helpers/fieldRules");

const Invoice = () => mongoose.model("Invoice");
const Bill = () => mongoose.model("PO_bill");
const Org = () => mongoose.model("Organization");
const B2CL_LIMIT_PAISE = 250000 * 100; // inter-state invoices to unregistered buyers above ₹2.5 lakh are listed one by one

const bad = (res, message) => res.status(ST_CODES.BAD_REQUEST).json({ status: false, message });
const toPaise = (n) => Math.round((Number(n) || 0) * 100);
const rupees = (p) => Math.round(p) / 100;
const NOTES = [
  "Credit notes against earlier invoices, exports with payment of tax, reverse charge and amendments are not included yet.",
  "Prepare, check and upload on the GST portal; BizBooks does not file for you.",
];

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

const periodOf = (req) => {
  const raw = String(req.query.period || dayjs().format("YYYY-MM"));
  const m = raw.match(/^(\d{4})-(\d{2})$/);
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  const from = dayjs(new Date(+m[1], +m[2] - 1, 1));
  return { key: raw, from: from.startOf("month"), to: from.endOf("month"), fp: `${m[2]}${m[1]}` };
};

const csvCell = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows, columns) => [columns.join(","), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(","))].join("\n");

// An invoice's lines, rate by rate, in paise.
const rateLines = (inv) => {
  const byRate = new Map();
  for (const l of inv.line_items || []) {
    const rate = Number(l.gst_rate) || 0;
    const row = byRate.get(rate) || { rate, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
    const taxable = toPaise(l.taxable_amount != null && Number(l.taxable_amount) !== 0 ? l.taxable_amount : (Number(l.quantity) || 0) * (Number(l.rate) || 0));
    row.taxable += taxable;
    row.igst += toPaise(l.igst_amount);
    row.cgst += toPaise(l.cgst_amount);
    row.sgst += toPaise(l.sgst_amount);
    // Older lines carry only a total tax: split it by the document's supply type.
    if (!l.cgst_amount && !l.sgst_amount && !l.igst_amount && Number(l.gst_amount)) {
      const tax = toPaise(l.gst_amount);
      if (inv.supply_type === "inter" || Number(inv.igst_total) > 0) row.igst += tax;
      else {
        row.cgst += Math.floor(tax / 2);
        row.sgst += tax - Math.floor(tax / 2);
      }
    }
    byRate.set(rate, row);
  }
  return [...byRate.values()].sort((a, b) => a.rate - b.rate);
};

const posOf = (inv, orgState) => {
  const code = stateCode(inv.place_of_supply) || stateCode(inv.gst_no) || stateCode(orgState);
  return code ? String(code).padStart(2, "0") : "";
};

class GstReturnsController {
  async gstr1(req, res) {
    try {
      const admin_id = res.locals.user_id;
      const org = String(req.query.org_id || "");
      if (!/^\d+$/.test(org)) return bad(res, "Organization ID is required");
      const period = periodOf(req);
      if (!period) return bad(res, "The period must be a month like 2026-11");
      const organisation = await Org().findOne({ organization_id: Number(org) }, { gst_in: 1, state: 1, org_name: 1 }).lean();
      const orgGstin = String(organisation?.gst_in || "");
      const invoices = (
        await Invoice()
          .find({ organization_id: Number(org), admin_id, status: { $nin: ["draft", "Draft", "void", "Void"] } })
          .select("invoice_number date customer_name gst_no place_of_supply supply_type total line_items igst_total cgst_total sgst_total gst_total")
          .lean()
      ).filter((i) => {
        const d = parseDay(i.date);
        return d && !d.isBefore(period.from) && !d.isAfter(period.to);
      });

      const b2b = new Map(); // ctin -> invoices
      const b2cl = [];
      const b2cs = new Map(); // supply|pos|rate
      const hsn = new Map(); // hsn|rate
      const totals = { invoices: invoices.length, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      const numbers = [];
      for (const inv of invoices) {
        numbers.push(String(inv.invoice_number));
        const pos = posOf(inv, organisation?.state);
        const inter = inv.supply_type === "inter" || Number(inv.igst_total) > 0 || (pos && orgGstin && pos !== orgGstin.slice(0, 2));
        const lines = rateLines(inv);
        const registered = Boolean(inv.gst_no) && !gstin.validate("gstin", inv.gst_no);
        const value = toPaise(inv.total);
        for (const r of lines) {
          totals.taxable += r.taxable;
          totals.igst += r.igst;
          totals.cgst += r.cgst;
          totals.sgst += r.sgst;
        }
        if (registered) {
          const list = b2b.get(inv.gst_no.toUpperCase()) || [];
          list.push({ inum: inv.invoice_number, idt: parseDay(inv.date).format("DD-MM-YYYY"), val: rupees(value), pos, rchrg: "N", inv_typ: inv.supply_type === "zero_rated" ? "SEWP" : "R", customer: inv.customer_name || "", rates: lines });
          b2b.set(inv.gst_no.toUpperCase(), list);
        } else if (inter && value > B2CL_LIMIT_PAISE) {
          b2cl.push({ inum: inv.invoice_number, idt: parseDay(inv.date).format("DD-MM-YYYY"), val: rupees(value), pos, customer: inv.customer_name || "", rates: lines });
        } else {
          for (const r of lines) {
            const key = `${inter ? "INTER" : "INTRA"}|${pos}|${r.rate}`;
            const row = b2cs.get(key) || { sply_ty: inter ? "INTER" : "INTRA", pos, rt: r.rate, txval: 0, iamt: 0, camt: 0, samt: 0 };
            row.txval += r.taxable;
            row.iamt += r.igst;
            row.camt += r.cgst;
            row.samt += r.sgst;
            b2cs.set(key, row);
          }
        }
        for (const l of inv.line_items || []) {
          const code = String(l.hsn_or_sac || "").trim() || "NA";
          const rate = Number(l.gst_rate) || 0;
          const key = `${code}|${rate}`;
          const row = hsn.get(key) || { hsn_sc: code, rt: rate, uqc: String(l.unit || "NOS").slice(0, 3).toUpperCase() || "NOS", qty: 0, txval: 0, iamt: 0, camt: 0, samt: 0 };
          const taxable = toPaise(l.taxable_amount != null && Number(l.taxable_amount) !== 0 ? l.taxable_amount : (Number(l.quantity) || 0) * (Number(l.rate) || 0));
          row.qty += Number(l.quantity) || 0;
          row.txval += taxable;
          row.iamt += toPaise(l.igst_amount);
          row.camt += toPaise(l.cgst_amount);
          row.samt += toPaise(l.sgst_amount);
          hsn.set(key, row);
        }
      }

      const b2bRows = [...b2b.entries()].flatMap(([ctin, list]) =>
        list.flatMap((i) => i.rates.map((r) => ({ ctin, customer: i.customer, inum: i.inum, idt: i.idt, val: i.val, pos: i.pos, rate: r.rate, taxable: rupees(r.taxable), igst: rupees(r.igst), cgst: rupees(r.cgst), sgst: rupees(r.sgst) })))
      );
      const b2clRows = b2cl.flatMap((i) => i.rates.map((r) => ({ inum: i.inum, idt: i.idt, val: i.val, pos: i.pos, rate: r.rate, taxable: rupees(r.taxable), igst: rupees(r.igst) })));
      const b2csRows = [...b2cs.values()].map((r) => ({ sply_ty: r.sply_ty, pos: r.pos, rate: r.rt, taxable: rupees(r.txval), igst: rupees(r.iamt), cgst: rupees(r.camt), sgst: rupees(r.samt) }));
      const hsnRows = [...hsn.values()].sort((a, b) => a.hsn_sc.localeCompare(b.hsn_sc)).map((r) => ({ hsn: r.hsn_sc, rate: r.rt, uqc: r.uqc, qty: r.qty, taxable: rupees(r.txval), igst: rupees(r.iamt), cgst: rupees(r.camt), sgst: rupees(r.samt) }));

      if (req.query.format === "csv") {
        const sections = {
          b2b: [b2bRows, ["ctin", "customer", "inum", "idt", "val", "pos", "rate", "taxable", "igst", "cgst", "sgst"]],
          b2cl: [b2clRows, ["inum", "idt", "val", "pos", "rate", "taxable", "igst"]],
          b2cs: [b2csRows, ["sply_ty", "pos", "rate", "taxable", "igst", "cgst", "sgst"]],
          hsn: [hsnRows, ["hsn", "rate", "uqc", "qty", "taxable", "igst", "cgst", "sgst"]],
        };
        const pick = sections[req.query.section];
        if (!pick) return bad(res, "Choose a section: b2b, b2cl, b2cs or hsn");
        res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="gstr1-${req.query.section}-${period.key}.csv"` });
        return res.status(ST_CODES.OK).send(toCsv(pick[0], pick[1]));
      }

      const portal = {
        gstin: orgGstin,
        fp: period.fp,
        b2b: [...b2b.entries()].map(([ctin, list]) => ({
          ctin,
          inv: list.map((i) => ({
            inum: i.inum, idt: i.idt, val: i.val, pos: i.pos, rchrg: i.rchrg, inv_typ: i.inv_typ,
            itms: i.rates.map((r, n) => ({ num: n + 1, itm_det: { rt: r.rate, txval: rupees(r.taxable), iamt: rupees(r.igst), camt: rupees(r.cgst), samt: rupees(r.sgst), csamt: 0 } })),
          })),
        })),
        b2cs: [...b2cs.values()].map((r) => ({ sply_ty: r.sply_ty, pos: r.pos, typ: "OE", rt: r.rt, txval: rupees(r.txval), iamt: rupees(r.iamt), camt: rupees(r.camt), samt: rupees(r.samt), csamt: 0 })),
        hsn: { data: [...hsn.values()].map((r, n) => ({ num: n + 1, hsn_sc: r.hsn_sc, uqc: r.uqc, qty: r.qty, rt: r.rt, txval: rupees(r.txval), iamt: rupees(r.iamt), camt: rupees(r.camt), samt: rupees(r.samt), csamt: 0 })) },
        doc_issue: { doc_det: numbers.length ? [{ doc_num: 1, docs: [{ num: 1, from: numbers.slice().sort()[0], to: numbers.slice().sort().pop(), totnum: numbers.length, cancel: 0, net_issue: numbers.length }] }] : [] },
      };
      const warnings = [];
      if (!orgGstin) warnings.push("Add your GSTIN under Organisation details: the return needs it.");
      else if (gstin.validate("gstin", orgGstin)) warnings.push("The GSTIN saved for this organisation isn't valid. Correct it under Organisation details.");
      const unregisteredButHasGstin = invoices.filter((i) => i.gst_no && gstin.validate("gstin", i.gst_no)).length;
      if (unregisteredButHasGstin) warnings.push(`${unregisteredButHasGstin} invoice(s) have a customer GSTIN that isn't valid, so they are listed as unregistered sales.`);
      res.status(ST_CODES.OK).json({
        status: true,
        data: {
          period: period.key, gstin: orgGstin, org_name: organisation?.org_name || "",
          totals: { invoices: totals.invoices, taxable: rupees(totals.taxable), igst: rupees(totals.igst), cgst: rupees(totals.cgst), sgst: rupees(totals.sgst) },
          b2b: b2bRows, b2cl: b2clRows, b2cs: b2csRows, hsn: hsnRows, documents: { from: numbers.slice().sort()[0] || "", to: numbers.slice().sort().pop() || "", count: numbers.length },
          portal_json: portal, warnings, notes: NOTES,
        },
      });
    } catch (error) {
      console.error("gstr1 error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't prepare GSTR-1" });
    }
  }

  async gstr3b(req, res) {
    try {
      const admin_id = res.locals.user_id;
      const org = String(req.query.org_id || "");
      if (!/^\d+$/.test(org)) return bad(res, "Organization ID is required");
      const period = periodOf(req);
      if (!period) return bad(res, "The period must be a month like 2026-11");
      const organisation = await Org().findOne({ organization_id: Number(org) }, { gst_in: 1, state: 1, org_name: 1 }).lean();
      const orgGstin = String(organisation?.gst_in || "");
      const [invoices, bills] = await Promise.all([
        Invoice().find({ organization_id: Number(org), admin_id, status: { $nin: ["draft", "Draft", "void", "Void"] } }).select("date gst_no place_of_supply supply_type line_items igst_total cgst_total sgst_total").lean(),
        Bill()
          .find({ organization_id: Number(org), admin_id, status_type: { $nin: ["DRAFT", "VOID"] }, billDate: { $gte: period.from.toDate(), $lte: period.to.toDate() } })
          .select("billDate items igst_total cgst_total sgst_total gst_total")
          .lean(),
      ]);
      const inMonth = invoices.filter((i) => {
        const d = parseDay(i.date);
        return d && !d.isBefore(period.from) && !d.isAfter(period.to);
      });

      const taxable = { taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      const zero = { taxable: 0, igst: 0 };
      const nil = { taxable: 0 };
      const toUnregistered = new Map(); // pos -> taxable, igst
      for (const inv of inMonth) {
        const lines = rateLines(inv);
        const inter = inv.supply_type === "inter" || Number(inv.igst_total) > 0;
        const registered = Boolean(inv.gst_no) && !gstin.validate("gstin", inv.gst_no);
        for (const r of lines) {
          if (inv.supply_type === "zero_rated") {
            zero.taxable += r.taxable;
            zero.igst += r.igst;
          } else if (r.rate === 0) nil.taxable += r.taxable;
          else {
            taxable.taxable += r.taxable;
            taxable.igst += r.igst;
            taxable.cgst += r.cgst;
            taxable.sgst += r.sgst;
            if (inter && !registered) {
              const pos = posOf(inv, organisation?.state);
              const row = toUnregistered.get(pos) || { pos, taxable: 0, igst: 0 };
              row.taxable += r.taxable;
              row.igst += r.igst;
              toUnregistered.set(pos, row);
            }
          }
        }
      }
      const itc = { igst: 0, cgst: 0, sgst: 0 };
      for (const b of bills) {
        itc.igst += toPaise(b.igst_total);
        itc.cgst += toPaise(b.cgst_total);
        itc.sgst += toPaise(b.sgst_total);
      }
      const net = (out, inn) => out - inn;
      const payable = { igst: net(taxable.igst, itc.igst), cgst: net(taxable.cgst, itc.cgst), sgst: net(taxable.sgst, itc.sgst) };
      // Tax payable is what is left after credit; a negative figure is credit carried forward.
      const pay = (v) => rupees(Math.max(v, 0));
      const carry = (v) => rupees(Math.max(-v, 0));
      const warnings = [];
      if (!orgGstin) warnings.push("Add your GSTIN under Organisation details: the return needs it.");
      res.status(ST_CODES.OK).json({
        status: true,
        data: {
          period: period.key, gstin: orgGstin, org_name: organisation?.org_name || "",
          outward: {
            "3.1(a) taxable supplies": { taxable: rupees(taxable.taxable), igst: rupees(taxable.igst), cgst: rupees(taxable.cgst), sgst: rupees(taxable.sgst) },
            "3.1(b) zero rated": { taxable: rupees(zero.taxable), igst: rupees(zero.igst) },
            "3.1(c) nil rated and exempt": { taxable: rupees(nil.taxable) },
          },
          to_unregistered_interstate: [...toUnregistered.values()].map((r) => ({ pos: r.pos, taxable: rupees(r.taxable), igst: rupees(r.igst) })),
          itc: { "4(A)(5) all other ITC": { igst: rupees(itc.igst), cgst: rupees(itc.cgst), sgst: rupees(itc.sgst) }, bills: bills.length },
          payment: {
            igst: { tax: rupees(taxable.igst), itc: rupees(itc.igst), payable: pay(payable.igst), carried_forward: carry(payable.igst) },
            cgst: { tax: rupees(taxable.cgst), itc: rupees(itc.cgst), payable: pay(payable.cgst), carried_forward: carry(payable.cgst) },
            sgst: { tax: rupees(taxable.sgst), itc: rupees(itc.sgst), payable: pay(payable.sgst), carried_forward: carry(payable.sgst) },
          },
          total_payable: rupees(Math.max(payable.igst, 0) + Math.max(payable.cgst, 0) + Math.max(payable.sgst, 0)),
          warnings, notes: NOTES,
        },
      });
    } catch (error) {
      console.error("gstr3b error", error);
      return res.status(ST_CODES.INTERNAL_SERVER_ERROR).json({ status: false, message: "Couldn't prepare GSTR-3B" });
    }
  }
}

module.exports = new GstReturnsController();
