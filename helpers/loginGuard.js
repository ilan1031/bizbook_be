// Locks a sign-in name after repeated wrong passwords, whether or not the account
// exists (so the lock reveals nothing about which accounts do). The count lives in
// the database, so it holds across servers and restarts, and ages out on its own.
//   LOGIN_LOCK_MAX      wrong passwords before the lock (default 5)
//   LOGIN_LOCK_MINUTES  how long the lock and the counting window last (default 15)
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    count: { type: Number, default: 0 },
    locked_until: { type: Date, default: null },
    expires_at: { type: Date, required: true },
  },
  { versionKey: false }
);
schema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
const Attempt = mongoose.models.LoginAttempt || mongoose.model("LoginAttempt", schema);

const max = () => Math.max(1, parseInt(process.env.LOGIN_LOCK_MAX, 10) || 5);
const minutes = () => Math.max(1, parseInt(process.env.LOGIN_LOCK_MINUTES, 10) || 15);
const keyOf = (kind, name) => `${kind}:${String(name || "").trim().toLowerCase().slice(0, 120)}`;

// Minutes left on the lock, or 0.
const lockedFor = async (kind, name) => {
  const row = await Attempt.findOne({ key: keyOf(kind, name) }).lean();
  if (!row?.locked_until || row.locked_until <= new Date()) return 0;
  return Math.max(1, Math.ceil((row.locked_until.getTime() - Date.now()) / 60000));
};

const failed = async (kind, name) => {
  const window = minutes() * 60000;
  const key = keyOf(kind, name);
  const row = await Attempt.findOneAndUpdate(
    { key },
    { $inc: { count: 1 }, $setOnInsert: { expires_at: new Date(Date.now() + window) } },
    { upsert: true, new: true }
  ).lean();
  if (row.count >= max() && !row.locked_until) {
    await Attempt.updateOne({ key }, { $set: { locked_until: new Date(Date.now() + window), expires_at: new Date(Date.now() + window) } });
  }
};

const cleared = (kind, name) => Attempt.deleteOne({ key: keyOf(kind, name) });

module.exports = { lockedFor, failed, cleared };
