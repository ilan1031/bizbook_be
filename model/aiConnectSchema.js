// Connections made by AI assistants (Claude, ChatGPT, Gemini...) over OAuth.
// Codes and tokens are stored only as SHA-256 hashes (helpers/aiConnect.js).
const mongoose = require("mongoose");
const { Schema } = mongoose;

const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
// A document with expires_at disappears by itself once that time has passed.
const expiring = (schema) => schema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

// An app that registered itself (dynamic client registration) or was read from
// its client ID metadata document. Public clients only: none has a secret.
const Client = expiring(
  new Schema(
    {
      client_id: { type: String, required: true, unique: true },
      client_name: { type: String, default: "" },
      redirect_uris: { type: [String], default: [] },
      source: { type: String, enum: ["dcr", "cimd"], required: true },
      // Set until somebody connects with it, so unused registrations are cleared.
      expires_at: { type: Date },
    },
    { timestamps: true }
  )
);

// An authorisation waiting for the person to say yes on the consent page.
const AuthRequest = expiring(
  new Schema({
    request_id: { type: String, required: true, unique: true },
    client_id: { type: String, required: true },
    redirect_uri: { type: String, required: true },
    state: { type: String, default: "" },
    code_challenge: { type: String, required: true },
    scopes: { type: [String], default: [] },
    expires_at: { type: Date, required: true },
  })
);

// The authorisation code handed back after consent: one use, one minute.
const Code = expiring(
  new Schema({
    hash: { type: String, required: true, unique: true },
    grant_id: { type: Schema.Types.ObjectId, required: true },
    client_id: { type: String, required: true },
    redirect_uri: { type: String, required: true },
    code_challenge: { type: String, required: true },
    used_at: { type: Date },
    expires_at: { type: Date, required: true },
  })
);

// One connection: this person, this organisation, this app. Shown on the
// Connected apps screen.
const Grant = new Schema(
  {
    user_id: { type: Schema.Types.ObjectId, required: true, index: true },
    organization_id: { type: String, required: true, index: true },
    client_id: { type: String, required: true },
    app_name: { type: String, required: true },
    redirect_host: { type: String, default: "" },
    scopes: { type: [String], default: [] },
    authorized_at: { type: Date, required: true },
    last_used_at: { type: Date },
    revoked_at: { type: Date },
    revoked_reason: { type: String, default: "" },
  },
  { timestamps: true }
);

const Token = expiring(
  new Schema({
    hash: { type: String, required: true, unique: true },
    grant_id: { type: Schema.Types.ObjectId, required: true, index: true },
    kind: { type: String, enum: ["access", "refresh"], required: true },
    used_at: { type: Date }, // a refresh token that has been exchanged
    expires_at: { type: Date, required: true },
  })
);

// Remembers what an assistant just created, so a retried call doesn't make a second copy.
const Request = expiring(
  new Schema({
    key: { type: String, required: true, unique: true },
    result: { type: Object },
    expires_at: { type: Date, required: true },
  })
);

module.exports = {
  AiClient: model("AiClient", Client),
  AiAuthRequest: model("AiAuthRequest", AuthRequest),
  AiCode: model("AiCode", Code),
  AiGrant: model("AiGrant", Grant),
  AiToken: model("AiToken", Token),
  AiRequest: model("AiRequest", Request),
};
