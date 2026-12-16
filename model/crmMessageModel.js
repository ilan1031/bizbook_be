const mongoose = require("mongoose");
const { Schema } = mongoose;

const CrmMessageSchema = new Schema(
  {
    message_id: { type: String, unique: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user" },
    organization_id: String,

    entity_type: { type: String, enum: ["lead", "deal"], required: true },
    entity_id: { type: String, required: true }, // also used as thread_id

    channel: { type: String, enum: ["whatsapp", "in_app"], required: true },
    direction: { type: String, enum: ["outbound", "inbound"], default: "outbound" },
    body: String,

    status: {
      type: String,
      enum: ["draft", "queued", "sent", "delivered", "failed", "received"],
      default: "draft",
    },
    provider_message_id: String,
    error_message: String,

    ai_generated: { type: Boolean, default: false },

    created_by_actor_id: String,
    created_by_actor_name: String,

    deleted_at: { type: Date, default: null },
  },
  { timestamps: true }
);

CrmMessageSchema.index({ organization_id: 1, entity_type: 1, entity_id: 1, createdAt: -1 });

module.exports = mongoose.model("CrmMessage", CrmMessageSchema);
