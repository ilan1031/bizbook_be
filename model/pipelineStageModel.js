const mongoose = require("mongoose");
const { Schema } = mongoose;

const PipelineStageSchema = new Schema(
  {
    stage_id: { type: String, unique: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user" },
    organization_id: String,

    name: String,
    order: { type: Number, default: 0 },
    win_probability: { type: Number, default: 0 }, // 0-100
    is_won: { type: Boolean, default: false },
    is_lost: { type: Boolean, default: false },

    deleted_at: { type: Date, default: null },
  },
  { timestamps: true }
);

PipelineStageSchema.index({ organization_id: 1, admin_id: 1, order: 1 });

module.exports = mongoose.model("PipelineStage", PipelineStageSchema);
