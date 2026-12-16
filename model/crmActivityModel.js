const mongoose = require("mongoose");
const { Schema } = mongoose;

const CrmActivitySchema = new Schema(
  {
    activity_id: { type: String, unique: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user" },
    organization_id: String,

    entity_type: { type: String, enum: ["lead", "deal"], required: true },
    entity_id: { type: String, required: true },

    type: {
      type: String,
      enum: ["note", "call", "meeting", "stage_change", "followup_task", "ai_agent_action"],
      default: "note",
    },
    body: String,

    due_date: Date,
    completed_at: Date,

    ai_generated: { type: Boolean, default: false },
    metadata: { type: Schema.Types.Mixed, default: {} },

    created_by_actor_id: String,
    created_by_actor_name: String,

    deleted_at: { type: Date, default: null },
  },
  { timestamps: true }
);

CrmActivitySchema.index({ organization_id: 1, entity_type: 1, entity_id: 1, createdAt: -1 });
CrmActivitySchema.index({ organization_id: 1, type: 1, due_date: 1 });

module.exports = mongoose.model("CrmActivity", CrmActivitySchema);
