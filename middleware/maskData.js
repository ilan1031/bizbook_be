// Personal and bank details are masked by the server, not hidden by the screen.
// Whoever the rules say may not see them (a team member whose role lacks the
// "See full personal & bank details" permission, or an API key) gets the values
// with all but the last few characters replaced, so the full values never leave
// the server. The organisation's owner and the superadmin see everything.
//
// A masked value can come back in a form that was loaded and saved again. Such
// a field is dropped from what is saved, so a mask never overwrites the real value.
const MASK = "•";

const KEEP = new Map([
  ["pan", 4], ["pan_number", 4], ["pan_no", 4],
  ["aadhaar", 4], ["aadhaar_number", 4], ["aadhar", 4], ["aadhar_number", 4],
  ["account_number", 4], ["account_no", 4], ["bank_account_number", 4], ["bank_account", 4],
  ["upi_id", 3],
  ["phone", 3], ["phone_formatted", 3], ["mobile", 3], ["mobile_formatted", 3], ["work_phone", 3], ["phone_number", 3], ["mobile_number", 3],
]);
const MAX_DEPTH = 12;

const maskValue = (value, keep = 4) => {
  if (value === null || value === undefined || value === "") return value;
  const s = String(value);
  if (s.length <= keep) return MASK.repeat(s.length);
  return MASK.repeat(Math.min(s.length - keep, 8)) + s.slice(-keep);
};

const maskDeep = (value, depth = 0) => {
  if (depth > MAX_DEPTH || value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (typeof value.toJSON === "function") value = value.toJSON();
  // An id turns into a string here: keep it, don't take it apart letter by letter.
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const keep = KEEP.get(k.toLowerCase());
    if (keep !== undefined && (typeof v === "string" || typeof v === "number")) out[k] = maskValue(v, keep);
    else out[k] = maskDeep(v, depth + 1);
  }
  return out;
};

const dropMasked = (value, depth = 0) => {
  if (depth > MAX_DEPTH || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) return value.forEach((v) => dropMasked(v, depth + 1));
  for (const k of Object.keys(value)) {
    if (KEEP.has(k.toLowerCase()) && typeof value[k] === "string" && value[k].includes(MASK)) delete value[k];
    else dropMasked(value[k], depth + 1);
  }
};

// Mounted for the whole API. The sign-in step (which runs later, per route) sets
// res.locals.mask; it is read when the answer is sent.
const middleware = (req, res, next) => {
  dropMasked(req.body);
  const json = res.json.bind(res);
  res.json = (body) => json(res.locals.mask ? maskDeep(body) : body);
  next();
};

module.exports = { middleware, maskValue, maskDeep, dropMasked, MASK };
