const mongoose = require("mongoose");

// A cheque received from a customer or issued to a supplier, including
// post-dated ones. A register with a status history: nothing is posted to the
// books from here (the payment itself is recorded as usual when the cheque clears).
const ChequeSchema = new mongoose.Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user", required: true },
    direction: { type: String, enum: ["received", "issued"], required: true },
    party: { type: String, required: true, trim: true },
    cheque_number: { type: String, required: true, trim: true },
    bank: { type: String, default: "", trim: true },
    amount: { type: Number, required: true },
    cheque_date: { type: Date, required: true }, // the date written on it (post-dated when in the future)
    reference: { type: String, default: "" }, // invoice or bill number it is for
    note: { type: String, default: "" },
    status: { type: String, enum: ["pending", "deposited", "cleared", "bounced", "cancelled"], default: "pending" },
    history: [{ status: String, at: Date, by: String, note: { type: String, default: "" } }],
  },
  { timestamps: true }
);

ChequeSchema.index({ organization_id: 1, direction: 1, cheque_number: 1, bank: 1 }, { unique: true });

module.exports = mongoose.models.Cheque || mongoose.model("Cheque", ChequeSchema);
