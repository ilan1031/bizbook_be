// Price lists: a customer-specific way of pricing items. A list moves every
// item's selling rate by a percent (a trade discount, a dealer markup) and can
// give some items a fixed rate of their own. A customer is on at most one list.
//   GET    /price-lists?org_id=
//   POST   /price-lists  { org_id, name, percent?, items?: [{ item_id, rate }] }
//   PATCH  /price-lists/:id   { name?, percent?, items?, active? }
//   PUT    /price-lists/:id/customers  { org_id, customer_ids: [] }   who is on it (replaces the list)
//   DELETE /price-lists/:id?org_id=
//   GET    /price-lists/rate?org_id=&customer_id=&item_id=   the rate to charge this customer for this item
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { PriceList } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const r2 = (n) => Math.round(n * 100) / 100;
const num = (v) => (typeof v === "number" ? v : /^-?\d+(\.\d+)?$/.test(String(v ?? "").trim()) ? Number(v) : NaN);

const readItems = async (org, list) => {
  if (!Array.isArray(list) || list.length > 500) return { error: "List up to 500 items" };
  const found = await require("../helpers/stockHelper").findItems(org, list.map((i) => i?.item_id));
  const seen = new Set();
  const out = [];
  for (const i of list) {
    const it = found.get(String(i?.item_id));
    if (!it) return { error: "An item on the list isn't one of yours" };
    if (seen.has(String(it.item_id))) return { error: `${it.name || it.item_name} is listed twice` };
    seen.add(String(it.item_id));
    const rate = num(i.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1e9 || Math.abs(rate * 100 - Math.round(rate * 100)) > 1e-6) return { error: `Enter a rate for ${it.name || it.item_name} (0 or more, up to 2 decimals)` };
    out.push({ item_id: it.item_id, item_name: it.name || it.item_name || "", rate });
  }
  return { items: out };
};

class PriceListController {
  // GET /price-lists/items?org_id=  the items that can be sold, for the pickers.
  async items(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await mongoose.model("Item").find({ organization_id: org, can_be_sold: { $ne: false } }, { item_id: 1, name: 1, item_name: 1, rate: 1 }).sort({ name: 1 }).limit(2000).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map((i) => ({ item_id: i.item_id, name: i.name || i.item_name || "", rate: i.rate || 0 })) });
    } catch (e) {
      console.error("price list items error", e);
      return bad(res, "Couldn't load items", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await PriceList.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ name: 1 }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("price list error", e);
      return bad(res, "Couldn't load price lists", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      const name = clean(b.name, 60);
      if (name.length < 2) return bad(res, "Give the price list a name (2 to 60 characters)");
      const percent = b.percent === undefined ? 0 : num(b.percent);
      if (!Number.isFinite(percent) || percent < -90 || percent > 500) return bad(res, "The percent change is between -90 and 500");
      const it = await readItems(org, b.items ?? []);
      if (it.error) return bad(res, it.error);
      if (await PriceList.exists({ organization_id: org, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })) return bad(res, `There is already a price list called "${name}"`);
      const row = await PriceList.create({ organization_id: org, admin_id: res.locals.user_id, name, percent: r2(percent), items: it.items });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Price list added", data: row });
    } catch (e) {
      console.error("price list create error", e);
      return bad(res, "Couldn't add the price list", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async update(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Price list not found", ST_CODES.NOT_FOUND);
      const row = await PriceList.findOne({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Price list not found", ST_CODES.NOT_FOUND);
      const b = req.body || {};
      if (b.name !== undefined) {
        const name = clean(b.name, 60);
        if (name.length < 2) return bad(res, "Give the price list a name (2 to 60 characters)");
        if (await PriceList.exists({ organization_id: org, _id: { $ne: row._id }, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })) return bad(res, `There is already a price list called "${name}"`);
        row.name = name;
      }
      if (b.percent !== undefined) {
        const p = num(b.percent);
        if (!Number.isFinite(p) || p < -90 || p > 500) return bad(res, "The percent change is between -90 and 500");
        row.percent = r2(p);
      }
      if (b.items !== undefined) {
        const it = await readItems(org, b.items);
        if (it.error) return bad(res, it.error);
        row.items = it.items;
      }
      if (b.active !== undefined) row.active = b.active === true;
      await row.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: row });
    } catch (e) {
      console.error("price list update error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async setCustomers(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Price list not found", ST_CODES.NOT_FOUND);
      const row = await PriceList.findOne({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Price list not found", ST_CODES.NOT_FOUND);
      const ids = [...new Set((Array.isArray(req.body?.customer_ids) ? req.body.customer_ids : []).map(String))];
      if (ids.length > 2000) return bad(res, "Up to 2000 customers");
      const known = await mongoose.model("Contact").find({ organization_id: org, contact_type: "Customer", deleted_at: null, contact_id: { $in: ids } }, { contact_id: 1 }).lean();
      if (known.length !== ids.length) return bad(res, "Some of those aren't your customers");
      // A customer is on one list only: they move here from any other.
      await PriceList.updateMany({ organization_id: org, _id: { $ne: row._id } }, { $pull: { customer_ids: { $in: ids } } });
      row.customer_ids = ids;
      await row.save();
      return res.status(ST_CODES.OK).json({ status: true, message: `${ids.length} customer${ids.length === 1 ? "" : "s"} on this list`, data: row });
    } catch (e) {
      console.error("price list customers error", e);
      return bad(res, "Couldn't save the customers", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async remove(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Price list not found", ST_CODES.NOT_FOUND);
      const row = await PriceList.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Price list not found", ST_CODES.NOT_FOUND);
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("price list delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  // The rate for a customer and item: their list's own rate for the item, else the
  // item's rate moved by the list's percent, else the item's rate.
  async rate(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const customer_id = String(req.query.customer_id || "");
      const found = await require("../helpers/stockHelper").findItems(org, [req.query.item_id]);
      const item = found.get(String(req.query.item_id || ""));
      if (!item) return bad(res, "Item not found", ST_CODES.NOT_FOUND);
      const base = Number(item.rate) || 0;
      const list = customer_id ? await PriceList.findOne({ organization_id: org, active: true, customer_ids: customer_id }).lean() : null;
      if (!list) return res.status(ST_CODES.OK).json({ status: true, data: { rate: base, base_rate: base, source: "item" } });
      const own = (list.items || []).find((i) => i.item_id === item.item_id);
      if (own) return res.status(ST_CODES.OK).json({ status: true, data: { rate: own.rate, base_rate: base, source: "price_list", price_list: list.name, reason: "fixed rate" } });
      return res.status(ST_CODES.OK).json({ status: true, data: { rate: r2(base * (1 + list.percent / 100)), base_rate: base, source: list.percent === 0 ? "item" : "price_list", price_list: list.name, reason: `${list.percent > 0 ? "+" : ""}${list.percent}%` } });
    } catch (e) {
      console.error("price rate error", e);
      return bad(res, "Couldn't work out the rate", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new PriceListController();
