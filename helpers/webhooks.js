// Outgoing webhooks: tell another system when something changes.
//
// After any successful change (POST, PUT, PATCH, DELETE) the organisation's
// matching endpoints get a small signed message: what happened ("invoices.create"),
// to which organisation, and the path that was called. It carries no document
// data on purpose: the receiver reads the details with an API key, which keeps
// private data out of messages and respects permissions.
//
// Safety: https only; the address must not point at this server or a private
// network (checked when the endpoint is saved and again on every send);
// redirects are not followed; a slow receiver is cut off after 5 seconds; an
// endpoint that fails 10 times in a row is switched off.
const crypto = require("crypto");
const dns = require("dns").promises;
const net = require("net");
const mongoose = require("mongoose");
const { classifyRequest, PAGES } = require("./rbac");

const TIMEOUT_MS = 5000;
const MAX_FAILURES = 10;
const ACTIONS = ["create", "edit", "delete", "convert"];
const SKIP_PATH = /^\/api\/v1\/(webhooks|api-keys|user|admin|audit-trail|team)(\/|$)/;

const orgOf = (req) => {
  const v = req.query?.org_id || req.query?.organization_id || req.body?.org_id || req.body?.organization_id;
  return /^\d+$/.test(String(v || "")) ? String(v) : null;
};

const isPrivateIp = (ip) => {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::") return true;
    if (v.startsWith("::ffff:")) return isPrivateIp(v.slice(7));
    return /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
  }
  return true;
};

// Returns an error message, or null when the address is fine to call.
const checkUrl = async (raw) => {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return "Enter a full web address, like https://example.com/hook";
  }
  const allowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE === "1";
  if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) return "The address must start with https://";
  if (u.username || u.password) return "Leave the username and password out of the address";
  if (allowPrivate) return null;
  try {
    const found = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
    if (!found.length || found.some((f) => isPrivateIp(f.address))) return "That address points at a private or internal network";
  } catch {
    return "That address could not be found";
  }
  return null;
};

const validEvents = (list) => {
  const events = [...new Set((Array.isArray(list) ? list : []).map((e) => String(e).trim()))];
  if (!events.length || events.length > 50) return null;
  const pages = new Set(PAGES.map((p) => p.key));
  for (const e of events) {
    if (e === "*") continue;
    const [page, action] = e.split(".");
    if (!pages.has(page) || !ACTIONS.includes(action)) return null;
  }
  return events;
};

const sign = (secret, body) => `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

const deliver = async (endpoint, payload) => {
  const Endpoint = mongoose.model("WebhookEndpoint");
  const Delivery = mongoose.model("WebhookDelivery");
  let ok = false;
  let status_code = 0;
  let error = "";
  try {
    const bad = await checkUrl(endpoint.url);
    if (bad) throw new Error(bad);
    const body = JSON.stringify(payload);
    const res = await fetch(endpoint.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "content-type": "application/json", "user-agent": "BizBooks-Webhook/1", "x-bizbooks-event": payload.event, "x-bizbooks-signature": sign(endpoint.secret, body) },
      body,
    });
    status_code = res.status;
    ok = res.status >= 200 && res.status < 300;
    if (!ok) error = `The receiver answered ${res.status}`;
  } catch (e) {
    error = String(e?.name === "TimeoutError" ? "No answer within 5 seconds" : e?.message || "Could not send").slice(0, 200);
  }
  await Delivery.create({ organization_id: endpoint.organization_id, endpoint_id: String(endpoint._id), event: payload.event, ok, status_code, error }).catch(() => {});
  const failures = ok ? 0 : (endpoint.failures || 0) + 1;
  await Endpoint.updateOne(
    { _id: endpoint._id },
    { $set: { failures, last_status: ok ? "ok" : error || "failed", last_sent_at: new Date(), ...(failures >= MAX_FAILURES ? { active: false } : {}) } }
  ).catch(() => {});
  return { ok, status_code, error };
};

const emit = async (org, event, extra = {}) => {
  const endpoints = await mongoose.model("WebhookEndpoint").find({ organization_id: org, active: true, events: { $in: [event, "*"] } }).lean();
  const payload = { id: crypto.randomUUID(), event, organization_id: org, occurred_at: new Date().toISOString(), ...extra };
  await Promise.all(endpoints.map((e) => deliver(e, payload)));
};

const middleware = (req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const pathOnly = String(req.originalUrl || "").split("?")[0];
  if (SKIP_PATH.test(pathOnly)) return next();
  res.on("finish", () => {
    if (res.statusCode >= 400) return;
    const org = orgOf(req);
    if (!org || !res.locals?.actor_id) return;
    const kind = classifyRequest(req.method, pathOnly);
    if (!kind?.page) return;
    const action = kind.action || { POST: "create", PUT: "edit", PATCH: "edit", DELETE: "delete" }[req.method];
    if (!ACTIONS.includes(action)) return;
    emit(org, `${kind.page}.${action}`, { method: req.method, path: pathOnly.slice(0, 300) }).catch(() => {});
  });
  next();
};

module.exports = { middleware, emit, deliver, checkUrl, validEvents, sign, isPrivateIp, ACTIONS, MAX_FAILURES };
