const express = require("express");
const router = express.Router();
const DealController = require("../controllers/dealController");
const authMiddleware = require("../middleware/userMiddleware");

router.post("/deals", authMiddleware, DealController.createDeal);
router.get("/deals", authMiddleware, DealController.getDeals);
router.get("/deals/:deal_id", authMiddleware, DealController.getDealById);
router.put("/deals", authMiddleware, DealController.updateDeal);
router.patch("/deals/stage", authMiddleware, DealController.updateStage);
router.delete("/deals", authMiddleware, DealController.deleteDeal);

module.exports = router;
