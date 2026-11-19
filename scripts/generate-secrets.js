#!/usr/bin/env node
// Prints fresh values for the secrets a production server needs. Nothing is written
// anywhere: copy each value into the host's secret store (Render > Environment),
// never into a file in the repository or a chat message.
//   node scripts/generate-secrets.js
const crypto = require("crypto");

const pick = (chars, n) => Array.from(crypto.randomBytes(n), (b) => chars[b % chars.length]);
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const password = () =>
  shuffle([...pick("ABCDEFGHJKLMNPQRSTUVWXYZ", 4), ...pick("abcdefghijkmnopqrstuvwxyz", 8), ...pick("23456789", 4), ...pick("!@#$%^&*-_=+", 4)]).join("");

console.log("JWT_SECRET=" + crypto.randomBytes(48).toString("base64url"));
console.log("SUPERADMIN_PASSWORD=" + password());
console.log("\nAlso set (from your own accounts): DB_Coll, FRONTEND_URL, SUPERADMIN_EMAIL, SUPERADMIN_MOBILE,");
console.log("BREVO_API_KEY + EMAIL_FROM_ADDRESS (your verified sender), IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY,");
console.log("IMAGEKIT_URL_ENDPOINT, and optionally ALERT_WEBHOOK_URL (a Slack/Discord/Teams incoming webhook).");
console.log("Changing JWT_SECRET signs everyone out. Rotate the superadmin password after the first sign-in.");
