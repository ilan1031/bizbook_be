// GET /files/link?path=invoice/a.png  ->  { url } a short-lived link to that file,
// made only for the business that uploaded it (or the superadmin).
const fileLinks = require("../helpers/fileLinks");
const fileStore = require("../helpers/fileStore");

exports.link = async (req, res) => {
  try {
    const rel = fileLinks.relOf(req.query.path);
    if (!rel) return res.status(404).json({ status: false, success: false, message: "File not found" });
    const onDisk = fileLinks.exists(rel);
    const remote = !onDisk && fileStore.configured() ? fileStore.remoteUrl(rel) : null;
    if (!onDisk && !remote) return res.status(404).json({ status: false, success: false, message: "File not found" });
    if (!res.locals.is_superadmin && !(await fileStore.ownedBy(rel, res.locals.user_id))) {
      return res.status(404).json({ status: false, success: false, message: "File not found" });
    }
    if (remote) return res.json({ status: true, data: { url: remote, expires_at: new Date(Date.now() + 600000).toISOString() } });
    const { url, exp } = fileLinks.sign(rel);
    return res.json({ status: true, data: { url, expires_at: new Date(exp * 1000).toISOString() } });
  } catch (error) {
    console.error("file link error", error);
    return res.status(500).json({ status: false, success: false, message: "Couldn't open the file" });
  }
};
