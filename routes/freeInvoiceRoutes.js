// The free invoice generator's own API (/api/v1/free-invoice). A free account is separate from
// BizBooks users: its own collections, its own token role ("free_invoice") that the main
// authentication refuses, and no way to reach anything else.
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const rateLimit = require("express-rate-limit");
const loginGuard = require("../helpers/loginGuard");
const { validate, normalize } = require("../helpers/fieldRules");
const fi = require("../helpers/freeInvoice");
const { FreeInvoiceAccount, FreeInvoiceRegistry, FreeInvoice } = require("../model/freeInvoiceModels");

const router = express.Router();
const ROLE = "free_invoice";
const LOCK_KIND = "freeinvoice";
const envInt = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const ok = (res, body = {}, status = 200) => res.status(status).json({ success: true, ...body });
const no = (res, status, message, extra = {}) => res.status(status).json({ success: false, message, ...extra });
let dummy = null;
const dummyHash = async () => (dummy = dummy || (await bcrypt.hash("not-a-real-password-0", 12)));
const GENERIC = "Something went wrong. Please try again.";

// ---- rate limits (per address) ----
const key = (req) => rateLimit.ipKeyGenerator(req.ip || "");
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: () => envInt("FREE_INVOICE_SIGNUP_MAX", 10),
  keyGenerator: key,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "RATE_LIMITED", message: "Too many sign-ups from this network. Please try again later." },
});
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => envInt("FREE_INVOICE_LOGIN_MAX", 20),
  skipSuccessfulRequests: true,
  keyGenerator: key,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "RATE_LIMITED", message: "Too many attempts, please try again later." },
});

// ---- small body cap (the global limit is far bigger than any invoice) ----
router.use((req, res, next) => {
  const size = Number(req.headers["content-length"]) || (req.rawBody ? req.rawBody.length : 0);
  if (size > fi.MAX_BODY_BYTES) return no(res, 413, "That is too big. Use a smaller logo or signature picture.");
  return next();
});

// ---- the session ----
const sign = (account) => jwt.sign({ fid: String(account._id), role: ROLE, aud: "free-invoice" }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "12h" });
const requireFree = async (req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return no(res, 401, "Please sign in.", { code: "FREE_SESSION_REQUIRED" });
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"], audience: "free-invoice" });
  } catch (e) {
    return no(res, 401, "Your session has ended. Please sign in again.", { code: "FREE_SESSION_REQUIRED" });
  }
  if (decoded.role !== ROLE || !mongoose.isValidObjectId(decoded.fid)) return no(res, 401, "Please sign in.", { code: "FREE_SESSION_REQUIRED" });
  try {
    const account = await FreeInvoiceAccount.findById(decoded.fid).select("email email_key").lean();
    if (!account) return no(res, 401, "Please sign in.", { code: "FREE_SESSION_REQUIRED" });
    req.free = account;
    return next();
  } catch (e) {
    return no(res, 500, GENERIC);
  }
};

const usage = async (account) => {
  const row = await FreeInvoiceRegistry.findOne({ key: account.email_key }).lean();
  const used = row ? row.used : 0;
  return { limit: fi.FREE_LIMIT, used, remaining: Math.max(0, fi.FREE_LIMIT - used) };
};
const meOf = async (account) => ({ email: account.email, ...(await usage(account)) });

// ---- sign-up and sign-in (open) ----
const passwordProblem = (password, email) => {
  if (typeof password !== "string" || password.length < 10) return "Choose a password of at least 10 characters.";
  if (password.length > 128) return "The password is too long (up to 128 characters).";
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return "The password needs at least one letter and one number.";
  if (password.toLowerCase().includes(String(email).split("@")[0].toLowerCase()) && String(email).split("@")[0].length >= 4) return "The password must not contain your email name.";
  return null;
};
const emailOf = (value) => {
  if (typeof value !== "string") return null;
  const v = normalize("email", value.trim());
  return validate("email", v) ? null : v.toLowerCase();
};

router.post("/signup", signupLimiter, async (req, res) => {
  try {
    const { password, agreeToTerms } = req.body || {};
    const email = emailOf((req.body || {}).email);
    if (!email) return no(res, 400, "Enter a valid email address.");
    if (agreeToTerms !== true) return no(res, 400, "Please accept the Terms and the Privacy Policy to continue.");
    const problem = passwordProblem(password, email);
    if (problem) return no(res, 400, problem);
    if (await FreeInvoiceAccount.exists({ email })) return no(res, 409, "A free account with this email already exists. Please sign in.");
    const hash = await bcrypt.hash(password, 12);
    const email_key = fi.emailKey(email);
    // Same person, same count: a returning address keeps what it used.
    await FreeInvoiceRegistry.updateOne({ key: email_key }, { $setOnInsert: { key: email_key, used: 0, first_seen_at: new Date() } }, { upsert: true });
    let account;
    try {
      account = await FreeInvoiceAccount.create({ email, email_key, password: hash, terms_accepted_at: new Date(), last_login_at: new Date() });
    } catch (e) {
      if (e && e.code === 11000) return no(res, 409, "A free account with this email already exists. Please sign in.");
      throw e;
    }
    // One address spelled two ways is one person: the second spelling is refused too.
    const twin = await FreeInvoiceAccount.exists({ email_key, _id: { $ne: account._id } });
    if (twin) {
      await FreeInvoiceAccount.deleteOne({ _id: account._id });
      return no(res, 409, "A free account for this email address already exists. Please sign in with it.");
    }
    return ok(res, { token: sign(account), me: await meOf(account) }, 201);
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

router.post("/login", loginLimiter, async (req, res) => {
  try {
    const email = emailOf((req.body || {}).email);
    const password = (req.body || {}).password;
    const wrong = () => no(res, 401, "The email or password is not right.");
    if (!email || typeof password !== "string" || password.length > 128) return wrong();
    const locked = await loginGuard.lockedFor(LOCK_KIND, email);
    if (locked) return no(res, 429, `Too many wrong passwords. Try again in ${locked} minute${locked === 1 ? "" : "s"}.`, { code: "LOCKED" });
    const account = await FreeInvoiceAccount.findOne({ email });
    // Compare even when there is no such account, so the time taken doesn't reveal which emails exist.
    const good = await bcrypt.compare(password, account ? account.password : await dummyHash());
    if (!account || !good) {
      await loginGuard.failed(LOCK_KIND, email);
      return wrong();
    }
    await loginGuard.cleared(LOCK_KIND, email);
    await FreeInvoiceAccount.updateOne({ _id: account._id }, { $set: { last_login_at: new Date() } });
    return ok(res, { token: sign(account), me: await meOf(account) });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

// ---- everything below needs a free session ----
router.get("/me", requireFree, async (req, res) => {
  try {
    return ok(res, { me: await meOf(req.free) });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

// Everything held about this account, as a download.
router.get("/me/export", requireFree, async (req, res) => {
  try {
    const invoices = await FreeInvoice.find({ account: req.free._id }).sort({ created_at: 1 }).lean();
    return ok(res, {
      account: { email: req.free.email, ...(await usage(req.free)) },
      invoices: invoices.map((i) => ({ id: String(i._id), counted: i.counted, created_at: i.created_at, updated_at: i.updated_at, data: i.data })),
    });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

const summary = (i) => ({ id: String(i._id), number: i.number, client_name: i.client_name, total_paise: i.total_paise, counted: i.counted, created_at: i.created_at, updated_at: i.updated_at });
const full = (i) => ({ ...summary(i), data: i.data });
const idOk = (id) => mongoose.isValidObjectId(id) && String(id).length === 24;
const parse = (req, res) => {
  try {
    const data = fi.cleanInvoice((req.body || {}).data);
    const t = fi.totals(data);
    return { data, number: data.invoiceNumber, client_name: data.buyer.name, total_paise: t.total };
  } catch (e) {
    if (e instanceof fi.Invalid) {
      no(res, 400, e.message);
      return null;
    }
    throw e;
  }
};

router.get("/invoices", requireFree, async (req, res) => {
  try {
    const list = await FreeInvoice.find({ account: req.free._id }).select("-data").sort({ updated_at: -1 }).limit(50).lean();
    return ok(res, { invoices: list.map(summary) });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

router.get("/invoices/:id", requireFree, async (req, res) => {
  try {
    if (!idOk(req.params.id)) return no(res, 404, "Invoice not found.");
    const inv = await FreeInvoice.findOne({ _id: req.params.id, account: req.free._id }).lean();
    if (!inv) return no(res, 404, "Invoice not found.");
    return ok(res, { invoice: full(inv) });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

// A new saved invoice. Saving never uses up a free invoice; downloading does (see /download).
router.post("/invoices", requireFree, async (req, res) => {
  try {
    const parsed = parse(req, res);
    if (!parsed) return;
    const me = await usage(req.free);
    const open = await FreeInvoice.countDocuments({ account: req.free._id, counted: false });
    if (open >= me.remaining) {
      return no(res, 403, me.remaining === 0 ? "You have used your 3 free invoices. Sign up for BizBooks to keep invoicing." : "You already have saved drafts for all your remaining free invoices. Download or delete one first.", { code: "LIMIT_REACHED", me });
    }
    const inv = await FreeInvoice.create({ account: req.free._id, ...parsed });
    return ok(res, { invoice: summary(inv.toObject()), me: await usage(req.free) }, 201);
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

// Editing a saved invoice. An invoice that already counted stays editable (and downloadable) at no
// cost, up to a fixed number of saves so one invoice can't be turned into endless different ones.
router.put("/invoices/:id", requireFree, async (req, res) => {
  try {
    if (!idOk(req.params.id)) return no(res, 404, "Invoice not found.");
    const parsed = parse(req, res);
    if (!parsed) return;
    const inv = await FreeInvoice.findOne({ _id: req.params.id, account: req.free._id }).select("counted edits_after_count").lean();
    if (!inv) return no(res, 404, "Invoice not found.");
    const filter = { _id: req.params.id, account: req.free._id };
    const update = { $set: parsed };
    if (inv.counted) {
      filter.edits_after_count = { $lt: fi.MAX_EDITS_AFTER_COUNT };
      update.$inc = { edits_after_count: 1 };
    }
    const saved = await FreeInvoice.findOneAndUpdate(filter, update, { new: true }).lean();
    if (!saved) return no(res, 403, "This invoice has been edited the most times a free invoice allows. Start a new invoice, or sign up for BizBooks.", { code: "EDIT_LIMIT" });
    return ok(res, { invoice: summary(saved), me: await usage(req.free) });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

// Called just before the browser makes the PDF. The first download of an invoice uses one free
// invoice; every later download of the same invoice is free. The count is checked here, on the
// server, and can only go up.
router.post("/invoices/:id/download", requireFree, async (req, res) => {
  try {
    if (!idOk(req.params.id)) return no(res, 404, "Invoice not found.");
    const inv = await FreeInvoice.findOne({ _id: req.params.id, account: req.free._id }).lean();
    if (!inv) return no(res, 404, "Invoice not found.");
    const missing = fi.missingForDownload(inv.data);
    if (missing.length) return no(res, 400, `Please fill in ${missing.join(", ")} first.`, { code: "INCOMPLETE" });
    if (!inv.counted) {
      // Flip the flag first so two parallel requests can't count the same invoice twice.
      const flipped = await FreeInvoice.findOneAndUpdate({ _id: inv._id, account: req.free._id, counted: false }, { $set: { counted: true, counted_at: new Date() } });
      if (flipped) {
        const took = await FreeInvoiceRegistry.findOneAndUpdate({ key: req.free.email_key, used: { $lt: fi.FREE_LIMIT } }, { $inc: { used: 1 } });
        if (!took) {
          await FreeInvoice.updateOne({ _id: inv._id }, { $set: { counted: false, counted_at: null } });
          return no(res, 403, "You have used your 3 free invoices. Sign up for BizBooks to keep invoicing.", { code: "LIMIT_REACHED", me: await usage(req.free) });
        }
      }
    }
    return ok(res, { me: await usage(req.free) });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

// Removing a saved invoice never gives its free invoice back.
router.delete("/invoices/:id", requireFree, async (req, res) => {
  try {
    if (!idOk(req.params.id)) return no(res, 404, "Invoice not found.");
    const gone = await FreeInvoice.deleteOne({ _id: req.params.id, account: req.free._id });
    if (!gone.deletedCount) return no(res, 404, "Invoice not found.");
    return ok(res, { me: await usage(req.free) });
  } catch (e) {
    return no(res, 500, GENERIC);
  }
});

module.exports = router;
