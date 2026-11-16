const express = require("express");
const authMiddleware = require("../middleware/userMiddleware");
const cheques = require("../controllers/chequeController");
const late = require("../controllers/lateInterestController");
const eway = require("../controllers/ewayBillController");
const router = express.Router();

// Page permissions (helpers/rbac.js): "cheques" (view, create, edit, delete),
// "lateInterest" (view), "ewayBills" (view, edit).
router.get("/cheques", authMiddleware, cheques.list.bind(cheques));
router.post("/cheques", authMiddleware, cheques.create.bind(cheques));
router.patch("/cheques/:id", authMiddleware, cheques.update.bind(cheques));
router.delete("/cheques/:id", authMiddleware, cheques.remove.bind(cheques));

router.get("/receivables/late-interest", authMiddleware, late.report.bind(late));

router.get("/eway-bills/export", authMiddleware, eway.exportFile.bind(eway));
router.get("/eway-bills", authMiddleware, eway.list.bind(eway));
router.put("/eway-bills/:invoice_id", authMiddleware, eway.save.bind(eway));

module.exports = router;
