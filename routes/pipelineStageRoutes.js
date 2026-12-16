const express = require("express");
const router = express.Router();
const PipelineStageController = require("../controllers/pipelineStageController");
const authMiddleware = require("../middleware/userMiddleware");

router.get("/pipeline-stages", authMiddleware, PipelineStageController.getStages);
router.post("/pipeline-stages", authMiddleware, PipelineStageController.createStage);
router.put("/pipeline-stages", authMiddleware, PipelineStageController.updateStage);
router.delete("/pipeline-stages", authMiddleware, PipelineStageController.deleteStage);

module.exports = router;
