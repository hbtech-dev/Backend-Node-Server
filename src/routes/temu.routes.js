const express = require('express');
const temuController = require('../controllers/temu.controller');
const auth = require('../middlewares/auth');

const router = express.Router();

router.get('/health', temuController.getHealth);
router.get('/products', temuController.searchProducts);
router.get('/products/:id', temuController.getProductById);
router.get('/categories', temuController.getCategories);

// OAuth 2.0 Flow — Public Commercial App
router.get('/oauth-url', auth, temuController.getTemuOAuthUrl);       // Frontend calls this to get redirect URL
router.get('/oauth-callback', temuController.handleTemuOAuthCallback); // Temu redirects here (PUBLIC — no auth)
router.get('/callback', temuController.handleTemuOAuthCallback);       // Alias for Temu developer console Redirect URL

// Authenticated User Temu Store & Order Routes
router.get('/status', auth, temuController.getTemuStatus);
router.post('/check-shops-health', auth, temuController.checkTemuShopsHealth);
router.patch('/shops/:shopId', auth, temuController.updateTemuShopMeta);
router.get('/carriers', auth, temuController.getTemuCarriers);
router.post('/test-api', auth, temuController.testTemuApi);
router.post('/connect', auth, temuController.connectTemu);
router.post('/disconnect', auth, temuController.disconnectTemu);
router.post('/sync-orders', auth, temuController.syncTemuOrders);
router.post('/orders/sync-carrier-status', auth, temuController.syncActivityCarriers);
router.get('/orders', auth, temuController.getUserTemuOrders);
router.post('/orders/:orderNum/upload-tracking', auth, temuController.uploadOrderTrackingManually);
router.get('/debug-order/:orderSn', auth, temuController.debugTemuOrder);
router.get('/orders/:orderNum/fetch-tracking', auth, temuController.fetchOrderTracking);
router.get('/orders/:orderNum/delivery-status', auth, temuController.getOrderDeliveryStatus);

// Returns & Performance Fulfillment Issues Routes
router.post('/returns/sync-all', auth, temuController.syncAllRegionalReturns);
router.get('/returns', auth, temuController.getUserTemuReturns);
router.post('/returns/:id/resolve', auth, temuController.resolveTemuReturn);
router.post('/fulfillment-issues/sync', auth, temuController.syncTemuFulfillmentIssues);
router.get('/fulfillment-issues', auth, temuController.getUserTemuFulfillmentIssues);
router.post('/fulfillment-issues/bot/run', auth, temuController.runFulfillmentBot);
router.post('/fulfillment-issues/:id/resolve', auth, temuController.resolveTemuFulfillmentIssue);
router.post('/fulfillment-issues/:id/fetch-tracking', auth, temuController.fetchFulfillmentIssueTracking);
router.post('/fulfillment-issues/:id/generate-appeal', auth, temuController.generateFulfillmentAppeal);

// Puppeteer Return Bot Routes
router.post('/returns/bot/run', auth, temuController.runTemuReturnBot);
router.get('/returns/bot/status', auth, temuController.getTemuReturnBotStatus);
router.post('/returns/bot/toggle', auth, temuController.toggleTemuReturnBot);
router.post('/returns/bot/gemini-key', auth, temuController.setTemuReturnBotGeminiKey);
router.post('/returns/bot/screenshot', auth, temuController.captureTemuReturnScreenshot);

module.exports = router;
