// Audit trail: an edit log of every change made to an organisation's books. Each
// entry says who changed what, when and from where, and is chained to the one
// before it (each hash covers the previous hash), so a missing, altered or
// reordered entry is detected by verify(). This is the "edit log" Indian
// accounting rules ask for. Changes only: reading is not logged here (the
// superadmin's view-only visits have their own log).
const crypto = require("crypto");
const mongoose = require("mongoose");
const { classifyRequest } = require("./rbac");

const AuditEntry =
  mongoose.models.audit_entry ||
  mongoose.model(
    "audit_entry",
    new mongoose.Schema(
      {
        organization_id: { type: String, required: true },
        seq: { type: Number, required: true },
        at: { type: Date, required: true },
        actor_id: { type: String, default: "" },
        actor_name: { type: String, default: "" },
        owner_id: { type: String, default: "" },
        role: { type: String, default: "" },
        method: { type: String, required: true },
        path: { type: String, required: true },
        entity: { type: String, default: "" },
        action: { type: String, default: "" },
        status: { type: Number, default: 0 },
        ip: { type: String, default: "" },
        summary: { type: Object, default: {} },
        via: { type: String }, // the AI app that made the change for the person
        prev_hash: { type: String, default: "" },
        hash: { type: String, required: true },
      },
      { minimize: false }
    ).index({ organization_id: 1, seq: 1 }, { unique: true })
  );

const SKIP_PATH = /^\/api\/v1\/(user\/(user-login|verify-login-otp|user-register)|client\/|verify|webhooks\/|audit-trail)/;
const SECRET_KEY = /password|token|secret|otp|image|logo|attachment|documents|signature|data$/i;

// A short, safe description of what was sent: no secrets or files, long values cut.
const summarise = (body) => {
  const out = {};
  if (!body || typeof body !== "object" || Array.isArray(body)) return out;
  for (const key of Object.keys(body).slice(0, 25)) {
    if (SECRET_KEY.test(key)) continue;
    const v = body[key];
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) out[key] = `[${v.length} item${v.length === 1 ? "" : "s"}]`;
    else if (typeof v === "object") out[key] = "{…}";
    else out[key] = String(v).slice(0, 120);
  }
  return out;
};

const stable = (e) =>
  JSON.stringify([e.organization_id, e.seq, new Date(e.at).toISOString(), e.actor_id, e.owner_id, e.method, e.path, e.entity, e.action, e.status, e.summary, e.prev_hash, ...(e.via ? [e.via] : [])]);
const hashOf = (e) => crypto.createHash("sha256").update(stable(e)).digest("hex");

// Entries of one organisation are written one at a time, so the chain has no gaps.
const queues = new Map();
const append = (orgId, fields) => {
  const run = async () => {
    const last = await AuditEntry.findOne({ organization_id: orgId }).sort({ seq: -1 }).lean();
    const entry = { organization_id: orgId, seq: (last?.seq || 0) + 1, at: new Date(), prev_hash: last?.hash || "", ...fields };
    entry.hash = hashOf(entry);
    await AuditEntry.create(entry);
  };
  const next = (queues.get(orgId) || Promise.resolve()).then(run).catch((e) => console.error("audit trail error:", e.message));
  queues.set(orgId, next);
  return next;
};

const orgOf = (req) => {
  const raw = req.query?.organization_id || req.query?.org_id || req.body?.organization_id || req.body?.org_id || req.params?.organization_id || req.params?.org_id;
  if (raw) return String(raw);
  const m = String(req.originalUrl || "").match(/\/organization\/(\d+)(\?|$|\/)/);
  return m ? m[1] : "";
};

const middleware = (req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const pathOnly = String(req.originalUrl || "").split("?")[0];
  if (SKIP_PATH.test(pathOnly)) return next();
  // Read the body now: later handlers may change it.
  const summary = summarise(req.body);
  res.on("finish", () => {
    if (res.statusCode >= 400) return;
    const orgId = orgOf(req);
    if (!orgId || !res.locals?.actor_id) return;
    const kind = classifyRequest(req.method, pathOnly) || {};
    const segs = pathOnly.replace(/^\/api\/v1\//, "").split("/").filter(Boolean);
    append(orgId, {
      actor_id: String(res.locals.actor_id || ""),
      actor_name: `${String(res.locals.actor_name || "").slice(0, 120)}${res.locals.via ? ` (via ${res.locals.via})` : ""}`,
      ...(res.locals.via ? { via: res.locals.via } : {}),
      owner_id: String(res.locals.user_id || ""),
      role: String(res.locals.role || ""),
      method: req.method,
      path: pathOnly.slice(0, 300),
      entity: kind.page || segs[0] || "",
      action: kind.action || { POST: "create", PUT: "edit", PATCH: "edit", DELETE: "delete" }[req.method],
      status: res.statusCode,
      ip: String(req.ip || "").slice(0, 60),
      summary,
    });
  });
  next();
};

// Recomputes the chain of an organisation. { ok, checked, broken_at? }
const verify = async (orgId) => {
  let prevHash = "";
  let expectedSeq = 1;
  let checked = 0;
  const cursor = AuditEntry.find({ organization_id: orgId }).sort({ seq: 1 }).lean().cursor();
  for await (const e of cursor) {
    checked += 1;
    if (e.seq !== expectedSeq) return { ok: false, checked, broken_at: expectedSeq, reason: "An entry is missing." };
    if (e.prev_hash !== prevHash) return { ok: false, checked, broken_at: e.seq, reason: "The chain is broken here." };
    if (hashOf(e) !== e.hash) return { ok: false, checked, broken_at: e.seq, reason: "This entry was altered." };
    prevHash = e.hash;
    expectedSeq += 1;
  }
  return { ok: true, checked };
};

module.exports = { middleware, verify, append, AuditEntry, summarise };
