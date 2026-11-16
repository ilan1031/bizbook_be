const express = require("express");
const authMiddleware = require("../middleware/userMiddleware");
const reminders = require("../controllers/paymentReminderController");
const autoReminders = require("../controllers/autoReminderController");
const router = express.Router();

// Page permission "paymentReminders" (helpers/rbac.js): view lists and reads the
// history, create sends reminders.
router.get("/reminders", authMiddleware, reminders.list.bind(reminders));
router.get("/reminders/log", authMiddleware, reminders.log.bind(reminders));
router.get("/reminders/auto", authMiddleware, autoReminders.get.bind(autoReminders));
router.put("/reminders/auto", authMiddleware, autoReminders.save.bind(autoReminders));
router.post("/reminders/auto/run", authMiddleware, autoReminders.run.bind(autoReminders));
router.post("/reminders/send", authMiddleware, reminders.send.bind(reminders));

module.exports = router;
