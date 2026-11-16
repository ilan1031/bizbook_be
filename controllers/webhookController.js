// Webhook endpoints.
//   GET    /webhooks?org_id=
//   POST   /webhooks  { org_id, webhook_url, events: ["invoices.create", ... | "*"] }   -> { secret } shown once
//   PATCH  /webhooks/:id  { events?, active? }                                  turning it on resets the failure count
//   DELETE /webhooks/:id?org_id=
//   POST   /webhooks/:id/test  { org_id }                                       sends a "ping"
//   GET    /webhooks/:id/deliveries?org_id=                                     the last 50 attempts
const crypto = require("crypto");
const mongoose = require("mongoose");
const ST_CODES = require("../helpers/statusCodeHelpers");
const hooks = require("../helpers/webhooks");
const { PAGES } = require("../helpers/rbac");
const { WebhookEndpoint, WebhookDelivery } = require("../model/businessFeaturesSchema");

const bad = (res, message, code = ST_CODES.BAD_REQUEST) => res.status(code).json({ status: false, message });
const orgOf = (req) => (/^\d+$/.test(String(req.query.org_id || req.body?.org_id || "")) ? String(req.query.org_id || req.body.org_id) : null);
const MAX_ENDPOINTS = 10;
const show = (e) => ({ _id: e._id, url: e.url, events: e.events, active: e.active, failures: e.failures, last_status: e.last_status, last_sent_at: e.last_sent_at, created_at: e.createdAt });

class WebhookController {
  async list(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const rows = await WebhookEndpoint.find({ organization_id: org, admin_id: res.locals.user_id }).sort({ createdAt: -1 }).lean();
      const events = PAGES.flatMap((p) => hooks.ACTIONS.filter((a) => (p.actions || []).includes(a)).map((a) => `${p.key}.${a}`));
      return res.status(ST_CODES.OK).json({ status: true, data: rows.map(show), available_events: ["*", ...events] });
    } catch (e) {
      console.error("webhook list error", e);
      return bad(res, "Couldn't load webhooks", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async create(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      const events = hooks.validEvents(req.body?.events);
      if (!events) return bad(res, "Choose what to be told about (up to 50 events, like invoices.create), or * for everything");
      const urlError = await hooks.checkUrl(req.body?.webhook_url);
      if (urlError) return bad(res, urlError);
      if ((await WebhookEndpoint.countDocuments({ organization_id: org })) >= MAX_ENDPOINTS) return bad(res, `Up to ${MAX_ENDPOINTS} webhooks`);
      const secret = `whsec_${crypto.randomBytes(24).toString("hex")}`;
      const row = await WebhookEndpoint.create({ organization_id: org, admin_id: res.locals.user_id, url: String(req.body.webhook_url).trim().slice(0, 500), events, secret });
      return res.status(ST_CODES.CREATED).json({ status: true, message: "Copy the signing secret now: it won't be shown again.", data: { ...show(row), secret } });
    } catch (e) {
      console.error("webhook create error", e);
      return bad(res, "Couldn't add the webhook", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async update(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      const row = await WebhookEndpoint.findOne({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      if (req.body?.events !== undefined) {
        const events = hooks.validEvents(req.body.events);
        if (!events) return bad(res, "Choose what to be told about (up to 50 events, like invoices.create), or * for everything");
        row.events = events;
      }
      if (req.body?.active !== undefined) {
        row.active = req.body.active === true;
        if (row.active) row.failures = 0;
      }
      await row.save();
      return res.status(ST_CODES.OK).json({ status: true, message: "Saved", data: show(row) });
    } catch (e) {
      console.error("webhook update error", e);
      return bad(res, "Couldn't save", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async remove(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      const row = await WebhookEndpoint.findOneAndDelete({ _id: req.params.id, organization_id: org });
      if (!row) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      await WebhookDelivery.deleteMany({ endpoint_id: String(row._id) });
      return res.status(ST_CODES.OK).json({ status: true, message: "Deleted" });
    } catch (e) {
      console.error("webhook delete error", e);
      return bad(res, "Couldn't delete", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async test(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      const row = await WebhookEndpoint.findOne({ _id: req.params.id, organization_id: org }).lean();
      if (!row) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      const out = await hooks.deliver(row, { id: crypto.randomUUID(), event: "ping", organization_id: org, occurred_at: new Date().toISOString() });
      return res.status(ST_CODES.OK).json({ status: true, message: out.ok ? "The receiver accepted the test" : `The test failed: ${out.error}`, data: out });
    } catch (e) {
      console.error("webhook test error", e);
      return bad(res, "Couldn't send the test", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }

  async deliveries(req, res) {
    try {
      const org = orgOf(req);
      if (!org) return bad(res, "Organization ID is required");
      if (!mongoose.isValidObjectId(req.params.id)) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      if (!(await WebhookEndpoint.exists({ _id: req.params.id, organization_id: org }))) return bad(res, "Webhook not found", ST_CODES.NOT_FOUND);
      const rows = await WebhookDelivery.find({ endpoint_id: req.params.id }).sort({ at: -1 }).limit(50).lean();
      return res.status(ST_CODES.OK).json({ status: true, data: rows });
    } catch (e) {
      console.error("webhook deliveries error", e);
      return bad(res, "Couldn't load deliveries", ST_CODES.INTERNAL_SERVER_ERROR);
    }
  }
}

module.exports = new WebhookController();
