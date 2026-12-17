// Removes a free-invoice account and its invoices on request (privacy erasure).
// The used-email registry row stays, so signing up again can't bring the free invoices back.
//   node scripts/freeInvoiceErase.js person@example.com
//   node scripts/freeInvoiceErase.js --inactive-months 12      (lists accounts idle that long; add --apply to remove them)
require("dotenv").config();
const mongoose = require("mongoose");
require("../model/freeInvoiceModels");
const { FreeInvoiceAccount, FreeInvoice } = require("../model/freeInvoiceModels");

(async () => {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const monthsAt = args.indexOf("--inactive-months");
  await mongoose.connect(process.env.DB_Coll);
  let accounts = [];
  if (monthsAt >= 0) {
    const months = Math.max(1, parseInt(args[monthsAt + 1], 10) || 12);
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - months);
    accounts = await FreeInvoiceAccount.find({ $or: [{ last_login_at: { $lt: cutoff } }, { last_login_at: null, created_at: { $lt: cutoff } }] }).select("email").lean();
    if (!apply) {
      console.log(`${accounts.length} account(s) idle for ${months}+ months (add --apply to remove them).`);
      return;
    }
  } else if (args[0] && !args[0].startsWith("--")) {
    accounts = await FreeInvoiceAccount.find({ email: args[0].trim().toLowerCase() }).select("email").lean();
  } else {
    console.log("Usage: node scripts/freeInvoiceErase.js <email> | --inactive-months N [--apply]");
    return;
  }
  for (const a of accounts) {
    const inv = await FreeInvoice.deleteMany({ account: a._id });
    await FreeInvoiceAccount.deleteOne({ _id: a._id });
    console.log(`Removed one account and ${inv.deletedCount} invoice(s).`);
  }
  if (!accounts.length) console.log("No matching account.");
})()
  .catch((e) => {
    console.error("Failed:", e.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
