const express = require('express');
const euComplianceController = require('../controllers/euCompliance.controller');
const auth = require('../middlewares/auth');

const router = express.Router();

router.use(auth);

router.get('/listings', euComplianceController.getListings);
router.post('/listings', euComplianceController.createListing);
router.patch('/listings/:id', euComplianceController.updateListing);
router.delete('/listings/:id', euComplianceController.deleteListing);

router.post('/sync', euComplianceController.syncListings);
router.post('/listings/:id/ai-suggest', euComplianceController.generateAiFix);

router.get('/history', euComplianceController.getIssueHistory);
router.get('/reports', euComplianceController.getDailyReports);
router.post('/reports/generate', euComplianceController.triggerDailyReport);
router.get('/alerts', euComplianceController.getAlerts);
router.get('/email-settings', euComplianceController.getEmailSettings);
router.put('/email-settings', euComplianceController.updateEmailSettings);
router.post('/email-settings/test', euComplianceController.sendTestComplianceEmail);
router.get('/debug-probe', euComplianceController.debugProbe);

module.exports = router;
