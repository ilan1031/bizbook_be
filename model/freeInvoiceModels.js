// The free invoice generator's own data. Nothing here is shared with the main
// BizBooks users, organisations or books.
const mongoose = require("mongoose");

// A free account: an email and a password hash. It can be removed on request
// (scripts/freeInvoiceErase.js); the registry below stays.
const accountSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    email_key: { type: String, required: true, index: true }, // key into the registry below
    password: { type: String, required: true },
    terms_accepted_at: { type: Date, required: true },
    last_login_at: { type: Date, default: null },
  },
  { timestamps: { createdAt: "created_at", updatedAt: "updated_at" }, versionKey: false }
);

// One row per email address that ever opened a free account: a keyed hash (never the address),
// and how many free invoices it has used. Kept when the account is removed, so
// signing up again cannot bring the 3 free invoices back.
const registrySchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    used: { type: Number, default: 0, min: 0 },
    first_seen_at: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

const invoiceSchema = new mongoose.Schema(
  {
    account: { type: mongoose.Schema.Types.ObjectId, ref: "FreeInvoiceAccount", required: true, index: true },
    data: { type: mongoose.Schema.Types.Mixed, required: true },
    number: { type: String, default: "" },
    client_name: { type: String, default: "" },
    total_paise: { type: Number, default: 0 },
    counted: { type: Boolean, default: false },
    counted_at: { type: Date, default: null },
    edits_after_count: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: "created_at", updatedAt: "updated_at" }, versionKey: false }
);

module.exports = {
  FreeInvoiceAccount: mongoose.models.FreeInvoiceAccount || mongoose.model("FreeInvoiceAccount", accountSchema, "freeinvoiceaccounts"),
  FreeInvoiceRegistry: mongoose.models.FreeInvoiceRegistry || mongoose.model("FreeInvoiceRegistry", registrySchema, "freeinvoiceregistry"),
  FreeInvoice: mongoose.models.FreeInvoice || mongoose.model("FreeInvoice", invoiceSchema, "freeinvoices"),
};
