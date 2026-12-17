// Rules for the free invoice generator: email keys, checking and cleaning an invoice,
// and the money sums (in paise). Everything the browser sends is checked here again.
const crypto = require("crypto");
const { validate } = require("./fieldRules");

const FREE_LIMIT = 3;
const MAX_LINES = 50;
const MAX_EXTRA = 5;
const MAX_LOGO_BYTES = 150 * 1024;
const MAX_SIGNATURE_BYTES = 100 * 1024;
const MAX_BODY_BYTES = 600 * 1024;
const MAX_EDITS_AFTER_COUNT = 10;
const TEMPLATES = ["classic", "modern", "minimal"];
const GST_MODES = ["auto", "intra", "inter", "none"];

// ---------- emails ----------
// The same person's address in other spellings (a.b@gmail.com, ab+x@gmail.com) is one address.
const normalizeEmail = (raw) => {
  const email = String(raw || "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1) return email;
  let local = email.slice(0, at).split("+")[0];
  let domain = email.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
};
// Keyed hash, so the registry holds no readable address. FREE_INVOICE_EMAIL_KEY should be set
// in production and never changed (changing it forgets who has used their free invoices).
const emailKey = (raw) => {
  const secret = process.env.FREE_INVOICE_EMAIL_KEY || process.env.JWT_SECRET || "";
  return crypto.createHmac("sha256", `free-invoice-email:${secret}`).update(normalizeEmail(raw)).digest("hex");
};

// ---------- cleaning ----------
class Invalid extends Error {}
const fail = (message) => {
  throw new Invalid(message);
};
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
// Plain text only: tags and angle brackets are removed, control characters dropped.
const clean = (value, { max, multiline = false, label = "Text" } = {}) => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" && typeof value !== "number") fail(`${label} isn't valid.`);
  let s = String(value).replace(CONTROL, "").replace(/<[^>]*>/g, "").replace(/[<>]/g, "");
  s = multiline ? s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim() : s.replace(/\s+/g, " ").trim();
  if (s.length > max) fail(`${label} is too long (up to ${max} characters).`);
  return s;
};
const checked = (kind, value, label, { country } = {}) => {
  const v = clean(value, { max: 300, label });
  if (!v) return "";
  const { normalize } = require("./fieldRules");
  const err = validate(kind, v, { country });
  if (err) fail(`${label}: ${err}`);
  return normalize(kind, v);
};
const num = (value, { min, max, decimals, label }) => {
  if (value === undefined || value === null || value === "") return 0;
  const s = String(value).trim().replace(/,/g, "");
  if (!/^-?\d*\.?\d+$/.test(s)) fail(`${label} must be a number.`);
  const n = Number(s);
  if (!Number.isFinite(n) || n < min || n > max) fail(`${label} must be between ${min} and ${max}.`);
  if ((s.split(".")[1] || "").length > decimals) fail(`${label} can have up to ${decimals} decimal places.`);
  return n;
};

// A picture as a data URL: PNG or JPEG only, small, and the bytes must really be that picture.
const image = (value, { maxBytes, label }) => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") fail(`${label} isn't valid.`);
  const m = value.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!m) fail(`${label} must be a PNG or JPG picture.`);
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > maxBytes) fail(`${label} is too big (up to ${Math.round(maxBytes / 1024)} KB).`);
  const png = buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if ((m[1] === "png" && !png) || (m[1] === "jpeg" && !jpg)) fail(`${label} must be a PNG or JPG picture.`);
  return value;
};

const party = (p, who) => {
  if (p === undefined || p === null) p = {};
  if (typeof p !== "object" || Array.isArray(p)) fail(`${who} details aren't valid.`);
  const country = "India";
  return {
    name: clean(p.name, { max: 150, label: `${who} name` }),
    address: clean(p.address, { max: 250, label: `${who} address` }),
    city: clean(p.city, { max: 100, label: `${who} city` }),
    state: clean(p.state, { max: 100, label: `${who} state` }),
    pincode: checked("pincode", p.pincode, `${who} PIN code`, { country }),
    gstin: checked("gstin", p.gstin, `${who} GSTIN`),
    pan: checked("pan", p.pan, `${who} PAN`),
    email: checked("email", p.email, `${who} email`),
    phone: checked("phone", p.phone, `${who} phone`),
  };
};

const dateOf = (value, label) => {
  const v = clean(value, { max: 10, label });
  if (!v) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || validate("date", v)) fail(`${label} must be a real date (YYYY-MM-DD).`);
  return v;
};

// Returns the cleaned invoice; throws Invalid (with a plain message) for anything wrong.
const cleanInvoice = (input) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("The invoice isn't valid.");
  const template = input.template === undefined || input.template === "" ? "classic" : input.template;
  if (!TEMPLATES.includes(template)) fail("Choose one of the listed templates.");
  const color = input.color === undefined || input.color === "" ? "#187C19" : input.color;
  if (typeof color !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(color)) fail("The colour must look like #187C19.");
  const gstMode = input.gstMode === undefined || input.gstMode === "" ? "auto" : input.gstMode;
  if (!GST_MODES.includes(gstMode)) fail("Choose a valid GST option.");
  if (input.items !== undefined && !Array.isArray(input.items)) fail("The items aren't valid.");
  const rawItems = input.items || [];
  if (rawItems.length > MAX_LINES) fail(`An invoice can have up to ${MAX_LINES} lines.`);
  if (input.extraCharges !== undefined && !Array.isArray(input.extraCharges)) fail("The extra charges aren't valid.");
  const rawExtra = input.extraCharges || [];
  if (rawExtra.length > MAX_EXTRA) fail(`Up to ${MAX_EXTRA} extra charges are allowed.`);
  const bank = input.bank === undefined || input.bank === null ? {} : input.bank;
  if (typeof bank !== "object" || Array.isArray(bank)) fail("The bank details aren't valid.");

  const items = rawItems.map((it, i) => {
    if (!it || typeof it !== "object" || Array.isArray(it)) fail(`Line ${i + 1} isn't valid.`);
    const L = `Line ${i + 1}`;
    return {
      name: clean(it.name, { max: 200, label: `${L} name` }),
      description: clean(it.description, { max: 500, multiline: true, label: `${L} description` }),
      hsn: checked("hsn", it.hsn, `${L} HSN/SAC`),
      quantity: num(it.quantity, { min: 0, max: 1e9, decimals: 4, label: `${L} quantity` }),
      price: num(it.price, { min: 0, max: 1e9, decimals: 2, label: `${L} rate` }),
      discountPercent: num(it.discountPercent, { min: 0, max: 100, decimals: 2, label: `${L} discount` }),
      gstRate: num(it.gstRate, { min: 0, max: 100, decimals: 2, label: `${L} GST rate` }),
    };
  });
  const extraCharges = rawExtra.map((c, i) => {
    if (!c || typeof c !== "object" || Array.isArray(c)) fail(`Extra charge ${i + 1} isn't valid.`);
    return {
      label: clean(c.label, { max: 60, label: `Extra charge ${i + 1} label` }),
      amount: num(c.amount, { min: 0, max: 1e9, decimals: 2, label: `Extra charge ${i + 1}` }),
    };
  });

  const data = {
    template,
    color: color.toUpperCase(),
    title: clean(input.title, { max: 40, label: "Title" }) || "Invoice",
    invoiceNumber: clean(input.invoiceNumber, { max: 40, label: "Invoice number" }),
    invoiceDate: dateOf(input.invoiceDate, "Invoice date"),
    dueDate: dateOf(input.dueDate, "Due date"),
    seller: party(input.seller, "Your"),
    buyer: party(input.buyer, "Client"),
    gstMode,
    items,
    extraCharges,
    discountAmount: num(input.discountAmount, { min: 0, max: 1e9, decimals: 2, label: "Discount" }),
    roundOff: input.roundOff === undefined ? true : input.roundOff === true,
    notes: clean(input.notes, { max: 1500, multiline: true, label: "Notes" }),
    terms: clean(input.terms, { max: 2000, multiline: true, label: "Terms" }),
    bank: {
      accountName: clean(bank.accountName, { max: 100, label: "Account holder" }),
      bankName: clean(bank.bankName, { max: 100, label: "Bank name" }),
      accountNumber: checked("account_number", bank.accountNumber, "Account number"),
      ifsc: checked("ifsc", bank.ifsc, "IFSC code"),
      upi: checked("upi", bank.upi, "UPI ID"),
    },
    logo: image(input.logo, { maxBytes: MAX_LOGO_BYTES, label: "The logo" }),
    signature: image(input.signature, { maxBytes: MAX_SIGNATURE_BYTES, label: "The signature" }),
  };
  const t = totals(data);
  if (t.total > 1e11 * 100) fail("The invoice total is too large.");
  return data;
};

// What must be filled before the invoice can be downloaded.
const missingForDownload = (data) => {
  const out = [];
  if (!data.seller.name) out.push("your business name");
  if (!data.buyer.name) out.push("the client's name");
  if (!data.invoiceNumber) out.push("the invoice number");
  if (!data.invoiceDate) out.push("the invoice date");
  if (!data.items.some((i) => i.name && i.quantity > 0)) out.push("at least one item with a name and quantity");
  return out;
};

// ---------- money (integer paise) ----------
const paise = (rupees) => Math.round(Number(rupees) * 100);
const isIntra = (d) => {
  if (d.gstMode === "none") return null;
  if (d.gstMode === "intra") return true;
  if (d.gstMode === "inter") return false;
  const a = (d.seller.state || "").trim().toLowerCase();
  const b = (d.buyer.state || "").trim().toLowerCase();
  return a && b ? a === b : true;
};
const totals = (d) => {
  const intra = isIntra(d);
  let gross = 0, discount = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0;
  const lines = d.items.map((it) => {
    const g = Math.round(it.quantity * it.price * 100);
    const disc = Math.round((g * it.discountPercent) / 100);
    const net = g - disc;
    const tax = intra === null ? 0 : Math.round((net * it.gstRate) / 100);
    const c = intra === true ? Math.floor(tax / 2) : 0;
    const s = intra === true ? tax - c : 0;
    const ig = intra === false ? tax : 0;
    gross += g; discount += disc; taxable += net; cgst += c; sgst += s; igst += ig;
    return { gross: g, discount: disc, taxable: net, cgst: c, sgst: s, igst: ig, total: net + c + s + ig };
  });
  const extra = d.extraCharges.reduce((a, c) => a + paise(c.amount), 0);
  const extraDiscount = paise(d.discountAmount);
  const before = taxable + cgst + sgst + igst + extra - extraDiscount;
  const rounded = d.roundOff ? Math.round(before / 100) * 100 : before;
  return { lines, gross, discount, taxable, cgst, sgst, igst, extra, extraDiscount, roundOff: rounded - before, total: Math.max(0, rounded) };
};

module.exports = {
  FREE_LIMIT, MAX_LINES, MAX_BODY_BYTES, MAX_EDITS_AFTER_COUNT, TEMPLATES, GST_MODES,
  normalizeEmail, emailKey, Invalid, cleanInvoice, missingForDownload, totals,
};
