// GET /files/link?path=invoice/a.png  ->  { url } a short-lived link to that file.
const fileLinks = require("../helpers/fileLinks");

exports.link = (req, res) => {
  const rel = fileLinks.relOf(req.query.path);
  if (!rel || !fileLinks.exists(rel)) return res.status(404).json({ status: false, success: false, message: "File not found" });
  const { url, exp } = fileLinks.sign(rel);
  return res.json({ status: true, data: { url, expires_at: new Date(exp * 1000).toISOString() } });
};
