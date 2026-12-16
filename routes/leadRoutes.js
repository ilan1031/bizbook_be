const express = require("express");
const multer = require("multer");
const router = express.Router();
const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (/\.csv$/i.test(file.originalname)) return cb(null, true);
    const err = new Error("Upload a .csv file.");
    err.status = 400;
    return cb(err);
  },
});
const LeadController = require("../controllers/leadController");
const authMiddleware = require("../middleware/userMiddleware");

router.post("/leads", authMiddleware, LeadController.createLead);
router.get("/leads", authMiddleware, LeadController.getLeads);
router.get("/leads/:lead_id", authMiddleware, LeadController.getLeadById);
router.put("/leads", authMiddleware, LeadController.updateLead);
router.delete("/leads", authMiddleware, LeadController.deleteLead);

router.post("/leads/import/contacts", authMiddleware, LeadController.importFromContacts);
router.post("/leads/import/csv", authMiddleware, csvUpload.single("file"), LeadController.bulkImportLeads);
router.post("/leads/:lead_id/convert", authMiddleware, (req, res) => {
  req.body.lead_id = req.params.lead_id;
  return LeadController.convertLead(req, res);
});

module.exports = router;
