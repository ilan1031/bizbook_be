// Units of measure an account adds to the built-in ones.
const mongoose = require("mongoose");

const CustomUnitSchema = new mongoose.Schema(
  {
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true, maxlength: 30 },
    code: { type: String, default: "", maxlength: 10 },
    // What documents store: the short code, else the name. Lower-cased copies
    // keep both unique within the account.
    name_key: { type: String, required: true },
    value_key: { type: String, required: true },
  },
  { timestamps: true }
);

CustomUnitSchema.index({ admin_id: 1, name_key: 1 }, { unique: true });
CustomUnitSchema.index({ admin_id: 1, value_key: 1 }, { unique: true });

module.exports = mongoose.model("CustomUnit", CustomUnitSchema);
