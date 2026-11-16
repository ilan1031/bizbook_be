// Custom fields: extra fields an organisation adds to its own documents.
//   GET    /custom-fields/definitions?org_id=&module=
//   POST   /custom-fields/definitions  { org_id, module, label, type, options?, required? }
//   PATCH  /custom-fields/definitions/:id  { label?, options?, required?, active? }   (type and key never change)
//   DELETE /custom-fields/definitions/:id
//   GET    /custom-fields/values/:module/:record_id?org_id=
//   PUT    /custom-fields/values/:module/:record_id  { org_id, values: { key: value } }
// Values are kept beside the record, not inside it, so every document type
// can have custom fields without touching its own form or schema.
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const { CustomFieldDef, CustomFieldValue } = require("../model/businessFeaturesSchema");

const MODULES = ["invoice", "quote", "salesorder", "creditnote", "customer", "bill", "purchaseorder", "expense", "vendor", "item", "payment"];
const TYPES = ["text", "number", "date", "dropdown", "checkbox"];
const MAX_PER_MODULE = 20;
const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const slug = (label) => label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
const validDay = (v) => {
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

const cleanOptions = (opts) => {
  const list = [...new Set((Array.isArray(opts) ? opts : []).map((o) => clean(o, 40)).filter(Boolean))];
  if (list.length < 2 || list.length > 20) return null;
  return list;
};

// Checks one value against its definition; returns [error, cleanValue].
const checkValue = (def, raw) => {
  const empty = raw === null || raw === undefined || raw === "";
  if (def.type === "checkbox") return raw === true || raw === false ? [null, raw] : [`${def.label} must be yes or no`, null];
  if (empty) return def.required ? [`${def.label} is required`, null] : [null, null];
  if (def.type === "text") return [null, clean(raw, 200)];
  if (def.type === "number") {
    const n = typeof raw === "number" ? raw : /^-?\d+(\.\d+)?$/.test(String(raw).trim()) ? Number(raw) : NaN;
    return Number.isFinite(n) ? [null, n] : [`${def.label} must be a number`, null];
  }
  if (def.type === "date") return validDay(raw) ? [null, String(raw)] : [`${def.label} must be a real date (YYYY-MM-DD)`, null];
  if (def.type === "dropdown") return def.options.includes(raw) ? [null, raw] : [`${def.label} must be one of: ${def.options.join(", ")}`, null];
  return ["Unknown field type", null];
};

class CustomFieldController {
  async listDefs(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const q = { organization_id: org, admin_id: res.locals.user_id };
      if (req.query.module) {
        if (!MODULES.includes(req.query.module)) return bad(res, "Unknown module");
        q.module = req.query.module;
      }
      if (req.query.active === "1") q.active = true;
      const rows = await CustomFieldDef.find(q).sort({ module: 1, createdAt: 1 }).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows, modules: MODULES, types: TYPES });
    } catch (e) {
      console.error("custom field list error", e);
      return bad(res, "Couldn't load custom fields", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async createDef(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const b = req.body || {};
      if (!MODULES.includes(b.module)) return bad(res, "Choose where this field appears");
      if (!TYPES.includes(b.type)) return bad(res, "Choose a field type");
      const label = clean(b.label, 40);
      if (label.length < 2) return bad(res, "Give the field a name (2 to 40 characters)");
      const key = slug(label);
      if (!key) return bad(res, "The name needs letters or numbers");
      let options = [];
      if (b.type === "dropdown") {
        options = cleanOptions(b.options);
        if (!options) return bad(res, "A dropdown needs 2 to 20 different options");
      }
      const q = { organization_id: org, module: b.module };
      if ((await CustomFieldDef.countDocuments(q)) >= MAX_PER_MODULE) return bad(res, `A document can have up to ${MAX_PER_MODULE} custom fields`);
      if (await CustomFieldDef.exists({ ...q, key })) return bad(res, `There is already a field called "${label}" here`);
      const def = await CustomFieldDef.create({ ...q, admin_id: res.locals.user_id, key, label, type: b.type, options, required: b.required === true });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Field added", data: def });
    } catch (e) {
      console.error("custom field create error", e);
      return bad(res, "Couldn't add the field", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async updateDef(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Field not found", ST_CODES.NOT_FOUND);
      const def = await CustomFieldDef.findOne({ _id: req.params.id, organization_id: org });
      if (!def) return bad(res, "Field not found", ST_CODES.NOT_FOUND);
      const b = req.body || {};
      if (b.type !== undefined && b.type !== def.type) return bad(res, "A field's type can't change after it is created");
      if (b.label !== undefined) {
        const label = clean(b.label, 40);
        if (label.length < 2) return bad(res, "Give the field a name (2 to 40 characters)");
        def.label = label;
      }
      if (b.options !== undefined) {
        if (def.type !== "dropdown") return bad(res, "Only a dropdown has options");
        const options = cleanOptions(b.options);
        if (!options) return bad(res, "A dropdown needs 2 to 20 different options");
        def.options = options;
      }
      if (b.required !== undefined) def.required = b.required === true;
      if (b.active !== undefined) def.active = b.active === true;
      await def.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Field updated", data: def });
    } catch (e) {
      console.error("custom field update error", e);
      return bad(res, "Couldn't update the field", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async removeDef(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Field not found", ST_CODES.NOT_FOUND);
      const def = await CustomFieldDef.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!def) return bad(res, "Field not found", ST_CODES.NOT_FOUND);
      await CustomFieldValue.updateMany({ organization_id: org, module: def.module }, { $unset: { [`values.${def.key}`]: "" } });
      return res.status(ST_CODES.OK).json({ status: true, message: "Field removed" });
    } catch (e) {
      console.error("custom field delete error", e);
      return bad(res, "Couldn't remove the field", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async getValues(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const { module, record_id } = req.params;
      if (!MODULES.includes(module)) return bad(res, "Unknown module");
      const defs = await CustomFieldDef.find({ organization_id: org, module, active: true }).sort({ createdAt: 1 }).lean();
      const row = await CustomFieldValue.findOne({ organization_id: org, module, record_id: clean(record_id, 80) }).lean();
      const values = {};
      for (const d of defs) values[d.key] = row?.values?.[d.key] ?? (d.type === "checkbox" ? false : null);
      return res.status(ST_CODES.OK).json({ status: true, data: { definitions: defs, values } });
    } catch (e) {
      console.error("custom field values error", e);
      return bad(res, "Couldn't load the fields", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async putValues(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const { module } = req.params;
      const record_id = clean(req.params.record_id, 80);
      if (!MODULES.includes(module)) return bad(res, "Unknown module");
      const input = req.body?.values;
      if (!input || typeof input !== "object" || Array.isArray(input)) return bad(res, "Send the values as an object");
      const defs = await CustomFieldDef.find({ organization_id: org, module, active: true }).lean();
      const byKey = new Map(defs.map((d) => [d.key, d]));
      for (const k of Object.keys(input)) if (!byKey.has(k)) return bad(res, `"${k}" is not a field of this document`);
      const existing = await CustomFieldValue.findOne({ organization_id: org, module, record_id }).lean();
      const merged = { ...(existing?.values || {}) };
      const errors = [];
      for (const d of defs) {
        const given = Object.prototype.hasOwnProperty.call(input, d.key);
        if (!given && merged[d.key] !== undefined) continue; // untouched
        const raw = given ? input[d.key] : d.type === "checkbox" ? false : null;
        const [err, val] = checkValue(d, raw);
        if (err) errors.push(err);
        else merged[d.key] = val;
      }
      if (errors.length) return bad(res, errors.join("; "));
      const row = await CustomFieldValue.findOneAndUpdate({ organization_id: org, module, record_id }, { $set: { values: merged } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: { values: row.values } });
    } catch (e) {
      console.error("custom field save error", e);
      return bad(res, "Couldn't save the fields", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new CustomFieldController();
module.exports.MODULES = MODULES;
