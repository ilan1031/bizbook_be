// Post-dated cheque management.
//   GET    /cheques?org_id=&direction=&status=&due=week|month|overdue
//   POST   /cheques  { org_id, direction, party, cheque_number, bank?, amount, cheque_date, reference?, note? }
//   PATCH  /cheques/:id  { status?, note?, ... }   status moves: pending -> deposited -> cleared | bounced; pending -> cancelled; bounced -> pending (re-present)
//   DELETE /cheques/:id  only a cheque that is still pending
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const Cheque = require("../model/chequeSchema");

const MOVES = { pending: ["deposited", "cancelled"], deposited: ["cleared", "bounced"], bounced: ["pending", "cancelled"], cleared: [], cancelled: [] };
const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const parseDay = (v) => {
  const m = String(v ?? "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = dayjs(new Date(+m[1], +m[2] - 1, +m[3]));
  return d.year() === +m[1] && d.month() === +m[2] - 1 && d.date() === +m[3] ? d : null;
};
const present = (c) => {
  const today = dayjs().startOf("day");
  const date = dayjs(c.cheque_date).startOf("day");
  const days = date.diff(today, "day");
  return {
    ...c, cheque_date: date.format("YYYY-MM-DD"), post_dated: days > 0 && c.status === "pending", days_to_date: days,
    due_now: c.status === "pending" && days <= 0, can_move_to: MOVES[c.status] || [],
  };
};

class ChequeController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org, admin_id: res.locals.user_id };
      if (["received", "issued"].includes(req.query.direction)) q.direction = req.query.direction;
      if (req.query.status && MOVES[req.query.status]) q.status = req.query.status;
      const today = dayjs().startOf("day");
      if (req.query.due === "overdue") Object.assign(q, { status: "pending", cheque_date: { $lt: today.toDate() } });
      else if (req.query.due === "week") Object.assign(q, { status: "pending", cheque_date: { $gte: today.toDate(), $lte: today.add(7, "day").endOf("day").toDate() } });
      else if (req.query.due === "month") Object.assign(q, { status: "pending", cheque_date: { $gte: today.toDate(), $lte: today.add(30, "day").endOf("day").toDate() } });
      const rows = await Cheque.find(q).sort({ cheque_date: 1, _id: 1 }).limit(500).lean();
      const open = await Cheque.find({ organization_id: org, admin_id: res.locals.user_id, status: { $in: ["pending", "deposited"] } }, { direction: 1, amount: 1 }).lean();
      const sum = (dir) => Math.round(open.filter((c) => c.direction === dir).reduce((t, c) => t + Math.round(c.amount * 100), 0)) / 100;
      res.status(ST_CODES.OK).json({ status: true, data: rows.map(present), totals: { to_receive: sum("received"), to_pay: sum("issued") } });
    } catch (error) {
      console.error("cheque list error", error);
      return bad(res, "Couldn't load cheques", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      if (!["received", "issued"].includes(b.direction)) return bad(res, "Choose received or issued");
      const party = clean(b.party, 120);
      if (!party) return bad(res, "Enter who the cheque is from or to");
      const number = clean(b.cheque_number, 20);
      if (!/^\d{4,10}$/.test(number)) return bad(res, "A cheque number is 4 to 10 digits, for example 004512");
      const amount = Number(b.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1e11 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) return bad(res, "The amount must be more than zero, with at most 2 decimal places");
      const date = parseDay(b.cheque_date);
      if (!date) return bad(res, "Enter the date written on the cheque");
      if (date.isBefore(dayjs().subtract(3, "month"))) return bad(res, "A cheque more than 3 months old is stale and can't be recorded as new");
      const doc = { organization_id: org, admin_id: res.locals.user_id, direction: b.direction, party, cheque_number: number, bank: clean(b.bank, 80), amount, cheque_date: date.toDate(), reference: clean(b.reference, 60), note: clean(b.note, 300) };
      doc.history = [{ status: "pending", at: new Date(), by: String(res.locals.actor_name || ""), note: "Recorded" }];
      try {
        const c = await Cheque.create(doc);
        return res.status(ST_CODES.CREATED || 201).json({ status: true, data: present(c.toObject()) });
      } catch (e) {
        if (e.code === 11000) return bad(res, "This cheque number is already recorded for that bank");
        throw e;
      }
    } catch (error) {
      console.error("cheque create error", error);
      return bad(res, "Couldn't save the cheque", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async update(req, res) {
    try {
      const org = orgOf(req);
      if (!org || !mongoose.isValidObjectId(req.params.id)) return bad(res, "Cheque not found", ST_CODES.NOT_FOUND);
      const c = await Cheque.findOne({ _id: req.params.id, organization_id: org, admin_id: res.locals.user_id });
      if (!c) return bad(res, "Cheque not found", ST_CODES.NOT_FOUND);
      const b = req.body || {};
      if (b.status !== undefined && b.status !== c.status) {
        if (!(MOVES[c.status] || []).includes(b.status)) return bad(res, `A ${c.status} cheque can't become ${b.status}`);
        if (b.status === "deposited" && dayjs(c.cheque_date).isAfter(dayjs().endOf("day"))) return bad(res, "This cheque is post-dated: it can be deposited from its date");
        c.status = b.status;
        c.history.push({ status: b.status, at: new Date(), by: String(res.locals.actor_name || ""), note: clean(b.note, 200) });
      }
      if (c.status === "pending") {
        if (b.reference !== undefined) c.reference = clean(b.reference, 60);
        if (b.cheque_date !== undefined) {
          const d = parseDay(b.cheque_date);
          if (!d) return bad(res, "Enter a valid cheque date");
          c.cheque_date = d.toDate();
        }
      }
      if (b.note !== undefined) c.note = clean(b.note, 300);
      await c.save();
      res.status(ST_CODES.OK).json({ status: true, data: present(c.toObject()) });
    } catch (error) {
      console.error("cheque update error", error);
      return bad(res, "Couldn't save the cheque", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async remove(req, res) {
    try {
      const org = orgOf(req);
      if (!org || !mongoose.isValidObjectId(req.params.id)) return bad(res, "Cheque not found", ST_CODES.NOT_FOUND);
      const c = await Cheque.findOne({ _id: req.params.id, organization_id: org, admin_id: res.locals.user_id });
      if (!c) return bad(res, "Cheque not found", ST_CODES.NOT_FOUND);
      if (c.status !== "pending") return bad(res, "Only a cheque that is still pending can be deleted. Cancel it instead.");
      await c.deleteOne();
      res.status(ST_CODES.OK).json({ status: true, message: "Cheque deleted" });
    } catch (error) {
      console.error("cheque remove error", error);
      return bad(res, "Couldn't delete the cheque", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new ChequeController();
