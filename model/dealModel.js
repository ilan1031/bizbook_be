const mongoose = require("mongoose");
const { Schema } = mongoose;

const DealSchema = new Schema(
  {
    deal_id: { type: String, unique: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user" },
    organization_id: String,

    lead_id: String,
    contact_id: String, // linked once the deal becomes/relates to a real Contact

    title: String,
    value: { type: Number, default: 0 },
    currency: { type: String, default: "INR" },

    stage_id: String,
    probability: { type: Number, default: 0 },
    expected_close_date: Date,

    status: { type: String, enum: ["open", "won", "lost"], default: "open" },
    lost_reason: String,
    won_at: Date,
    lost_at: Date,

    assigned_to: String,
    assigned_to_name: String,
    tags: [String],
    custom_fields: { type: Schema.Types.Mixed, default: {} },

    created_by_actor_id: String,
    created_by_actor_name: String,

    deleted_at: { type: Date, default: null },
  },
  { timestamps: true }
);

DealSchema.index({ organization_id: 1, admin_id: 1, deleted_at: 1 });
DealSchema.index({ organization_id: 1, stage_id: 1 });
DealSchema.index({ organization_id: 1, assigned_to: 1 });

module.exports = mongoose.model("Deal", DealSchema);
