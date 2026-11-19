// Where uploaded files live, and who owns them.
//   - With ImageKit configured, an uploaded file is moved there as a PRIVATE file
//     right after it is received, and the copy on the server's disk is removed (the
//     disk is wiped on every deploy on most hosts). Without it, files stay on disk.
//   - The business that uploaded a file is recorded, so a link to it is made only
//     for that business. Files uploaded before this was recorded are matched to
//     their owner by the record that mentions them.
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const fileLinks = require("./fileLinks");

const ownerSchema = new mongoose.Schema(
  { rel: { type: String, required: true, unique: true }, admin_id: { type: String, required: true }, at: { type: Date, default: Date.now } },
  { versionKey: false }
);
const FileOwner = mongoose.models.FileOwner || mongoose.model("FileOwner", ownerSchema);

let injected = null;
const configured = () => Boolean(process.env.IMAGEKIT_PUBLIC_KEY && process.env.IMAGEKIT_PRIVATE_KEY && process.env.IMAGEKIT_URL_ENDPOINT);
const client = () => injected || (configured() ? require("./imageKit") : null);
const useClient = (c) => {
  injected = c;
};
const remotePath = (rel) => `/bizbooks/uploads/${rel}`;

const relOfDiskPath = (p) => {
  const rel = path.relative(fileLinks.ROOT, path.resolve(p)).split(path.sep).join("/");
  return rel && !rel.startsWith("..") ? rel : null;
};

// Called for every file multer has just written to disk.
const received = async (req, info) => {
  const rel = relOfDiskPath(info.path);
  const owner = req?.res?.locals?.user_id;
  if (!rel) return;
  if (owner) await FileOwner.updateOne({ rel }, { $setOnInsert: { admin_id: String(owner) } }, { upsert: true }).catch(() => {});
  const ik = client();
  if (!ik) return;
  try {
    await ik.upload({
      file: fs.readFileSync(info.path),
      fileName: path.basename(rel),
      folder: path.posix.dirname(remotePath(rel)),
      useUniqueFileName: false,
      isPrivateFile: true,
    });
    fs.unlinkSync(info.path);
  } catch (error) {
    // Keep the local copy: the file is still served, and nothing is lost.
    console.error("ImageKit upload failed, keeping the file on disk:", error?.message || error);
  }
};

// A short-lived link to the copy at ImageKit, or null when it isn't configured.
const remoteUrl = (rel, seconds = 600) => {
  const ik = client();
  return ik ? ik.url({ path: remotePath(rel), signed: true, expireSeconds: seconds }) : null;
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Does `userId` own this file? Recorded owner first; otherwise whichever record mentions it.
const ownedBy = async (rel, userId) => {
  const row = await FileOwner.findOne({ rel }).lean();
  if (row) return row.admin_id === String(userId);
  const name = path.posix.basename(rel);
  const ids = [String(userId)];
  if (mongoose.isValidObjectId(userId)) ids.push(new mongoose.Types.ObjectId(String(userId)));
  for (const modelName of mongoose.modelNames()) {
    const model = mongoose.model(modelName);
    if (!model.schema.path("documents") && !model.schema.path("documents.filename")) continue;
    const hit = await model.collection.findOne(
      { admin_id: { $in: ids }, $or: [{ documents: name }, { "documents.filename": name }, { "documents.path": { $regex: `${escapeRe(name)}$` } }] },
      { projection: { _id: 1 } }
    );
    if (hit) return true;
  }
  return false;
};

module.exports = { received, remoteUrl, ownedBy, useClient, configured, FileOwner };
