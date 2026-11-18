// Database operators and prototype keys have no business in a request. A field
// named "$ne" or "$where" (in the body, the query string or the path) is how a
// caller turns a plain value into a database instruction, e.g. a password of
// {"$ne": null}. Every such request is refused before any handler sees it.
const MAX_DEPTH = 12;

const bad = (value, depth = 0) => {
  if (value === null || typeof value !== "object") return false;
  if (depth > MAX_DEPTH) return true;
  for (const key of Object.keys(value)) {
    if (key.startsWith("$") || key === "__proto__" || key === "constructor" || key === "prototype") return true;
    if (bad(value[key], depth + 1)) return true;
  }
  return false;
};

module.exports = (req, res, next) => {
  if (bad(req.body) || bad(req.query) || bad(req.params)) {
    return res.status(400).json({ status: false, success: false, message: "The request has a field name that isn't allowed." });
  }
  return next();
};
