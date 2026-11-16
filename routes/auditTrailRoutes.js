const express = require("express");
const authMiddleware = require("../middleware/userMiddleware");
const audit = require("../controllers/auditTrailController");
const router = express.Router();

// Page permission "auditTrail" (helpers/rbac.js): view only.
router.get("/audit-trail/verify", authMiddleware, audit.verify.bind(audit));
router.get("/audit-trail", authMiddleware, audit.list.bind(audit));

module.exports = router;
