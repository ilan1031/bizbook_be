// A server started for real customers must be configured properly. Run at boot:
// in production, anything on this list that's missing or weak stops the server
// with a message that says what to set, instead of running half-safe.
const problems = (env = process.env) => {
  if (env.NODE_ENV !== "production") return [];
  const out = [];
  if (!env.DB_Coll) out.push("DB_Coll (the MongoDB connection string) is not set");
  else if (/localhost|127\.0\.0\.1/.test(env.DB_Coll)) out.push("DB_Coll points at a local database");
  if ((env.JWT_SECRET || "").length < 32) out.push("JWT_SECRET must be at least 32 random characters");
  const origins = String(env.FRONTEND_URL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!origins.length) out.push("FRONTEND_URL (the website's address) is not set, so no browser could use the API");
  if (origins.some((o) => !/^https:\/\//.test(o))) out.push("FRONTEND_URL must use https://");
  if (!env.TRUST_PROXY && !env.RENDER) out.push("TRUST_PROXY is not set: behind a proxy every request would look like one address");
  if (env.SUPERADMIN_PASSWORD && (env.SUPERADMIN_PASSWORD.length < 12 || !/[A-Z]/.test(env.SUPERADMIN_PASSWORD) || !/[a-z]/.test(env.SUPERADMIN_PASSWORD) || !/\d/.test(env.SUPERADMIN_PASSWORD) || !/[^A-Za-z0-9]/.test(env.SUPERADMIN_PASSWORD))) {
    out.push("SUPERADMIN_PASSWORD must be at least 12 characters with upper and lower case, a number and a symbol");
  }
  if (env.LOGIN_OTP_ENABLED !== "true") out.push("LOGIN_OTP_ENABLED must be true: sign-in codes protect every account");
  return out;
};

const enforce = (env = process.env) => {
  const list = problems(env);
  if (!list.length) return;
  console.error("FATAL: this server isn't safe to run in production:\n - " + list.join("\n - "));
  process.exit(1);
};

module.exports = { problems, enforce };
