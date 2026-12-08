const crypto = require('crypto');
const mongoose = require('mongoose');
const InventoryItem = require('../models/inventoryItem.model');
const ProductScanLog = require('../models/productScanLog.model');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');

/**
 * Representative default inventory items to seed if empty
 */
const DEFAULT_INVENTORY_ITEMS = [
  {
    productName: 'Apple Cider Vinegar Gummies 120ct',
    sku: 'SKU-ACV-120',
    barcode: '603900753096928',
    quantity: 145,
    rfidTag: '603900753096928',
    category: 'Health & Beauty',
    location: 'Shelf A-04',
    unitPrice: 16.99,
    minStockThreshold: 15,
    status: 'in_stock',
    batchNumber: 'LOT-2026-10',
    expiryDate: '2027-12-31',
    manufacturingDate: '2026-10-01',
    notes: 'Bestseller item with scannable barcode label'
  },
  {
    productName: 'Wireless Bluetooth Optical Mouse M350',
    sku: 'SKU-WBM-350',
    barcode: '603900753096929',
    quantity: 68,
    rfidTag: '603900753096929',
    category: 'Electronics',
    location: 'Shelf B-12',
    unitPrice: 12.50,
    minStockThreshold: 10,
    status: 'in_stock',
    batchNumber: 'LOT-2026-08',
    expiryDate: '',
    manufacturingDate: '2026-08-15',
    notes: 'Includes AA battery, EU CE compliant'
  },
  {
    productName: 'Thermal Shipping Label Rolls (100x150mm)',
    sku: 'SKU-THL-500',
    barcode: '603900753096930',
    quantity: 42,
    rfidTag: '603900753096930',
    category: 'Packaging',
    location: 'Shelf C-01',
    unitPrice: 8.90,
    minStockThreshold: 10,
    status: 'in_stock',
    batchNumber: 'LOT-2026-09',
    expiryDate: '',
    manufacturingDate: '2026-09-01',
    notes: 'Standard DHL Warenpost & Packeta size'
  },
  {
    productName: 'Ultra-Fast USB-C PD 65W Fast Charger',
    sku: 'SKU-CHG-65W',
    barcode: '603900753096931',
    quantity: 4,
    rfidTag: '603900753096931',
    category: 'Electronics',
    location: 'Shelf B-08',
    unitPrice: 22.00,
    minStockThreshold: 5,
    status: 'low_stock',
    batchNumber: 'LOT-2026-07',
    expiryDate: '',
    manufacturingDate: '2026-07-20',
    notes: 'Reorder required soon'
  }
];

/**
 * Compute stock status helper
 */

/**
 * Device telemetry parser for QR & Barcode scan logs
 */
const parseDeviceInfo = (req) => {
  const ua = req.headers['user-agent'] || '';
  const forwarded = req.headers['x-forwarded-for'];
  const ip = (forwarded ? forwarded.split(',')[0].trim() : req.socket?.remoteAddress) || '';

  let deviceType = 'Desktop';
  let deviceModel = 'PC / Browser';
  let os = 'Unknown OS';
  let browser = 'Browser';

  if (/iPhone/i.test(ua)) {
    deviceType = 'Mobile';
    deviceModel = 'Apple iPhone';
    os = 'iOS';
  } else if (/iPad/i.test(ua)) {
    deviceType = 'Tablet';
    deviceModel = 'Apple iPad';
    os = 'iPadOS';
  } else if (/Android/i.test(ua)) {
    deviceType = 'Mobile';
    deviceModel = 'Android Phone';
    os = 'Android';
  } else if (/Macintosh|Mac OS/i.test(ua)) {
    deviceType = 'Desktop';
    deviceModel = 'Mac';
    os = 'macOS';
  } else if (/Windows/i.test(ua)) {
    deviceType = 'Desktop';
    deviceModel = 'Windows PC';
    os = 'Windows';
  } else if (/Linux/i.test(ua)) {
    deviceType = 'Desktop';
    deviceModel = 'Linux Device';
    os = 'Linux';
  }

  if (/CriOS/i.test(ua)) {
    browser = 'Chrome iOS';
  } else if (/Chrome/i.test(ua) && !/Edge|Edg/i.test(ua)) {
    browser = 'Google Chrome';
  } else if (/FxiOS/i.test(ua)) {
    browser = 'Firefox iOS';
  } else if (/Firefox/i.test(ua)) {
    browser = 'Mozilla Firefox';
  } else if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) {
    browser = 'Apple Safari';
  } else if (/Edge|Edg/i.test(ua)) {
    browser = 'Microsoft Edge';
  }

  return { deviceType, deviceModel, os, browser, ip, userAgent: ua };
};

const computeStatus = (quantity, minThreshold = 5) => {
  const q = Number(quantity) || 0;
  if (q <= 0) return 'out_of_stock';
  if (q <= minThreshold) return 'low_stock';
  return 'in_stock';
};

/**
 * Get all inventory items for current user
 */
exports.getAllInventory = catchAsync(async (req, res, next) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(200).json({
      status: 'success',
      data: { items: [], total: 0 }
    });
  }

  // Strictly DB-driven: returns exactly what is stored in MongoDB for this user

  const { search, category, status } = req.query;
  const filter = { user: req.user.id };

  if (category && category !== 'all') {
    filter.category = category;
  }

  if (status && status !== 'all') {
    filter.status = status;
  }

  if (search && search.trim()) {
    const q = search.trim();
    filter.$or = [
      { productName: { $regex: q, $options: 'i' } },
      { sku: { $regex: q, $options: 'i' } },
      { barcode: { $regex: q, $options: 'i' } },
      { rfidTag: { $regex: q, $options: 'i' } },
      { location: { $regex: q, $options: 'i' } }
    ];
  }

  const query = InventoryItem.find(filter).sort({ updatedAt: -1 });

  // Exclude large base64 designUrl from main table view so list requests return in milliseconds
  if (req.query.includeDesignUrl !== 'true') {
    query.select('-labelTemplate.designUrl');
  }

  const rawItems = await query.lean();

  const items = rawItems.map(item => ({
    ...item,
    labelTemplate: item.labelTemplate ? {
      ...item.labelTemplate,
      hasDesignUrl: Boolean(item.labelTemplate.hasDesignUrl || item.labelTemplate.designUrl || true)
    } : null
  }));

  const totalStock = items.reduce((sum, item) => sum + (item.quantity || 0), 0);
  const totalValue = items.reduce((sum, item) => sum + ((item.quantity || 0) * (item.unitPrice || 0)), 0);
  const taggedCount = items.filter(i => Boolean(i.rfidTag && i.rfidTag.trim())).length;
  const lowStockCount = items.filter(i => i.status === 'low_stock' || (i.quantity > 0 && i.quantity <= i.minStockThreshold)).length;

  res.status(200).json({
    status: 'success',
    data: {
      items,
      total: items.length,
      metrics: {
        totalItems: items.length,
        totalStock,
        totalValue: Number(totalValue.toFixed(2)),
        taggedCount,
        lowStockCount
      }
    }
  });
});

/**
 * Get single inventory item by ID (includes high-res template designUrl on demand)
 */
exports.getInventoryItemById = catchAsync(async (req, res, next) => {
  const item = await InventoryItem.findOne({
    _id: req.params.id,
    user: req.user.id
  }).lean();

  if (!item) {
    return res.status(404).json({
      status: 'error',
      message: 'Inventory item not found'
    });
  }

  res.status(200).json({
    status: 'success',
    data: { item }
  });
});

/**
 * Create new inventory item
 */
exports.createInventoryItem = catchAsync(async (req, res, next) => {
  const {
    productName,
    sku,
    barcode,
    quantity,
    expectedQuantity,
    rfidTag,
    category,
    location,
    unitPrice,
    minStockThreshold,
    batchNumber,
    expiryDate,
    manufacturingDate,
    notes,
    labelTemplate
  } = req.body;

  if (!productName || !productName.trim()) {
    return next(new AppError('Product name is required.', 400));
  }

  const qty = Math.max(0, parseInt(quantity, 10) || 0);
  const expQty = expectedQuantity !== undefined && expectedQuantity !== ''
    ? Math.max(1, parseInt(expectedQuantity, 10) || 1000)
    : 1000;
  const minThreshold = parseInt(minStockThreshold, 10) || 5;
  const status = computeStatus(qty, minThreshold);

  const cleanSku = (sku || '').trim();
  const cleanBarcode = (barcode || rfidTag || '').trim();
  const cleanRfid = (rfidTag || cleanBarcode).trim();
  const todayBatch = `BATCH-${new Date().toISOString().slice(0, 10)}`;

  let formattedLabelTemplate = undefined;
  if (labelTemplate && typeof labelTemplate === 'object') {
    formattedLabelTemplate = {
      designUrl: labelTemplate.designUrl || '',
      fileName: labelTemplate.fileName || '',
      fileType: labelTemplate.fileType || 'image',
      placement: {
        x: labelTemplate.placement?.x ?? 45,
        y: labelTemplate.placement?.y ?? 38,
        size: labelTemplate.placement?.size ?? labelTemplate.placement?.width ?? 20,
        width: labelTemplate.placement?.width ?? labelTemplate.placement?.size ?? 20,
        height: labelTemplate.placement?.height ?? labelTemplate.placement?.size ?? 20,
        codeType: labelTemplate.placement?.codeType === 'barcode' ? 'barcode' : 'qr',
        hasWhiteBg: Boolean(labelTemplate.placement?.hasWhiteBg),
        includeLabelNumber: Boolean(labelTemplate.placement?.includeLabelNumber)
      }
    };
  }

  const item = await InventoryItem.create({
    user: req.user.id,
    productName: productName.trim(),
    sku: cleanSku,
    barcode: cleanBarcode,
    quantity: qty,
    expectedQuantity: expQty,
    scannedQuantity: 0,
    activeBatchId: (batchNumber || '').trim() || todayBatch,
    rfidTag: cleanRfid,
    category: (category || 'General').trim(),
    location: (location || 'Shelf A-04').trim(),
    unitPrice: Math.max(0, parseFloat(unitPrice) || 0),
    minStockThreshold: minThreshold,
    batchNumber: (batchNumber || '').trim(),
    expiryDate: (expiryDate || '').trim(),
    manufacturingDate: (manufacturingDate || '').trim(),
    status,
    notes: (notes || '').trim(),
    labelTemplate: formattedLabelTemplate,
    lastScannedAt: cleanBarcode ? new Date() : null
  });

  res.status(201).json({
    status: 'success',
    message: 'Inventory item created successfully!',
    data: { item }
  });
});

/**
 * Update existing inventory item
 */
exports.updateInventoryItem = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const item = await InventoryItem.findOne({ _id: id, user: req.user.id });

  if (!item) {
    return next(new AppError('Inventory item not found.', 404));
  }

  const {
    productName,
    sku,
    barcode,
    quantity,
    expectedQuantity,
    scannedQuantity,
    rfidTag,
    category,
    location,
    unitPrice,
    minStockThreshold,
    batchNumber,
    expiryDate,
    manufacturingDate,
    notes,
    labelTemplate
  } = req.body;

  if (productName !== undefined) item.productName = productName.trim();
  if (sku !== undefined) item.sku = sku.trim();
  if (expectedQuantity !== undefined && expectedQuantity !== '') {
    item.expectedQuantity = Math.max(1, parseInt(expectedQuantity, 10) || 1000);
  }
  if (scannedQuantity !== undefined && scannedQuantity !== '') {
    item.scannedQuantity = Math.max(0, parseInt(scannedQuantity, 10) || 0);
  }
  if (category !== undefined) item.category = category.trim();
  if (location !== undefined) item.location = location.trim();
  if (unitPrice !== undefined) item.unitPrice = Math.max(0, parseFloat(unitPrice) || 0);
  if (minStockThreshold !== undefined) item.minStockThreshold = parseInt(minStockThreshold, 10) || 5;
  if (notes !== undefined) item.notes = notes.trim();
  if (batchNumber !== undefined) item.batchNumber = batchNumber.trim();
  if (expiryDate !== undefined) item.expiryDate = expiryDate.trim();
  if (manufacturingDate !== undefined) item.manufacturingDate = manufacturingDate.trim();

  if (labelTemplate !== undefined && typeof labelTemplate === 'object') {
    item.labelTemplate = {
      designUrl: labelTemplate.designUrl !== undefined ? labelTemplate.designUrl : (item.labelTemplate?.designUrl || ''),
      fileName: labelTemplate.fileName !== undefined ? labelTemplate.fileName : (item.labelTemplate?.fileName || ''),
      fileType: labelTemplate.fileType !== undefined ? labelTemplate.fileType : (item.labelTemplate?.fileType || 'image'),
      placement: {
        x: labelTemplate.placement?.x ?? item.labelTemplate?.placement?.x ?? 45,
        y: labelTemplate.placement?.y ?? item.labelTemplate?.placement?.y ?? 38,
        size: labelTemplate.placement?.size ?? labelTemplate.placement?.width ?? item.labelTemplate?.placement?.size ?? 20,
        width: labelTemplate.placement?.width ?? labelTemplate.placement?.size ?? item.labelTemplate?.placement?.width ?? 20,
        height: labelTemplate.placement?.height ?? labelTemplate.placement?.size ?? item.labelTemplate?.placement?.height ?? 20,
        codeType: labelTemplate.placement?.codeType !== undefined
          ? (labelTemplate.placement.codeType === 'barcode' ? 'barcode' : 'qr')
          : (item.labelTemplate?.placement?.codeType || 'qr'),
        hasWhiteBg: labelTemplate.placement?.hasWhiteBg !== undefined ? Boolean(labelTemplate.placement?.hasWhiteBg) : Boolean(item.labelTemplate?.placement?.hasWhiteBg),
        includeLabelNumber: labelTemplate.placement?.includeLabelNumber !== undefined ? Boolean(labelTemplate.placement?.includeLabelNumber) : Boolean(item.labelTemplate?.placement?.includeLabelNumber)
      }
    };
  }

  if (quantity !== undefined) {
    item.quantity = Math.max(0, parseInt(quantity, 10) || 0);
  }

  if (barcode !== undefined) {
    item.barcode = barcode.trim();
    if (!item.rfidTag) item.rfidTag = item.barcode;
  }

  if (rfidTag !== undefined) {
    item.rfidTag = rfidTag.trim();
    if (!item.barcode) item.barcode = item.rfidTag;
  }

  item.status = computeStatus(item.quantity, item.minStockThreshold);
  await item.save();

  res.status(200).json({
    status: 'success',
    message: 'Inventory item updated successfully!',
    data: { item }
  });
});

/**
 * Adjust stock quantity (+ or -)
 */
exports.adjustStock = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const { delta, setQuantity } = req.body;

  const item = await InventoryItem.findOne({ _id: id, user: req.user.id });
  if (!item) {
    return next(new AppError('Inventory item not found.', 404));
  }

  if (setQuantity !== undefined) {
    item.quantity = Math.max(0, parseInt(setQuantity, 10) || 0);
  } else if (delta !== undefined) {
    item.quantity = Math.max(0, item.quantity + (parseInt(delta, 10) || 0));
  }

  item.status = computeStatus(item.quantity, item.minStockThreshold);
  await item.save();

  res.status(200).json({
    status: 'success',
    message: `Stock updated for ${item.productName}: ${item.quantity} units`,
    data: { item }
  });
});

/**
 * Lookup or scan RFID device tag
 */
exports.scanRfidTag = catchAsync(async (req, res, next) => {
  const { rfidTag, barcode, targetItemId } = req.body;
  let cleanTag = (barcode || rfidTag || '').trim();
  if (!cleanTag) {
    return next(new AppError('Barcode or tag is required.', 400));
  }

  // If scanner gun reads full 2D QR verify URL, extract the code and unit
  let unitNum = null;
  let codePart = cleanTag;
  if (codePart.includes('/verify/')) {
    const after = codePart.split('/verify/')[1];
    codePart = decodeURIComponent(after.split('?')[0]).trim();
    const queryPart = after.includes('?') ? after.split('?')[1] : '';
    if (queryPart) {
      try {
        const qParams = new URLSearchParams(queryPart);
        if (qParams.get('unit')) unitNum = parseInt(qParams.get('unit'), 10);
      } catch (_) { }
    }
  }

  let baseTag = codePart;
  if (codePart.includes('-')) {
    const lastHyphen = codePart.lastIndexOf('-');
    const suffix = codePart.slice(lastHyphen + 1).trim();
    if (/^\d+$/.test(suffix)) {
      baseTag = codePart.slice(0, lastHyphen).trim();
      if (!unitNum) unitNum = parseInt(suffix, 10);
    } else {
      baseTag = codePart.split('-')[0].trim();
    }
  }

  // If pairing to an item
  if (targetItemId) {
    const item = await InventoryItem.findOne({ _id: targetItemId, user: req.user.id });
    if (!item) return next(new AppError('Target inventory item not found.', 404));

    const existingOther = await InventoryItem.findOne({ user: req.user.id, rfidTag: cleanTag, _id: { $ne: targetItemId } });
    if (existingOther) {
      return next(new AppError(`Tag "${cleanTag}" is already assigned to "${existingOther.productName}".`, 400));
    }

    item.rfidTag = cleanTag;
    item.lastScannedAt = new Date();
    await item.save();

    return res.status(200).json({
      status: 'success',
      message: `RFID tag ${cleanTag} paired to ${item.productName}`,
      data: { item }
    });
  }

  // Lookup existing item by Barcode, RFID tag, or SKU
  const matched = await InventoryItem.findOne({
    user: req.user.id,
    $or: [
      { barcode: cleanTag },
      { barcode: codePart },
      { barcode: baseTag },
      { rfidTag: cleanTag },
      { rfidTag: codePart },
      { rfidTag: baseTag },
      { sku: cleanTag },
      { sku: codePart },
      { sku: baseTag }
    ]
  });
  if (matched) {
    const devInfo = parseDeviceInfo(req);
    matched.totalScanCount = (matched.totalScanCount || 0) + 1;
    matched.lastScannedAt = new Date();

    if (!Array.isArray(matched.scannedUnits)) matched.scannedUnits = [];
    if (!Array.isArray(matched.scanHistory)) matched.scanHistory = [];

    const previousStock = matched.quantity || 0;
    let shouldDeduct = true;
    let alreadyDeducted = false;

    if (matched.quantity <= 0) {
      shouldDeduct = false;
    } else if (unitNum != null && matched.scannedUnits.includes(unitNum)) {
      // 1 QR code 1 product: Serialized Unit #X was already scanned & deducted
      shouldDeduct = false;
      alreadyDeducted = true;
    }

    if (shouldDeduct) {
      matched.quantity = Math.max(0, matched.quantity - 1);
      matched.status = computeStatus(matched.quantity, matched.minStockThreshold);
      if (unitNum != null) {
        matched.scannedUnits.push(unitNum);
      }
    }

    const remainingStock = matched.quantity;

    if (shouldDeduct) {
      matched.scanHistory.unshift({
        scannedAt: new Date(),
        action: unitNum ? `scanner_gun_unit_${unitNum}` : 'scanner_gun',
        unitNumber: unitNum,
        scannedCode: codePart || cleanTag,
        previousStock,
        remainingStock,
        delta: -1,
        ip: devInfo.ip,
        location: matched.location || 'Shelf A-04',
        deviceId: 'Warehouse 2D Scanner Gun',
        notes: unitNum
          ? `Scanned Unit #${unitNum} (${codePart || cleanTag}) via scanner gun • Stock: ${previousStock} → ${remainingStock}`
          : `Scanned by warehouse operator via scanner gun • Stock: ${previousStock} → ${remainingStock}`
      });
      if (matched.scanHistory.length > 50) matched.scanHistory = matched.scanHistory.slice(0, 50);
      await matched.save().catch(() => { });

      ProductScanLog.create({
        user: req.user.id,
        inventoryItem: matched._id,
        productName: matched.productName,
        sku: matched.sku,
        barcode: codePart || cleanTag,
        unitNumber: unitNum,
        scannedCode: codePart || cleanTag,
        previousStock,
        remainingStock,
        deviceType: 'Scanner Gun',
        deviceModel: 'Warehouse 2D Scanner Gun',
        os: devInfo.os,
        browser: devInfo.browser,
        ip: devInfo.ip,
        userAgent: devInfo.userAgent,
        scanMethod: 'scanner_gun',
        location: matched.location,
        scannedAt: new Date()
      }).catch(() => { });
    } else {
      await matched.save().catch(() => { });
    }

    return res.status(200).json({
      status: 'success',
      found: true,
      alreadyDeducted: Boolean(alreadyDeducted),
      message: alreadyDeducted
        ? `Unit #${unitNum} of ${matched.productName} was already scanned. Stock remains ${remainingStock}.`
        : `Found product: ${matched.productName}. Stock updated: ${previousStock} → ${remainingStock}`,
      data: { item: matched }
    });
  }

  res.status(200).json({
    status: 'success',
    found: false,
    message: `No item found for RFID tag ${cleanTag}. You can assign it to a new product.`,
    data: { rfidTag: cleanTag }
  });
});

/**
 * Delete inventory item
 */
exports.deleteInventoryItem = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const item = await InventoryItem.findOneAndDelete({ _id: id, user: req.user.id });

  if (!item) {
    return next(new AppError('Inventory item not found.', 404));
  }

  res.status(200).json({
    status: 'success',
    message: `Item "${item.productName}" deleted from inventory.`
  });
});

/**
 * Bulk import inventory items (from CSV/TSV)
 */
exports.bulkImportInventory = catchAsync(async (req, res, next) => {
  const { items } = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    return next(new AppError('Please provide an array of items to import.', 400));
  }

  const createdList = [];
  for (const raw of items) {
    if (!raw.productName || !raw.productName.trim()) continue;
    const qty = Math.max(0, parseInt(raw.quantity, 10) || 0);
    const minThreshold = parseInt(raw.minStockThreshold, 10) || 5;

    const item = await InventoryItem.create({
      user: req.user.id,
      productName: raw.productName.trim(),
      sku: (raw.sku || '').trim(),
      quantity: qty,
      rfidTag: (raw.rfidTag || '').trim(),
      category: (raw.category || 'General').trim(),
      location: (raw.location || 'Shelf A-1').trim(),
      unitPrice: Math.max(0, parseFloat(raw.unitPrice) || 0),
      minStockThreshold: minThreshold,
      status: computeStatus(qty, minThreshold),
      notes: (raw.notes || '').trim()
    }).catch(err => {
      console.warn('Import item warning:', err.message);
      return null;
    });

    if (item) createdList.push(item);
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully imported ${createdList.length} inventory items!`,
    data: {
      importedCount: createdList.length,
      items: createdList
    }
  });
});


/**
 * Bulk Scan RFID Tags (e.g. Feibot Handheld Trigger Sweep)
 * Supports modes: 'identify' (lookup), 'receive' (auto stock-in), 'audit' (location check)
 */
exports.bulkScanRfid = catchAsync(async (req, res, next) => {
  const { tags, mode = 'identify', location, deviceId = 'Feibot-H200' } = req.body;
  if (!Array.isArray(tags) || tags.length === 0) {
    return next(new AppError('Please provide an array of RFID tags.', 400));
  }

  // Extract clean tag strings and count occurrences
  const tagCounts = {};
  for (const raw of tags) {
    const tag = (typeof raw === 'object' && raw.epc ? raw.epc : String(raw)).trim();
    if (tag) {
      tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    }
  }

  const uniqueTags = Object.keys(tagCounts);
  if (uniqueTags.length === 0) {
    return next(new AppError('No valid RFID tags found in scan payload.', 400));
  }

  // Find all matched products in MongoDB for this user by barcode, rfidTag, or sku
  const matchedProducts = await InventoryItem.find({
    user: req.user.id,
    $or: [
      { barcode: { $in: uniqueTags } },
      { rfidTag: { $in: uniqueTags } },
      { sku: { $in: uniqueTags } }
    ]
  });

  const matchedTagSet = new Set(matchedProducts.map(p => p.rfidTag));
  const unknownTags = uniqueTags.filter(t => !matchedTagSet.has(t));

  const locationMismatches = [];
  const processedItems = [];

  for (const product of matchedProducts) {
    const detectedUnits = tagCounts[product.rfidTag] || 1;
    const isLocationMismatch = Boolean(location && product.location && location.trim().toLowerCase() !== product.location.trim().toLowerCase());

    if (isLocationMismatch) {
      locationMismatches.push({
        productName: product.productName,
        sku: product.sku,
        rfidTag: product.rfidTag,
        expectedLocation: product.location,
        scannedLocation: location
      });
    }

    if (mode === 'receive') {
      product.quantity = (product.quantity || 0) + detectedUnits;
      product.status = computeStatus(product.quantity, product.minStockThreshold);
    }

    product.lastScannedAt = new Date();
    if (!Array.isArray(product.scanHistory)) product.scanHistory = [];
    product.scanHistory.unshift({
      scannedAt: new Date(),
      action: mode === 'receive' ? 'received' : mode === 'audit' ? 'audit' : 'scan',
      location: location || product.location || '',
      deviceId,
      delta: mode === 'receive' ? detectedUnits : 0,
      notes: `Bulk scanned via ${deviceId} (${detectedUnits} tag hits)`
    });

    if (product.scanHistory.length > 50) product.scanHistory = product.scanHistory.slice(0, 50);
    await product.save();

    processedItems.push({
      _id: product._id,
      productName: product.productName,
      sku: product.sku,
      rfidTag: product.rfidTag,
      category: product.category,
      location: product.location,
      unitPrice: product.unitPrice,
      quantity: product.quantity,
      status: product.status,
      detectedUnits,
      isLocationMismatch
    });
  }

  res.status(200).json({
    status: 'success',
    data: {
      totalTagsScanned: tags.length,
      uniqueTagsScanned: uniqueTags.length,
      matchedProductsCount: matchedProducts.length,
      matchedItems: processedItems,
      unknownTags,
      locationMismatches,
      mode,
      scannedAt: new Date().toISOString()
    }
  });
});

/**
 * Order Pick & Pack Verification via RFID
 * Verifies if the scanned RFID items match a specific Temu or eBay order
 */
exports.verifyOrderPick = catchAsync(async (req, res, next) => {
  const { orderId, tags } = req.body;
  if (!orderId) {
    return next(new AppError('Order ID is required for verification.', 400));
  }
  if (!Array.isArray(tags) || tags.length === 0) {
    return next(new AppError('Please provide scanned RFID tags.', 400));
  }

  // Find order in Temu or eBay models
  const TemuOrder = require('../models/temuOrder.model');
  const cleanId = String(orderId).trim();
  let order = await TemuOrder.findOne({
    user: req.user.id,
    $or: [{ orderNum: cleanId }, { temuOrderId: cleanId }, { _id: mongoose.isValidObjectId(cleanId) ? cleanId : null }]
  });

  if (!order) {
    const EbayOrder = require('../models/ebayOrder.model');
    order = await EbayOrder.findOne({
      user: req.user.id,
      $or: [{ orderId: cleanId }, { orderNum: cleanId }, { _id: mongoose.isValidObjectId(cleanId) ? cleanId : null }]
    });
  }

  // Count detected tags
  const tagCounts = {};
  for (const raw of tags) {
    const tag = (typeof raw === 'object' && raw.epc ? raw.epc : String(raw)).trim();
    if (tag) tagCounts[tag] = (tagCounts[tag] || 0) + 1;
  }
  const uniqueTags = Object.keys(tagCounts);

  // Look up inventory items for these tags
  const scannedItems = await InventoryItem.find({
    user: req.user.id,
    rfidTag: { $in: uniqueTags }
  });

  // Extract expected items from order
  const expectedList = [];
  if (order) {
    if (Array.isArray(order.items) && order.items.length > 0) {
      for (const itm of order.items) {
        expectedList.push({
          sku: (itm.sku || '').trim().toLowerCase(),
          name: (itm.articleName || itm.title || '').trim().toLowerCase(),
          quantity: itm.quantity || 1
        });
      }
    } else {
      expectedList.push({
        sku: (order.sku || '').trim().toLowerCase(),
        name: (order.articleName || order.title || order.name || '').trim().toLowerCase(),
        quantity: order.quantity || 1
      });
    }
  }

  // Compare scanned vs expected
  const verifiedItems = [];
  const unexpectedItems = [];
  const missingItems = [];

  for (const item of scannedItems) {
    const count = tagCounts[item.rfidTag] || 1;
    const matchExpected = expectedList.find(exp =>
      (exp.sku && exp.sku === (item.sku || '').toLowerCase()) ||
      (exp.name && ((item.productName || '').toLowerCase().includes(exp.name) || exp.name.includes((item.productName || '').toLowerCase())))
    );

    if (matchExpected) {
      verifiedItems.push({
        productName: item.productName,
        sku: item.sku,
        rfidTag: item.rfidTag,
        scannedCount: count,
        requiredCount: matchExpected.quantity,
        status: count >= matchExpected.quantity ? 'COMPLETE' : 'PARTIAL'
      });
    } else {
      unexpectedItems.push({
        productName: item.productName,
        sku: item.sku,
        rfidTag: item.rfidTag,
        scannedCount: count,
        reason: 'Item is not part of this order!'
      });
    }
  }

  for (const exp of expectedList) {
    const found = verifiedItems.find(v =>
      (exp.sku && (v.sku || '').toLowerCase() === exp.sku) ||
      (exp.name && (v.productName || '').toLowerCase().includes(exp.name))
    );
    if (!found) {
      missingItems.push({
        sku: exp.sku,
        name: exp.name,
        requiredQuantity: exp.quantity
      });
    } else if (found.scannedCount < exp.quantity) {
      missingItems.push({
        sku: exp.sku,
        name: exp.name,
        requiredQuantity: exp.quantity - found.scannedCount
      });
    }
  }

  const isVerified = order ? (missingItems.length === 0 && unexpectedItems.length === 0) : true;

  res.status(200).json({
    status: 'success',
    data: {
      orderId,
      orderFound: Boolean(order),
      isVerified,
      recipientName: order?.recipientName || order?.name || '',
      country: order?.country || '',
      verifiedItems,
      unexpectedItems,
      missingItems,
      totalTagsScanned: tags.length
    }
  });
});

/**
 * Reconcile Shelf Audit (Stocktake & Loss Detection)
 * Updates system stock to match physically counted RFID tags
 */
exports.reconcileAudit = catchAsync(async (req, res, next) => {
  const { location, items: auditItems } = req.body;
  if (!Array.isArray(auditItems) || auditItems.length === 0) {
    return next(new AppError('No audit items provided for reconciliation.', 400));
  }

  const updatedRecords = [];
  for (const item of auditItems) {
    if (!item.itemId) continue;
    const inv = await InventoryItem.findOne({ _id: item.itemId, user: req.user.id });
    if (!inv) continue;

    const previousQty = inv.quantity || 0;
    const physicalQty = Math.max(0, parseInt(item.physicalCount, 10) || 0);
    const delta = physicalQty - previousQty;

    inv.quantity = physicalQty;
    inv.status = computeStatus(inv.quantity, inv.minStockThreshold);
    inv.lastScannedAt = new Date();

    if (!Array.isArray(inv.scanHistory)) inv.scanHistory = [];
    inv.scanHistory.unshift({
      scannedAt: new Date(),
      action: 'audit',
      location: location || inv.location || '',
      delta,
      notes: `Physical audit reconciliation: adjusted from ${previousQty} to ${physicalQty} (${delta >= 0 ? '+' : ''}${delta})`
    });

    if (inv.scanHistory.length > 50) inv.scanHistory = inv.scanHistory.slice(0, 50);
    await inv.save();

    updatedRecords.push({
      _id: inv._id,
      productName: inv.productName,
      previousQuantity: previousQty,
      newQuantity: physicalQty,
      discrepancy: delta
    });
  }

  res.status(200).json({
    status: 'success',
    message: `Successfully reconciled ${updatedRecords.length} items from audit!`,
    data: {
      reconciledCount: updatedRecords.length,
      items: updatedRecords
    }
  });
});

/**
 * Get product trace history & lifecycle logs
 */
exports.getItemHistory = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const item = await InventoryItem.findOne({ _id: id, user: req.user.id }).lean();
  if (!item) {
    return next(new AppError('Inventory item not found.', 404));
  }

  res.status(200).json({
    status: 'success',
    data: {
      productName: item.productName,
      sku: item.sku,
      rfidTag: item.rfidTag,
      location: item.location,
      lastScannedAt: item.lastScannedAt,
      scanHistory: item.scanHistory || []
    }
  });
});


/**
 * Public endpoint to query product details by barcode, SKU, or QR code identifier
 * Scannable by anyone with a smartphone anywhere in the world
 */
exports.getPublicItemByCode = catchAsync(async (req, res, next) => {
    // Explicitly disable any caching on iOS Safari, Cloudflare, proxies, or browsers
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'Expires': '0',
      'Surrogate-Control': 'no-store'
    });

    const rawCode = String(req.params.code || '').trim();
    if (!rawCode) {
      return next(new AppError('Product code or barcode is required.', 400));
    }

    // Support serialized unit codes like 603900753096928-042 or query/body param ?unit=42
    let baseCode = rawCode;
    let unitNum = req.query.unit || req.body?.unit ? parseInt(req.query.unit || req.body?.unit, 10) : null;
    if (rawCode.includes('-')) {
      const lastHyphen = rawCode.lastIndexOf('-');
      const suffix = rawCode.slice(lastHyphen + 1).trim();
      if (/^\d+$/.test(suffix)) {
        baseCode = rawCode.slice(0, lastHyphen).trim();
        if (!unitNum) unitNum = parseInt(suffix, 10);
      } else {
        baseCode = rawCode.split('-')[0].trim();
      }
    }

    const item = await InventoryItem.findOne({
      $or: [
      { barcode: rawCode },
        { barcode: baseCode },
        { sku: rawCode },
        { sku: baseCode },
        { rfidTag: rawCode },
        { rfidTag: baseCode }
      ]
    });

    if (!item) {
      return res.status(404).json({
        status: 'fail',
      message: 'No registered product found matching code: ' + rawCode
      });
    }

    // Parse device telemetry (iPhone, Android, PC, Browser, IP, Time)
    const devInfo = parseDeviceInfo(req);

    // Check if client explicitly requests NO deduction (e.g. read-only query / already applied on client)
    const reqDeduct = req.query.deduct !== 'false' && req.body?.deduct !== false;
    const scanToken = (req.query.scanToken || req.body?.scanToken || '').trim();

    let shouldDeduct = reqDeduct;
    let alreadyDeducted = false;
    let deductReason = '';

    // Ensure scannedUnits and deductedTokens arrays exist
    if (!Array.isArray(item.scannedUnits)) item.scannedUnits = [];
    if (!Array.isArray(item.deductedTokens)) item.deductedTokens = [];
    if (!Array.isArray(item.scanHistory)) item.scanHistory = [];

    if (item.quantity <= 0) {
      shouldDeduct = false;
      alreadyDeducted = false;
      deductReason = 'Product is currently out of stock.';
    } else if (!reqDeduct) {
      shouldDeduct = false;
      alreadyDeducted = true;
      deductReason = 'Query requested without stock deduction.';
    } else if (unitNum != null && item.scannedUnits.includes(unitNum)) {
      // 1 QR code 1 product: Serialized Unit #X was already scanned & deducted
      shouldDeduct = false;
      alreadyDeducted = true;
      deductReason = `Unit #${unitNum} has already been verified and deducted from inventory.`;
    } else if (scanToken && item.deductedTokens.includes(scanToken)) {
      // Scan session token was already processed
      shouldDeduct = false;
      alreadyDeducted = true;
      deductReason = 'This scan code has already been applied.';
    } else if (unitNum == null) {
      // For un-serialized QR codes (e.g. base barcode):
      // Check if the same IP verified this product within the last 15 minutes to prevent rapid reload stock depletion
      const recentScanFromIp = item.scanHistory.find(h => {
        if (!h.ip || h.ip !== devInfo.ip) return false;
        if (!h.scannedAt) return false;
        const ageMs = Date.now() - new Date(h.scannedAt).getTime();
        return ageMs >= 0 && ageMs < 15 * 60 * 1000 && (h.delta === -1 || h.action === 'qr_scan');
      });

      if (recentScanFromIp) {
        shouldDeduct = false;
        alreadyDeducted = true;
        deductReason = 'Product already verified from this device recently.';
      }
    }

    // Update item metrics
    item.totalScanCount = (item.totalScanCount || 0) + 1;
    item.lastScannedAt = new Date();

    const previousStock = item.quantity || 0;

    if (shouldDeduct) {
      item.quantity = Math.max(0, item.quantity - 1);
      item.status = computeStatus(item.quantity, item.minStockThreshold);

      if (unitNum != null) {
        item.scannedUnits.push(unitNum);
      }
      if (scanToken) {
        item.deductedTokens.push(scanToken);
        if (item.deductedTokens.length > 200) {
          item.deductedTokens = item.deductedTokens.slice(-200);
        }
      }

      item.scanHistory.unshift({
        scannedAt: new Date(),
        action: unitNum ? `qr_scan_unit_${unitNum}` : 'qr_scan',
        unitNumber: unitNum,
        scannedCode: rawCode,
        previousStock,
        remainingStock: item.quantity,
        delta: -1,
        ip: devInfo.ip,
        location: item.location || 'Warehouse',
        deviceId: `${devInfo.deviceModel} (${devInfo.browser})`,
        notes: unitNum
          ? `Scanned Unit #${unitNum} (${rawCode}) via camera from IP ${devInfo.ip || 'Unknown'} • Stock: ${previousStock} → ${item.quantity}`
          : `Scanned via camera from IP ${devInfo.ip || 'Unknown'} • Stock: ${previousStock} → ${item.quantity}`
      });

      if (item.scanHistory.length > 50) {
        item.scanHistory = item.scanHistory.slice(0, 50);
      }

      await item.save().catch((err) => console.warn('Item save warning:', err.message));

      // Create persistent scan log in MongoDB with unit number and stock change
      ProductScanLog.create({
        user: item.user,
        inventoryItem: item._id,
        productName: item.productName,
        sku: item.sku,
        barcode: rawCode,
        unitNumber: unitNum,
        scannedCode: rawCode,
        previousStock,
        remainingStock: item.quantity,
        deviceType: devInfo.deviceType,
        deviceModel: devInfo.deviceModel,
        os: devInfo.os,
        browser: devInfo.browser,
        ip: devInfo.ip,
        userAgent: devInfo.userAgent,
        scanMethod: 'camera_qr',
        location: item.location || 'Shelf A-04',
        scannedAt: new Date()
      }).catch(err => console.warn('ProductScanLog creation warning:', err.message));
    } else {
      await item.save().catch(() => {});
    }

    const remainingStock = item.quantity;

    res.status(200).json({
      status: 'success',
      data: {
        item: {
          _id: item._id,
          productName: item.productName,
          barcode: item.barcode,
          scannedCode: rawCode,
          scannedUnitNumber: unitNum,
          previousStock,
          remainingStock,
          totalQuantity: remainingStock,
          labelTemplate: item.labelTemplate,
          quantity: remainingStock,
          unitPrice: item.unitPrice,
          status: item.status,
          notes: item.notes,
          totalScanCount: item.totalScanCount,
          lastScannedAt: item.lastScannedAt,
          scanHistory: item.scanHistory,
          alreadyDeducted: Boolean(alreadyDeducted),
          deductedThisScan: Boolean(shouldDeduct),
          deductReason: deductReason || (shouldDeduct ? 'Deducted 1 unit for authentic scan' : '')
        }
      }
    });
  });

/**
 * Get all recent scan logs for current user (with device, time, IP, product)
 */
exports.getScanLogs = catchAsync(async (req, res, next) => {
  const { limit = 100, page = 1, deviceType, inventoryItemId, productName, search } = req.query;
  const userId = req.user._id || req.user.id;
  const userObjId = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(String(userId)) : userId;
  const filter = { user: { $in: [userObjId, String(userId)] } };

  if (deviceType && deviceType !== 'all') {
    filter.deviceType = deviceType;
  }
  if (inventoryItemId) {
    filter.inventoryItem = inventoryItemId;
  }
  if (productName && productName !== 'all') {
    filter.productName = { $regex: productName.trim(), $options: 'i' };
  }
  if (search && search.trim()) {
    const s = search.trim();
    filter.$or = [
      { productName: { $regex: s, $options: 'i' } },
      { sku: { $regex: s, $options: 'i' } },
      { barcode: { $regex: s, $options: 'i' } },
      { scannedCode: { $regex: s, $options: 'i' } },
      { deviceModel: { $regex: s, $options: 'i' } },
      { ip: { $regex: s, $options: 'i' } }
    ];
  }

  const skip = (Math.max(1, parseInt(page, 10)) - 1) * parseInt(limit, 10);
  const [logs, total] = await Promise.all([
    ProductScanLog.find(filter)
      .sort({ scannedAt: -1 })
      .skip(skip)
      .limit(parseInt(limit, 10))
      .lean(),
    ProductScanLog.countDocuments(filter)
  ]);

  // Aggregate device breakdown
  const deviceCounts = await ProductScanLog.aggregate([
    { $match: { user: { $in: [userObjId, String(userId)] } } },
    { $group: { _id: '$deviceModel', count: { $sum: 1 } } },
    { $sort: { count: -1 } }
  ]);

  res.status(200).json({
    status: 'success',
    data: {
      logs,
      total,
      deviceCounts,
      page: parseInt(page, 10),
      totalPages: Math.ceil(total / parseInt(limit, 10))
    }
  });
});

/**
 * Get overall scan stats & analytics
 */
exports.getScanStats = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const userObjId = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(String(userId)) : userId;
  const matchUser = { user: { $in: [userObjId, String(userId)] } };

  const totalScans = await ProductScanLog.countDocuments(matchUser);

  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const scansToday = await ProductScanLog.countDocuments({
    ...matchUser,
    scannedAt: { $gte: oneDayAgo }
  });

  const byDevice = await ProductScanLog.aggregate([
    { $match: matchUser },
    { $group: { _id: '$deviceType', count: { $sum: 1 } } }
  ]);

  const topProducts = await ProductScanLog.aggregate([
    { $match: matchUser },
    { $group: { _id: '$productName', count: { $sum: 1 }, barcode: { $first: '$barcode' } } },
    { $sort: { count: -1 } },
    { $limit: 5 }
  ]);

  res.status(200).json({
    status: 'success',
    data: {
      totalScans,
      scansToday,
      byDevice,
      topProducts
    }
  });
});

/**
 * Helper: extract pack multiplier from variation (e.g. "Pack of 2", "2 PACK", "2 Packs")
 */
const getPackMultiplier = (variation = '') => {
  if (!variation || typeof variation !== 'string') return 1;
  const v = variation.trim();
  const match =
    v.match(/(?:pack\s*of\s*|packung\s*|pack\s*|set\s*of\s*)(\d+)/i) ||
    v.match(/(\d+)\s*(?:packs?|packung|er[- ]?pack|st[üu]ck|stk|pcs|set)\b/i);
  if (match && match[1]) {
    const num = parseInt(match[1], 10);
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

/**
 * Helper: parse orderDate strings like "DD.MM.YYYY" or ISO dates safely
 */
const parseOrderDateSafe = (dateStr) => {
  if (!dateStr) return null;
  if (dateStr instanceof Date && !isNaN(dateStr.getTime())) return dateStr;
  const str = String(dateStr).trim();
  const deMatch = str.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (deMatch) {
    const d = new Date(parseInt(deMatch[3], 10), parseInt(deMatch[2], 10) - 1, parseInt(deMatch[1], 10));
    if (!isNaN(d.getTime())) return d;
  }
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? null : parsed;
};

// Short-lived per-query response cache (2 min TTL, stale-while-revalidate) so switching tabs/filters is <5ms
const printedSalesResponseCache = new Map();
const PRINTED_SALES_CACHE_TTL_MS = 2 * 60 * 1000;

/**
 * Get Printed Sales Analytics (strictly orders with status === 'printed')
 * Uses a single server-side MongoDB $facet aggregation (~200-350ms vs ~23s raw fetch).
 * Supports filtering by `days` (e.g. 1, 7, 14, 30, 60, 90, 180, 365, 'all'),
 * custom `startDate` & `endDate` (YYYY-MM-DD), and `country`.
 */
exports.getPrintedSalesStats = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const userObjId = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(String(userId)) : userId;

  const { days = '30', startDate = '', endDate = '', country = 'all', refresh = '' } = req.query;
  const countryUpper = country && country !== 'all' ? String(country).trim().toUpperCase() : 'all';
  const cacheKey = `${String(userId)}|${days}|${startDate}|${endDate}|${countryUpper}`;

  const cached = printedSalesResponseCache.get(cacheKey);
  if (cached && refresh !== 'true' && (Date.now() - cached.timestamp < PRINTED_SALES_CACHE_TTL_MS)) {
    return res.status(200).json(cached.payload);
  }

  const TemuOrder = require('../models/temuOrder.model');
  const EbayOrder = require('../models/ebayOrder.model');

  // Determine active date window
  let rangeStart = null;
  let rangeEnd = null;
  let effectiveDays = null;

  if (startDate || endDate) {
    if (startDate) {
      const sd = new Date(`${startDate}T00:00:00.000Z`);
      if (!isNaN(sd.getTime())) rangeStart = sd;
    }
    if (endDate) {
      const ed = new Date(`${endDate}T23:59:59.999Z`);
      if (!isNaN(ed.getTime())) rangeEnd = ed;
    }
    if (rangeStart && rangeEnd) {
      effectiveDays = Math.max(1, Math.ceil((rangeEnd.getTime() - rangeStart.getTime()) / (24 * 60 * 60 * 1000)));
    }
  } else if (days && String(days).toLowerCase() !== 'all') {
    const parsedDays = parseInt(days, 10);
    if (!isNaN(parsedDays) && parsedDays > 0) {
      effectiveDays = parsedDays;
      rangeEnd = new Date();
      rangeStart = new Date(Date.now() - parsedDays * 24 * 60 * 60 * 1000);
    }
  }

  // Build reusable MongoDB $facet pipeline so all heavy work happens inside MongoDB
  const buildPipeline = (matchUser) => {
    const filteredMatch = {};
    if (rangeStart || rangeEnd) {
      filteredMatch.effDate = {};
      if (rangeStart) filteredMatch.effDate.$gte = rangeStart;
      if (rangeEnd) filteredMatch.effDate.$lte = rangeEnd;
    }
    if (countryUpper !== 'all') {
      filteredMatch.normCountry = countryUpper;
    }

    const lineItemsStage = {
      $addFields: {
        rawLineItems: {
          $cond: [
            { $gt: [{ $size: { $ifNull: ['$items', []] } }, 0] },
            {
              $map: {
                input: '$items',
                as: 'it',
                in: {
                  articleName: {
                    $trim: {
                      input: { $ifNull: ['$$it.articleName', { $ifNull: ['$articleName', 'Unknown Product'] }] }
                    }
                  },
                  variation: {
                    $let: {
                      vars: {
                        v: { $trim: { input: { $ifNull: ['$$it.variation', { $ifNull: ['$variation', 'Standard'] }] } } }
                      },
                      in: { $cond: [{ $eq: ['$$v', ''] }, 'Standard', '$$v'] }
                    }
                  },
                  sku: { $trim: { input: { $ifNull: ['$$it.sku', { $ifNull: ['$sku', ''] }] } } },
                  unitQty: { $max: [1, { $toDouble: { $ifNull: ['$$it.quantity', 1] } }] },
                  price: { $toDouble: { $ifNull: ['$$it.price', 0] } },
                  productImage: { $ifNull: ['$$it.productImage', { $ifNull: ['$productImage', ''] }] }
                }
              }
            },
            [
              {
                articleName: { $trim: { input: { $ifNull: ['$articleName', 'Unknown Product'] } } },
                variation: {
                  $let: {
                    vars: { v: { $trim: { input: { $ifNull: ['$variation', 'Standard'] } } } },
                    in: { $cond: [{ $eq: ['$$v', ''] }, 'Standard', '$$v'] }
                  }
                },
                sku: { $trim: { input: { $ifNull: ['$sku', ''] } } },
                unitQty: { $max: [1, { $toDouble: { $ifNull: ['$quantity', 1] } }] },
                price: { $toDouble: { $ifNull: ['$price', 0] } },
                productImage: { $ifNull: ['$productImage', ''] }
              }
            ]
          ]
        },
        orderTotalPrice: { $toDouble: { $ifNull: ['$price', 0] } },
        dateKey: { $dateToString: { format: '%Y-%m-%d', date: '$effDate' } }
      }
    };

    const allocRevenueStage = {
      $addFields: {
        linePriceSum: {
          $reduce: {
            input: '$rawLineItems',
            initialValue: 0,
            in: { $add: ['$$value', { $multiply: ['$$this.price', '$$this.unitQty'] }] }
          }
        },
        totalLineQty: {
          $max: [
            1,
            {
              $reduce: {
                input: '$rawLineItems',
                initialValue: 0,
                in: { $add: ['$$value', '$$this.unitQty'] }
              }
            }
          ]
        }
      }
    };

    const itemRevProject = {
      $addFields: {
        itemRev: {
          $cond: [
            { $and: [{ $gt: ['$linePriceSum', 0] }, { $gt: ['$rawLineItems.price', 0] }] },
            { $multiply: ['$rawLineItems.price', '$rawLineItems.unitQty'] },
            {
              $cond: [
                { $gt: ['$orderTotalPrice', 0] },
                { $divide: [{ $multiply: ['$orderTotalPrice', '$rawLineItems.unitQty'] }, '$totalLineQty'] },
                0
              ]
            }
          ]
        }
      }
    };

    const filterStages = Object.keys(filteredMatch).length > 0 ? [{ $match: filteredMatch }] : [];

    return [
      { $match: { user: matchUser, status: 'printed' } },
      {
        $project: {
          orderNum: 1,
          articleName: 1,
          variation: 1,
          sku: 1,
          quantity: 1,
          price: 1,
          productImage: 1,
          items: 1,
          effDate: { $ifNull: ['$shippedAt', { $ifNull: ['$trackingUploadedAt', '$createdAt'] }] },
          normCountry: { $toUpper: { $trim: { input: { $ifNull: ['$country', 'DE'] } } } }
        }
      },
      {
        $facet: {
          availableCountries: [
            { $group: { _id: '$normCountry' } },
            { $sort: { _id: 1 } }
          ],
          totals: [
            ...filterStages,
            {
              $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                totalRevenue: { $sum: { $toDouble: { $ifNull: ['$price', 0] } } },
                minDate: { $min: '$effDate' },
                maxDate: { $max: '$effDate' }
              }
            }
          ],
          dailyOrders: [
            ...filterStages,
            {
              $group: {
                _id: { $dateToString: { format: '%Y-%m-%d', date: '$effDate' } },
                orders: { $sum: 1 },
                revenue: { $sum: { $toDouble: { $ifNull: ['$price', 0] } } }
              }
            },
            { $sort: { _id: 1 } }
          ],
          dailyItems: [
            ...filterStages,
            lineItemsStage,
            { $unwind: '$rawLineItems' },
            {
              $group: {
                _id: { date: '$dateKey', variation: '$rawLineItems.variation' },
                unitQty: { $sum: '$rawLineItems.unitQty' }
              }
            }
          ],
          countryOrders: [
            ...filterStages,
            {
              $group: {
                _id: '$normCountry',
                orders: { $sum: 1 },
                revenue: { $sum: { $toDouble: { $ifNull: ['$price', 0] } } }
              }
            }
          ],
          productOrderCounts: [
            ...filterStages,
            lineItemsStage,
            { $unwind: '$rawLineItems' },
            {
              $group: {
                _id: { prodKey: { $toLower: '$rawLineItems.articleName' }, orderKey: { $ifNull: ['$orderNum', '$_id'] } }
              }
            },
            {
              $group: {
                _id: '$_id.prodKey',
                ordersCount: { $sum: 1 }
              }
            }
          ],
          prodVarOrderCounts: [
            ...filterStages,
            lineItemsStage,
            { $unwind: '$rawLineItems' },
            {
              $group: {
                _id: {
                  prodKey: { $toLower: '$rawLineItems.articleName' },
                  varKey: { $toLower: '$rawLineItems.variation' },
                  orderKey: { $ifNull: ['$orderNum', '$_id'] }
                }
              }
            },
            {
              $group: {
                _id: { prodKey: '$_id.prodKey', varKey: '$_id.varKey' },
                ordersCount: { $sum: 1 }
              }
            }
          ],
          byProdVarCountry: [
            ...filterStages,
            lineItemsStage,
            allocRevenueStage,
            { $unwind: '$rawLineItems' },
            itemRevProject,
            {
              $group: {
                _id: {
                  prodKey: { $toLower: '$rawLineItems.articleName' },
                  varKey: { $toLower: '$rawLineItems.variation' },
                  country: '$normCountry'
                },
                articleName: { $first: '$rawLineItems.articleName' },
                variation: { $first: '$rawLineItems.variation' },
                sku: { $max: '$rawLineItems.sku' },
                productImage: { $max: '$rawLineItems.productImage' },
                unitQty: { $sum: '$rawLineItems.unitQty' },
                revenue: { $sum: '$itemRev' },
                lastSoldAt: { $max: '$effDate' }
              }
            }
          ]
        }
      }
    ];
  };

  const [temuAggArr, ebayAggArr] = await Promise.all([
    TemuOrder.aggregate(buildPipeline(userObjId)).allowDiskUse(true),
    EbayOrder.aggregate(buildPipeline(userObjId)).allowDiskUse(true).catch(() => [])
  ]);

  const sources = [temuAggArr?.[0], ebayAggArr?.[0]].filter(Boolean);

  const availableCountriesSet = new Set();
  const dailyMap = new Map();
  const countryTotalsMap = new Map();
  const productOrderCountMap = new Map();
  const prodVarOrderCountMap = new Map();
  const productMap = new Map();
  const variationFlatMap = new Map();

  let totalOrders = 0;
  let totalRevenue = 0;
  let totalUnitQty = 0;
  let totalPhysicalUnits = 0;
  let minOrderDateMs = Infinity;
  let maxOrderDateMs = 0;

  for (const src of sources) {
    for (const c of (src.availableCountries || [])) {
      if (c._id) availableCountriesSet.add(c._id);
    }

    const tot = src.totals?.[0];
    if (tot) {
      totalOrders += tot.totalOrders || 0;
      totalRevenue += tot.totalRevenue || 0;
      if (tot.minDate) {
        const ms = new Date(tot.minDate).getTime();
        if (ms < minOrderDateMs) minOrderDateMs = ms;
      }
      if (tot.maxDate) {
        const ms = new Date(tot.maxDate).getTime();
        if (ms > maxOrderDateMs) maxOrderDateMs = ms;
      }
    }

    for (const d of (src.dailyOrders || [])) {
      if (!d._id) continue;
      if (!dailyMap.has(d._id)) {
        dailyMap.set(d._id, { date: d._id, orders: 0, unitQty: 0, physicalUnits: 0, revenue: 0 });
      }
      const entry = dailyMap.get(d._id);
      entry.orders += d.orders || 0;
      entry.revenue += d.revenue || 0;
    }

    for (const di of (src.dailyItems || [])) {
      const dateKey = di._id?.date;
      if (!dateKey) continue;
      if (!dailyMap.has(dateKey)) {
        dailyMap.set(dateKey, { date: dateKey, orders: 0, unitQty: 0, physicalUnits: 0, revenue: 0 });
      }
      const uq = di.unitQty || 0;
      const mult = getPackMultiplier(di._id?.variation || '');
      const phys = uq * mult;
      const entry = dailyMap.get(dateKey);
      entry.unitQty += uq;
      entry.physicalUnits += phys;
    }

    for (const co of (src.countryOrders || [])) {
      const code = co._id || 'DE';
      if (!countryTotalsMap.has(code)) {
        countryTotalsMap.set(code, { country: code, orders: 0, unitQty: 0, physicalUnits: 0, revenue: 0 });
      }
      const entry = countryTotalsMap.get(code);
      entry.orders += co.orders || 0;
      entry.revenue += co.revenue || 0;
    }

    for (const poc of (src.productOrderCounts || [])) {
      const k = poc._id;
      productOrderCountMap.set(k, (productOrderCountMap.get(k) || 0) + (poc.ordersCount || 0));
    }

    for (const pvoc of (src.prodVarOrderCounts || [])) {
      const k = `${pvoc._id.prodKey}|||${pvoc._id.varKey}`;
      prodVarOrderCountMap.set(k, (prodVarOrderCountMap.get(k) || 0) + (pvoc.ordersCount || 0));
    }

    for (const row of (src.byProdVarCountry || [])) {
      const prodKey = row._id.prodKey;
      const varKey = row._id.varKey;
      const ordCountry = row._id.country || 'DE';
      const articleName = row.articleName || 'Unknown Product';
      const variation = row.variation || 'Standard';
      const uq = row.unitQty || 0;
      const mult = getPackMultiplier(variation);
      const phys = uq * mult;
      const rev = row.revenue || 0;
      const lastIso = row.lastSoldAt ? new Date(row.lastSoldAt).toISOString() : '';

      totalUnitQty += uq;
      totalPhysicalUnits += phys;

      // Update country unit counts
      if (!countryTotalsMap.has(ordCountry)) {
        countryTotalsMap.set(ordCountry, { country: ordCountry, orders: 0, unitQty: 0, physicalUnits: 0, revenue: 0 });
      }
      const cEntry = countryTotalsMap.get(ordCountry);
      cEntry.unitQty += uq;
      cEntry.physicalUnits += phys;

      // Aggregate Product
      if (!productMap.has(prodKey)) {
        productMap.set(prodKey, {
          prodKey,
          articleName,
          productImage: row.productImage || '',
          unitQty: 0,
          physicalUnits: 0,
          revenue: 0,
          lastSoldAt: lastIso,
          variationsMap: new Map(),
          countriesMap: new Map(),
          skusSet: new Set()
        });
      }
      const pEntry = productMap.get(prodKey);
      if (!pEntry.productImage && row.productImage) pEntry.productImage = row.productImage;
      pEntry.unitQty += uq;
      pEntry.physicalUnits += phys;
      pEntry.revenue += rev;
      if (lastIso > pEntry.lastSoldAt) pEntry.lastSoldAt = lastIso;
      if (row.sku) pEntry.skusSet.add(row.sku);
      pEntry.countriesMap.set(ordCountry, (pEntry.countriesMap.get(ordCountry) || 0) + uq);

      // Sub-variation inside product
      const fullVarKey = `${prodKey}|||${varKey}`;
      if (!pEntry.variationsMap.has(varKey)) {
        pEntry.variationsMap.set(varKey, {
          varKey,
          variation,
          sku: row.sku || '',
          unitQty: 0,
          physicalUnits: 0,
          revenue: 0
        });
      }
      const vSub = pEntry.variationsMap.get(varKey);
      if (!vSub.sku && row.sku) vSub.sku = row.sku;
      vSub.unitQty += uq;
      vSub.physicalUnits += phys;
      vSub.revenue += rev;

      // Flat Product + Variation
      if (!variationFlatMap.has(fullVarKey)) {
        variationFlatMap.set(fullVarKey, {
          fullVarKey,
          articleName,
          variation,
          sku: row.sku || '',
          productImage: row.productImage || '',
          unitQty: 0,
          physicalUnits: 0,
          revenue: 0,
          lastSoldAt: lastIso,
          countriesMap: new Map()
        });
      }
      const fEntry = variationFlatMap.get(fullVarKey);
      if (!fEntry.productImage && row.productImage) fEntry.productImage = row.productImage;
      if (!fEntry.sku && row.sku) fEntry.sku = row.sku;
      fEntry.unitQty += uq;
      fEntry.physicalUnits += phys;
      fEntry.revenue += rev;
      if (lastIso > fEntry.lastSoldAt) fEntry.lastSoldAt = lastIso;
      fEntry.countriesMap.set(ordCountry, (fEntry.countriesMap.get(ordCountry) || 0) + uq);
    }
  }

  const spanDays = effectiveDays || (
    maxOrderDateMs > minOrderDateMs
      ? Math.max(1, Math.ceil((maxOrderDateMs - minOrderDateMs) / (24 * 60 * 60 * 1000)) + 1)
      : 1
  );

  const products = Array.from(productMap.values())
    .map(p => ({
      articleName: p.articleName,
      productImage: p.productImage,
      skus: Array.from(p.skusSet),
      ordersCount: productOrderCountMap.get(p.prodKey) || 0,
      unitQty: p.unitQty,
      physicalUnits: p.physicalUnits,
      avgPerDay: Number((p.unitQty / spanDays).toFixed(1)),
      revenue: Number(p.revenue.toFixed(2)),
      lastSoldAt: p.lastSoldAt,
      variations: Array.from(p.variationsMap.values())
        .map(v => ({
          variation: v.variation,
          sku: v.sku,
          ordersCount: prodVarOrderCountMap.get(`${p.prodKey}|||${v.varKey}`) || 0,
          unitQty: v.unitQty,
          physicalUnits: v.physicalUnits,
          revenue: Number(v.revenue.toFixed(2))
        }))
        .sort((a, b) => b.unitQty - a.unitQty),
      topCountries: Array.from(p.countriesMap.entries())
        .map(([code, qty]) => ({ country: code, unitQty: qty }))
        .sort((a, b) => b.unitQty - a.unitQty)
        .slice(0, 5)
    }))
    .sort((a, b) => b.unitQty - a.unitQty);

  const productVariations = Array.from(variationFlatMap.values())
    .map(v => ({
      articleName: v.articleName,
      variation: v.variation,
      sku: v.sku,
      productImage: v.productImage,
      ordersCount: prodVarOrderCountMap.get(v.fullVarKey) || 0,
      unitQty: v.unitQty,
      physicalUnits: v.physicalUnits,
      avgPerDay: Number((v.unitQty / spanDays).toFixed(1)),
      revenue: Number(v.revenue.toFixed(2)),
      lastSoldAt: v.lastSoldAt,
      topCountries: Array.from(v.countriesMap.entries())
        .map(([code, qty]) => ({ country: code, unitQty: qty }))
        .sort((a, b) => b.unitQty - a.unitQty)
        .slice(0, 5)
    }))
    .sort((a, b) => b.unitQty - a.unitQty);

  const dailySeries = Array.from(dailyMap.values())
    .map(d => ({ ...d, revenue: Number(d.revenue.toFixed(2)) }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const countrySummary = Array.from(countryTotalsMap.values())
    .map(c => ({ ...c, revenue: Number(c.revenue.toFixed(2)) }))
    .sort((a, b) => b.unitQty - a.unitQty);

  const responsePayload = {
    status: 'success',
    data: {
      summary: {
        totalOrders,
        totalUnitQty,
        totalPhysicalUnits,
        totalRevenue: Number(totalRevenue.toFixed(2)),
        uniqueProducts: products.length,
        uniqueVariations: productVariations.length,
        avgOrdersPerDay: Number((totalOrders / spanDays).toFixed(1)),
        avgUnitsPerDay: Number((totalUnitQty / spanDays).toFixed(1)),
        spanDays
      },
      products,
      productVariations,
      dailySeries,
      countrySummary,
      availableCountries: Array.from(availableCountriesSet).sort()
    }
  };

  // Prevent unbounded cache growth
  if (printedSalesResponseCache.size > 100) {
    const oldestKey = printedSalesResponseCache.keys().next().value;
    if (oldestKey) printedSalesResponseCache.delete(oldestKey);
  }
  printedSalesResponseCache.set(cacheKey, { payload: responsePayload, timestamp: Date.now() });

  res.status(200).json(responsePayload);
});

// Cache AI forecasts per user+lang for 10 minutes (bypass with ?refresh=true)
const salesForecastCache = new Map();
const SALES_FORECAST_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * AI-Powered Next-Month (30-Day) Order & Demand Forecast
 * Aggregates historical Printed orders in MongoDB and invokes the app's Gemini AI model
 * to predict next month's orders, units, revenue, and per-product restock quantities.
 */
exports.getPrintedSalesForecast = catchAsync(async (req, res, next) => {
  const userId = req.user._id || req.user.id;
  const userObjId = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(String(userId)) : userId;
  const lang = req.query.lang === 'de' ? 'de' : 'en';
  const forceRefresh = req.query.refresh === 'true';
  const cacheKey = `${String(userId)}|${lang}`;

  const cached = salesForecastCache.get(cacheKey);
  if (cached && !forceRefresh && (Date.now() - cached.timestamp < SALES_FORECAST_CACHE_TTL_MS)) {
    return res.status(200).json(cached.payload);
  }

  const TemuOrder = require('../models/temuOrder.model');
  const EbayOrder = require('../models/ebayOrder.model');
  const User = require('../models/user.model');
  const geminiService = require('../services/gemini.service');

  const now = Date.now();
  const d7Cutoff = new Date(now - 7 * 24 * 60 * 60 * 1000);
  const d14Cutoff = new Date(now - 14 * 24 * 60 * 60 * 1000);
  const d30Cutoff = new Date(now - 30 * 24 * 60 * 60 * 1000);
  const d60Cutoff = new Date(now - 60 * 24 * 60 * 60 * 1000);
  const d84Cutoff = new Date(now - 84 * 24 * 60 * 60 * 1000); // 12 weeks

  const buildForecastPipeline = (matchUser) => {
    const lineItemsStage = {
      $addFields: {
        rawLineItems: {
          $cond: [
            { $gt: [{ $size: { $ifNull: ['$items', []] } }, 0] },
            {
              $map: {
                input: '$items',
                as: 'it',
                in: {
                  articleName: { $trim: { input: { $ifNull: ['$$it.articleName', { $ifNull: ['$articleName', 'Unknown Product'] }] } } },
                  variation: {
                    $let: {
                      vars: { v: { $trim: { input: { $ifNull: ['$$it.variation', { $ifNull: ['$variation', 'Standard'] }] } } } },
                      in: { $cond: [{ $eq: ['$$v', ''] }, 'Standard', '$$v'] }
                    }
                  },
                  unitQty: { $max: [1, { $toDouble: { $ifNull: ['$$it.quantity', 1] } }] },
                  productImage: { $ifNull: ['$$it.productImage', { $ifNull: ['$productImage', ''] }] }
                }
              }
            },
            [
              {
                articleName: { $trim: { input: { $ifNull: ['$articleName', 'Unknown Product'] } } },
                variation: {
                  $let: {
                    vars: { v: { $trim: { input: { $ifNull: ['$variation', 'Standard'] } } } },
                    in: { $cond: [{ $eq: ['$$v', ''] }, 'Standard', '$$v'] }
                  }
                },
                unitQty: { $max: [1, { $toDouble: { $ifNull: ['$quantity', 1] } }] },
                productImage: { $ifNull: ['$productImage', ''] }
              }
            ]
          ]
        }
      }
    };

    return [
      { $match: { user: matchUser, status: 'printed' } },
      {
        $project: {
          orderNum: 1,
          articleName: 1,
          variation: 1,
          quantity: 1,
          price: { $toDouble: { $ifNull: ['$price', 0] } },
          productImage: 1,
          items: 1,
          effDate: { $ifNull: ['$shippedAt', { $ifNull: ['$trackingUploadedAt', '$createdAt'] }] },
          normCountry: { $toUpper: { $trim: { input: { $ifNull: ['$country', 'DE'] } } } }
        }
      },
      {
        $facet: {
          windowOrders: [
            {
              $group: {
                _id: null,
                allOrders: { $sum: 1 },
                allRevenue: { $sum: '$price' },
                minDate: { $min: '$effDate' },
                maxDate: { $max: '$effDate' },
                d7Orders: { $sum: { $cond: [{ $gte: ['$effDate', d7Cutoff] }, 1, 0] } },
                d7Revenue: { $sum: { $cond: [{ $gte: ['$effDate', d7Cutoff] }, '$price', 0] } },
                d14Orders: { $sum: { $cond: [{ $gte: ['$effDate', d14Cutoff] }, 1, 0] } },
                d14Revenue: { $sum: { $cond: [{ $gte: ['$effDate', d14Cutoff] }, '$price', 0] } },
                d30Orders: { $sum: { $cond: [{ $gte: ['$effDate', d30Cutoff] }, 1, 0] } },
                d30Revenue: { $sum: { $cond: [{ $gte: ['$effDate', d30Cutoff] }, '$price', 0] } },
                prev30Orders: {
                  $sum: {
                    $cond: [
                      { $and: [{ $lt: ['$effDate', d30Cutoff] }, { $gte: ['$effDate', d60Cutoff] }] },
                      1,
                      0
                    ]
                  }
                },
                prev30Revenue: {
                  $sum: {
                    $cond: [
                      { $and: [{ $lt: ['$effDate', d30Cutoff] }, { $gte: ['$effDate', d60Cutoff] }] },
                      '$price',
                      0
                    ]
                  }
                }
              }
            }
          ],
          weeklyOrders: [
            { $match: { effDate: { $gte: d84Cutoff } } },
            {
              $group: {
                _id: { $dateToString: { format: '%Y-W%V', date: '$effDate' } },
                weekStart: { $min: { $dateToString: { format: '%Y-%m-%d', date: '$effDate' } } },
                orders: { $sum: 1 },
                revenue: { $sum: '$price' }
              }
            },
            { $sort: { _id: 1 } }
          ],
          topMarkets30d: [
            { $match: { effDate: { $gte: d30Cutoff } } },
            {
              $group: {
                _id: '$normCountry',
                orders: { $sum: 1 },
                unitQty: { $sum: { $max: [1, { $toDouble: { $ifNull: ['$quantity', 1] } }] } },
                revenue: { $sum: '$price' }
              }
            },
            { $sort: { orders: -1 } },
            { $limit: 10 }
          ],
          productWindows: [
            lineItemsStage,
            { $unwind: '$rawLineItems' },
            {
              $group: {
                _id: {
                  prodKey: { $toLower: '$rawLineItems.articleName' },
                  variation: '$rawLineItems.variation'
                },
                articleName: { $first: '$rawLineItems.articleName' },
                productImage: { $max: '$rawLineItems.productImage' },
                allUnits: { $sum: '$rawLineItems.unitQty' },
                d7Units: { $sum: { $cond: [{ $gte: ['$effDate', d7Cutoff] }, '$rawLineItems.unitQty', 0] } },
                d14Units: { $sum: { $cond: [{ $gte: ['$effDate', d14Cutoff] }, '$rawLineItems.unitQty', 0] } },
                d30Units: { $sum: { $cond: [{ $gte: ['$effDate', d30Cutoff] }, '$rawLineItems.unitQty', 0] } },
                prev30Units: {
                  $sum: {
                    $cond: [
                      { $and: [{ $lt: ['$effDate', d30Cutoff] }, { $gte: ['$effDate', d60Cutoff] }] },
                      '$rawLineItems.unitQty',
                      0
                    ]
                  }
                },
                d30OrderIds: {
                  $addToSet: { $cond: [{ $gte: ['$effDate', d30Cutoff] }, { $ifNull: ['$orderNum', '$_id'] }, '$$REMOVE'] }
                },
                d7OrderIds: {
                  $addToSet: { $cond: [{ $gte: ['$effDate', d7Cutoff] }, { $ifNull: ['$orderNum', '$_id'] }, '$$REMOVE'] }
                }
              }
            },
            {
              $project: {
                articleName: 1,
                productImage: 1,
                allUnits: 1,
                d7Units: 1,
                d14Units: 1,
                d30Units: 1,
                prev30Units: 1,
                d30Orders: { $size: '$d30OrderIds' },
                d7Orders: { $size: '$d7OrderIds' }
              }
            }
          ]
        }
      }
    ];
  };

  const [temuAgg, ebayAgg, userDoc] = await Promise.all([
    TemuOrder.aggregate(buildForecastPipeline(userObjId)).allowDiskUse(true),
    EbayOrder.aggregate(buildForecastPipeline(userObjId)).allowDiskUse(true).catch(() => []),
    User.findById(userObjId).select('geminiApiKey geminiModel').lean().catch(() => null)
  ]);

  const sources = [temuAgg?.[0], ebayAgg?.[0]].filter(Boolean);

  const w = {
    allOrders: 0, allRevenue: 0, allUnits: 0, allPhysical: 0,
    d7Orders: 0, d7Revenue: 0, d7Units: 0, d7Physical: 0,
    d14Orders: 0, d14Revenue: 0, d14Units: 0, d14Physical: 0,
    d30Orders: 0, d30Revenue: 0, d30Units: 0, d30Physical: 0,
    prev30Orders: 0, prev30Revenue: 0, prev30Units: 0, prev30Physical: 0,
    minDateMs: Infinity, maxDateMs: 0
  };

  const weeklyMap = new Map();
  const marketMap = new Map();
  const prodMap = new Map();

  for (const src of sources) {
    const wo = src.windowOrders?.[0];
    if (wo) {
      w.allOrders += wo.allOrders || 0;
      w.allRevenue += wo.allRevenue || 0;
      w.d7Orders += wo.d7Orders || 0;
      w.d7Revenue += wo.d7Revenue || 0;
      w.d14Orders += wo.d14Orders || 0;
      w.d14Revenue += wo.d14Revenue || 0;
      w.d30Orders += wo.d30Orders || 0;
      w.d30Revenue += wo.d30Revenue || 0;
      w.prev30Orders += wo.prev30Orders || 0;
      w.prev30Revenue += wo.prev30Revenue || 0;
      if (wo.minDate) w.minDateMs = Math.min(w.minDateMs, new Date(wo.minDate).getTime());
      if (wo.maxDate) w.maxDateMs = Math.max(w.maxDateMs, new Date(wo.maxDate).getTime());
    }

    for (const wk of (src.weeklyOrders || [])) {
      if (!wk._id) continue;
      if (!weeklyMap.has(wk._id)) {
        weeklyMap.set(wk._id, { week: wk._id, weekStart: wk.weekStart, orders: 0, revenue: 0 });
      }
      const entry = weeklyMap.get(wk._id);
      entry.orders += wk.orders || 0;
      entry.revenue += wk.revenue || 0;
    }

    for (const m of (src.topMarkets30d || [])) {
      const code = m._id || 'DE';
      if (!marketMap.has(code)) {
        marketMap.set(code, { country: code, orders: 0, unitQty: 0, revenue: 0 });
      }
      const entry = marketMap.get(code);
      entry.orders += m.orders || 0;
      entry.unitQty += m.unitQty || 0;
      entry.revenue += m.revenue || 0;
    }

    for (const pw of (src.productWindows || [])) {
      const prodKey = pw._id.prodKey;
      const mult = getPackMultiplier(pw._id.variation || '');
      const u7 = pw.d7Units || 0;
      const u14 = pw.d14Units || 0;
      const u30 = pw.d30Units || 0;
      const uPrev30 = pw.prev30Units || 0;
      const uAll = pw.allUnits || 0;

      w.d7Units += u7; w.d7Physical += u7 * mult;
      w.d14Units += u14; w.d14Physical += u14 * mult;
      w.d30Units += u30; w.d30Physical += u30 * mult;
      w.prev30Units += uPrev30; w.prev30Physical += uPrev30 * mult;
      w.allUnits += uAll; w.allPhysical += uAll * mult;

      if (!prodMap.has(prodKey)) {
        prodMap.set(prodKey, {
          articleName: pw.articleName || 'Unknown Product',
          productImage: pw.productImage || '',
          last7Orders: 0,
          last30Orders: 0,
          last7UnitQty: 0,
          last14UnitQty: 0,
          last30UnitQty: 0,
          prev30UnitQty: 0,
          last60UnitQty: 0,
          allTimeUnitQty: 0,
          last30PhysicalUnits: 0,
          last7PhysicalUnits: 0
        });
      }
      const p = prodMap.get(prodKey);
      if (!p.productImage && pw.productImage) p.productImage = pw.productImage;
      p.last7Orders += pw.d7Orders || 0;
      p.last30Orders += pw.d30Orders || 0;
      p.last7UnitQty += u7;
      p.last14UnitQty += u14;
      p.last30UnitQty += u30;
      p.prev30UnitQty += uPrev30;
      p.last60UnitQty += u30 + uPrev30;
      p.allTimeUnitQty += uAll;
      p.last30PhysicalUnits += u30 * mult;
      p.last7PhysicalUnits += u7 * mult;
    }
  }

  const allSpanDays = w.maxDateMs > w.minDateMs
    ? Math.max(1, Math.ceil((w.maxDateMs - w.minDateMs) / (24 * 60 * 60 * 1000)) + 1)
    : 1;

  // Weighted daily order & unit velocity (recent 7d: 45%, 30d: 35%, 60d: 20%)
  const r7Orders = w.d7Orders / 7;
  const r30Orders = w.d30Orders / 30;
  const r60Orders = (w.d30Orders + w.prev30Orders) / Math.min(60, Math.max(30, allSpanDays));
  const weightedDailyOrders = w.d30Orders > 0
    ? (0.45 * r7Orders + 0.35 * r30Orders + 0.20 * r60Orders)
    : (w.allOrders / allSpanDays);

  const r7Units = w.d7Units / 7;
  const r30Units = w.d30Units / 30;
  const r60Units = (w.d30Units + w.prev30Units) / Math.min(60, Math.max(30, allSpanDays));
  const weightedDailyUnits = w.d30Units > 0
    ? (0.45 * r7Units + 0.35 * r30Units + 0.20 * r60Units)
    : (w.allUnits / allSpanDays);

  const predictedOrders = Math.max(0, Math.round(weightedDailyOrders * 30));
  const predictedUnitQty = Math.max(predictedOrders, Math.round(weightedDailyUnits * 30));
  const physRatio = w.d30Units > 0 ? (w.d30Physical / w.d30Units) : (w.allUnits > 0 ? w.allPhysical / w.allUnits : 1);
  const predictedPhysicalUnits = Math.max(predictedUnitQty, Math.round(predictedUnitQty * physRatio));
  const avgOrderRev = w.d30Orders > 0 ? (w.d30Revenue / w.d30Orders) : (w.allOrders > 0 ? w.allRevenue / w.allOrders : 0);
  const predictedRevenue = Number((predictedOrders * avgOrderRev).toFixed(2));
  const growthTrendPct = w.d30Orders > 0
    ? Number((((predictedOrders - w.d30Orders) / w.d30Orders) * 100).toFixed(1))
    : 0;

  const spread = allSpanDays >= 45 ? 0.12 : allSpanDays >= 20 ? 0.18 : 0.25;
  const baseline = {
    predictedOrders,
    minOrders: Math.max(0, Math.round(predictedOrders * (1 - spread))),
    maxOrders: Math.round(predictedOrders * (1 + spread)),
    predictedUnitQty,
    predictedPhysicalUnits,
    predictedRevenue,
    growthTrendPct,
    confidence: allSpanDays >= 45 && w.d30Orders >= 50 ? 'High' : allSpanDays >= 14 && w.d30Orders >= 15 ? 'Medium' : 'Low'
  };

  const recentWindows = {
    last7d: {
      orders: w.d7Orders,
      unitQty: w.d7Units,
      revenue: Number(w.d7Revenue.toFixed(2)),
      avgOrdersPerDay: Number((w.d7Orders / 7).toFixed(1))
    },
    last14d: {
      orders: w.d14Orders,
      unitQty: w.d14Units,
      revenue: Number(w.d14Revenue.toFixed(2)),
      avgOrdersPerDay: Number((w.d14Orders / 14).toFixed(1))
    },
    last30d: {
      orders: w.d30Orders,
      unitQty: w.d30Units,
      revenue: Number(w.d30Revenue.toFixed(2)),
      avgOrdersPerDay: Number((w.d30Orders / 30).toFixed(1))
    },
    prev30d: {
      orders: w.prev30Orders,
      unitQty: w.prev30Units,
      revenue: Number(w.prev30Revenue.toFixed(2))
    },
    allTime: {
      orders: w.allOrders,
      unitQty: w.allUnits,
      revenue: Number(w.allRevenue.toFixed(2)),
      spanDays: allSpanDays
    }
  };

  const topProducts = Array.from(prodMap.values())
    .filter(p => p.last60UnitQty > 0 || p.allTimeUnitQty > 0)
    .map(p => {
      const pRate7 = p.last7UnitQty / 7;
      const pRate30 = p.last30UnitQty / 30;
      const pRate60 = p.last60UnitQty / Math.min(60, Math.max(30, allSpanDays));
      const wUnitRate = p.last30UnitQty > 0 ? (0.45 * pRate7 + 0.35 * pRate30 + 0.20 * pRate60) : (p.allTimeUnitQty / allSpanDays);
      const next30Units = Math.max(1, Math.round(wUnitRate * 30));
      const pOrdRatio = p.last30UnitQty > 0 ? (p.last30Orders / p.last30UnitQty) : 0.92;
      const next30Orders = Math.max(1, Math.round(next30Units * Math.min(1, pOrdRatio)));
      const pPhysRatio = p.last30UnitQty > 0 ? (p.last30PhysicalUnits / p.last30UnitQty) : 1;
      const next30Phys = Math.max(next30Units, Math.round(next30Units * pPhysRatio));
      const momentumPct = p.last30UnitQty > 0
        ? Number((((pRate7 * 30 - p.last30UnitQty) / p.last30UnitQty) * 100).toFixed(1))
        : 0;
      return {
        ...p,
        momentumPct,
        baselineNext30Orders: next30Orders,
        baselineNext30UnitQty: next30Units,
        baselineNext30PhysicalUnits: next30Phys
      };
    })
    .sort((a, b) => b.baselineNext30UnitQty - a.baselineNext30UnitQty)
    .slice(0, 12);

  const weeklyTotals = Array.from(weeklyMap.values())
    .map(x => ({ ...x, revenue: Number(x.revenue.toFixed(2)) }))
    .sort((a, b) => a.week.localeCompare(b.week));

  const topMarkets = Array.from(marketMap.values())
    .map(x => ({ ...x, revenue: Number(x.revenue.toFixed(2)) }))
    .sort((a, b) => b.orders - a.orders);

  const forecast = await geminiService.generateSalesForecast({
    recentWindows,
    weeklyTotals,
    topProducts,
    topMarkets,
    baseline,
    lang,
    apiKey: userDoc?.geminiApiKey || req.user?.geminiApiKey || process.env.GEMINI_API_KEY,
    model: userDoc?.geminiModel || req.user?.geminiModel || geminiService.DEFAULT_MODEL
  });

  const payload = {
    status: 'success',
    data: {
      forecast,
      historical: recentWindows,
      weeklyTotals,
      generatedAt: new Date().toISOString()
    }
  };

  if (salesForecastCache.size > 50) {
    const firstKey = salesForecastCache.keys().next().value;
    if (firstKey) salesForecastCache.delete(firstKey);
  }
  salesForecastCache.set(cacheKey, { payload, timestamp: Date.now() });

  res.status(200).json(payload);
});

// ============================================================================
// STATIC SKU BARCODE / QR SCAN-COUNTING FEATURE
// ============================================================================

const escapeRegex = (str = '') => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * POST /api/v1/inventory/scan-count
 * Reads a static plain-text UTF-8 SKU (from Code 128 or QR Code),
 * validates cooldown & batch limit, atomically increments scannedQuantity (+1),
 * and logs an individual scan event row with virtual unit_sequence_number (1..N).
 */
exports.scanStaticSkuCount = catchAsync(async (req, res, next) => {
  const {
    code,
    sku,
    stockAction = 'count_only',
    allowOverScan = false,
    cooldownMs = 1500,
    scanMethod = 'scanner_gun',
    barcodeFormat = 'CODE_128'
  } = req.body || {};

  const rawCode = String(code ?? sku ?? '').trim();
  if (!rawCode) {
    return next(new AppError('Scanned SKU / Barcode code is required.', 400));
  }

  const exactRegex = new RegExp(`^${escapeRegex(rawCode)}$`, 'i');

  // 1. Look up product by exact SKU first (plain UTF-8, preserving hyphens like SKU-12345),
  //    then fall back to exact barcode / rfidTag match.
  let item = await InventoryItem.findOne({
    user: req.user.id,
    sku: exactRegex
  });

  if (!item) {
    item = await InventoryItem.findOne({
      user: req.user.id,
      $or: [{ barcode: exactRegex }, { rfidTag: exactRegex }]
    });
  }

  if (!item) {
    return res.status(404).json({
      status: 'fail',
      code: 'SKU_NOT_FOUND',
      message: `No inventory product found matching SKU "${rawCode}". Add this SKU ID to a product first.`,
      data: { scannedCode: rawCode }
    });
  }

  const now = new Date();
  const effectiveCooldownMs = Math.min(Math.max(Number(cooldownMs) || 0, 0), 10000);

  // 2. Server-side accidental double-scan cooldown guard
  if (!allowOverScan && effectiveCooldownMs > 0 && item.lastCountScannedAt) {
    const elapsedMs = now.getTime() - new Date(item.lastCountScannedAt).getTime();
    if (elapsedMs >= 0 && elapsedMs < effectiveCooldownMs) {
      const remainingMs = effectiveCooldownMs - elapsedMs;
      return res.status(429).json({
        status: 'fail',
        code: 'COOLDOWN_ACTIVE',
        message: `Duplicate scan blocked — cooldown active (${(remainingMs / 1000).toFixed(1)}s left).`,
        data: {
          remainingMs,
          item,
          scannedQuantity: item.scannedQuantity || 0,
          expectedQuantity: item.expectedQuantity > 0 ? item.expectedQuantity : 1000
        }
      });
    }
  }

  const expectedQty = item.expectedQuantity > 0 ? item.expectedQuantity : 1000;
  const currentScanned = item.scannedQuantity || 0;

  // 3. Batch Limit & Over-Scan protection
  if (currentScanned >= expectedQty && !allowOverScan) {
    return res.status(409).json({
      status: 'fail',
      code: 'OVER_SCAN_LIMIT',
      message: `Batch limit reached (${currentScanned} / ${expectedQty}) for "${item.productName}". Over-scan blocked.`,
      data: {
        item,
        scannedQuantity: currentScanned,
        expectedQuantity: expectedQty,
        isOverScan: true
      }
    });
  }

  const validStockAction = ['count_only', 'increment_stock', 'decrement_stock'].includes(stockAction)
    ? stockAction
    : 'count_only';

  const batchId = item.activeBatchId || item.batchNumber || `BATCH-${now.toISOString().slice(0, 10)}`;
  const previousStock = item.quantity || 0;

  const incOps = {
    scannedQuantity: 1,
    totalScanCount: 1
  };
  let stockDelta = 0;
  if (validStockAction === 'increment_stock') {
    incOps.quantity = 1;
    stockDelta = 1;
  } else if (validStockAction === 'decrement_stock' && previousStock > 0) {
    incOps.quantity = -1;
    stockDelta = -1;
  }

  // 4. Atomic counter increment (race-condition safe)
  const updatedItem = await InventoryItem.findOneAndUpdate(
    { _id: item._id, user: req.user.id },
    {
      $inc: incOps,
      $set: {
        lastCountScannedAt: now,
        lastScannedAt: now,
        activeBatchId: batchId
      }
    },
    { new: true }
  );

  if (!updatedItem) {
    return next(new AppError('Failed to update product scan counter.', 500));
  }

  if (stockDelta !== 0) {
    const nextStatus = computeStatus(updatedItem.quantity, updatedItem.minStockThreshold);
    if (updatedItem.status !== nextStatus) {
      updatedItem.status = nextStatus;
      await updatedItem.save();
    }
  }

  const unitSeq = updatedItem.scannedQuantity;
  const isOverScan = unitSeq > expectedQty;
  const isBatchComplete = unitSeq === expectedQty;
  const scanId = `SCN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const ua = req.headers['user-agent'] || '';
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || '';
  const validMethod = ['camera_qr', 'camera_barcode', 'scanner_gun', 'in_app_scan', 'manual_lookup'].includes(scanMethod)
    ? scanMethod
    : 'scanner_gun';

  // 5. Individual Scan Event Logging (separate transaction row per unit 1..1000+)
  const scanLog = await ProductScanLog.create({
    scanId,
    user: req.user.id,
    inventoryItem: updatedItem._id,
    productName: updatedItem.productName,
    sku: updatedItem.sku || rawCode,
    barcode: updatedItem.barcode || rawCode,
    scannedCode: rawCode,
    unitNumber: unitSeq,
    unitSequenceNumber: unitSeq,
    expectedQuantity: expectedQty,
    batchId,
    scanMode: 'static_sku_count',
    stockAction: validStockAction,
    isOverScan,
    isUndone: false,
    barcodeFormat: String(barcodeFormat || 'CODE_128').trim(),
    previousStock,
    remainingStock: updatedItem.quantity,
    deviceType: validMethod === 'scanner_gun' ? 'Scanner Gun' : (/mobile|android|iphone|ipad/i.test(ua) ? 'Mobile' : 'Desktop'),
    scanMethod: validMethod,
    location: updatedItem.location || '',
    ip,
    userAgent: ua,
    scannedAt: now
  });

  res.status(200).json({
    status: 'success',
    message: isOverScan
      ? `Over-scan logged: Unit #${unitSeq} / ${expectedQty} for ${updatedItem.productName}`
      : isBatchComplete
        ? `Batch complete! Unit #${unitSeq} / ${expectedQty} scanned for ${updatedItem.productName}`
        : `Scanned Unit #${unitSeq} / ${expectedQty} — ${updatedItem.productName}`,
    data: {
      scanLog,
      item: updatedItem,
      scanId,
      productSku: updatedItem.sku || rawCode,
      unitSequenceNumber: unitSeq,
      scannedQuantity: unitSeq,
      expectedQuantity: expectedQty,
      remainingInBatch: Math.max(0, expectedQty - unitSeq),
      batchId,
      isBatchComplete,
      isOverScan
    }
  });
});

/**
 * GET /api/v1/inventory/scan-count/logs
 * Retrieve individual scan-count transaction rows (filterable by itemId, sku, batchId)
 */
exports.getStaticSkuScanLogs = catchAsync(async (req, res, next) => {
  const { itemId, sku, batchId, includeUndone = 'false', limit = 250, page = 1 } = req.query;

  const filter = {
    user: req.user.id,
    scanMode: 'static_sku_count'
  };

  if (includeUndone !== 'true') {
    filter.isUndone = { $ne: true };
  }
  if (itemId && mongoose.Types.ObjectId.isValid(itemId)) {
    filter.inventoryItem = itemId;
  }
  if (sku && String(sku).trim()) {
    filter.sku = new RegExp(escapeRegex(String(sku).trim()), 'i');
  }
  if (batchId && String(batchId).trim()) {
    filter.batchId = String(batchId).trim();
  }

  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 250, 1), 2000);
  const safePage = Math.max(parseInt(page, 10) || 1, 1);

  const [logs, total] = await Promise.all([
    ProductScanLog.find(filter)
      .populate('user', 'email username fullName')
      .sort({ scannedAt: -1, unitSequenceNumber: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    ProductScanLog.countDocuments(filter)
  ]);

  res.status(200).json({
    status: 'success',
    data: {
      logs,
      total,
      page: safePage,
      limit: safeLimit
    }
  });
});

/**
 * POST /api/v1/inventory/:id/scan-count/undo
 * Undo the most recent scan-count event for an inventory item
 */
exports.undoLastStaticSkuScan = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const item = await InventoryItem.findOne({ _id: id, user: req.user.id });
  if (!item) {
    return next(new AppError('Inventory item not found.', 404));
  }

  const lastLog = await ProductScanLog.findOne({
    user: req.user.id,
    inventoryItem: item._id,
    scanMode: 'static_sku_count',
    isUndone: { $ne: true }
  }).sort({ scannedAt: -1, _id: -1 });

  if (!lastLog && (item.scannedQuantity || 0) <= 0) {
    return next(new AppError('No scan to undo for this product.', 400));
  }

  if (lastLog) {
    lastLog.isUndone = true;
    await lastLog.save();

    if (lastLog.stockAction === 'increment_stock') {
      item.quantity = Math.max(0, (item.quantity || 0) - 1);
    } else if (lastLog.stockAction === 'decrement_stock') {
      item.quantity = (item.quantity || 0) + 1;
    }
  }

  item.scannedQuantity = Math.max(0, (item.scannedQuantity || 0) - 1);
  item.lastCountScannedAt = null;
  item.status = computeStatus(item.quantity, item.minStockThreshold);
  await item.save();

  res.status(200).json({
    status: 'success',
    message: `Undid Unit #${lastLog?.unitSequenceNumber || item.scannedQuantity + 1}. Counter is now ${item.scannedQuantity} / ${item.expectedQuantity || 1000}.`,
    data: {
      item,
      undoneLog: lastLog
    }
  });
});

/**
 * POST /api/v1/inventory/:id/scan-count/reset
 * Start a fresh batch count (resets scannedQuantity to 0, assigns new batchId, preserves historical logs)
 */
exports.resetStaticSkuBatch = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const { expectedQuantity, batchId } = req.body || {};

  const item = await InventoryItem.findOne({ _id: id, user: req.user.id });
  if (!item) {
    return next(new AppError('Inventory item not found.', 404));
  }

  const now = new Date();
  const generatedBatch = `BATCH-${now.toISOString().slice(0, 10)}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;

  item.scannedQuantity = 0;
  item.lastCountScannedAt = null;
  item.activeBatchId = (batchId && String(batchId).trim()) ? String(batchId).trim() : generatedBatch;
  if (expectedQuantity !== undefined && expectedQuantity !== '') {
    item.expectedQuantity = Math.max(1, parseInt(expectedQuantity, 10) || 1000);
  }
  await item.save();

  res.status(200).json({
    status: 'success',
    message: `Batch count reset to 0 / ${item.expectedQuantity} (${item.activeBatchId}). Previous scan logs are preserved.`,
    data: { item }
  });
});

/**
 * GET /api/v1/inventory/sku-suggestions
 * Returns distinct SKU IDs + product names + variations from Temu/eBay orders
 * so the user can assign SKU IDs (e.g. 59418456626411) to Inventory products in 1 click.
 */
exports.getOrderSkuSuggestions = catchAsync(async (req, res, next) => {
  const TemuOrder = require('../models/temuOrder.model');
  const EbayOrder = require('../models/ebayOrder.model');

  const userObjId = mongoose.Types.ObjectId.isValid(req.user.id)
    ? new mongoose.Types.ObjectId(req.user.id)
    : req.user.id;

  const [temuOrders, ebayOrders] = await Promise.all([
    TemuOrder.find({ user: userObjId })
      .select('sku articleName variation productImage items')
      .sort({ createdAt: -1 })
      .limit(800)
      .lean(),
    EbayOrder.find({ user: userObjId })
      .select('sku articleName variation productImage items')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean()
  ]);

  const skuMap = new Map();
  const addEntry = (skuVal, nameVal, varVal, imgVal) => {
    const cleanSku = String(skuVal || '').trim();
    if (!cleanSku) return;
    if (!skuMap.has(cleanSku)) {
      skuMap.set(cleanSku, {
        sku: cleanSku,
        productName: String(nameVal || '').trim(),
        variation: String(varVal || '').trim(),
        productImage: imgVal || '',
        occurrences: 1
      });
    } else {
      const existing = skuMap.get(cleanSku);
      existing.occurrences += 1;
      if (!existing.productImage && imgVal) existing.productImage = imgVal;
      if (!existing.variation && varVal) existing.variation = String(varVal).trim();
    }
  };

  for (const ord of [...temuOrders, ...ebayOrders]) {
    if (Array.isArray(ord.items) && ord.items.length > 0) {
      for (const it of ord.items) {
        addEntry(it.sku || ord.sku, it.articleName || ord.articleName, it.variation || ord.variation, it.productImage || ord.productImage);
      }
    } else {
      addEntry(ord.sku, ord.articleName, ord.variation, ord.productImage);
    }
  }

  const suggestions = Array.from(skuMap.values()).sort((a, b) => b.occurrences - a.occurrences);

  res.status(200).json({
    status: 'success',
    data: { suggestions }
  });
});

/**
 * POST /api/v1/inventory/sync-from-orders
 * 1-click import of distinct products & exact Temu/eBay SKU IDs from the user's orders
 * into InventoryItem (skips SKUs already in Inventory; never duplicates).
 */
exports.syncProductsFromOrders = catchAsync(async (req, res, next) => {
  const TemuOrder = require('../models/temuOrder.model');
  const EbayOrder = require('../models/ebayOrder.model');

  const userObjId = mongoose.Types.ObjectId.isValid(req.user.id)
    ? new mongoose.Types.ObjectId(req.user.id)
    : req.user.id;

  const [temuOrders, ebayOrders, existingItems] = await Promise.all([
    TemuOrder.find({ user: userObjId })
      .select('sku articleName variation totalPrice quantity items')
      .sort({ createdAt: -1 })
      .lean(),
    EbayOrder.find({ user: userObjId })
      .select('sku articleName variation totalPrice quantity items')
      .sort({ createdAt: -1 })
      .lean(),
    InventoryItem.find({ user: req.user.id }).select('sku barcode').lean()
  ]);

  const existingSkuSet = new Set();
  for (const it of existingItems) {
    if (it.sku && String(it.sku).trim()) existingSkuSet.add(String(it.sku).trim().toLowerCase());
    if (it.barcode && String(it.barcode).trim()) existingSkuSet.add(String(it.barcode).trim().toLowerCase());
  }

  const skuMap = new Map();
  const collectSku = (skuVal, nameVal, varVal, priceVal) => {
    const cleanSku = String(skuVal || '').trim();
    if (!cleanSku) return;
    const key = cleanSku.toLowerCase();
    if (skuMap.has(key)) return;
    const cleanName = String(nameVal || '').trim() || `Product ${cleanSku}`;
    const cleanVar = String(varVal || '').trim();
    const displayName = (cleanVar && cleanVar.toLowerCase() !== 'standard' && !cleanName.toLowerCase().includes(cleanVar.toLowerCase()))
      ? `${cleanName} (${cleanVar})`
      : cleanName;
    skuMap.set(key, {
      sku: cleanSku,
      productName: displayName.slice(0, 180),
      unitPrice: Number(priceVal) > 0 ? Number(priceVal) : 0
    });
  };

  for (const ord of [...temuOrders, ...ebayOrders]) {
    if (Array.isArray(ord.items) && ord.items.length > 0) {
      for (const it of ord.items) {
        collectSku(it.sku || ord.sku, it.articleName || ord.articleName, it.variation || ord.variation, it.price || ord.totalPrice);
      }
    } else {
      collectSku(ord.sku, ord.articleName, ord.variation, ord.totalPrice);
    }
  }

  const todayBatch = `BATCH-${new Date().toISOString().slice(0, 10)}`;
  const docsToInsert = [];
  let skippedCount = 0;

  for (const [key, entry] of skuMap.entries()) {
    if (existingSkuSet.has(key)) {
      skippedCount++;
      continue;
    }
    docsToInsert.push({
      user: req.user.id,
      productName: entry.productName,
      sku: entry.sku,
      barcode: entry.sku,
      rfidTag: entry.sku,
      quantity: 0,
      expectedQuantity: 1000,
      scannedQuantity: 0,
      activeBatchId: todayBatch,
      category: 'Synced from Orders',
      location: 'Shelf A-01',
      unitPrice: entry.unitPrice,
      minStockThreshold: 5,
      status: 'out_of_stock',
      notes: `Auto-imported SKU ID ${entry.sku} from Temu/eBay orders`
    });
  }

  let createdItems = [];
  if (docsToInsert.length > 0) {
    createdItems = await InventoryItem.insertMany(docsToInsert, { ordered: false });
  }

  res.status(200).json({
    status: 'success',
    message: createdItems.length > 0
      ? `Synced ${createdItems.length} new product SKU(s) from your orders (${skippedCount} already existed).`
      : `All ${skippedCount} order SKU(s) are already in your Inventory.`,
    data: {
      createdCount: createdItems.length,
      skippedCount,
      totalOrderSkus: skuMap.size,
      items: createdItems
    }
  });
});

/**
 * POST /api/v1/inventory/verify-order-sku
 * Packing verification:
 * 1) Pass { orderQuery } (Order ID like PO-050-... or Tracking #) to load expected product(s) & SKU(s).
 * 2) Pass { orderQuery, scannedSku, deductStock } to verify the bottle's static SKU matches that order.
 */
exports.verifyOrderBySku = catchAsync(async (req, res, next) => {
  const TemuOrder = require('../models/temuOrder.model');
  const EbayOrder = require('../models/ebayOrder.model');

  const { orderQuery = '', scannedSku = '', deductStock = false } = req.body || {};
  const cleanOrder = String(orderQuery || '').trim();
  const cleanSku = String(scannedSku || '').trim();

  if (!cleanOrder) {
    return next(new AppError('Order ID or Tracking Number is required.', 400));
  }

  const userObjId = mongoose.Types.ObjectId.isValid(req.user.id)
    ? new mongoose.Types.ObjectId(req.user.id)
    : req.user.id;

  const exactOrderRegex = new RegExp(`^${escapeRegex(cleanOrder)}$`, 'i');
  const query = {
    user: userObjId,
    $or: [
      { orderNum: exactOrderRegex },
      { temuOrderId: exactOrderRegex },
      { tracking: exactOrderRegex },
      { trackingNum: exactOrderRegex }
    ]
  };

  let order = await TemuOrder.findOne(query).lean();
  let source = 'Temu';
  if (!order) {
    order = await EbayOrder.findOne(query).lean();
    source = 'eBay';
  }

  if (!order) {
    return res.status(404).json({
      status: 'fail',
      code: 'ORDER_NOT_FOUND',
      message: `No order found matching "${cleanOrder}".`
    });
  }

  const orderItems = (Array.isArray(order.items) && order.items.length > 0)
    ? order.items.map(it => ({
        articleName: it.articleName || order.articleName || 'Product',
        variation: it.variation || order.variation || '',
        sku: String(it.sku || order.sku || '').trim(),
        quantity: Number(it.quantity || 1),
        physicalUnits: Number(it.physicalUnits || it.quantity || 1),
        productImage: it.productImage || order.productImage || ''
      }))
    : [{
        articleName: order.articleName || 'Product',
        variation: order.variation || '',
        sku: String(order.sku || '').trim(),
        quantity: Number(order.orderedQuantity || order.quantity || 1),
        physicalUnits: Number(order.quantity || 1),
        productImage: order.productImage || ''
      }];

  const orderSummary = {
    orderNum: order.orderNum || order.temuOrderId || cleanOrder,
    source,
    customerName: order.customerName || order.buyerName || '',
    country: order.country || '',
    status: order.status || '',
    tracking: order.tracking || order.trackingNum || '',
    items: orderItems
  };

  // Step 1 only: just look up the order & its expected SKUs
  if (!cleanSku) {
    return res.status(200).json({
      status: 'success',
      data: {
        stage: 'order_loaded',
        order: orderSummary
      }
    });
  }

  // Step 2: verify scanned bottle SKU against the order's expected SKUs
  const matchedItem = orderItems.find(
    it => it.sku && it.sku.toLowerCase() === cleanSku.toLowerCase()
  );

  if (!matchedItem) {
    const expectedSkus = orderItems.map(it => it.sku).filter(Boolean);
    return res.status(200).json({
      status: 'success',
      data: {
        stage: 'verified',
        matched: false,
        scannedSku: cleanSku,
        expectedSkus,
        order: orderSummary,
        message: `WRONG PRODUCT! Scanned SKU "${cleanSku}" does not belong to Order ${orderSummary.orderNum} (expected: ${expectedSkus.join(', ') || 'none'}).`
      }
    });
  }

  let updatedInventoryItem = null;
  if (deductStock) {
    const exactSkuRegex = new RegExp(`^${escapeRegex(cleanSku)}$`, 'i');
    const invItem = await InventoryItem.findOne({
      user: req.user.id,
      $or: [{ sku: exactSkuRegex }, { barcode: exactSkuRegex }]
    });
    if (invItem) {
      const prevStock = invItem.quantity || 0;
      if (prevStock > 0) {
        invItem.quantity = prevStock - 1;
        invItem.status = computeStatus(invItem.quantity, invItem.minStockThreshold);
      }
      invItem.lastScannedAt = new Date();
      await invItem.save();
      updatedInventoryItem = invItem;

      await ProductScanLog.create({
        scanId: `PCK-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        user: req.user.id,
        inventoryItem: invItem._id,
        productName: invItem.productName,
        sku: invItem.sku || cleanSku,
        barcode: invItem.barcode || cleanSku,
        scannedCode: cleanSku,
        batchId: orderSummary.orderNum,
        scanMode: 'static_sku_count',
        stockAction: 'decrement_stock',
        barcodeFormat: 'ORDER_VERIFY',
        previousStock: prevStock,
        remainingStock: invItem.quantity,
        scanMethod: 'scanner_gun',
        scannedAt: new Date()
      }).catch(() => {});
    }
  }

  res.status(200).json({
    status: 'success',
    data: {
      stage: 'verified',
      matched: true,
      scannedSku: cleanSku,
      matchedItem,
      order: orderSummary,
      inventoryItem: updatedInventoryItem,
      message: `✓ Verified! SKU "${cleanSku}" matches ${matchedItem.articleName} for Order ${orderSummary.orderNum}.`
    }
  });
});
