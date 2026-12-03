const express = require("express");
const router = express.Router();
const authMiddleware = require("../middleware/userMiddleware");
const units = require("../controllers/unitController");

router.get("/units", authMiddleware, units.list);
router.post("/units", authMiddleware, units.create);
router.delete("/units/:id", authMiddleware, units.remove);

module.exports = router;
