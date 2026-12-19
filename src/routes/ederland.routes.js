const express = require('express');
const ederlandController = require('../controllers/ederland.controller');
const auth = require('../middlewares/auth');

const router = express.Router();

// Public webhook pushed from Eder-Land.de on new paid retail order (authenticated via x-ederapp-api-key)
router.post('/webhook', ederlandController.handleWebhook);

// Protected EderApp user routes
router.get('/status', auth, ederlandController.getStatus);
router.post('/test', auth, ederlandController.testConnection);
router.post('/connect', auth, ederlandController.connectStore);
router.post('/disconnect', auth, ederlandController.disconnectStore);
router.post('/sync', auth, ederlandController.syncOrders);
router.post('/upload-tracking/:id', auth, ederlandController.uploadTracking);

module.exports = router;
