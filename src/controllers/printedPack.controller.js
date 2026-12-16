const mongoose = require('mongoose');
const crypto = require('crypto');
const TemuOrder = require('../models/temuOrder.model');
const EbayOrder = require('../models/ebayOrder.model');
const InventoryItem = require('../models/inventoryItem.model');
const ProductScanLog = require('../models/productScanLog.model');
const InboundShipment = require('../models/inboundShipment.model');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

const getPackMultiplier = (variation = '') => {
  if (!variation || typeof variation !== 'string') return 1;
  const v = variation.trim();
  const m =
    v.match(/(?:pack\s*of\s*|packung\s*|pack\s*|set\s*of\s*)(\d+)/i) ||
    v.match(/(\d+)\s*(?:packs?|packung|er[- ]?pack|st[üu]ck|stk|pcs|set)\b/i);
  if (m && m[1]) {
    const num = parseInt(m[1], 10);
    if (!isNaN(num) && num > 0) return num;
  }
  return 1;
};

const calcPhysicalUnits = (qty, variation = '') => {
  const q = Math.max(1, Number(qty) || 1);
  const mult = getPackMultiplier(variation);
  if (mult <= 1) return q;
  if (q >= mult) return q;
  return q * mult;
};

const extractCleanScannedCode = (rawInput) => {
  const raw = String(rawInput || '').trim();
  if (!raw) return '';
  // Handle public QR URLs like https://www.ederapp.de/scan/603989074522566
  const urlMatch = raw.match(/\/scan\/([^/?#]+)/i);
  if (urlMatch && urlMatch[1]) {
    return decodeURIComponent(urlMatch[1]).trim();
  }
  return raw;
};

const buildExpectedPackItems = (order) => {
  if (Array.isArray(order.packedItems) && order.packedItems.length > 0) {
    return order.packedItems.map((it) => ({
      sku: String(it.sku || '').trim(),
      articleName: String(it.articleName || '').trim(),
      variation: String(it.variation || '').trim(),
      requiredQty: Math.max(1, Number(it.requiredQty) || 1),
      scannedQty: Math.max(0, Number(it.scannedQty) || 0),
      lastScannedAt: it.lastScannedAt || null
    }));
  }

  const sourceItems =
    Array.isArray(order.items) && order.items.length > 0
      ? order.items
      : [
          {
            sku: order.sku || '',
            articleName: order.articleName || 'Order Item',
            variation: order.variation || '',
            quantity: order.quantity || 1
          }
        ];

  // Merge duplicate SKUs in the same order into one clean line item
  const merged = [];
  for (const it of sourceItems) {
    const sku = String(it.sku || order.sku || '').trim();
    const articleName = String(it.articleName || order.articleName || 'Order Item').trim();
    const variation = String(it.variation || order.variation || '').trim();
    const units = calcPhysicalUnits(it.quantity, variation);
    const existing = merged.find(
      (m) => (sku && m.sku && m.sku.toLowerCase() === sku.toLowerCase()) || (!sku && m.articleName === articleName)
    );
    if (existing) {
      existing.requiredQty += units;
    } else {
      merged.push({
        sku,
        articleName,
        variation,
        requiredQty: units,
        scannedQty: 0,
        lastScannedAt: null
      });
    }
  }
  return merged;
};

const findUserOrder = async (userId, orderId, orderNum) => {
  const candidates = [];
  if (orderId && mongoose.Types.ObjectId.isValid(orderId)) {
    candidates.push({ _id: orderId });
  }
  const cleanNum = String(orderNum || '').trim();
  if (cleanNum) {
    const stripped = cleanNum.replace(/^PO-/i, '');
    candidates.push({ orderNum: cleanNum });
    candidates.push({ orderNum: stripped });
    candidates.push({ orderNum: `PO-${stripped}` });
    candidates.push({ temuOrderId: cleanNum });
    candidates.push({ temuOrderId: stripped });
  }
  if (candidates.length === 0) return null;

  let order = await TemuOrder.findOne({ user: userId, $or: candidates });
  if (order) return order;

  const ebayCandidates = [];
  if (orderId && mongoose.Types.ObjectId.isValid(orderId)) ebayCandidates.push({ _id: orderId });
  if (cleanNum) {
    ebayCandidates.push({ orderNum: cleanNum });
    ebayCandidates.push({ ebayOrderId: cleanNum });
  }
  if (ebayCandidates.length > 0) {
    order = await EbayOrder.findOne({ user: userId, $or: ebayCandidates });
  }
  return order;
};

/**
 * POST /api/v1/inventory/printed-pack/scan
 * Scan a product SKU barcode / QR code directly inside the Printed tab to verify & pack an order.
 */
exports.scanPrintedOrderItem = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const { orderId, orderNum, scannedCode, deductStock = true, scanFormat = 'BARCODE_QR' } = req.body;

  const cleanCode = extractCleanScannedCode(scannedCode);
  if (!cleanCode) {
    return next(new AppError('Scanned barcode or QR code is required.', 400));
  }

  const order = await findUserOrder(userId, orderId, orderNum);
  if (!order) {
    return next(new AppError('Order not found in your account.', 404));
  }

  const packItems = buildExpectedPackItems(order);

  // Look up matching InventoryItem by sku or 2D QR barcode (so scanning either static SKU or 2D QR barcode works!)
  const codeLower = cleanCode.toLowerCase();
  const invItem = await InventoryItem.findOne({
    user: userId,
    $or: [
      { sku: cleanCode },
      { barcode: cleanCode },
      { sku: new RegExp(`^${cleanCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
      { barcode: new RegExp(`^${cleanCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
    ]
  });

  const matchCandidates = new Set([codeLower]);
  if (invItem?.sku) matchCandidates.add(String(invItem.sku).trim().toLowerCase());
  if (invItem?.barcode) matchCandidates.add(String(invItem.barcode).trim().toLowerCase());

  // Find matching item in this order (prefer an item that still needs scanning)
  let matchedIndex = -1;
  let alreadyCompleteMatchIndex = -1;

  for (let i = 0; i < packItems.length; i++) {
    const it = packItems[i];
    const itemSkuLower = String(it.sku || '').trim().toLowerCase();
    const itemNameLower = String(it.articleName || '').trim().toLowerCase();
    const invNameLower = String(invItem?.name || '').trim().toLowerCase();

    const isSkuMatch = itemSkuLower && matchCandidates.has(itemSkuLower);
    const isNameMatch =
      !isSkuMatch &&
      invNameLower &&
      invNameLower.length >= 4 &&
      (itemNameLower.includes(invNameLower) || invNameLower.includes(itemNameLower));

    if (isSkuMatch || isNameMatch) {
      if (it.scannedQty < it.requiredQty) {
        matchedIndex = i;
        break;
      } else if (alreadyCompleteMatchIndex === -1) {
        alreadyCompleteMatchIndex = i;
      }
    }
  }

  if (matchedIndex === -1) {
    const totalScanned = packItems.reduce((s, i) => s + i.scannedQty, 0);
    const totalRequired = packItems.reduce((s, i) => s + i.requiredQty, 0);
    if (alreadyCompleteMatchIndex !== -1) {
      const doneItem = packItems[alreadyCompleteMatchIndex];
      return res.status(200).json({
        status: 'success',
        data: {
          matched: false,
          reason: 'already_complete',
          message: `All ${doneItem.requiredQty} unit(s) of "${doneItem.articleName}" (SKU: ${doneItem.sku || cleanCode}) are already scanned for ${order.orderNum}.`,
          orderId: order._id,
          orderNum: order.orderNum,
          packStatus: order.packStatus || 'unpacked',
          packedAt: order.packedAt,
          packedItems: packItems,
          totalScanned,
          totalRequired
        }
      });
    }

    return res.status(200).json({
      status: 'success',
      data: {
        matched: false,
        reason: 'wrong_product',
        message: `Scanned code "${cleanCode}" does NOT belong to order ${order.orderNum}! Expected SKU(s): ${packItems.map((i) => i.sku || i.articleName).join(', ')}`,
        orderId: order._id,
        orderNum: order.orderNum,
        packStatus: order.packStatus || 'unpacked',
        packedAt: order.packedAt,
        packedItems: packItems,
        totalScanned,
        totalRequired
      }
    });
  }

  // Valid scan — increment scannedQty
  const matchedItem = packItems[matchedIndex];
  matchedItem.scannedQty += 1;
  matchedItem.lastScannedAt = new Date();

  const totalScanned = packItems.reduce((s, i) => s + i.scannedQty, 0);
  const totalRequired = packItems.reduce((s, i) => s + i.requiredQty, 0);
  const orderCompleted = packItems.every((i) => i.scannedQty >= i.requiredQty);

  order.packedItems = packItems;
  order.packStatus = orderCompleted ? 'packed' : 'in_progress';
  if (orderCompleted) {
    order.packedAt = new Date();
    order.packedBy = req.user.email || req.user.username || 'warehouse';
  }
  await order.save();

  // Deduct warehouse stock & log scan event if matching InventoryItem exists
  let inventoryUpdated = null;
  const targetInv =
    invItem ||
    (matchedItem.sku
      ? await InventoryItem.findOne({ user: userId, sku: matchedItem.sku })
      : null);

  if (targetInv) {
    if (deductStock) {
      targetInv.quantity = Math.max(0, (Number(targetInv.quantity) || 0) - 1);
    }
    targetInv.totalScans = (Number(targetInv.totalScans) || 0) + 1;
    targetInv.lastScannedAt = new Date();
    await targetInv.save().catch(() => {});

    const scanId = `PACK-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    await ProductScanLog.create({
      scanId,
      user: userId,
      inventoryItem: targetInv._id,
      sku: matchedItem.sku || targetInv.sku || cleanCode,
      barcode: cleanCode,
      productName: targetInv.name || matchedItem.articleName,
      scanMode: 'static_sku_count',
      barcodeFormat: String(scanFormat || 'BARCODE_QR'),
      stockAction: deductStock ? 'decrement_stock' : 'count_only',
      notes: `Packed for order ${order.orderNum} (${matchedItem.scannedQty}/${matchedItem.requiredQty})`,
      scannedAt: new Date()
    }).catch(() => {});

    inventoryUpdated = {
      id: targetInv._id,
      name: targetInv.name,
      remainingStock: targetInv.quantity
    };
  }

  res.status(200).json({
    status: 'success',
    data: {
      matched: true,
      orderCompleted,
      message: orderCompleted
        ? `Order ${order.orderNum} fully packed (${totalScanned}/${totalRequired})!`
        : `Scanned ${matchedItem.articleName} (${matchedItem.scannedQty}/${matchedItem.requiredQty})`,
      orderId: order._id,
      orderNum: order.orderNum,
      packStatus: order.packStatus,
      packedAt: order.packedAt,
      packedItems: order.packedItems,
      matchedItem,
      totalScanned,
      totalRequired,
      inventoryUpdated
    }
  });
});

/**
 * POST /api/v1/inventory/printed-pack/reset
 * Reset packing scan progress for a printed order.
 */
exports.resetPrintedOrderPack = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const { orderId, orderNum } = req.body;
  const order = await findUserOrder(userId, orderId, orderNum);
  if (!order) {
    return next(new AppError('Order not found.', 404));
  }
  order.packStatus = 'unpacked';
  order.packedAt = null;
  order.packedBy = '';
  order.packedItems = [];
  await order.save();

  res.status(200).json({
    status: 'success',
    message: `Packing progress reset for ${order.orderNum}.`,
    data: {
      orderId: order._id,
      orderNum: order.orderNum,
      packStatus: order.packStatus,
      packedAt: order.packedAt,
      packedItems: []
    }
  });
});

/**
 * Inbound Supplier Shipment Tracking CRUD (Tracking Inventory sheet)
 */
exports.getInboundShipments = catchAsync(async (req, res) => {
  const userId = req.user._id || req.user.id;
  const filter = { user: userId };
  if (req.query.status && req.query.status !== 'all') {
    filter.status = req.query.status;
  }
  if (req.query.search && req.query.search.trim()) {
    const q = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { orderedProductName: q },
      { individualProductName: q },
      { supplier: q },
      { trackingNumber: q },
      { upsTrackingNumber: q }
    ];
  }
  const shipments = await InboundShipment.find(filter).sort({ createdAt: -1 }).lean();
  res.status(200).json({
    status: 'success',
    results: shipments.length,
    data: { shipments }
  });
});

exports.createInboundShipment = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const body = req.body || {};
  if (!body.orderedProductName || !String(body.orderedProductName).trim()) {
    return next(new AppError('Ordered Product Name is required.', 400));
  }
  const shipment = await InboundShipment.create({
    user: userId,
    inventoryOrderDate: body.inventoryOrderDate || '',
    departureDate: body.departureDate || '',
    estDeliveryDate: body.estDeliveryDate || '',
    supplier: body.supplier || '',
    orderedProductName: String(body.orderedProductName).trim(),
    units: Number(body.units) || 0,
    individualProductName: body.individualProductName || '',
    productUnits: body.productUnits !== '' && body.productUnits !== undefined && body.productUnits !== null ? Number(body.productUnits) : null,
    cartons: body.cartons !== '' && body.cartons !== undefined && body.cartons !== null ? Number(body.cartons) : null,
    status: ['Ordered', 'In Transit', 'Delivered'].includes(body.status) ? body.status : 'Ordered',
    trackingProvider: body.trackingProvider || 'jh-speedy',
    trackingWeblink: body.trackingWeblink || 'https://www.jh-speedy.cn/tracking',
    trackingNumber: body.trackingNumber || '',
    upsTrackingNumber: body.upsTrackingNumber || '',
    notes: body.notes || ''
  });
  res.status(201).json({
    status: 'success',
    data: { shipment }
  });
});

exports.updateInboundShipment = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return next(new AppError('Invalid shipment ID.', 400));
  }
  const allowed = [
    'inventoryOrderDate', 'departureDate', 'estDeliveryDate', 'supplier',
    'orderedProductName', 'units', 'individualProductName', 'productUnits',
    'cartons', 'status', 'trackingProvider', 'trackingWeblink',
    'trackingNumber', 'upsTrackingNumber', 'notes'
  ];
  const update = {};
  for (const k of allowed) {
    if (req.body[k] !== undefined) {
      if (['units'].includes(k)) update[k] = Number(req.body[k]) || 0;
      else if (['productUnits', 'cartons'].includes(k)) {
        update[k] = req.body[k] === '' || req.body[k] === null ? null : Number(req.body[k]);
      } else {
        update[k] = req.body[k];
      }
    }
  }
  const shipment = await InboundShipment.findOneAndUpdate(
    { _id: id, user: userId },
    { $set: update },
    { new: true, runValidators: true }
  );
  if (!shipment) {
    return next(new AppError('Inbound shipment not found.', 404));
  }
  res.status(200).json({
    status: 'success',
    data: { shipment }
  });
});

exports.receiveInboundShipmentStock = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return next(new AppError('Invalid shipment ID.', 400));
  }
  const shipment = await InboundShipment.findOne({ _id: id, user: userId });
  if (!shipment) {
    return next(new AppError('Inbound shipment not found.', 404));
  }
  if (shipment.stockAdded) {
    return next(new AppError('Units from this shipment have already been added to stock.', 400));
  }
  const unitsToAdd = Number(shipment.productUnits || shipment.units) || 0;
  if (unitsToAdd <= 0) {
    return next(new AppError('Shipment must have units > 0 to add to warehouse stock.', 400));
  }

  const productName = String(shipment.individualProductName || shipment.orderedProductName).trim();
  const escaped = productName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let invItem = await InventoryItem.findOne({
    user: userId,
    name: new RegExp(`^${escaped}$`, 'i')
  });

  if (invItem) {
    invItem.quantity = (Number(invItem.quantity) || 0) + unitsToAdd;
    await invItem.save();
  } else {
    const autoBarcode = `INB${Date.now().toString().slice(-10)}`;
    invItem = await InventoryItem.create({
      user: userId,
      name: productName,
      quantity: unitsToAdd,
      barcode: autoBarcode,
      notes: `Received from supplier ${shipment.supplier || 'Unknown'} (${shipment.trackingNumber || 'Inbound'})`
    });
  }

  shipment.status = 'Delivered';
  shipment.stockAdded = true;
  shipment.stockAddedAt = new Date();
  await shipment.save();

  res.status(200).json({
    status: 'success',
    message: `Added ${unitsToAdd} units of "${invItem.name}" to warehouse stock (New stock: ${invItem.quantity}).`,
    data: { shipment, inventoryItem: invItem }
  });
});

exports.deleteInboundShipment = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return next(new AppError('Invalid shipment ID.', 400));
  }
  const deleted = await InboundShipment.findOneAndDelete({ _id: id, user: userId });
  if (!deleted) {
    return next(new AppError('Inbound shipment not found.', 404));
  }
  res.status(200).json({
    status: 'success',
    message: 'Inbound shipment deleted.'
  });
});
