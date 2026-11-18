const express = require("express");
const requireRows = require("../middleware/requireRows");
const router = express.Router();
const ImportController = require("../controllers/poImportController");
const authMiddleware = require("../middleware/userMiddleware");
// const { upload, uploadBills } = require("../helpers/multer");

/**
 * Routes for import functionality
 */

// Route for uploading a file and generating preview
// router.post(
//   "/preview",
//   authMiddleware,
//   uploadBills.single("file"),
//   ImportController.uploadFiles
// );
// Get collection keys (columns) for PO import
router.get("/get-column", authMiddleware, ImportController.sendCollecetionKeys);
// Import bills from uploaded file (PO)
router.post("/import-bills", authMiddleware, requireRows, ImportController.uploadBills);
// Import purchase order from uploaded file (PO)
router.post("/purchase-order", authMiddleware, requireRows, ImportController.uploadPurchaseOrder);
module.exports = router;
