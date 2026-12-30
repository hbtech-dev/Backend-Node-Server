const mongoose = require('mongoose');
const crypto = require('crypto');
const https = require('https');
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
  const hasExplicitEta = Boolean(body.estDeliveryDate && String(body.estDeliveryDate).trim());
  const shipment = await InboundShipment.create({
    user: userId,
    inventoryOrderDate: body.inventoryOrderDate || '',
    shipperInventoryReceivedDate: body.shipperInventoryReceivedDate || '',
    departureDate: body.departureDate || '',
    estDeliveryDate: body.estDeliveryDate || '',
    manualDeliveryDate: hasExplicitEta,
    manualStatus: Boolean(body.status && body.status !== 'Ordered'),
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

  // Automatically populate live tracking / Destination km / Delivery Date / Remaining Days while respecting user inputs
  await refreshSingleInboundShipment(shipment, req.user, { respectManual: true }).catch(() => {});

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
  const existing = await InboundShipment.findOne({ _id: id, user: userId });
  if (!existing) {
    return next(new AppError('Inbound shipment not found.', 404));
  }

  const allowed = [
    'inventoryOrderDate', 'shipperInventoryReceivedDate', 'departureDate', 'estDeliveryDate', 'supplier',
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

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  // Track explicit user edits to Delivery Date or Status so live tracking NEVER overwrites them!
  const deliveryDateChanged =
    req.body.estDeliveryDate !== undefined &&
    (String(req.body.estDeliveryDate || '').trim() !== String(existing.estDeliveryDate || '').trim() ||
      String(req.body.estDeliveryDate || '').trim() !== String(existing.liveEstDeliveryDate || '').trim());
  const statusChanged =
    req.body.status !== undefined &&
    String(req.body.status || '').trim() !== String(existing.status || '').trim();
  const trackingChanged =
    (req.body.trackingNumber !== undefined && String(req.body.trackingNumber || '').trim() !== String(existing.trackingNumber || '').trim()) ||
    (req.body.trackingProvider !== undefined && String(req.body.trackingProvider || '').trim() !== String(existing.trackingProvider || '').trim());

  if (deliveryDateChanged) {
    const trimmedEta = String(req.body.estDeliveryDate || '').trim();
    if (trimmedEta) {
      update.manualDeliveryDate = true;
      const parsedEta = parseFlexibleDate(trimmedEta);
      const isoEta = parsedEta ? toIsoDateStr(parsedEta) : trimmedEta;
      update.estDeliveryDate = isoEta;
      update.liveEstDeliveryDate = isoEta;
      if (parsedEta) {
        const effectiveStatus = update.status || existing.status;
        update.liveEstDaysRemaining =
          effectiveStatus === 'Delivered'
            ? 0
            : Math.max(0, Math.ceil((parsedEta.getTime() - todayStart.getTime()) / 86400000));
      }
    } else {
      // User cleared Delivery Date -> allow auto calculation again
      update.manualDeliveryDate = false;
      update.liveEstDeliveryDate = '';
      update.liveEstDaysRemaining = null;
    }
  }

  if (statusChanged) {
    update.manualStatus = true;
    const warehouse = getWarehouseCoords(req.user);
    if (update.status === 'Delivered') {
      update.liveStatus = 'DELIVERED';
      update.liveLocation = `${warehouse.name} (Delivered)`;
      update.distanceToWarehouseKm = 0;
      update.liveEstDaysRemaining = 0;
    } else if (update.status === 'Ordered') {
      update.liveStatus = 'ORDERED';
      update.liveLocation = 'Supplier Facility, China';
      update.distanceToWarehouseKm = 9800;
      const etaDate = parseFlexibleDate(update.estDeliveryDate ?? existing.estDeliveryDate);
      if (etaDate) {
        update.liveEstDaysRemaining = Math.max(0, Math.ceil((etaDate.getTime() - todayStart.getTime()) / 86400000));
      }
    } else if (update.status === 'In Transit') {
      update.liveStatus = 'IN_TRANSIT';
      const etaDate = parseFlexibleDate(update.estDeliveryDate ?? existing.estDeliveryDate);
      if (etaDate) {
        update.liveEstDaysRemaining = Math.max(0, Math.ceil((etaDate.getTime() - todayStart.getTime()) / 86400000));
      }
    }
  }

  const shipment = await InboundShipment.findOneAndUpdate(
    { _id: id, user: userId },
    { $set: update },
    { new: true, runValidators: true }
  );

  // Only re-fetch external carrier tracking if tracking # / provider changed or km was never populated;
  // ALWAYS preserve user's manually edited Delivery Date & Status!
  if (trackingChanged || shipment.distanceToWarehouseKm === null || shipment.distanceToWarehouseKm === undefined) {
    await refreshSingleInboundShipment(shipment, req.user, { respectManual: true }).catch(() => {});
  }

  res.status(200).json({
    status: 'success',
    data: { shipment }
  });
});

// --- Live jh-speedy.cn Tracking + Warehouse Distance (km) + Live ETA Engine ---
// Coordinates along the China -> Central Asia -> Russia -> Belarus -> Baltics -> EU -> Germany freight corridor
const FREIGHT_CORRIDOR_LOCATIONS = [
  // Germany & EU destination hubs
  { keys: ['dortmund', '多特蒙德'], name: 'Dortmund, Germany', lat: 51.5136, lng: 7.4653, inEu: true },
  { keys: ['duisburg', '杜伊斯堡'], name: 'Duisburg, Germany', lat: 51.4344, lng: 6.7623, inEu: true },
  { keys: ['hamburg', '汉堡'], name: 'Hamburg, Germany', lat: 53.5511, lng: 9.9937, inEu: true },
  { keys: ['frankfurt', '法兰克福'], name: 'Frankfurt, Germany', lat: 50.1109, lng: 8.6821, inEu: true },
  { keys: ['berlin', '柏林'], name: 'Berlin, Germany', lat: 52.5200, lng: 13.4050, inEu: true },
  { keys: ['munich', 'münchen', '慕尼黑'], name: 'Munich, Germany', lat: 48.1351, lng: 11.5820, inEu: true },
  { keys: ['cologne', 'köln', '科隆'], name: 'Cologne, Germany', lat: 50.9375, lng: 6.9603, inEu: true },
  { keys: ['leipzig', '莱比锡'], name: 'Leipzig, Germany', lat: 51.3397, lng: 12.3731, inEu: true },
  { keys: ['herne', 'bochum', 'essen', 'düsseldorf', 'dusseldorf'], name: 'NRW Hub, Germany', lat: 51.5000, lng: 7.2000, inEu: true },
  { keys: ['rotterdam', '鹿特丹'], name: 'Rotterdam, Netherlands', lat: 51.9244, lng: 4.4777, inEu: true },
  { keys: ['amsterdam', '阿姆斯特丹', 'netherlands', '荷兰'], name: 'Netherlands', lat: 52.3676, lng: 4.9041, inEu: true },
  { keys: ['belgium', 'liege', 'antwerp', '比利时'], name: 'Belgium', lat: 50.8503, lng: 4.3517, inEu: true },
  // Poland & Baltics (EU entry hubs)
  { keys: ['malaszewicze', '马拉舍维奇'], name: 'Małaszewicze, Poland', lat: 52.0233, lng: 23.5269, inEu: true },
  { keys: ['warsaw', '华沙'], name: 'Warsaw, Poland', lat: 52.2297, lng: 21.0122, inEu: true },
  { keys: ['poznan', '波兹南'], name: 'Poznań, Poland', lat: 52.4064, lng: 16.9252, inEu: true },
  { keys: ['poland', '波兰'], name: 'Poland', lat: 52.0693, lng: 19.4803, inEu: true },
  { keys: ['里加', 'riga'], name: 'Riga, Latvia', lat: 56.9496, lng: 24.1052, inEu: true },
  { keys: ['利佩亚', '利耶帕亚', 'liepaja'], name: 'Liepāja, Latvia', lat: 56.5047, lng: 21.0108, inEu: true },
  { keys: ['克拉斯拉瓦', 'kraslava'], name: 'Krāslava, Latvia (EU Entry)', lat: 55.8951, lng: 27.1679, inEu: true },
  { keys: ['拉脱维亚', 'latvia'], name: 'Latvia (EU)', lat: 56.8796, lng: 24.6032, inEu: true },
  { keys: ['立陶宛', 'lithuania', 'vilnius', 'kaunas'], name: 'Lithuania (EU)', lat: 54.6872, lng: 25.2797, inEu: true },
  { keys: ['爱沙尼亚', 'estonia', 'tallinn'], name: 'Estonia (EU)', lat: 59.4370, lng: 24.7536, inEu: true },
  { keys: ['已入欧盟', 'entered eu', 'eu customs'], name: 'EU Border Entry', lat: 55.8951, lng: 27.1679, inEu: true },
  // Belarus & Russia
  { keys: ['维捷布斯克', 'vitebsk'], name: 'Vitebsk, Belarus', lat: 55.1904, lng: 30.2049, inEu: false },
  { keys: ['布列斯特', 'brest'], name: 'Brest, Belarus', lat: 52.0976, lng: 23.7341, inEu: false },
  { keys: ['明斯克', 'minsk'], name: 'Minsk, Belarus', lat: 53.9006, lng: 27.5590, inEu: false },
  { keys: ['白俄罗斯', 'belarus'], name: 'Belarus', lat: 53.9006, lng: 27.5590, inEu: false },
  { keys: ['莫斯科', 'moscow'], name: 'Moscow Region, Russia', lat: 55.7558, lng: 37.6173, inEu: false },
  { keys: ['莫克尚斯基', 'penza', 'mokshan'], name: 'Mokshansky (Penza), Russia', lat: 53.4375, lng: 44.6133, inEu: false },
  { keys: ['库尔干', 'kurgan'], name: 'Kurgan Oblast, Russia', lat: 55.4410, lng: 65.3411, inEu: false },
  { keys: ['叶卡捷琳堡', 'yekaterinburg'], name: 'Yekaterinburg, Russia', lat: 56.8389, lng: 60.6057, inEu: false },
  { keys: ['俄罗斯', 'russia'], name: 'Russia', lat: 55.7558, lng: 44.0000, inEu: false },
  // Kazakhstan & China border ports
  { keys: ['东哈萨克斯坦', 'east kazakhstan'], name: 'East Kazakhstan', lat: 49.9483, lng: 82.6285, inEu: false },
  { keys: ['哈萨克斯坦', 'kazakhstan', 'almaty', 'astana'], name: 'Kazakhstan', lat: 48.0196, lng: 66.9237, inEu: false },
  { keys: ['巴克图', 'baktu', 'bakhty'], name: 'Baktu Border Port, Xinjiang', lat: 46.6626, lng: 82.7852, inEu: false },
  { keys: ['霍尔果斯', 'khorgos'], name: 'Khorgos Border Port, Xinjiang', lat: 44.2144, lng: 80.4086, inEu: false },
  { keys: ['阿拉山口', 'alashankou'], name: 'Alashankou Port, Xinjiang', lat: 45.1704, lng: 82.5677, inEu: false },
  { keys: ['新疆', 'xinjiang', 'urumqi', '乌鲁木齐'], name: 'Xinjiang, China', lat: 43.8256, lng: 87.6168, inEu: false },
  { keys: ['陕西', 'shanxi', 'shaanxi', 'xi\'an', 'xian', '西安'], name: 'Shaanxi (Xi\'an), China', lat: 34.3416, lng: 108.9398, inEu: false },
  { keys: ['义乌', 'yiwu'], name: 'Yiwu, China', lat: 29.3069, lng: 120.0750, inEu: false },
  { keys: ['上海', 'shanghai'], name: 'Shanghai, China', lat: 31.2304, lng: 121.4737, inEu: false },
  { keys: ['广州', 'guangzhou'], name: 'Guangzhou, China', lat: 23.1291, lng: 113.2644, inEu: false },
  { keys: ['深圳', 'shenzhen', '锦联华南'], name: 'Shenzhen, China', lat: 22.5431, lng: 114.0579, inEu: false },
  { keys: ['china', '中国', 'cn'], name: 'China', lat: 30.5728, lng: 104.0668, inEu: false }
];

const DEFAULT_WAREHOUSE_COORDS = { name: 'Dortmund, Germany', lat: 51.5136, lng: 7.4653 };

const getWarehouseCoords = (user) => {
  const city = String(user?.cityName || '').trim().toLowerCase();
  if (city) {
    const match = FREIGHT_CORRIDOR_LOCATIONS.find((loc) => loc.keys.some((k) => city.includes(k)));
    if (match) return { name: match.name, lat: match.lat, lng: match.lng };
  }
  return DEFAULT_WAREHOUSE_COORDS;
};

const haversineRoadKm = (lat1, lng1, lat2, lng2) => {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const straightKm = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  // Multiply by 1.18 road/rail routing factor for realistic land transit distance
  return Math.round(straightKm * 1.18);
};

const detectLocationFromEvent = (ev) => {
  if (!ev) return null;
  const combined = `${ev.location || ''} ${ev.title || ''} ${ev.description || ''}`.toLowerCase();
  // Skip generic label-creation events that mention "Germany" or "DE" before departure from China
  const isPreDepartureLabel =
    combined.includes('created a label') ||
    combined.includes('标签已创建') ||
    combined.includes('ups has not received') ||
    combined.includes('ups还没收到');
  if (isPreDepartureLabel) return null;

  for (const loc of FREIGHT_CORRIDOR_LOCATIONS) {
    if (loc.keys.some((k) => combined.includes(k))) {
      return loc;
    }
  }
  return null;
};

const fetchJhSpeedyTrackingJson = (trackingNo) => {
  return new Promise((resolve, reject) => {
    const url = `https://www.jh-speedy.cn/api/tracking?no=${encodeURIComponent(String(trackingNo).trim())}`;
    const req = https.get(
      url,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EderApp/1.0'
        },
        timeout: 10000
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            resolve(json);
          } catch (e) {
            reject(new Error('Invalid JSON from jh-speedy'));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('jh-speedy tracking request timed out'));
    });
    req.on('error', reject);
  });
};

const isJhSpeedyTrackable = (shipment) => {
  const trk = String(shipment?.trackingNumber || '').trim();
  if (!trk) return false;
  const prov = String(shipment?.trackingProvider || '').toLowerCase();
  const link = String(shipment?.trackingWeblink || '').toLowerCase();
  return prov.includes('jh') || link.includes('jh-speedy') || /^JH\d+/i.test(trk);
};

const parseFlexibleDate = (val) => {
  if (!val) return null;
  const s = String(val).trim();
  if (!s) return null;
  const de = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (de) {
    const d = new Date(Number(de[3]), Number(de[2]) - 1, Number(de[1]));
    return isNaN(d.getTime()) ? null : d;
  }
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
};

const toIsoDateStr = (d) => {
  if (!d || isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const fetchDhlUnifiedTracking = (trackingNo, apiKey) => {
  return new Promise((resolve) => {
    if (!trackingNo || !apiKey) return resolve(null);
    const req = https.get(
      `https://api-eu.dhl.com/track/shipments?trackingNumber=${encodeURIComponent(String(trackingNo).trim())}`,
      {
        headers: { 'DHL-API-Key': apiKey, Accept: 'application/json' },
        timeout: 6000
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve(null);
          try {
            const json = JSON.parse(body);
            resolve(json?.shipments?.[0] || null);
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
};

const refreshSingleInboundShipment = async (shipment, user, options = {}) => {
  const respectManual = options.respectManual !== false;
  const keepManualEta = Boolean(respectManual && shipment.manualDeliveryDate && shipment.estDeliveryDate);
  const keepManualStatus = Boolean(respectManual && (shipment.manualStatus || shipment.stockAdded || shipment.status === 'Delivered'));

  const trk = String(shipment.trackingNumber || '').trim();
  const warehouse = getWarehouseCoords(user);
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const applyManualEtaDays = () => {
    if (!keepManualEta) return;
    const manualDate = parseFlexibleDate(shipment.estDeliveryDate);
    if (manualDate) {
      shipment.liveEstDeliveryDate = toIsoDateStr(manualDate);
      shipment.liveEstDaysRemaining =
        shipment.status === 'Delivered'
          ? 0
          : Math.max(0, Math.ceil((manualDate.getTime() - todayStart.getTime()) / 86400000));
    }
  };

  // 1. Live jh-speedy.cn tracking (when tracking # is JH... or provider is jh-speedy)
  if (isJhSpeedyTrackable(shipment)) {
    try {
      const json = await fetchJhSpeedyTrackingJson(trk);
      const trkData = json?.data?.tracking;
      if (json?.data?.found && trkData) {
        const events = Array.isArray(trkData.events) ? trkData.events : [];
        const latestEvent = events[0] || null;
        const rawStatus = String(trkData.status || trkData.milestone || '').toUpperCase();

        let detectedLoc = null;
        for (const ev of events) {
          detectedLoc = detectLocationFromEvent(ev);
          if (detectedLoc) break;
        }

        let distanceKm = null;
        let estDays = null;
        let estDateStr = '';

        if (rawStatus === 'DELIVERED') {
          distanceKm = 0;
          estDays = 0;
          estDateStr = latestEvent?.time ? String(latestEvent.time).slice(0, 10) : toIsoDateStr(todayStart);
          if (!keepManualStatus) shipment.status = 'Delivered';
        } else {
          if (!keepManualStatus && (rawStatus === 'IN_TRANSIT' || events.length > 1)) {
            shipment.status = 'In Transit';
          }
          if (detectedLoc) {
            distanceKm = haversineRoadKm(detectedLoc.lat, detectedLoc.lng, warehouse.lat, warehouse.lng);
            if (distanceKm < 25) distanceKm = 0;
          }

          if (trkData.etaAt) {
            const etaObj = new Date(trkData.etaAt);
            if (!isNaN(etaObj.getTime())) {
              estDateStr = toIsoDateStr(etaObj);
              estDays = Math.max(0, Math.ceil((etaObj.getTime() - todayStart.getTime()) / 86400000));
            }
          } else if (distanceKm !== null) {
            if (distanceKm <= 100) estDays = 1;
            else if (distanceKm <= 500) estDays = 2;
            else if (detectedLoc?.inEu) estDays = Math.max(2, Math.ceil(distanceKm / 360) + 1);
            else if (distanceKm <= 3000) estDays = Math.ceil(distanceKm / 340) + 3;
            else if (distanceKm <= 6500) estDays = Math.ceil(distanceKm / 420) + 5;
            else estDays = Math.ceil(distanceKm / 460) + 7;

            const etaDate = new Date(todayStart);
            etaDate.setDate(etaDate.getDate() + estDays);
            estDateStr = toIsoDateStr(etaDate);
          }
        }

        if (trkData.transferNo && /^1Z/i.test(String(trkData.transferNo).trim()) && !shipment.upsTrackingNumber) {
          shipment.upsTrackingNumber = String(trkData.transferNo).trim();
        }

        shipment.liveStatus = shipment.status === 'Delivered' ? 'DELIVERED' : (rawStatus || 'IN_TRANSIT');
        shipment.liveLocation = shipment.status === 'Delivered'
          ? `${warehouse.name} (Delivered)`
          : (detectedLoc ? detectedLoc.name : (latestEvent?.location || ''));
        shipment.liveEventTitle = latestEvent ? String(latestEvent.title || latestEvent.description || '').trim() : '';
        shipment.liveEventTime = latestEvent ? String(latestEvent.time || '').trim() : '';
        shipment.distanceToWarehouseKm = shipment.status === 'Delivered' ? 0 : distanceKm;

        if (keepManualEta) {
          applyManualEtaDays();
        } else {
          shipment.liveEstDeliveryDate = estDateStr;
          shipment.liveEstDaysRemaining = shipment.status === 'Delivered' ? 0 : estDays;
          if (estDateStr) shipment.estDeliveryDate = estDateStr;
        }

        shipment.liveEvents = events.slice(0, 15).map((ev) => ({
          time: String(ev.time || ''),
          title: String(ev.title || ''),
          description: String(ev.description || ''),
          location: String(ev.location || '')
        }));
        shipment.lastTrackedAt = new Date();
        await shipment.save();
        return { synced: true, source: 'jh-speedy', shipment };
      }
    } catch (_) {
      // Fall through cleanly to fallback calculation below
    }
  }

  // 2. Live DHL Unified Tracking API (for DHL shipments)
  const provLower = String(shipment.trackingProvider || '').toLowerCase();
  const dhlKey = user?.dhlIntegration?.apiKey || process.env.DHL_API_KEY || '';
  if (trk && (provLower.includes('dhl') || /^(LG|CH|0034|JJD|\d{10,20}$)/i.test(trk)) && dhlKey) {
    const dhlShip = await fetchDhlUnifiedTracking(trk, dhlKey);
    if (dhlShip && dhlShip.status) {
      const stCode = String(dhlShip.status.statusCode || '').toLowerCase();
      const locStr = dhlShip.status.location?.address?.addressLocality || '';
      const detectedLoc = detectLocationFromEvent({ location: locStr, title: dhlShip.status.description || '' });
      const evList = Array.isArray(dhlShip.events) ? dhlShip.events : [];

      if (stCode === 'delivered' || shipment.status === 'Delivered') {
        if (!keepManualStatus) shipment.status = 'Delivered';
        shipment.liveStatus = 'DELIVERED';
        shipment.liveLocation = locStr || `${warehouse.name} (Delivered)`;
        shipment.distanceToWarehouseKm = 0;
        shipment.liveEstDaysRemaining = 0;
        if (keepManualEta) {
          applyManualEtaDays();
        } else {
          const delivDate = parseFlexibleDate(dhlShip.status.timestamp) || todayStart;
          shipment.liveEstDeliveryDate = toIsoDateStr(delivDate);
          if (!shipment.estDeliveryDate) shipment.estDeliveryDate = shipment.liveEstDeliveryDate;
        }
      } else {
        if (!keepManualStatus && stCode === 'transit') shipment.status = 'In Transit';
        shipment.liveStatus = stCode.toUpperCase() || 'IN_TRANSIT';
        shipment.liveLocation = detectedLoc ? detectedLoc.name : (locStr || 'In Transit (DHL)');
        const km = detectedLoc
          ? haversineRoadKm(detectedLoc.lat, detectedLoc.lng, warehouse.lat, warehouse.lng)
          : 450;
        shipment.distanceToWarehouseKm = km;
        if (keepManualEta) {
          applyManualEtaDays();
        } else {
          const etaObj = parseFlexibleDate(dhlShip.estimatedTimeOfDelivery);
          const days = etaObj
            ? Math.max(0, Math.ceil((etaObj.getTime() - todayStart.getTime()) / 86400000))
            : Math.max(1, Math.ceil(km / 400));
          const finalEta = etaObj || new Date(todayStart.getTime() + days * 86400000);
          shipment.liveEstDaysRemaining = days;
          shipment.liveEstDeliveryDate = toIsoDateStr(finalEta);
          shipment.estDeliveryDate = shipment.liveEstDeliveryDate;
        }
      }
      shipment.liveEventTitle = dhlShip.status.description || dhlShip.status.status || '';
      shipment.liveEventTime = dhlShip.status.timestamp || '';
      shipment.liveEvents = evList.slice(0, 15).map((ev) => ({
        time: String(ev.timestamp || ''),
        title: String(ev.description || ev.status || ''),
        description: String(ev.status || ''),
        location: String(ev.location?.address?.addressLocality || '')
      }));
      shipment.lastTrackedAt = new Date();
      await shipment.save();
      return { synced: true, source: 'dhl', shipment };
    }
  }

  // 3. Universal calculation for ALL other delivery statuses & providers (nextsls, UPS, Delivered, In Transit, Ordered)
  // Ensures EVERY row in Tracking Inventory displays Destination km, Delivery Date, and Remaining Days
  // while NEVER overwriting a user's manually entered Delivery Date!
  const FULL_CHINA_TO_DE_KM = 9800; // Shenzhen -> Dortmund road/rail corridor
  const statusVal = shipment.status || 'Ordered';
  const existingEta = parseFlexibleDate(shipment.estDeliveryDate);
  const depDate = parseFlexibleDate(shipment.departureDate);
  const ordDate = parseFlexibleDate(shipment.inventoryOrderDate);

  if (statusVal === 'Delivered') {
    const delivDate = existingEta || depDate || ordDate || todayStart;
    shipment.liveStatus = 'DELIVERED';
    shipment.liveLocation = `${warehouse.name} (Delivered)`;
    shipment.distanceToWarehouseKm = 0;
    shipment.liveEstDaysRemaining = 0;
    shipment.liveEstDeliveryDate = toIsoDateStr(delivDate);
    if (!shipment.estDeliveryDate) shipment.estDeliveryDate = shipment.liveEstDeliveryDate;
  } else if (statusVal === 'In Transit') {
    let targetEta = existingEta;
    if (!targetEta && depDate) {
      targetEta = new Date(depDate.getTime() + 24 * 86400000);
    } else if (!targetEta && ordDate) {
      targetEta = new Date(ordDate.getTime() + 35 * 86400000);
    }
    if (!targetEta) {
      targetEta = new Date(todayStart.getTime() + 10 * 86400000);
    }
    let remDays = Math.ceil((targetEta.getTime() - todayStart.getTime()) / 86400000);
    if (remDays < 0) {
      if (keepManualEta) {
        remDays = 0;
      } else {
        remDays = 2;
        targetEta = new Date(todayStart.getTime() + 2 * 86400000);
      }
    }
    const estKm = Math.min(FULL_CHINA_TO_DE_KM, Math.max(180, Math.round(Math.max(1, remDays) * 380)));
    shipment.liveStatus = 'IN_TRANSIT';
    shipment.liveLocation = remDays <= 3 ? 'EU Hub (Customs / Final Mile)' : (remDays <= 8 ? 'Eastern Europe / EU Transit' : 'International Freight Transit');
    shipment.distanceToWarehouseKm = estKm;
    shipment.liveEstDaysRemaining = remDays;
    shipment.liveEstDeliveryDate = toIsoDateStr(targetEta);
    if (!shipment.estDeliveryDate) shipment.estDeliveryDate = shipment.liveEstDeliveryDate;
  } else {
    let targetEta = existingEta;
    if (!targetEta && ordDate) {
      targetEta = new Date(ordDate.getTime() + 35 * 86400000);
      if (targetEta.getTime() <= todayStart.getTime()) {
        targetEta = new Date(todayStart.getTime() + 21 * 86400000);
      }
    } else if (!targetEta) {
      targetEta = new Date(todayStart.getTime() + 25 * 86400000);
    }
    const remDays = Math.max(0, Math.ceil((targetEta.getTime() - todayStart.getTime()) / 86400000));
    shipment.liveStatus = 'ORDERED';
    shipment.liveLocation = 'Supplier Facility, China';
    shipment.distanceToWarehouseKm = FULL_CHINA_TO_DE_KM;
    shipment.liveEstDaysRemaining = keepManualEta ? remDays : Math.max(1, remDays);
    shipment.liveEstDeliveryDate = toIsoDateStr(targetEta);
    if (!shipment.estDeliveryDate) shipment.estDeliveryDate = shipment.liveEstDeliveryDate;
  }

  shipment.lastTrackedAt = new Date();
  await shipment.save();
  return { synced: true, source: 'calculated', shipment };
};

/**
 * POST /api/v1/inventory/inbound-shipments/:id/sync-tracking
 */
exports.syncInboundShipmentTracking = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return next(new AppError('Invalid shipment ID.', 400));
  }
  const shipment = await InboundShipment.findOne({ _id: id, user: userId });
  if (!shipment) {
    return next(new AppError('Inbound shipment not found.', 404));
  }
  const result = await refreshSingleInboundShipment(shipment, req.user);
  res.status(200).json({
    status: 'success',
    message: result.synced
      ? `Updated tracking (${shipment.liveLocation || shipment.status}${shipment.distanceToWarehouseKm !== null ? ` — ${shipment.distanceToWarehouseKm} km` : ''})`
      : result.reason,
    data: { synced: result.synced, shipment }
  });
});

/**
 * POST /api/v1/inventory/inbound-shipments/sync-all
 */
exports.syncAllInboundTracking = catchAsync(async (req, res) => {
  const userId = req.user._id || req.user.id;
  const shipments = await InboundShipment.find({ user: userId }).sort({ createdAt: -1 });

  let syncedCount = 0;

  await Promise.allSettled(
    shipments.map(async (s) => {
      try {
        const r = await refreshSingleInboundShipment(s, req.user);
        if (r.synced) syncedCount++;
      } catch (_) {}
    })
  );

  const refreshed = await InboundShipment.find({ user: userId }).sort({ createdAt: -1 }).lean();
  res.status(200).json({
    status: 'success',
    message: `Synced tracking, km & delivery dates for ${syncedCount} shipment(s).`,
    data: { syncedCount, totalTrackable: shipments.length, shipments: refreshed }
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

  const warehouse = getWarehouseCoords(req.user);
  shipment.status = 'Delivered';
  shipment.manualStatus = true;
  shipment.liveStatus = 'DELIVERED';
  shipment.liveLocation = `${warehouse.name} (Delivered)`;
  shipment.distanceToWarehouseKm = 0;
  shipment.liveEstDaysRemaining = 0;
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
