// The account's own units of measure. Everything is keyed by the account
// (res.locals.user_id), so a team shares its owner's list.
const mongoose = require("mongoose");
const CustomUnit = require("../model/customUnit");

const BUILT_IN = ["pcs", "pieces", "kg", "kilograms", "ltr", "liters", "box"];
const MAX_UNITS = 100;
// Letters (any script), numbers, spaces and . - / ( )
const ALLOWED = /^[\p{L}\p{M}\p{N} .\-/()]+$/u;

const clean = (v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
const shape = (u) => ({ id: String(u._id), name: u.name, code: u.code || "", value: u.code || u.name });
const fail = (res, status, message) => res.status(status).json({ success: false, status: false, message });

const list = async (req, res) => {
  try {
    const units = await CustomUnit.find({ admin_id: res.locals.user_id }).sort({ name_key: 1 }).lean();
    return res.status(200).json({ success: true, status: true, data: units.map(shape) });
  } catch (error) {
    console.error("list units error:", error);
    return fail(res, 500, "Couldn't load the units.");
  }
};

const create = async (req, res) => {
  try {
    const admin_id = res.locals.user_id;
    const name = clean(req.body?.name);
    const code = clean(req.body?.code);
    if (!name) return fail(res, 400, "Enter a name for the unit.");
    if (name.length > 30) return fail(res, 400, "The unit name can be at most 30 characters.");
    if (code.length > 10) return fail(res, 400, "The short code can be at most 10 characters.");
    if (!ALLOWED.test(name) || (code && !ALLOWED.test(code))) {
      return fail(res, 400, "Use only letters, numbers, spaces and . - / ( )");
    }
    const keys = [name.toLowerCase(), (code || name).toLowerCase()];
    if (keys.some((k) => BUILT_IN.includes(k))) return fail(res, 400, "That unit is already in the list.");
    const clash = await CustomUnit.exists({ admin_id, $or: [{ name_key: { $in: keys } }, { value_key: { $in: keys } }] });
    if (clash) return fail(res, 409, "That unit is already in the list.");
    if ((await CustomUnit.countDocuments({ admin_id })) >= MAX_UNITS) {
      return fail(res, 400, `You can add at most ${MAX_UNITS} units.`);
    }
    const unit = await CustomUnit.create({ admin_id, name, code, name_key: keys[0], value_key: keys[1] });
    return res.status(201).json({ success: true, status: true, message: "Unit added", data: shape(unit) });
  } catch (error) {
    if (error?.code === 11000) return fail(res, 409, "That unit is already in the list.");
    console.error("create unit error:", error);
    return fail(res, 500, "Couldn't add the unit.");
  }
};

const remove = async (req, res) => {
  try {
    const admin_id = res.locals.user_id;
    if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, "Unit not found");
    const unit = await CustomUnit.findOne({ _id: req.params.id, admin_id }).lean();
    if (!unit) return fail(res, 404, "Unit not found");
    if (await mongoose.model("Item").exists({ admin_id, unit: unit.code || unit.name })) {
      return fail(res, 409, "This unit is used by an item, so it can't be deleted.");
    }
    await CustomUnit.deleteOne({ _id: unit._id, admin_id });
    return res.status(200).json({ success: true, status: true, message: "Unit deleted" });
  } catch (error) {
    console.error("delete unit error:", error);
    return fail(res, 500, "Couldn't delete the unit.");
  }
};

module.exports = { list, create, remove };
