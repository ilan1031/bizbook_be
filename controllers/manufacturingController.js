// Manufacturing: a bill of materials says what one finished unit takes; a build
// uses up the parts and adds the finished goods to stock.
//   GET    /manufacturing/boms?org_id=
//   POST   /manufacturing/boms  { org_id, name, item_id, components: [{ item_id, quantity }], notes? }
//   PATCH  /manufacturing/boms/:id   { name?, components?, notes?, active? }
//   DELETE /manufacturing/boms/:id   only one that has never been built
//   POST   /manufacturing/boms/:id/build  { org_id, quantity, date }
//   GET    /manufacturing/assemblies?org_id=
//   DELETE /manufacturing/assemblies/:id?org_id=     undoes a build (the finished goods must still be in stock)
// A build is a stock movement (parts out, finished goods in) that keeps the
// total stock value the same: the finished unit costs what its parts cost at
// the time (their average cost). The books need no entry, because inventory
// only moves from one item to another.
const mongoose = require("mongoose");
const dayjs = require("dayjs");
const ST_CODES = require("../helpers/statusCodeHelpers");
const commonHelper = require("../helpers/commonHelpers");
const stock = require("../helpers/stockHelper");
const { Bom, Assembly } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const qtyOk = (n) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 1e7 && Math.abs(n * 10000 - Math.round(n * 10000)) < 1e-6;
const validDay = (v) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = dayjs(new Date(+m[1], +m[2] - 1, +m[3]));
  return d.year() === +m[1] && d.month() === +m[2] - 1 && d.date() === +m[3];
};
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// Checks an item and a component list; returns { error } or { item, components } with names filled in.
const resolve = async (org, itemId, components) => {
  const keys = [itemId, ...components.map((c) => c.item_id)];
  const items = await stock.findItems(org, keys);
  const finished = items.get(String(itemId));
  if (!finished) return { error: "Choose the item this makes" };
  if (!stock.isTracked(finished)) return { error: `${finished.name || finished.item_name} doesn't track stock. Switch on inventory tracking for it first` };
  const seen = new Set([String(finished.item_id)]);
  const out = [];
  for (const c of components) {
    const it = items.get(String(c.item_id));
    if (!it) return { error: "A part isn't one of your items" };
    if (!stock.isTracked(it)) return { error: `${it.name || it.item_name} doesn't track stock, so it can't be used up. Switch on inventory tracking for it first` };
    if (seen.has(String(it.item_id))) return { error: `${it.name || it.item_name} is listed twice, or is the item being made` };
    seen.add(String(it.item_id));
    if (!qtyOk(c.quantity)) return { error: `Enter how many ${it.name || it.item_name} one unit takes (more than 0, up to 4 decimals)` };
    out.push({ item_id: it.item_id, item_name: it.name || it.item_name || "", quantity: c.quantity });
  }
  return { finished, components: out };
};

class ManufacturingController {
  // GET /manufacturing/items?org_id=  the items that track stock, for the pickers.
  async items(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await mongoose.model("Item").find({ organization_id: org, track_inventory: true, item_type: { $ne: "service" } }, { item_id: 1, name: 1, item_name: 1, unit: 1, stock_qty: 1, avg_cost: 1 }).sort({ name: 1 }).limit(1000).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map((i) => ({ item_id: i.item_id, name: i.name || i.item_name || "", unit: i.unit || "", stock_qty: i.stock_qty || 0, avg_cost: i.avg_cost || 0 })) });
    } catch (e) {
      console.error("manufacturing items error", e);
      return bad(res, "Couldn't load items", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async listBoms(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await Bom.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ name: 1 }).lean();
      const built = await Assembly.aggregate([{ $match: { organization_id: org } }, { $group: { _id: "$bom_id", n: { $sum: 1 }, qty: { $sum: "$quantity" } } }]);
      const byBom = new Map(built.map((b) => [b._id, b]));
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map((r) => ({ ...r, builds: byBom.get(String(r._id))?.n || 0, units_built: byBom.get(String(r._id))?.qty || 0 })) });
    } catch (e) {
      console.error("bom list error", e);
      return bad(res, "Couldn't load bills of materials", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async createBom(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      const name = clean(b.name, 80);
      if (name.length < 2) return bad(res, "Give it a name (2 to 80 characters)");
      if (!Array.isArray(b.components) || !b.components.length || b.components.length > 50) return bad(res, "List the parts (1 to 50)");
      const r = await resolve(org, b.item_id, b.components);
      if (r.error) return bad(res, r.error);
      if (await Bom.exists({ organization_id: org, name })) return bad(res, `There is already one called "${name}"`);
      const row = await Bom.create({ organization_id: org, admin_id: res.locals.user_id, name, item_id: r.finished.item_id, item_name: r.finished.name || r.finished.item_name || "", components: r.components, notes: clean(b.notes, 500) });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Bill of materials added", data: row });
    } catch (e) {
      console.error("bom create error", e);
      return bad(res, "Couldn't add it", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async updateBom(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const row = await Bom.findOne({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const b = req.body || {};
      if (b.name !== undefined) {
        const name = clean(b.name, 80);
        if (name.length < 2) return bad(res, "Give it a name (2 to 80 characters)");
        if (await Bom.exists({ organization_id: org, name, _id: { $ne: row._id } })) return bad(res, `There is already one called "${name}"`);
        row.name = name;
      }
      if (b.components !== undefined) {
        if (!Array.isArray(b.components) || !b.components.length || b.components.length > 50) return bad(res, "List the parts (1 to 50)");
        const r = await resolve(org, row.item_id, b.components);
        if (r.error) return bad(res, r.error);
        row.components = r.components;
      }
      if (b.notes !== undefined) row.notes = clean(b.notes, 500);
      if (b.active !== undefined) row.active = b.active === true;
      await row.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved (builds already made keep what they used)", data: row });
    } catch (e) {
      console.error("bom update error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async removeBom(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      if (await Assembly.exists({ organization_id: org, bom_id: req.params.id })) return bad(res, "This has been built before. Switch it off instead.");
      const row = await Bom.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("bom delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async build(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const quantity = req.body?.quantity;
      if (!qtyOk(quantity)) return bad(res, "Enter how many to make (more than 0, up to 4 decimals)");
      const date = req.body?.date;
      if (!validDay(date) || date > dayjs().format("YYYY-MM-DD")) return bad(res, "Pick a real date that is not in the future");
      const bom = await Bom.findOne({ _id: req.params.id, organization_id: org }).lean();
      if (!bom) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      if (!bom.active) return bad(res, "This bill of materials is switched off");
      const r = await resolve(org, bom.item_id, bom.components);
      if (r.error) return bad(res, r.error);
      const items = await stock.findItems(org, bom.components.map((c) => c.item_id));
      const used = bom.components.map((c) => {
        const it = items.get(String(c.item_id));
        return { item: it, item_id: it.item_id, item_name: it.name || it.item_name || "", quantity: stock.round4(c.quantity * quantity), unit_cost: stock.round4(it.avg_cost || 0) };
      });
      const short = used.filter((u) => (Number(u.item.stock_qty) || 0) < u.quantity - 1e-9);
      if (short.length) return bad(res, `Not enough in stock: ${short.map((u) => `${u.item_name} (need ${u.quantity}, have ${stock.round4(u.item.stock_qty || 0)})`).join(", ")}`);
      const totalCents = used.reduce((t, u) => t + Math.round(u.quantity * u.unit_cost * 100), 0);
      const total = totalCents / 100;
      const unitCost = stock.round4(total / quantity);
      const assembly_number = await commonHelper.generateUniqueId(Assembly, "assembly_number", 5, "ASM");
      const doc = new Assembly({ organization_id: org, admin_id: res.locals.user_id, assembly_number, bom_id: String(bom._id), bom_name: bom.name, item_id: r.finished.item_id, item_name: r.finished.name || r.finished.item_name || "", quantity, date, unit_cost: unitCost, total_cost: total, components: used.map((u) => ({ item_id: u.item_id, item_name: u.item_name, quantity: u.quantity, unit_cost: u.unit_cost })) });
      await stock.syncSource({
        organization_id: org, admin_id: res.locals.user_id, source_type: "assembly", source_id: String(doc._id), source_number: assembly_number, date: new Date(`${date}T00:00:00`), party_name: bom.name,
        lines: [
          ...used.map((u) => ({ item_ref: u.item._id, item_id: u.item_id, item_name: u.item_name, qty: -u.quantity, rate: null })),
          { item_ref: r.finished._id, item_id: r.finished.item_id, item_name: doc.item_name, qty: stock.round4(quantity), rate: unitCost },
        ],
      });
      await doc.save();
      return res.status(ST_CODES.CREATED).json({ status: true, message: `${quantity} made`, data: doc });
    } catch (e) {
      if (e.status) return bad(res, e.message, e.status);
      console.error("build error", e);
      return bad(res, "Couldn't record the build", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async listAssemblies(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await Assembly.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ date: -1, createdAt: -1 }).limit(300).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("assembly list error", e);
      return bad(res, "Couldn't load builds", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async undo(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const doc = await Assembly.findOne({ _id: req.params.id, organization_id: org });
      if (!doc) return bad(res, "Not found", ST_CODES.NOT_FOUND);
      const items = await stock.findItems(org, [doc.item_id]);
      const finished = items.get(String(doc.item_id));
      if (finished && (Number(finished.stock_qty) || 0) < doc.quantity - 1e-9) return bad(res, `${doc.item_name} has been sold or used since: only ${stock.round4(finished.stock_qty || 0)} is in stock, and this build made ${doc.quantity}`);
      await stock.clearSource(org, "assembly", String(doc._id));
      await Assembly.deleteOne({ _id: doc._id });
      return res.status(ST_CODES.OK).json({ status: true, message: "Build undone: the parts are back in stock" });
    } catch (e) {
      console.error("assembly undo error", e);
      return bad(res, "Couldn't undo the build", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new ManufacturingController();
