const express = require("express");
const authMiddleware = require("../middleware/userMiddleware");
const periodLock = require("../helpers/periodLock");
const cf = require("../controllers/customFieldController");
const ap = require("../controllers/approvalController");
const rt = require("../controllers/retainerController");
const cc = require("../controllers/costCentreController");
const ak = require("../controllers/apiKeyController");
const wh = require("../controllers/webhookController");
const st = require("../controllers/statementController");
const cl = require("../controllers/creditLimitController");
const pr = require("../controllers/payrollController");
const ei = require("../controllers/eInvoiceController");
const co = require("../controllers/consolidatedController");
const tm = require("../controllers/timeController");
const mf = require("../controllers/manufacturingController");
const br = require("../controllers/bankRuleController");
const pl = require("../controllers/priceListController");
const rj = require("../controllers/recurringJournalController");
const dr = require("../controllers/deferredRevenueController");
const ec = require("../controllers/expenseClaimController");
const fileLink = require("../controllers/fileLinkController");
const privacy = require("../controllers/privacyController");
const tour = require("../controllers/appTourController");
const router = express.Router();

// Page permissions (helpers/rbac.js): "customFields" (view, create, edit, delete, fill),
// "approvals" (view, create = ask, approve, edit = rules), "retainers" (view, create, edit, delete).
router.get("/custom-fields/definitions", authMiddleware, cf.listDefs.bind(cf));
router.post("/custom-fields/definitions", authMiddleware, cf.createDef.bind(cf));
router.patch("/custom-fields/definitions/:id", authMiddleware, cf.updateDef.bind(cf));
router.delete("/custom-fields/definitions/:id", authMiddleware, cf.removeDef.bind(cf));
router.get("/custom-fields/values/:module/:record_id", authMiddleware, cf.getValues.bind(cf));
router.put("/custom-fields/values/:module/:record_id", authMiddleware, cf.putValues.bind(cf));

router.get("/approvals/rules", authMiddleware, ap.listRules.bind(ap));
router.put("/approvals/rules/:module", authMiddleware, ap.saveRule.bind(ap));
router.get("/approvals/check", authMiddleware, ap.check.bind(ap));
router.get("/approvals", authMiddleware, ap.list.bind(ap));
router.post("/approvals", authMiddleware, ap.request.bind(ap));
router.post("/approvals/:id/decide", authMiddleware, ap.decide.bind(ap));
router.delete("/approvals/:id", authMiddleware, ap.withdraw.bind(ap));

router.get("/retainers", authMiddleware, rt.list.bind(rt));
router.get("/retainers/:number", authMiddleware, rt.get.bind(rt));
router.post("/retainers", authMiddleware, periodLock.guard("retainer"), rt.create.bind(rt));
router.post("/retainers/:number/payments", authMiddleware, periodLock.guard("retainer"), rt.receive.bind(rt));
router.post("/retainers/:number/apply", authMiddleware, periodLock.guard("retainer"), rt.apply.bind(rt));
router.post("/retainers/:number/void", authMiddleware, rt.void.bind(rt));

router.get("/cost-centres/report", authMiddleware, cc.report.bind(cc));
router.get("/cost-centres/assignment", authMiddleware, cc.assignment.bind(cc));
router.put("/cost-centres/assign", authMiddleware, cc.assign.bind(cc));
router.get("/cost-centres", authMiddleware, cc.list.bind(cc));
router.post("/cost-centres", authMiddleware, cc.create.bind(cc));
router.patch("/cost-centres/:id", authMiddleware, cc.update.bind(cc));
router.delete("/cost-centres/:id", authMiddleware, cc.remove.bind(cc));

router.get("/api-keys", authMiddleware, ak.list.bind(ak));
router.post("/api-keys", authMiddleware, ak.create.bind(ak));
router.delete("/api-keys/:id", authMiddleware, ak.revoke.bind(ak));

router.get("/webhooks", authMiddleware, wh.list.bind(wh));
router.post("/webhooks", authMiddleware, wh.create.bind(wh));
router.patch("/webhooks/:id", authMiddleware, wh.update.bind(wh));
router.delete("/webhooks/:id", authMiddleware, wh.remove.bind(wh));
router.post("/webhooks/:id/test", authMiddleware, wh.test.bind(wh));
router.get("/webhooks/:id/deliveries", authMiddleware, wh.deliveries.bind(wh));

router.get("/statements/customer/:customer_id", authMiddleware, st.customer.bind(st));
router.post("/statements/customer/:customer_id/email", authMiddleware, st.emailCustomer.bind(st));
router.get("/statements/vendor/:vendor_id", authMiddleware, st.vendor.bind(st));

router.get("/credit-limits/check", authMiddleware, cl.check.bind(cl));
router.get("/credit-limits", authMiddleware, cl.list.bind(cl));
router.put("/credit-limits/:customer_id", authMiddleware, cl.set.bind(cl));

router.get("/payroll/staff", authMiddleware, pr.listStaff.bind(pr));
router.post("/payroll/staff", authMiddleware, pr.createStaff.bind(pr));
router.patch("/payroll/staff/:id", authMiddleware, pr.updateStaff.bind(pr));
router.delete("/payroll/staff/:id", authMiddleware, pr.removeStaff.bind(pr));
router.get("/payroll/runs", authMiddleware, pr.listRuns.bind(pr));
router.post("/payroll/runs", authMiddleware, pr.makeRun.bind(pr));
router.get("/payroll/runs/:month", authMiddleware, pr.getRun.bind(pr));
router.post("/payroll/runs/:month/finalize", authMiddleware, pr.finalize.bind(pr));
router.delete("/payroll/runs/:month", authMiddleware, pr.removeRun.bind(pr));

router.get("/einvoice/export", authMiddleware, ei.exportFile.bind(ei));
router.get("/einvoice", authMiddleware, ei.list.bind(ei));

router.get("/consolidated/summary", authMiddleware, co.summary.bind(co));

router.get("/time/projects", authMiddleware, tm.listProjects.bind(tm));
router.post("/time/projects", authMiddleware, tm.createProject.bind(tm));
router.patch("/time/projects/:id", authMiddleware, tm.updateProject.bind(tm));
router.delete("/time/projects/:id", authMiddleware, tm.removeProject.bind(tm));
router.get("/time/entries", authMiddleware, tm.listEntries.bind(tm));
router.post("/time/entries", authMiddleware, tm.logTime.bind(tm));
router.patch("/time/entries/:id", authMiddleware, tm.editTime.bind(tm));
router.delete("/time/entries/:id", authMiddleware, tm.removeTime.bind(tm));
router.post("/time/bill", authMiddleware, tm.markBilled.bind(tm));

router.get("/manufacturing/items", authMiddleware, mf.items.bind(mf));
router.get("/manufacturing/boms", authMiddleware, mf.listBoms.bind(mf));
router.post("/manufacturing/boms", authMiddleware, mf.createBom.bind(mf));
router.patch("/manufacturing/boms/:id", authMiddleware, mf.updateBom.bind(mf));
router.delete("/manufacturing/boms/:id", authMiddleware, mf.removeBom.bind(mf));
router.post("/manufacturing/boms/:id/build", authMiddleware, periodLock.guard("assembly"), mf.build.bind(mf));
router.get("/manufacturing/assemblies", authMiddleware, mf.listAssemblies.bind(mf));
router.delete("/manufacturing/assemblies/:id", authMiddleware, mf.undo.bind(mf));

router.get("/bank-rules", authMiddleware, br.list.bind(br));
router.post("/bank-rules/apply", authMiddleware, periodLock.guard("bankRule"), br.apply.bind(br));
router.post("/bank-rules", authMiddleware, br.create.bind(br));
router.patch("/bank-rules/:id", authMiddleware, br.update.bind(br));
router.delete("/bank-rules/:id", authMiddleware, br.remove.bind(br));

router.get("/price-lists/items", authMiddleware, pl.items.bind(pl));
router.get("/price-lists/rate", authMiddleware, pl.rate.bind(pl));
router.get("/price-lists", authMiddleware, pl.list.bind(pl));
router.post("/price-lists", authMiddleware, pl.create.bind(pl));
router.patch("/price-lists/:id", authMiddleware, pl.update.bind(pl));
router.put("/price-lists/:id/customers", authMiddleware, pl.setCustomers.bind(pl));
router.delete("/price-lists/:id", authMiddleware, pl.remove.bind(pl));

router.get("/recurring-journals", authMiddleware, rj.list.bind(rj));
router.post("/recurring-journals", authMiddleware, rj.create.bind(rj));
router.patch("/recurring-journals/:id", authMiddleware, rj.update.bind(rj));
router.post("/recurring-journals/:id/run", authMiddleware, rj.runNow.bind(rj));
router.delete("/recurring-journals/:id", authMiddleware, rj.remove.bind(rj));

router.get("/deferred-revenue", authMiddleware, dr.list.bind(dr));
router.post("/deferred-revenue", authMiddleware, dr.create.bind(dr));
router.post("/deferred-revenue/:id/run", authMiddleware, dr.run.bind(dr));
router.post("/deferred-revenue/:id/cancel", authMiddleware, dr.cancel.bind(dr));
router.get("/files/link", authMiddleware, fileLink.link);
router.post("/privacy/requests", authMiddleware, privacy.create.bind(privacy));
router.get("/privacy/requests", authMiddleware, privacy.mine.bind(privacy));
router.get("/privacy/export", authMiddleware, privacy.export.bind(privacy));
router.get("/app-tour", authMiddleware, tour.get.bind(tour));
router.post("/app-tour/seen", authMiddleware, tour.seen.bind(tour));
router.post("/app-tour/replay", authMiddleware, tour.replay.bind(tour));
router.get("/expense-claims", authMiddleware, ec.list.bind(ec));
router.post("/expense-claims", authMiddleware, ec.create.bind(ec));
for (const act of ["approve", "reject", "pay", "cancel"]) router.post(`/expense-claims/:id/${act}`, authMiddleware, ec[act].bind(ec));

module.exports = router;
