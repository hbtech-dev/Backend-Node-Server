const crypto = require('crypto');
const TemuOrder = require('../models/temuOrder.model');
const Notification = require('../models/notification.model');
const User = require('../models/user.model');

const COUNTRY_NAME_TO_ISO2 = {
  DE: 'DE', GERMANY: 'DE', DEUTSCHLAND: 'DE',
  AT: 'AT', AUSTRIA: 'AT', OESTERREICH: 'AT', ÖSTERREICH: 'AT',
  CH: 'CH', SWITZERLAND: 'CH', SCHWEIZ: 'CH', SUISSE: 'CH', SVIZZERA: 'CH',
  FR: 'FR', FRANCE: 'FR', FRANKREICH: 'FR',
  IT: 'IT', ITALY: 'IT', ITALIEN: 'IT', ITALIA: 'IT',
  ES: 'ES', SPAIN: 'ES', SPANIEN: 'ES', ESPAÑA: 'ES', ESPANA: 'ES',
  NL: 'NL', NETHERLANDS: 'NL', NIEDERLANDE: 'NL', HOLLAND: 'NL',
  BE: 'BE', BELGIUM: 'BE', BELGIEN: 'BE', BELGIQUE: 'BE',
  PL: 'PL', POLAND: 'PL', POLEN: 'PL', POLSKA: 'PL',
  CZ: 'CZ', CZECHIA: 'CZ', 'CZECH REPUBLIC': 'CZ', TSCHECHIEN: 'CZ',
  SK: 'SK', SLOVAKIA: 'SK', SLOWAKEI: 'SK', SLOVENSKO: 'SK',
  HU: 'HU', HUNGARY: 'HU', UNGARN: 'HU', MAGYARORSZÁG: 'HU',
  RO: 'RO', ROMANIA: 'RO', RUMÄNIEN: 'RO', RUMANIEN: 'RO',
  BG: 'BG', BULGARIA: 'BG', BULGARIEN: 'BG',
  HR: 'HR', CROATIA: 'HR', KROATIEN: 'HR', HRVATSKA: 'HR',
  SI: 'SI', SLOVENIA: 'SI', SLOWENIEN: 'SI',
  GR: 'GR', GREECE: 'GR', GRIECHENLAND: 'GR',
  PT: 'PT', PORTUGAL: 'PT',
  IE: 'IE', IRELAND: 'IE', IRLAND: 'IE',
  SE: 'SE', SWEDEN: 'SE', SCHWEDEN: 'SE', SVERIGE: 'SE',
  DK: 'DK', DENMARK: 'DK', DÄNEMARK: 'DK', DANMARK: 'DK',
  FI: 'FI', FINLAND: 'FI', FINNLAND: 'FI', SUOMI: 'FI',
  EE: 'EE', ESTONIA: 'EE', ESTLAND: 'EE', EESTI: 'EE',
  LV: 'LV', LATVIA: 'LV', LETTLAND: 'LV', LATVIJA: 'LV',
  LT: 'LT', LITHUANIA: 'LT', LITAUEN: 'LT', LIETUVA: 'LT',
  LU: 'LU', LUXEMBOURG: 'LU', LUXEMBURG: 'LU',
  CY: 'CY', CYPRUS: 'CY', ZYPERN: 'CY', ΚΥΠΡΟΣ: 'CY',
  MT: 'MT', MALTA: 'MT',
  NO: 'NO', NORWAY: 'NO', NORWEGEN: 'NO',
  IS: 'IS', ICELAND: 'IS', ISLAND: 'IS',
  GB: 'GB', UK: 'GB', 'UNITED KINGDOM': 'GB', GROSSBRITANNIEN: 'GB',
  US: 'US', USA: 'US', 'UNITED STATES': 'US'
};

function getHttpFetch() {
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  return require('node-fetch');
}

function normalizeStoreUrl(url) {
  return String(url || 'https://www.ederland.de')
    .trim()
    .replace(/\/+$/, '');
}

function isEderlandOrder(order) {
  if (!order) return false;
  if (order.ederlandOrderId) return true;
  if (String(order.source || '').trim().toLowerCase() === 'ederland') return true;
  return false;
}

function resolveCountryToISO2(rawCountry) {
  const cleaned = String(rawCountry || '').trim();
  if (!cleaned) return 'DE';
  const upper = cleaned.toUpperCase();
  if (COUNTRY_NAME_TO_ISO2[upper]) return COUNTRY_NAME_TO_ISO2[upper];
  if (/^[A-Z]{2}$/.test(upper)) return upper;
  for (const [name, code] of Object.entries(COUNTRY_NAME_TO_ISO2)) {
    if (name.length > 2 && upper.includes(name)) return code;
  }
  return 'DE';
}

function splitStreetAndHouseNumber(rawAddress) {
  const addr = String(rawAddress || '').trim();
  if (!addr) return { streetName: '', houseNumber: '' };

  // Pattern 1: European format "Musterstraße 12a" or "Hauptstr. 14-16"
  const trailingMatch = addr.match(/^(.+?)\s+(\d+[a-zA-Z]?(?:[\s/-]+\d+[a-zA-Z]?)?)$/);
  if (trailingMatch) {
    return {
      streetName: trailingMatch[1].trim().replace(/,\s*$/, ''),
      houseNumber: trailingMatch[2].trim()
    };
  }

  // Pattern 2: Leading house number "12a High Street"
  const leadingMatch = addr.match(/^(\d+[a-zA-Z]?)\s+(.+)$/);
  if (leadingMatch) {
    return {
      streetName: leadingMatch[2].trim(),
      houseNumber: leadingMatch[1].trim()
    };
  }

  return { streetName: addr, houseNumber: '1' };
}

function formatGermanDate(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toLocaleDateString('de-DE');
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function mapEderlandOrderToDoc(userId, rawOrder) {
  const orderId = String(rawOrder.id || '').trim();
  const customer = rawOrder.customer || {};
  const fullName = `${customer.firstName || ''} ${customer.lastName || ''}`.trim() || 'Ederland Customer';
  const country = resolveCountryToISO2(customer.country);
  const { streetName, houseNumber } = splitStreetAndHouseNumber(customer.address);

  const rawItems = Array.isArray(rawOrder.items) ? rawOrder.items : [];
  const mappedItems = rawItems.map((it) => {
    const prod = it?.product || {};
    const variationParts = [it.selectedSize, it.selectedColor, prod.potency, prod.form].filter(Boolean);
    return {
      sku: String(prod.sku || prod.barcode || it.productId || prod.id || '').trim(),
      articleName: String(prod.name || 'Ederland Product').trim(),
      quantity: Math.max(1, Number(it.quantity) || 1),
      variation: variationParts.join(' · '),
      price: Number(prod.price) || 0,
      productImage: Array.isArray(prod.images) && prod.images[0] ? String(prod.images[0]) : ''
    };
  });

  const firstItem = mappedItems[0] || {
    sku: '',
    articleName: 'Ederland Order',
    quantity: 1,
    variation: '',
    productImage: ''
  };

  const totalQty = mappedItems.reduce((sum, it) => sum + (Number(it.quantity) || 1), 0) || 1;
  const totalWeightGrams = rawItems.reduce((sum, it) => {
    const g = Number(it?.product?.weightGrams) || 200;
    const q = Math.max(1, Number(it?.quantity) || 1);
    return sum + g * q;
  }, 0);
  const weightKg = Math.max(0.1, totalWeightGrams / 1000).toFixed(2);

  const fullAddressStr = [
    customer.address,
    `${customer.postalCode || ''} ${customer.city || ''}`.trim(),
    customer.country || country
  ]
    .filter(Boolean)
    .join(', ');

  const rawStatus = String(rawOrder.status || 'pending').toLowerCase();
  let ederappStatus = 'open';
  if (rawStatus === 'cancelled') ederappStatus = 'canceled';
  else if (rawStatus === 'shipped' || rawStatus === 'delivered') ederappStatus = 'printed';

  const existingTracking = String(rawOrder.trackingNumber || '').trim();
  const hasRealTracking = Boolean(existingTracking && !existingTracking.startsWith('EDER-EXP'));

  return {
    user: userId,
    orderNum: orderId,
    ederlandOrderId: orderId,
    temuOrderId: '',
    source: 'Ederland',
    orderDate: formatGermanDate(rawOrder.createdAt),
    name: fullName,
    recipientName: fullName,
    buyerName: fullName,
    country,
    streetName,
    houseNumber,
    postcode: String(customer.postalCode || '').trim(),
    cityName: String(customer.city || '').trim(),
    address: fullAddressStr,
    email: String(customer.email || '').trim(),
    phone: String(customer.phone || '').trim(),
    articleName:
      mappedItems.length > 1
        ? `${firstItem.articleName} (+${mappedItems.length - 1} more)`
        : firstItem.articleName,
    sku: firstItem.sku,
    quantity: totalQty,
    productImage: firstItem.productImage,
    variation: firstItem.variation,
    items: mappedItems,
    price: Number(rawOrder.total) || Number(rawOrder.subtotal) || 0,
    weight: `${weightKg} kg`,
    shippingMethod:
      country === 'DE'
        ? 'DHL Kleinpaket'
        : rawOrder.shippingCarrier || 'DHL EDER International',
    tracking: hasRealTracking ? existingTracking : '',
    dhlShipmentId: String(rawOrder.dhlShipmentId || ''),
    dhlLabelUrl: String(rawOrder.dhlLabelUrl || ''),
    status: ederappStatus,
    trackingUploadedToEderland: rawStatus === 'shipped' || rawStatus === 'delivered',
    shippedAt:
      rawStatus === 'shipped' || rawStatus === 'delivered'
        ? new Date(rawOrder.updatedAt || rawOrder.createdAt || Date.now())
        : null,
    createdAt: rawOrder.createdAt ? new Date(rawOrder.createdAt) : new Date()
  };
}

/**
 * Safely upsert a retail Ederland order into EderApp's unified order collection.
 * Never reverts an order that already has a label created or printed in EderApp.
 */
async function upsertEderlandOrder(userId, rawOrder) {
  const orderId = String(rawOrder?.id || '').trim();
  if (!orderId) return { created: false, updated: false, order: null };

  const mapped = mapEderlandOrderToDoc(userId, rawOrder);
  const existing = await TemuOrder.findOne({ user: userId, orderNum: orderId });

  if (!existing) {
    // Only import paid retail orders (or already shipped/cancelled ones if fetched)
    const createdDoc = await TemuOrder.create(mapped);
    return { created: true, updated: false, order: createdDoc };
  }

  // Update metadata safely without touching EderApp's label/printed workflow state
  let changed = false;
  const rawStatus = String(rawOrder.status || '').toLowerCase();

  if (!existing.ederlandOrderId) {
    existing.ederlandOrderId = orderId;
    changed = true;
  }
  if (existing.source !== 'Ederland') {
    existing.source = 'Ederland';
    changed = true;
  }

  // If cancelled on Ederland and still open in EderApp, mark canceled
  if (rawStatus === 'cancelled' && existing.status === 'open') {
    existing.status = 'canceled';
    changed = true;
  }

  // Keep customer address/items up to date while order is still open
  if (existing.status === 'open') {
    if (mapped.items.length > 0 && (!existing.items || existing.items.length === 0)) {
      existing.items = mapped.items;
      existing.sku = mapped.sku;
      existing.articleName = mapped.articleName;
      changed = true;
    }
    if (!existing.sku && mapped.sku) {
      existing.sku = mapped.sku;
      changed = true;
    }
  }

  if (changed) {
    await existing.save();
  }
  return { created: false, updated: changed, order: existing };
}

/**
 * Verify connectivity & API key against Eder-Land.de Bridge API.
 */
async function testEderlandConnection(storeUrl, apiKey) {
  const baseUrl = normalizeStoreUrl(storeUrl);
  const key = String(apiKey || '').trim();
  if (!baseUrl || !key) {
    throw new Error('Store URL and Sync API Key are required.');
  }

  const httpFetch = getHttpFetch();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await httpFetch(`${baseUrl}/api/integrations/ederapp/orders?test=1`, {
      method: 'GET',
      headers: {
        'x-ederapp-api-key': key,
        Accept: 'application/json'
      },
      signal: controller.signal
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      throw new Error(data.error || `Ederland store returned HTTP ${res.status}`);
    }

    return {
      success: true,
      storeName: data.storeName || 'Ederland Store',
      openOrdersCount: data.openOrdersCount ?? 0,
      timestamp: data.timestamp || new Date().toISOString()
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pull paid open retail orders from Eder-Land.de into EderApp's Unshipped tab.
 */
async function syncEderlandOrders(user) {
  const cfg = user?.ederlandIntegration;
  if (!cfg || !cfg.isConnected || !cfg.apiKey) {
    return { skipped: true, synced: 0, created: 0, updated: 0, orders: [] };
  }

  const baseUrl = normalizeStoreUrl(cfg.storeUrl);
  const httpFetch = getHttpFetch();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  let payload;
  try {
    const res = await httpFetch(`${baseUrl}/api/integrations/ederapp/orders?status=open&limit=200`, {
      method: 'GET',
      headers: {
        'x-ederapp-api-key': cfg.apiKey.trim(),
        Accept: 'application/json'
      },
      signal: controller.signal
    });
    payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload.success) {
      throw new Error(payload.error || `Ederland sync failed with HTTP ${res.status}`);
    }
  } finally {
    clearTimeout(timer);
  }

  const rawOrders = Array.isArray(payload.orders) ? payload.orders : [];
  let createdCount = 0;
  let updatedCount = 0;
  const savedOrders = [];

  for (const rawOrder of rawOrders) {
    // Only sync retail orders (paid open orders or cancelled updates)
    const isPaidOpen =
      rawOrder.paymentStatus === 'paid' &&
      ['pending', 'processing'].includes(String(rawOrder.status || '').toLowerCase());
    const isCancelled = String(rawOrder.status || '').toLowerCase() === 'cancelled';

    if (!isPaidOpen && !isCancelled) continue;

    const result = await upsertEderlandOrder(user._id, rawOrder);
    if (result.created) createdCount++;
    if (result.updated) updatedCount++;
    if (result.order) savedOrders.push(result.order);
  }

  // Update lastSyncedAt
  await User.updateOne(
    { _id: user._id },
    { $set: { 'ederlandIntegration.lastSyncedAt': new Date() } }
  ).catch(() => {});

  if (createdCount > 0) {
    await Notification.create({
      title: 'New Ederland Orders Synced',
      message: `${createdCount} new retail order${createdCount === 1 ? '' : 's'} imported from Ederland.`,
      type: 'info',
      user: user._id
    }).catch(() => {});
  }

  return {
    skipped: false,
    synced: rawOrders.length,
    created: createdCount,
    updated: updatedCount,
    orders: savedOrders
  };
}

/**
 * Push fulfillment update (tracking number, carrier, label URL, status: shipped/delivered)
 * back to Eder-Land.de so both Admin Panel and Customer Portal update automatically
 * and the customer receives the shipping notification email.
 */
async function syncFulfillmentToEderland(user, order, options = {}) {
  if (!isEderlandOrder(order)) {
    return { skipped: true, reason: 'Not an Ederland order' };
  }

  // Load fresh user if integration config wasn't attached
  let ownerUser = user;
  if (!ownerUser?.ederlandIntegration?.apiKey && order?.user) {
    ownerUser = await User.findById(order.user).catch(() => null);
  }

  const cfg = ownerUser?.ederlandIntegration;
  if (!cfg || !cfg.isConnected || !cfg.apiKey) {
    return { skipped: true, reason: 'Ederland store is not connected in Settings' };
  }

  const ederlandOrderId = String(order.ederlandOrderId || order.orderNum || '').trim();
  if (!ederlandOrderId) {
    return { skipped: true, reason: 'Missing Ederland order ID' };
  }

  // Determine the best tracking number & carrier name for the customer
  const ordCountryUpper = String(order.country || '').toUpperCase();
  const isEstoniaOmniva = ordCountryUpper === 'EE' && Boolean(order.externalTrackingCode);
  const isSpainCorreos = ordCountryUpper === 'ES' && Boolean(order.externalTrackingCode);
  const trackingNumber = String(
    options.trackingNumber ||
      ((isEstoniaOmniva || isSpainCorreos) ? order.externalTrackingCode : order.tracking) ||
      ''
  ).trim();

  let shippingCarrier = options.shippingCarrier || '';
  if (!shippingCarrier) {
    const methodLower = String(order.shippingMethod || '').toLowerCase();
    const courierLower = String(order.temuCourierName || '').toLowerCase();
    if (isEstoniaOmniva || courierLower.includes('omniva')) {
      shippingCarrier = 'Omniva';
    } else if (isSpainCorreos || courierLower.includes('correos')) {
      shippingCarrier = 'Correos';
    } else if (
      order.packetaPacketId ||
      order.packetaBarcode ||
      methodLower.includes('packeta') ||
      courierLower.includes('packeta')
    ) {
      shippingCarrier = 'Packeta';
    } else if (methodLower.includes('fedex') || courierLower.includes('fedex')) {
      shippingCarrier = 'FedEx';
    } else {
      shippingCarrier = 'DHL Express';
    }
  }

  const targetStatus = options.status || 'shipped';
  const baseUrl = normalizeStoreUrl(cfg.storeUrl);
  const httpFetch = getHttpFetch();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await httpFetch(
      `${baseUrl}/api/integrations/ederapp/orders/${encodeURIComponent(ederlandOrderId)}/fulfill`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-ederapp-api-key': cfg.apiKey.trim(),
          Accept: 'application/json'
        },
        body: JSON.stringify({
          status: targetStatus,
          trackingNumber,
          shippingCarrier,
          dhlShipmentId: order.dhlShipmentId || order.packetaPacketId || '',
          dhlLabelUrl: order.dhlLabelUrl || order.packetaLabelUrl || '',
          notifyCustomer: options.notifyCustomer !== false
        }),
        signal: controller.signal
      }
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      const errMsg = data.error || `HTTP ${res.status}`;
      await TemuOrder.updateOne(
        { _id: order._id },
        { $set: { ederlandSyncError: errMsg } }
      ).catch(() => {});
      throw new Error(`Ederland fulfillment sync failed: ${errMsg}`);
    }

    await TemuOrder.updateOne(
      { _id: order._id },
      {
        $set: {
          trackingUploadedToEderland: true,
          trackingUploadedToEderlandAt: new Date(),
          ederlandSyncError: ''
        }
      }
    ).catch(() => {});

    return {
      success: true,
      orderId: ederlandOrderId,
      status: targetStatus,
      trackingNumber,
      shippingCarrier,
      emailTriggered: Boolean(data.emailTriggered)
    };
  } catch (err) {
    await TemuOrder.updateOne(
      { _id: order._id },
      { $set: { ederlandSyncError: err.message || 'Fulfillment sync failed' } }
    ).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Constant-time API key match helper for incoming webhooks from Eder-Land.de.
 */
function timingSafeKeyMatch(expectedKey, providedKey) {
  const a = Buffer.from(String(expectedKey || '').trim(), 'utf8');
  const b = Buffer.from(String(providedKey || '').trim(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  isEderlandOrder,
  resolveCountryToISO2,
  splitStreetAndHouseNumber,
  mapEderlandOrderToDoc,
  upsertEderlandOrder,
  testEderlandConnection,
  syncEderlandOrders,
  syncFulfillmentToEderland,
  timingSafeKeyMatch,
  normalizeStoreUrl
};
