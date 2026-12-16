const express = require("express");
const router = express.Router();
const CrmActivityController = require("../controllers/crmActivityController");
const authMiddleware = require("../middleware/userMiddleware");

router.get("/timeline", authMiddleware, CrmActivityController.getTimeline);
router.post("/activities", authMiddleware, CrmActivityController.createActivity);
router.patch("/activities/complete", authMiddleware, CrmActivityController.completeTask);
router.delete("/activities", authMiddleware, CrmActivityController.deleteActivity);

module.exports = router;
