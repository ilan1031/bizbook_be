// Uploaded files (invoice attachments, receipts, customer documents) are not
// public. A file is served only through a link made for a signed-in person: it
// carries an expiry and a signature over the file's path, so it can't be edited
// to point at another file, and it stops working after a few minutes.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "uploads");
const TTL_SECONDS = 10 * 60;

const mac = (rel, exp) => crypto.createHmac("sha256", process.env.JWT_SECRET).update(`file:${rel}:${exp}`).digest("hex");

// "uploads/invoice/a.png", "/uploads/invoice/a.png" or "invoice/a.png" -> "invoice/a.png", or null if unsafe.
const relOf = (input) => {
  let p = String(input || "").split("?")[0].replace(/\\/g, "/").replace(/^\/+/, "");
  try {
    p = decodeURIComponent(p);
  } catch {
    return null;
  }
  p = p.replace(/^uploads\//, "");
  if (!p || p.includes("\0") || p.split("/").some((part) => part === ".." || part === "." || part === "")) return null;
  const full = path.resolve(ROOT, p);
  return full.startsWith(ROOT + path.sep) ? p : null;
};

const exists = (rel) => {
  try {
    return fs.statSync(path.resolve(ROOT, rel)).isFile();
  } catch {
    return false;
  }
};

const sign = (rel, now = Date.now()) => {
  const exp = Math.floor(now / 1000) + TTL_SECONDS;
  return { exp, sig: mac(rel, exp), url: `/uploads/${rel.split("/").map(encodeURIComponent).join("/")}?exp=${exp}&sig=${mac(rel, exp)}` };
};

const valid = (rel, exp, sig, now = Date.now()) => {
  const e = Number(exp);
  if (!rel || !Number.isInteger(e) || e < Math.floor(now / 1000) || typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig)) return false;
  return crypto.timingSafeEqual(Buffer.from(mac(rel, e)), Buffer.from(sig));
};

// Express middleware in front of the static handler.
const guard = (req, res, next) => {
  const rel = relOf(req.path);
  if (!rel || !valid(rel, req.query.exp, req.query.sig)) {
    return res.status(403).json({ status: false, success: false, message: "This file link is missing or has expired. Open the file again from its page." });
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", "inline");
  return next();
};

module.exports = { ROOT, relOf, exists, sign, valid, guard };
