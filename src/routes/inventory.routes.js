const express = require('express');
const inventoryController = require('../controllers/inventory.controller');
const printedPackController = require('../controllers/printedPack.controller');
const auth = require('../middlewares/auth');

const router = express.Router();

// Public unauthenticated route for globally scannable QR codes (supports both GET and POST)
router.get('/public/:code', inventoryController.getPublicItemByCode);
router.post('/public/:code', inventoryController.getPublicItemByCode);
router.post('/public/:code/scan', inventoryController.getPublicItemByCode);

// Require authentication for all inventory management routes
router.use(auth);

router.get('/', inventoryController.getAllInventory);
router.get('/scan-logs', inventoryController.getScanLogs);
router.get('/scan-logs/stats', inventoryController.getScanStats);
router.get('/sales-stats', inventoryController.getPrintedSalesStats);
router.get('/sales-forecast', inventoryController.getPrintedSalesForecast);
router.get('/sku-suggestions', inventoryController.getOrderSkuSuggestions);
router.post('/sync-from-orders', inventoryController.syncProductsFromOrders);
router.post('/verify-order-sku', inventoryController.verifyOrderBySku);
router.get('/scan-count/logs', inventoryController.getStaticSkuScanLogs);
router.post('/scan-count', inventoryController.scanStaticSkuCount);
router.post('/:id/scan-count/undo', inventoryController.undoLastStaticSkuScan);
router.post('/:id/scan-count/reset', inventoryController.resetStaticSkuBatch);
router.post('/', inventoryController.createInventoryItem);
router.post('/scan-barcode', inventoryController.scanRfidTag);
router.post('/scan-rfid', inventoryController.scanRfidTag);
router.post('/bulk-scan', inventoryController.bulkScanRfid);
router.post('/verify-order', inventoryController.verifyOrderPick);
router.post('/reconcile-audit', inventoryController.reconcileAudit);
router.post('/printed-pack/scan', printedPackController.scanPrintedOrderItem);
router.post('/printed-pack/reset', printedPackController.resetPrintedOrderPack);
router.get('/inbound-shipments', printedPackController.getInboundShipments);
router.post('/inbound-shipments', printedPackController.createInboundShipment);
router.post('/inbound-shipments/sync-all', printedPackController.syncAllInboundTracking);
router.post('/inbound-shipments/:id/sync-tracking', printedPackController.syncInboundShipmentTracking);
router.put('/inbound-shipments/:id', printedPackController.updateInboundShipment);
router.post('/inbound-shipments/:id/receive-stock', printedPackController.receiveInboundShipmentStock);
router.delete('/inbound-shipments/:id', printedPackController.deleteInboundShipment);
router.get('/:id/history', inventoryController.getItemHistory);
router.get('/:id', inventoryController.getInventoryItemById);
router.post('/bulk-import', inventoryController.bulkImportInventory);
router.put('/:id', inventoryController.updateInventoryItem);
router.patch('/:id/stock', inventoryController.adjustStock);
router.delete('/:id', inventoryController.deleteInventoryItem);

module.exports = router;
