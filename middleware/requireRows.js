// Import routes take a list of rows. Anything else, or a list that is too long, is refused up front.
const MAX_ROWS = 5000;
module.exports = (req, res, next) => {
  const rows = req.body;
  if (!Array.isArray(rows) || rows.length === 0) return res.status(400).json({ status: false, success: false, message: "Send the rows to import as a list." });
  if (rows.length > MAX_ROWS) return res.status(400).json({ status: false, success: false, message: `Import at most ${MAX_ROWS} rows at a time.` });
  if (rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) return res.status(400).json({ status: false, success: false, message: "Every row must be an object." });
  return next();
};
