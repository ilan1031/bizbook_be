const mongoose = require("mongoose");
const { Schema } = mongoose;

const LeadSchema = new Schema(
  {
    lead_id: { type: String, unique: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user" },
    organization_id: String,

    name: String,
    email: String,
    phone: String,
    company_name: String,
    designation: String,

    source: {
      type: String,
      enum: ["contact_import", "csv_import", "manual", "web_enrichment", "inbound_form", "inbound_email"],
      default: "manual",
    },
    status: {
      type: String,
      enum: ["new", "contacted", "qualified", "unqualified", "converted", "lost"],
      default: "new",
    },
    score: { type: Number, default: 0 },

    assigned_to: String, // team member's user_id
    assigned_to_name: String,

    tags: [String],
    notes: String,
    custom_fields: { type: Schema.Types.Mixed, default: {} },

    source_contact_id: String, // when mined from an existing Contact
    converted_to_deal_id: String,
    converted_at: Date,

    created_by_actor_id: String,
    created_by_actor_name: String,

    deleted_at: { type: Date, default: null },
  },
  { timestamps: true }
);

LeadSchema.index({ organization_id: 1, admin_id: 1, deleted_at: 1 });
LeadSchema.index({ organization_id: 1, status: 1 });
LeadSchema.index({ organization_id: 1, assigned_to: 1 });

module.exports = mongoose.model("Lead", LeadSchema);
