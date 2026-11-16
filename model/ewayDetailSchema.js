const mongoose = require("mongoose");

// Transport details kept with an invoice, for its e-way bill.
const EwayDetailSchema = new mongoose.Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user", required: true },
    invoice_id: { type: String, required: true },
    trans_mode: { type: String, enum: ["road", "rail", "air", "ship"], default: "road" },
    vehicle_number: { type: String, default: "" },
    vehicle_type: { type: String, enum: ["regular", "odc"], default: "regular" },
    distance_km: { type: Number, default: 0 },
    transporter_name: { type: String, default: "" },
    transporter_id: { type: String, default: "" }, // the transporter's GSTIN
    trans_doc_no: { type: String, default: "" },
    trans_doc_date: { type: Date, default: null },
  },
  { timestamps: true }
);

EwayDetailSchema.index({ organization_id: 1, invoice_id: 1 }, { unique: true });

module.exports = mongoose.models.EwayDetail || mongoose.model("EwayDetail", EwayDetailSchema);
