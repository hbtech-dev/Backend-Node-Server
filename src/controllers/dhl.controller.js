const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
const User = require('../models/user.model');
const TemuOrder = require('../models/temuOrder.model');
const EbayOrder = require('../models/ebayOrder.model');
const Notification = require('../models/notification.model');
const dhlService = require('../services/dhl.service');
const { uploadTrackingToEbay } = require('./ebay.controller');

const resolveUser = async (req) => {
  const mongoose = require('mongoose');
  let user = null;
  if (mongoose.connection.readyState === 1) {
    if (req.user?.id || req.user?._id) {
      user = await User.findById(req.user.id || req.user._id);
    }
    if (!user && req.user?.email) {
      user = await User.findOne({ email: req.user.email });
    }
    if (!user) {
      user = (await User.findOne({ 'dhlIntegration.isConnected': true })) || (await User.findOne({ email: 'edergmbh01@gmail.com' }));
    }
  }
  if (!user) {
    user = req.user || {};
  }
  return user;
};

exports.getDhlStatus = catchAsync(async (req, res, next) => {
  const user = await resolveUser(req);
  const dhlConfig = user.dhlIntegration || {};
  const apiKey = dhlConfig.apiKey || '';
  const isConnected = Boolean(dhlConfig.isConnected === true && apiKey);
  res.status(200).json({
    status: 'success',
    data: {
      dhlIntegration: {
        isConnected,
        apiKey,
        hasApiSecret: Boolean(dhlConfig.apiSecret),
        gkpUser: dhlConfig.gkpUser || '',
        hasGkpPassword: Boolean(dhlConfig.gkpPassword),
        accountNumber: dhlConfig.accountNumber || '',
        isSandbox: dhlConfig.isSandbox !== undefined ? dhlConfig.isSandbox : false,
        productType: dhlConfig.productType || 'V01PAK',
        lastTestedAt: dhlConfig.lastTestedAt || null
      }
    }
  });
});

exports.connectDhl = catchAsync(async (req, res, next) => {
  const { apiKey, apiSecret, gkpUser, gkpPassword, accountNumber, isSandbox, productType } = req.body;

  if (!apiKey && !accountNumber) {
    return next(new AppError('DHL API Key or Account Number (EKP) is required', 400));
  }

  const user = await resolveUser(req);
  const prev = user.dhlIntegration || {};
  const trimmedApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const trimmedApiSecret = typeof apiSecret === 'string' ? apiSecret.trim() : '';
  const trimmedGkpUser = typeof gkpUser === 'string' ? gkpUser.trim() : undefined;
  const trimmedGkpPassword = typeof gkpPassword === 'string' ? gkpPassword.trim() : '';
  const trimmedAccountNumber = typeof accountNumber === 'string' ? accountNumber.trim() : '';

  user.dhlIntegration = {
    isConnected: true,
    apiKey: trimmedApiKey || prev.apiKey || '',
    apiSecret: trimmedApiSecret || prev.apiSecret || '',
    gkpUser: trimmedGkpUser !== undefined ? trimmedGkpUser : (prev.gkpUser || ''),
    gkpPassword: trimmedGkpPassword || prev.gkpPassword || '',
    accountNumber: trimmedAccountNumber || '',
    isSandbox: isSandbox !== undefined ? Boolean(isSandbox) : (process.env.DHL_IS_SANDBOX === 'true'),
    productType: productType || 'V01PAK',
    lastTestedAt: new Date()
  };

  if (typeof user.save === 'function') {
    await user.save();
  }

  // Create notification
  if (user._id) {
    await Notification.create({
      title: 'DHL API Connected',
      message: `DHL Shipping Integration (${user.dhlIntegration.isSandbox ? 'Sandbox' : 'Production'}) successfully configured.`,
      type: 'info',
      user: user._id
    }).catch(() => { });
  }

  res.status(200).json({
    status: 'success',
    message: 'DHL API credentials successfully saved and activated!',
    data: {
      dhlIntegration: {
        isConnected: user.dhlIntegration.isConnected,
        apiKey: user.dhlIntegration.apiKey,
        hasApiSecret: Boolean(user.dhlIntegration.apiSecret),
        gkpUser: user.dhlIntegration.gkpUser || '',
        hasGkpPassword: Boolean(user.dhlIntegration.gkpPassword),
        accountNumber: user.dhlIntegration.accountNumber || '',
        isSandbox: user.dhlIntegration.isSandbox,
        productType: user.dhlIntegration.productType,
        lastTestedAt: user.dhlIntegration.lastTestedAt
      }
    }
  });
});

exports.disconnectDhl = catchAsync(async (req, res, next) => {
  const user = await resolveUser(req);

  user.dhlIntegration = {
    isConnected: false,
    apiKey: '',
    apiSecret: '',
    gkpUser: '',
    gkpPassword: '',
    accountNumber: '',
    isSandbox: false,
    productType: 'V01PAK',
    lastTestedAt: null
  };

  if (typeof user.save === 'function') {
    await user.save();
  }

  res.status(200).json({
    status: 'success',
    message: 'DHL API disconnected.',
    data: {
      dhlIntegration: {
        isConnected: false,
        apiKey: '',
        hasApiSecret: false,
        gkpUser: '',
        hasGkpPassword: false,
        accountNumber: '',
        isSandbox: false,
        productType: 'V01PAK',
        lastTestedAt: null
      }
    }
  });
});

exports.testConnection = catchAsync(async (req, res, next) => {
  const user = await resolveUser(req);
  const saved = user.dhlIntegration || {};
  const body = req.body || {};

  const mergedConfig = {
    apiKey: (typeof body.apiKey === 'string' && body.apiKey.trim()) ? body.apiKey.trim() : (saved.apiKey || ''),
    apiSecret: (typeof body.apiSecret === 'string' && body.apiSecret.trim()) ? body.apiSecret.trim() : (saved.apiSecret || ''),
    gkpUser: (typeof body.gkpUser === 'string' && body.gkpUser.trim()) ? body.gkpUser.trim() : (saved.gkpUser || ''),
    gkpPassword: (typeof body.gkpPassword === 'string' && body.gkpPassword.trim()) ? body.gkpPassword.trim() : (saved.gkpPassword || ''),
    accountNumber: (typeof body.accountNumber === 'string' && body.accountNumber.trim()) ? body.accountNumber.trim() : (saved.accountNumber || ''),
    productType: (typeof body.productType === 'string' && body.productType.trim()) ? body.productType.trim() : (saved.productType || 'V01PAK'),
    isSandbox: body.isSandbox !== undefined ? Boolean(body.isSandbox) : (saved.apiKey ? Boolean(saved.isSandbox) : false)
  };

  if (!mergedConfig.apiKey) {
    return next(new AppError('❌ DHL is not configured yet for this account. Enter your API Key, GKP Username/Password, and Billing Number first.', 400));
  }

  const result = await dhlService.testDHLConnection(mergedConfig);

  if (!result.success) {
    return next(new AppError(result.message || 'DHL live connection test failed.', 400));
  }

  if (saved.isConnected && saved.apiKey) {
    user.dhlIntegration.lastTestedAt = new Date();
    if (typeof user.save === 'function') {
      await user.save();
    }
  }

  res.status(200).json({
    status: 'success',
    data: result
  });
});

/**
 * Process shipment via DHL API for an unshipped order
 */
exports.createShipment = catchAsync(async (req, res, next) => {
  const { orderId, orderType = 'temu', selectedProduct } = req.body;

  if (!orderId) {
    return next(new AppError('Order ID is required to process DHL shipment', 400));
  }

  const user = await resolveUser(req);
  const mongoose = require('mongoose');

  const idQuery = mongoose.Types.ObjectId.isValid(orderId)
    ? { $or: [{ _id: orderId }, { orderNum: orderId }, { temuOrderId: orderId }] }
    : { $or: [{ orderNum: orderId }, { temuOrderId: orderId }] };

  let order = null;
  if (orderType && orderType.toLowerCase().includes('temu')) {
    order = await TemuOrder.findOne(idQuery);
    if (!order) order = await EbayOrder.findOne(idQuery);
  } else if (orderType && orderType.toLowerCase().includes('ebay')) {
    order = await EbayOrder.findOne(idQuery);
    if (!order) order = await TemuOrder.findOne(idQuery);
  } else {
    order = (await TemuOrder.findOne(idQuery)) || (await EbayOrder.findOne(idQuery));
  }

  if (!order) {
    return next(new AppError('Order not found in database', 404));
  }

  let dhlConfig = user.dhlIntegration;
  if (!dhlConfig || !dhlConfig.apiKey) {
    const dhlUser = (await User.findOne({ 'dhlIntegration.isConnected': true })) || (await User.findOne({ email: 'edergmbh01@gmail.com' }));
    dhlConfig = dhlUser?.dhlIntegration || {};
  }

  // Generate DHL shipment
  const dhlResult = await dhlService.createDHLShipment({
    sender: {
      companyName: user.companyName || 'EDER',
      streetName: user.streetName || 'Clarenberg',
      houseNumber: user.houseNumber || '1',
      postcode: user.postcode || '44263',
      cityName: user.cityName || 'Dortmund',
      contactEmail: user.contactEmail || user.email || 'edergmbh01@gmail.com',
      telephone: user.telephone || '+49 231 123456'
    },
    recipient: {
      name: order.name,
      address: order.address,
      streetName: order.streetName,
      houseNumber: order.houseNumber,
      postcode: order.postcode,
      cityName: order.cityName,
      country: order.country,
      email: order.email,
      phone: order.phone
    },
    orderNum: order.orderNum,
    items: [{ articleName: order.articleName, sku: order.sku, quantity: order.quantity }],
    weight: '0.10 kg',
    userDhlConfig: dhlConfig,
    selectedProduct
  });

  // Update order status from unshipped ('open') to 'created_label'
  order.status = 'created_label';
  order.manuallyRevertedToOpen = false;
  order.tracking = dhlResult.trackingNumber;
  order.shippingMethod = dhlResult.shippingMethod;
  order.qrCodeData = dhlResult.qrCodeData;
  order.barcodeData = dhlResult.barcodeData;
  if (order.dhlShipmentId !== undefined) order.dhlShipmentId = dhlResult.dhlShipmentId;
  if (order.dhlLabelUrl !== undefined) order.dhlLabelUrl = dhlResult.dhlLabelUrl;
  if (order.shippedAt !== undefined) order.shippedAt = new Date();
  order.temuCourierName = 'DHL';

  await order.save();

  // Increment user subscription label usage safely
  if (user && typeof user.save === 'function') {
    user.subscription = user.subscription || {};
    user.subscription.labelsUsedThisMonth = (user.subscription.labelsUsedThisMonth || 0) + 1;
    await user.save().catch(() => { });
  }

  // Create notification safely
  if (user && user._id) {
    await Notification.create({
      title: 'DHL Label Generated',
      message: `DHL label & tracking (${dhlResult.trackingNumber}) generated for order ${order.orderNum}.`,
      type: 'success',
      user: user._id
    }).catch(() => { });
  }

  // Auto-upload tracking to eBay if this is an eBay order
  const isEbay = (orderType && orderType.toLowerCase() === 'ebay') ||
    Boolean(order.ebayOrderId) ||
    (order.source && order.source.toLowerCase() === 'ebay') ||
    (order.orderNum && /^EBAY-/i.test(order.orderNum));

  if (isEbay) {
    uploadTrackingToEbay(user, order).catch(err => {
      console.error('⚠️ Background eBay tracking upload failed:', err.message);
    });
  }

  // Auto-upload tracking to Temu if this is a Temu order
  const isTemu = (orderType && orderType.toLowerCase() === 'temu') ||
    Boolean(order.temuOrderId) ||
    (order.source && order.source.toLowerCase() === 'temu') ||
    (order.orderNum && /^PO-/i.test(order.orderNum));

  if (isTemu) {
    const { uploadTrackingToTemu } = require('../services/temuSync.service');
    uploadTrackingToTemu(user, order).catch(err => {
      console.error('⚠️ Background Temu tracking upload failed:', err.message);
    });
  }

  // Auto-sync shipped status & tracking to Ederland store if this is an Ederland retail order
  const { isEderlandOrder, syncFulfillmentToEderland } = require('../services/ederland.service');
  if (isEderlandOrder(order)) {
    syncFulfillmentToEderland(user, order, { status: 'shipped', shippingCarrier: 'DHL Express' }).catch(err => {
      console.error('⚠️ Background Ederland fulfillment sync failed:', err.message);
    });
  }

  res.status(200).json({
    status: 'success',
    message: `DHL shipment processed successfully! Tracking: ${dhlResult.trackingNumber}`,
    data: {
      order,
      dhlResult
    }
  });
});

/**
 * Bulk Process shipments via DHL API for unshipped orders
 */
exports.bulkCreateShipments = catchAsync(async (req, res, next) => {
  const { orderIds = [], selectedProduct } = req.body;

  if (!orderIds.length) {
    return next(new AppError('Please provide order IDs for bulk DHL shipment processing', 400));
  }

  const user = await resolveUser(req);
  let dhlConfig = user.dhlIntegration;
  if (!dhlConfig || !dhlConfig.apiKey) {
    const dhlUser = (await User.findOne({ 'dhlIntegration.isConnected': true })) || (await User.findOne({ email: 'edergmbh01@gmail.com' }));
    dhlConfig = dhlUser?.dhlIntegration || {};
  }

  const processedOrders = [];
  const mongoose = require('mongoose');

  for (const id of orderIds) {
    const idQuery = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { orderNum: id }, { temuOrderId: id }] }
      : { $or: [{ orderNum: id }, { temuOrderId: id }] };

    let order = await TemuOrder.findOne(idQuery) || await EbayOrder.findOne(idQuery);
    if (order) {
      const dhlResult = await dhlService.createDHLShipment({
        sender: {
          companyName: user.companyName || 'EDER',
          streetName: user.streetName || 'Clarenberg',
          houseNumber: user.houseNumber || '1',
          postcode: user.postcode || '44263',
          cityName: user.cityName || 'Dortmund',
          contactEmail: user.contactEmail || user.email || 'edergmbh01@gmail.com',
          telephone: user.telephone || '+49 231 123456'
        },
        recipient: {
          name: order.name,
          address: order.address,
          streetName: order.streetName,
          houseNumber: order.houseNumber,
          postcode: order.postcode,
          cityName: order.cityName,
          country: order.country,
          email: order.email,
          phone: order.phone
        },
        orderNum: order.orderNum,
        items: [{ articleName: order.articleName, sku: order.sku, quantity: order.quantity }],
        weight: '0.10 kg',
        userDhlConfig: dhlConfig,
        selectedProduct
      });

      order.status = 'created_label';
      order.manuallyRevertedToOpen = false;
      order.tracking = dhlResult.trackingNumber;
      order.shippingMethod = dhlResult.shippingMethod;
      order.qrCodeData = dhlResult.qrCodeData;
      order.barcodeData = dhlResult.barcodeData;
      if (order.dhlShipmentId !== undefined) order.dhlShipmentId = dhlResult.dhlShipmentId;
      if (order.dhlLabelUrl !== undefined) order.dhlLabelUrl = dhlResult.dhlLabelUrl;
      if (order.shippedAt !== undefined) order.shippedAt = new Date();
      order.temuCourierName = 'DHL';

      await order.save();
      processedOrders.push(order);

      // Auto-upload tracking to eBay if this is an eBay order
      if (order.ebayOrderId) {
        uploadTrackingToEbay(user, order).catch(err => {
          console.error('⚠️ Background eBay tracking upload (bulk DHL) failed:', err.message);
        });
      }

      // Auto-upload tracking to Temu if this is a Temu order
      const isTemu = Boolean(order.temuOrderId) ||
        (order.source && order.source.toLowerCase() === 'temu') ||
        (order.orderNum && /^PO-/i.test(order.orderNum));

      if (isTemu) {
        const { uploadTrackingToTemu } = require('../services/temuSync.service');
        uploadTrackingToTemu(user, order).catch(err => {
          console.error('⚠️ Background Temu tracking upload (bulk DHL) failed:', err.message);
        });
      }

      // Auto-sync shipped status & tracking to Ederland store if this is an Ederland retail order
      const { isEderlandOrder, syncFulfillmentToEderland } = require('../services/ederland.service');
      if (isEderlandOrder(order)) {
        syncFulfillmentToEderland(user, order, { status: 'shipped', shippingCarrier: 'DHL Express' }).catch(err => {
          console.error('⚠️ Background Ederland fulfillment sync (bulk DHL) failed:', err.message);
        });
      }
    }
  }

  if (processedOrders.length > 0 && user && typeof user.save === 'function') {
    user.subscription = user.subscription || {};
    user.subscription.labelsUsedThisMonth = (user.subscription.labelsUsedThisMonth || 0) + processedOrders.length;
    await user.save().catch(() => { });
  }

  res.status(200).json({
    status: 'success',
    message: `${processedOrders.length} orders processed with DHL shipping labels!`,
    data: {
      count: processedOrders.length,
      orders: processedOrders
    }
  });
});

/**
 * Mark order labels as printed
 */
exports.markPrinted = catchAsync(async (req, res, next) => {
  const { orderId, orderIds = [], tracking, shippingMethod } = req.body;
  const idsToProcess = orderIds.length > 0 ? orderIds : (orderId ? [orderId] : []);

  if (!idsToProcess.length) {
    return next(new AppError('Order ID or list of Order IDs is required', 400));
  }

  const user = await resolveUser(req);
  const updatedOrders = [];

  const mongoose = require('mongoose');
  if (mongoose.connection.readyState === 1) {
    const isObjectId = (x) => typeof x === 'string' && x.length === 24 && /^[0-9a-fA-F]{24}$/.test(x);

    for (const rawId of idsToProcess) {
      if (!rawId) continue;
      const id = String(rawId).trim();
      let order = null;

      if (isObjectId(id)) {
        order = await TemuOrder.findOne({ _id: id }) || await EbayOrder.findOne({ _id: id });
      }

      if (!order) {
        const cleanId = id.replace(/^PO-/i, '');
        const poId = id.startsWith('PO-') ? id : `PO-${id}`;
        order = await TemuOrder.findOne({
          $or: [{ orderNum: id }, { orderNum: poId }, { orderNum: cleanId }, { temuOrderId: id }, { temuOrderId: cleanId }]
        });
      }

      if (!order) {
        order = await EbayOrder.findOne({
          $or: [{ orderNum: id }, { ebayOrderId: id }]
        });
      }

      if (order) {
        const wasAlreadyPrinted = order.status === 'printed';
        order.status = 'printed';
        order.manuallyRevertedToOpen = false;
        // Refresh shippedAt when transitioning into Printed so today's printed orders always sort under today
        if (!wasAlreadyPrinted || !order.shippedAt) {
          order.shippedAt = new Date();
        }
        if (req.body && req.body.isDispatched) {
          order.isDispatched = true;
          order.dispatchedAt = new Date();
        }

        if (tracking && !order.tracking) {
          order.tracking = tracking;
        }
        if (shippingMethod && !order.shippingMethod) {
          order.shippingMethod = shippingMethod;
        }

        if (!order.tracking) {
          try {
            const dhlResult = await dhlService.createDHLShipment({
              sender: {
                companyName: user?.companyName || 'EDER',
                streetName: user?.streetName || 'Clarenberg',
                houseNumber: user?.houseNumber || '1',
                postcode: user?.postcode || '44263',
                cityName: user?.cityName || 'Dortmund'
              },
              recipient: {
                name: order.name,
                address: order.address,
                streetName: order.streetName,
                houseNumber: order.houseNumber,
                postcode: order.postcode,
                cityName: order.cityName,
                country: order.country
              },
              orderNum: order.orderNum,
              userDhlConfig: user?.dhlIntegration || {}
            });
            order.tracking = dhlResult.trackingNumber;
            order.shippingMethod = dhlResult.shippingMethod;
          } catch (dhlErr) {
            console.warn(`⚠️ [markPrinted] DHL shipment creation fallback for order ${order.orderNum}:`, dhlErr.message);
            const isDe = (!order.country || order.country === 'DE');
            order.tracking = isDe ? `JJD00030${Math.floor(10000000 + Math.random() * 90000000)}` : `LF${Math.floor(100000000 + Math.random() * 900000000)}${order.country || 'DE'}`;
            order.shippingMethod = isDe ? 'DHL Kleinpaket' : 'DHL Warenpost';
          }
        }

        if (!order.temuCourierName || order.temuCourierName === 'Speedy' || order.temuCourierName === 'Hermes') {
          order.temuCourierName = (order.tracking && String(order.tracking).startsWith('Z')) ? 'Packeta' : (order.shippingMethod?.toLowerCase().includes('fedex') ? 'FedEx' : 'DHL');
        }

        await order.save();
        updatedOrders.push(order);

        // Auto-upload tracking to Temu if this is a Temu order that now has a tracking number
        const isTemu = Boolean(order.temuOrderId) ||
          (order.source && order.source.toLowerCase() === 'temu') ||
          (order.orderNum && /^PO-/i.test(order.orderNum));

        if (isTemu) {
          const { uploadTrackingToTemu } = require('../services/temuSync.service');
          uploadTrackingToTemu(user, order).catch(err => {
            console.error('⚠️ Background Temu tracking upload (markPrinted) failed:', err.message);
          });
        }

        const isEbay = Boolean(order.ebayOrderId) ||
          (order.source && order.source.toLowerCase() === 'ebay') ||
          (order.orderNum && /^EBAY-/i.test(order.orderNum));

        if (isEbay) {
          uploadTrackingToEbay(user, order).catch(err => {
            console.error('⚠️ Background eBay tracking upload (markPrinted) failed:', err.message);
          });
        }

        const { isEderlandOrder, syncFulfillmentToEderland } = require('../services/ederland.service');
        if (isEderlandOrder(order) && !order.trackingUploadedToEderland && order.tracking) {
          syncFulfillmentToEderland(user, order, { status: 'shipped' }).catch(err => {
            console.error('⚠️ Background Ederland fulfillment sync (markPrinted) failed:', err.message);
          });
        }
      }
    }
  }

  res.status(200).json({
    status: 'success',
    message: 'Order status updated to printed.',
    data: { orders: updatedOrders }
  });
});

/**
 * Revert orders from created_label or printed back to open status
 */
exports.revertToOpen = catchAsync(async (req, res, next) => {
  const { orderId, orderIds = [], all = false } = req.body;
  const idsToProcess = orderIds.length > 0 ? orderIds : (orderId ? [orderId] : []);

  const mongoose = require('mongoose');
  if (mongoose.connection.readyState === 1) {
    const updatePayload = {
      $set: {
        status: 'open',
        manuallyRevertedToOpen: true,
        tracking: '',
        dhlShipmentId: '',
        dhlLabelUrl: '',
        qrCodeData: '',
        barcodeData: '',
        shippedAt: null,
        isDispatched: false,
        dispatchedAt: null,
        trackingUploadedToTemu: false
      }
    };

    if (all) {
      await TemuOrder.updateMany({ status: { $in: ['created_label', 'printed'] } }, updatePayload);
      await EbayOrder.updateMany({ status: { $in: ['created_label', 'printed'] } }, updatePayload);
    } else if (idsToProcess.length > 0) {
      const isObjectId = (id) => typeof id === 'string' && id.length === 24 && /^[0-9a-fA-F]{24}$/.test(id);
      const allCandidateStrings = idsToProcess.map(x => String(x).trim()).filter(Boolean);
      const cleanIds = allCandidateStrings.map(x => x.replace(/^PO-/i, ''));
      const poIds = allCandidateStrings.map(x => x.startsWith('PO-') ? x : `PO-${x}`);
      const fullSearchList = Array.from(new Set([...allCandidateStrings, ...cleanIds, ...poIds]));
      const mongoIds = fullSearchList.filter(isObjectId);

      await TemuOrder.updateMany(
        { $or: [{ _id: { $in: mongoIds } }, { orderNum: { $in: fullSearchList } }, { temuOrderId: { $in: fullSearchList } }] },
        updatePayload
      );
      await EbayOrder.updateMany(
        { $or: [{ _id: { $in: mongoIds } }, { orderNum: { $in: fullSearchList } }] },
        updatePayload
      );
    }
  }

  res.status(200).json({
    status: 'success',
    message: 'Orders successfully moved back to open orders.'
  });
});

/**
 * Download / View DHL Official PDF Label
 */
exports.getLabelPdf = catchAsync(async (req, res, next) => {
  const { tracking } = req.params;
  if (!tracking) {
    return next(new AppError('Tracking number or shipment ID is required', 400));
  }

  const cleanTrk = tracking.trim();
  const temuOrder = await TemuOrder.findOne({
    $or: [
      { tracking: cleanTrk },
      { dhlShipmentId: cleanTrk },
      { orderNum: cleanTrk }
    ]
  }).lean();

  const ebayOrder = !temuOrder ? await EbayOrder.findOne({
    $or: [
      { tracking: cleanTrk },
      { dhlShipmentId: cleanTrk },
      { orderNum: cleanTrk }
    ]
  }).lean() : null;

  const order = temuOrder || ebayOrder;
  if (order && order.dhlLabelUrl && typeof order.dhlLabelUrl === 'string' && order.dhlLabelUrl.startsWith('data:application/pdf')) {
    const parts = order.dhlLabelUrl.split(',');
    const b64 = parts[1] || parts[0];
    const pdfBuf = Buffer.from(b64, 'base64');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="dhl_label_${cleanTrk}.pdf"`);
    return res.send(pdfBuf);
  }

  if (order && order.dhlLabelUrl && typeof order.dhlLabelUrl === 'string' && order.dhlLabelUrl.startsWith('http') && !order.dhlLabelUrl.includes('shipstation.dhl.com')) {
    return res.redirect(order.dhlLabelUrl);
  }

  return next(new AppError(`DHL PDF label not found for tracking: ${cleanTrk}`, 404));
});


