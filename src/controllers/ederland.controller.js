const User = require('../models/user.model');
const TemuOrder = require('../models/temuOrder.model');
const Notification = require('../models/notification.model');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const {
  testEderlandConnection,
  syncEderlandOrders,
  syncFulfillmentToEderland,
  upsertEderlandOrder,
  timingSafeKeyMatch,
  normalizeStoreUrl,
  isEderlandOrder
} = require('../services/ederland.service');

function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

/**
 * GET /api/v1/ederland/status
 */
exports.getStatus = catchAsync(async (req, res) => {
  const user = await User.findById(req.user.id);
  const cfg = user?.ederlandIntegration || {};

  res.status(200).json({
    status: 'success',
    data: {
      ederlandIntegration: {
        isConnected: Boolean(cfg.isConnected && cfg.apiKey),
        storeUrl: cfg.storeUrl || 'https://www.ederland.de',
        storeName: cfg.storeName || 'Ederland Store',
        lastSyncedAt: cfg.lastSyncedAt || null,
        hasApiKey: Boolean(cfg.apiKey),
        apiKeyPreview: maskApiKey(cfg.apiKey)
      }
    }
  });
});

/**
 * POST /api/v1/ederland/test
 */
exports.testConnection = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id);
  const storeUrl = normalizeStoreUrl(req.body?.storeUrl || user?.ederlandIntegration?.storeUrl || 'https://www.ederland.de');
  const apiKey = String(req.body?.apiKey || user?.ederlandIntegration?.apiKey || '').trim();

  if (!apiKey) {
    return next(new AppError('Please provide the Ederland Sync API Key.', 400));
  }

  try {
    const result = await testEderlandConnection(storeUrl, apiKey);
    res.status(200).json({
      status: 'success',
      message: `Connected to ${result.storeName} (${result.openOrdersCount} open retail orders).`,
      data: result
    });
  } catch (err) {
    return next(new AppError(`Ederland connection failed: ${err.message}`, 400));
  }
});

/**
 * POST /api/v1/ederland/connect
 */
exports.connectStore = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id);
  const storeUrl = normalizeStoreUrl(req.body?.storeUrl || 'https://www.ederland.de');
  const apiKey = String(req.body?.apiKey || user?.ederlandIntegration?.apiKey || '').trim();
  const storeName = String(req.body?.storeName || 'Ederland Store').trim();

  if (!apiKey) {
    return next(new AppError('Ederland Sync API Key is required.', 400));
  }

  let testResult;
  try {
    testResult = await testEderlandConnection(storeUrl, apiKey);
  } catch (err) {
    return next(new AppError(`Could not verify Ederland store connection: ${err.message}`, 400));
  }

  user.ederlandIntegration = {
    isConnected: true,
    storeUrl,
    apiKey,
    storeName: storeName || testResult.storeName || 'Ederland Store',
    lastSyncedAt: user.ederlandIntegration?.lastSyncedAt || null
  };
  await user.save();

  // Immediately run an initial sync of paid open retail orders
  let syncSummary = { synced: 0, created: 0, updated: 0 };
  try {
    syncSummary = await syncEderlandOrders(user);
  } catch (syncErr) {
    console.warn('⚠️ Initial Ederland sync warning:', syncErr.message);
  }

  res.status(200).json({
    status: 'success',
    message: `Ederland store connected! Synced ${syncSummary.created} new open order(s).`,
    data: {
      ederlandIntegration: {
        isConnected: true,
        storeUrl: user.ederlandIntegration.storeUrl,
        storeName: user.ederlandIntegration.storeName,
        lastSyncedAt: new Date(),
        hasApiKey: true,
        apiKeyPreview: maskApiKey(apiKey)
      },
      syncSummary: {
        synced: syncSummary.synced,
        created: syncSummary.created,
        updated: syncSummary.updated
      }
    }
  });
});

/**
 * POST /api/v1/ederland/disconnect
 */
exports.disconnectStore = catchAsync(async (req, res) => {
  const user = await User.findById(req.user.id);
  user.ederlandIntegration = {
    isConnected: false,
    storeUrl: user.ederlandIntegration?.storeUrl || 'https://www.ederland.de',
    apiKey: '',
    storeName: user.ederlandIntegration?.storeName || 'Ederland Store',
    lastSyncedAt: null
  };
  await user.save();

  res.status(200).json({
    status: 'success',
    message: 'Ederland store disconnected.'
  });
});

/**
 * POST /api/v1/ederland/sync
 */
exports.syncOrders = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id);
  if (!user?.ederlandIntegration?.isConnected || !user?.ederlandIntegration?.apiKey) {
    return next(new AppError('Ederland store is not connected. Please connect it in Settings first.', 400));
  }

  try {
    const result = await syncEderlandOrders(user);
    res.status(200).json({
      status: 'success',
      message:
        result.created > 0
          ? `Synced ${result.created} new Ederland retail order(s).`
          : `Ederland is up to date (${result.synced} open order(s) checked).`,
      data: {
        synced: result.synced,
        created: result.created,
        updated: result.updated
      }
    });
  } catch (err) {
    return next(new AppError(`Failed to sync Ederland orders: ${err.message}`, 502));
  }
});

/**
 * POST /api/v1/ederland/upload-tracking/:id
 * Manual retry to push tracking & shipped status to Eder-Land.de
 */
exports.uploadTracking = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id);
  const { id } = req.params;

  const order = await TemuOrder.findOne({
    user: user._id,
    $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : undefined }, { orderNum: id }, { ederlandOrderId: id }].filter(Boolean)
  });

  if (!order) {
    return next(new AppError('Order not found.', 404));
  }
  if (!isEderlandOrder(order)) {
    return next(new AppError('This order is not an Ederland order.', 400));
  }
  if (!order.tracking) {
    return next(new AppError('This order does not have a tracking number yet.', 400));
  }

  try {
    const isDelivered = String(order.carrierStatus || '').toLowerCase() === 'delivered' || order.carrierStatusCode === '7';
    const result = await syncFulfillmentToEderland(user, order, {
      status: isDelivered ? 'delivered' : 'shipped',
      notifyCustomer: true
    });

    res.status(200).json({
      status: 'success',
      message: `Tracking (${result.trackingNumber}) synced to Ederland!`,
      data: result
    });
  } catch (err) {
    return next(new AppError(err.message || 'Failed to sync tracking to Ederland.', 502));
  }
});

/**
 * POST /api/v1/ederland/webhook (PUBLIC, verified by x-ederapp-api-key)
 * Instant push from Eder-Land.de when a new paid retail order is created.
 */
exports.handleWebhook = catchAsync(async (req, res) => {
  const providedKey = String(
    req.headers['x-ederapp-api-key'] ||
      (req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
      ''
  ).trim();

  if (!providedKey) {
    return res.status(401).json({ status: 'error', message: 'Missing API key header.' });
  }

  const rawOrder = req.body?.order;
  if (!rawOrder || !rawOrder.id) {
    return res.status(400).json({ status: 'error', message: 'Missing order payload.' });
  }

  // Find all connected EderApp accounts configured with this matching Ederland API key
  const connectedUsers = await User.find({
    'ederlandIntegration.isConnected': true,
    'ederlandIntegration.apiKey': { $ne: '' }
  });

  const matchedUsers = connectedUsers.filter((u) =>
    timingSafeKeyMatch(u.ederlandIntegration?.apiKey, providedKey)
  );

  if (matchedUsers.length === 0) {
    return res.status(401).json({ status: 'error', message: 'Invalid Ederland API key.' });
  }

  let createdFor = 0;
  for (const u of matchedUsers) {
    const result = await upsertEderlandOrder(u._id, rawOrder);
    if (result.created) {
      createdFor++;
      await Notification.create({
        title: 'New Ederland Order Received',
        message: `Order ${rawOrder.id} from ${rawOrder.customer?.firstName || ''} ${rawOrder.customer?.lastName || ''} arrived in Unshipped.`,
        type: 'info',
        user: u._id
      }).catch(() => {});
    }
  }

  res.status(200).json({
    status: 'success',
    message: `Order ${rawOrder.id} processed for ${matchedUsers.length} account(s).`,
    data: { orderId: rawOrder.id, createdFor }
  });
});
