const test = require("node:test");
const assert = require("node:assert/strict");
const { problems } = require("../../helpers/productionCheck");

const good = { NODE_ENV: "production", DB_Coll: "mongodb+srv://u:p@cluster.example.net/bizbooks", JWT_SECRET: "x".repeat(40), FRONTEND_URL: "https://app.example.com", TRUST_PROXY: "1", LOGIN_OTP_ENABLED: "true", SUPERADMIN_PASSWORD: "Str0ng!Passphrase" };

test("a properly configured production server passes", () => assert.deepEqual(problems(good), []));
test("other environments are not checked", () => assert.deepEqual(problems({ NODE_ENV: "development" }), []));
test("each weak setting is named", () => {
  const has = (env, re) => assert.ok(problems({ ...good, ...env }).some((p) => re.test(p)), JSON.stringify(env));
  has({ DB_Coll: "" }, /DB_Coll/);
  has({ DB_Coll: "mongodb://localhost:27017/x" }, /local database/);
  has({ JWT_SECRET: "short" }, /JWT_SECRET/);
  has({ FRONTEND_URL: "" }, /FRONTEND_URL/);
  has({ FRONTEND_URL: "http://app.example.com" }, /https/);
  has({ TRUST_PROXY: "" }, /TRUST_PROXY/);
  has({ SUPERADMIN_PASSWORD: "password" }, /SUPERADMIN_PASSWORD/);
  has({ LOGIN_OTP_ENABLED: "false" }, /LOGIN_OTP_ENABLED/);
});
