const mongoose = require("mongoose");
const { Schema } = mongoose;

const AgentTaskSchema = new Schema(
  {
    task_id: { type: String, unique: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user" },
    organization_id: String,

    type: {
      type: String,
      enum: ["score_lead", "draft_followup", "enrich_lead", "suggest_next_action"],
      required: true,
    },
    entity_type: { type: String, enum: ["lead", "deal"] },
    entity_id: String,

    status: { type: String, enum: ["pending", "running", "done", "failed"], default: "pending" },
    input: { type: Schema.Types.Mixed, default: {} },
    output: { type: Schema.Types.Mixed, default: {} },
    error: String,

    scheduled_for: Date,
    ran_at: Date,

    created_by_actor_id: String,

    deleted_at: { type: Date, default: null },
  },
  { timestamps: true }
);

AgentTaskSchema.index({ organization_id: 1, status: 1, scheduled_for: 1 });

module.exports = mongoose.model("AgentTask", AgentTaskSchema);
