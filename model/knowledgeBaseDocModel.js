const mongoose = require("mongoose");
const { Schema } = mongoose;

const KnowledgeBaseDocSchema = new Schema(
  {
    kb_id: { type: String, unique: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "user" },
    organization_id: String,

    title: String,
    content: String,
    category: {
      type: String,
      enum: ["persona", "script", "objection_handling", "product_info", "policy"],
      default: "persona",
    },
    tags: [String],
    is_active: { type: Boolean, default: true },

    created_by_actor_id: String,
    created_by_actor_name: String,

    deleted_at: { type: Date, default: null },
  },
  { timestamps: true }
);

KnowledgeBaseDocSchema.index({ organization_id: 1, category: 1, is_active: 1 });

module.exports = mongoose.model("KnowledgeBaseDoc", KnowledgeBaseDocSchema);
