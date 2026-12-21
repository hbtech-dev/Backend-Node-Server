const EuListing = require('../models/euListing.model');
const EuListingReport = require('../models/euListingReport.model');
const TemuOrder = require('../models/temuOrder.model');
const Inventory = require('../models/inventoryItem.model');
const Notification = require('../models/notification.model');
const { callTemuRouterRaw, TEMU_SITE_ID_TO_COUNTRY } = require('./temuSync.service');
const emailService = require('./email.service');

// All 27 EU Member States (+ GB & CH where European sellers frequently sell)
const EU_MARKETPLACES = [
  { code: 'DE', name: 'Germany', flag: '🇩🇪', eu27: true },
  { code: 'FR', name: 'France', flag: '🇫🇷', eu27: true },
  { code: 'IT', name: 'Italy', flag: '🇮🇹', eu27: true },
  { code: 'ES', name: 'Spain', flag: '🇪🇸', eu27: true },
  { code: 'NL', name: 'Netherlands', flag: '🇳🇱', eu27: true },
  { code: 'PL', name: 'Poland', flag: '🇵🇱', eu27: true },
  { code: 'AT', name: 'Austria', flag: '🇦🇹', eu27: true },
  { code: 'BE', name: 'Belgium', flag: '🇧🇪', eu27: true },
  { code: 'SE', name: 'Sweden', flag: '🇸🇪', eu27: true },
  { code: 'DK', name: 'Denmark', flag: '🇩🇰', eu27: true },
  { code: 'FI', name: 'Finland', flag: '🇫🇮', eu27: true },
  { code: 'IE', name: 'Ireland', flag: '🇮🇪', eu27: true },
  { code: 'PT', name: 'Portugal', flag: '🇵🇹', eu27: true },
  { code: 'GR', name: 'Greece', flag: '🇬🇷', eu27: true },
  { code: 'CZ', name: 'Czechia', flag: '🇨🇿', eu27: true },
  { code: 'SK', name: 'Slovakia', flag: '🇸🇰', eu27: true },
  { code: 'HU', name: 'Hungary', flag: '🇭🇺', eu27: true },
  { code: 'RO', name: 'Romania', flag: '🇷🇴', eu27: true },
  { code: 'BG', name: 'Bulgaria', flag: '🇧🇬', eu27: true },
  { code: 'HR', name: 'Croatia', flag: '🇭🇷', eu27: true },
  { code: 'SI', name: 'Slovenia', flag: '🇸🇮', eu27: true },
  { code: 'EE', name: 'Estonia', flag: '🇪🇪', eu27: true },
  { code: 'LV', name: 'Latvia', flag: '🇱🇻', eu27: true },
  { code: 'LT', name: 'Lithuania', flag: '🇱🇹', eu27: true },
  { code: 'LU', name: 'Luxembourg', flag: '🇱🇺', eu27: true },
  { code: 'CY', name: 'Cyprus', flag: '🇨🇾', eu27: true },
  { code: 'MT', name: 'Malta', flag: '🇲🇹', eu27: true },
  { code: 'GB', name: 'United Kingdom', flag: '🇬🇧', eu27: false },
  { code: 'CH', name: 'Switzerland', flag: '🇨🇭', eu27: false }
];

const ALERT_TRIGGER_STATUSES = new Set(['suspended', 'rejected', 'inactive']);

const STATUS_LABELS = {
  active: 'Active',
  suspended: 'Suspended',
  rejected: 'Rejected',
  inactive: 'Inactive',
  under_review: 'Under Review'
};

/**
 * Normalize raw Temu goods status codes/labels into our 5 canonical statuses:
 * active | suspended | rejected | inactive | under_review
 */
function normalizeListingStatus(rawStatus, isViolation = false) {
  if (isViolation) return 'suspended';
  const s = String(rawStatus ?? '').trim().toLowerCase();

  // Numeric Temu goods status codes (varies slightly across v1/v2 goods endpoints)
  if (s === '1' || s === '2' || s === 'on_sale' || s === 'onsale' || s === 'active' || s === 'published' || s === 'normal' || s === 'online') {
    return 'active';
  }
  if (s === '3' || s === '4' || s === 'inactive' || s === 'off_sale' || s === 'offsale' || s === 'offline' || s === 'draft' || s === 'out_of_stock' || s === 'sold_out' || s === 'delisted') {
    return 'inactive';
  }
  if (s === '5' || s === 'suspended' || s === 'blocked' || s === 'frozen' || s === 'punished' || s === 'banned' || s === 'illegal' || s === 'violation') {
    return 'suspended';
  }
  if (s === '6' || s === 'rejected' || s === 'audit_failed' || s === 'review_failed' || s === 'failed' || s === 'refused') {
    return 'rejected';
  }
  if (s === '0' || s === '7' || s === 'under_review' || s === 'pending' || s === 'auditing' || s === 'in_review' || s === 'reviewing') {
    return 'under_review';
  }

  if (s.includes('suspend') || s.includes('block') || s.includes('violat') || s.includes('illegal') || s.includes('punish')) return 'suspended';
  if (s.includes('reject') || s.includes('fail') || s.includes('refus')) return 'rejected';
  if (s.includes('review') || s.includes('audit') || s.includes('pending')) return 'under_review';
  if (s.includes('inact') || s.includes('off') || s.includes('draft') || s.includes('stock')) return 'inactive';

  return 'active';
}

function resolveCountryFromSiteOrText(siteId, countryField) {
  if (siteId && TEMU_SITE_ID_TO_COUNTRY[Number(siteId)]) {
    return TEMU_SITE_ID_TO_COUNTRY[Number(siteId)];
  }
  const c = String(countryField || '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(c)) return c;
  return 'DE';
}

/**
 * Send instant in-app Notification (+ optional email) whenever a listing becomes
 * Suspended, Rejected, or Inactive.
 */
async function triggerListingAlert(user, listing, fromStatus, toStatus, reason = '') {
  if (!user?._id || !listing) return false;
  if (!ALERT_TRIGGER_STATUSES.has(toStatus)) return false;

  const statusLabel = STATUS_LABELS[toStatus] || toStatus;
  const emoji = toStatus === 'suspended' ? '🚨' : toStatus === 'rejected' ? '❌' : '⚠️';
  const notifType = toStatus === 'inactive' ? 'warning' : 'error';

  const title = `${emoji} EU Listing ${statusLabel}: [${listing.country}] ${listing.title.slice(0, 55)}`;
  const reasonText = reason ? ` Reason: ${reason}` : '';
  const fromText = fromStatus ? ` (was ${STATUS_LABELS[fromStatus] || fromStatus})` : '';
  const message = `${listing.marketplace} listing "${listing.title}" (Product ID: ${listing.productId}${listing.sku ? `, SKU: ${listing.sku}` : ''}) in ${listing.country} changed to ${statusLabel}${fromText}.${reasonText}`;

  try {
    await Notification.create({
      user: user._id,
      title,
      message,
      type: notifType
    });
  } catch (err) {
    console.warn('⚠️ Failed to create EU listing alert notification:', err.message);
  }

  // Also dispatch email alert if SMTP is configured and user has an email
  const targetEmail = user.contactEmail || user.email;
  if (targetEmail && process.env.SMTP_USER && process.env.SMTP_PASS) {
    emailService
      .sendEmail({
        to: targetEmail,
        subject: `[EderApp EU Alert] ${listing.country} Listing ${statusLabel}: ${listing.title.slice(0, 60)}`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
            <div style="background: ${toStatus === 'inactive' ? '#d97706' : '#dc2626'}; color: #fff; padding: 18px 22px;">
              <h2 style="margin: 0; font-size: 18px;">${emoji} EU Listing ${statusLabel} (${listing.country})</h2>
            </div>
            <div style="padding: 20px; color: #1e293b; font-size: 14px; line-height: 1.6;">
              <p style="margin-top: 0;"><strong>Product:</strong> ${listing.title}</p>
              <p><strong>Marketplace / Country:</strong> ${listing.marketplace} • ${listing.country}</p>
              <p><strong>Product ID / SKU:</strong> ${listing.productId} ${listing.sku ? `/ ${listing.sku}` : ''}</p>
              <p><strong>Status Change:</strong> ${fromStatus || 'unknown'} → <strong>${statusLabel}</strong></p>
              ${reason ? `<p><strong>Compliance / Rejection Reason:</strong> ${reason}</p>` : ''}
              <p style="margin-top: 18px;">
                <a href="https://www.ederapp.de/dashboard/eu-compliance" style="background: #4f46e5; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 6px; font-weight: bold;">Open EU Compliance Center →</a>
              </p>
            </div>
          </div>
        `
      })
      .catch(() => {});
  }

  return true;
}

/**
 * Upsert a single EU listing, track status transition history, and fire instant
 * notifications whenever a listing becomes Suspended, Rejected, or Inactive.
 */
async function upsertEuListing(user, data, actor = 'Temu Sync') {
  const country = resolveCountryFromSiteOrText(data.siteId, data.country);
  const marketplace = data.marketplace || 'Temu';
  const productId = String(data.productId || data.sku || '').trim();
  if (!productId) return { created: false, updated: false, alerted: false, listing: null };

  const newStatus = normalizeListingStatus(data.status, Boolean(data.isViolation));
  const incomingReason = String(data.rejectionReason || '').trim();

  const existing = await EuListing.findOne({
    user: user._id,
    marketplace,
    country,
    productId
  });

  if (!existing) {
    const initialHistory = [];
    if (newStatus !== 'active' || incomingReason) {
      initialHistory.push({
        eventType: incomingReason ? 'violation_detected' : 'status_changed',
        fromStatus: '',
        toStatus: newStatus,
        reason: incomingReason || `Initial sync status: ${STATUS_LABELS[newStatus] || newStatus}`,
        actor,
        createdAt: new Date()
      });
    }

    const initialIssues = Array.isArray(data.complianceIssues) && data.complianceIssues.length > 0
      ? data.complianceIssues
      : (incomingReason
          ? [{
              code: data.violationCode || '',
              category: data.violationCategory || 'Marketplace Compliance',
              severity: newStatus === 'suspended' ? 'critical' : newStatus === 'rejected' ? 'high' : 'medium',
              reason: incomingReason,
              status: 'open',
              detectedAt: new Date()
            }]
          : []);

    const createdDoc = await EuListing.create({
      user: user._id,
      marketplace,
      shopName: data.shopName || '',
      country,
      siteId: Number(data.siteId) || 0,
      productId,
      sku: String(data.sku || '').trim(),
      title: String(data.title || 'EU Product').trim(),
      description: String(data.description || '').trim(),
      productImage: String(data.productImage || '').trim(),
      category: data.category || 'Dietary Supplements',
      price: Number(data.price) || 0,
      currency: data.currency || 'EUR',
      stock: Number(data.stock) || 0,
      variations: Array.isArray(data.variations) ? data.variations : [],
      status: newStatus,
      previousStatus: '',
      rejectionReason: incomingReason,
      complianceIssues: initialIssues,
      issueHistory: initialHistory,
      sourceApi: data.sourceApi || 'order_catalog',
      ordersCount: Number(data.ordersCount) || 0,
      lastSyncedAt: new Date()
    });

    let alerted = false;
    if (ALERT_TRIGGER_STATUSES.has(newStatus)) {
      alerted = await triggerListingAlert(user, createdDoc, '', newStatus, incomingReason);
      if (alerted) {
        createdDoc.lastAlertSentAt = new Date();
        await createdDoc.save().catch(() => {});
      }
    }

    return { created: true, updated: false, alerted, listing: createdDoc };
  }

  // Existing listing: only overwrite status when authoritative live API reports it (not order catalog fallback!)
  const prevStatus = existing.status;
  let statusChanged = false;
  let alerted = false;

  if (data.authoritativeStatus && newStatus !== prevStatus) {
    existing.previousStatus = prevStatus;
    existing.status = newStatus;
    statusChanged = true;

    existing.issueHistory.unshift({
      eventType: newStatus === 'active' ? 'resolved' : 'status_changed',
      fromStatus: prevStatus,
      toStatus: newStatus,
      reason: incomingReason || `Status changed from ${STATUS_LABELS[prevStatus] || prevStatus} to ${STATUS_LABELS[newStatus] || newStatus}`,
      actor,
      createdAt: new Date()
    });

    if (ALERT_TRIGGER_STATUSES.has(newStatus)) {
      alerted = await triggerListingAlert(user, existing, prevStatus, newStatus, incomingReason);
      if (alerted) existing.lastAlertSentAt = new Date();
    }
  }

  if (incomingReason && incomingReason !== existing.rejectionReason) {
    existing.rejectionReason = incomingReason;
    const alreadyOpen = (existing.complianceIssues || []).some(
      (i) => i.status === 'open' && String(i.reason).trim().toLowerCase() === incomingReason.toLowerCase()
    );
    if (!alreadyOpen) {
      existing.complianceIssues.unshift({
        code: data.violationCode || '',
        category: data.violationCategory || 'Marketplace Compliance',
        severity: existing.status === 'suspended' ? 'critical' : 'high',
        reason: incomingReason,
        status: 'open',
        detectedAt: new Date()
      });
      existing.issueHistory.unshift({
        eventType: 'violation_detected',
        fromStatus: prevStatus,
        toStatus: existing.status,
        reason: incomingReason,
        actor,
        createdAt: new Date()
      });
    }
  }

  if (data.title && (!existing.title || data.authoritativeStatus)) existing.title = String(data.title).trim();
  if (data.sku && !existing.sku) existing.sku = String(data.sku).trim();
  if (data.productImage && !existing.productImage) existing.productImage = String(data.productImage).trim();
  if (data.description && !existing.description) existing.description = String(data.description).trim();
  if (Number(data.price) > 0) existing.price = Number(data.price);
  if (data.stock !== undefined && data.authoritativeStatus) existing.stock = Number(data.stock) || 0;
  if (Number(data.ordersCount) > 0) existing.ordersCount = Math.max(existing.ordersCount || 0, Number(data.ordersCount));

  // Merge new variations cleanly without duplicating existing skuId/variationName
  if (Array.isArray(data.variations) && data.variations.length > 0) {
    const varMap = new Map();
    for (const v of existing.variations || []) {
      const k = `${v.skuId || v.skuCode || ''}|${v.variationName || ''}`.toLowerCase();
      varMap.set(k, v);
    }
    for (const v of data.variations) {
      const k = `${v.skuId || v.skuCode || ''}|${v.variationName || ''}`.toLowerCase();
      const prev = varMap.get(k);
      varMap.set(k, prev ? { ...prev.toObject?.() || prev, ...v } : v);
    }
    existing.variations = Array.from(varMap.values());
  }

  if (data.sourceApi && data.authoritativeStatus) existing.sourceApi = data.sourceApi;
  existing.lastSyncedAt = new Date();
  await existing.save();

  return { created: false, updated: true, statusChanged, alerted, listing: existing };
}

/**
 * Probe Temu EU Goods & Compliance Open API endpoints for a connected integration
 * and return any live product listings + compliance violations found.
 */
async function fetchLiveTemuEuGoods(integration) {
  const { appKey, appSecret, accessToken, shopName } = integration;
  const listings = [];
  const diagnostics = {
    shopName: shopName || appKey,
    goodsApiAvailable: false,
    complianceApiAvailable: false,
    endpointsChecked: [],
    liveItemsFound: 0
  };

  // 1. Probe valid Temu EU Goods List endpoints (verified active on openapi-b-eu.temu.com)
  const goodsEndpoints = [
    { type: 'bg.local.goods.list.query', params: { pageNo: 1, pageSize: 100 } },
    { type: 'temu.local.goods.list.retrieve', params: { pageSize: 100 } }
  ];

  for (const ep of goodsEndpoints) {
    diagnostics.endpointsChecked.push(ep.type);
    const res = await callTemuRouterRaw(appKey, appSecret, accessToken, ep.type, ep.params);
    if (!res) continue;

    const rawList =
      res.goodsList ||
      res.goods_list ||
      res.data?.goodsList ||
      res.productList ||
      res.list ||
      (Array.isArray(res) ? res : []);

    if (Array.isArray(rawList) && rawList.length > 0) {
      diagnostics.goodsApiAvailable = true;
      for (const g of rawList) {
        const goodsId = String(g.goodsId || g.goods_id || g.productId || g.id || '').trim();
        if (!goodsId) continue;

        const rawSkus = g.skuList || g.sku_list || g.skus || [];
        const variations = Array.isArray(rawSkus)
          ? rawSkus.map((sk) => ({
              skuId: String(sk.skuId || sk.sku_id || '').trim(),
              skuCode: String(sk.outSkuSn || sk.skuSn || sk.skuCode || sk.skuId || '').trim(),
              variationName: String(sk.specName || sk.variationName || sk.skuName || 'Standard').trim(),
              packSize: String(sk.packSize || sk.specValue || '').trim(),
              price: Number(sk.price || sk.salePrice || g.price || 0),
              stock: Number(sk.quantity || sk.stock || sk.skuQuantity || 0),
              status: normalizeListingStatus(sk.status || sk.skuStatus || g.goodsStatus || g.status)
            }))
          : [];

        const primarySku = variations[0]?.skuCode || variations[0]?.skuId || String(g.outGoodsSn || g.sku || goodsId);
        const totalStock = variations.reduce((s, v) => s + (Number(v.stock) || 0), 0) || Number(g.quantity || g.stock || 0);
        const rawStatus = g.goodsStatus ?? g.status ?? g.auditStatus ?? g.saleStatus ?? 'active';
        const rejReason = String(
          g.rejectReason ||
            g.rejectionReason ||
            g.auditFailReason ||
            g.violationReason ||
            g.punishReason ||
            g.suspendReason ||
            ''
        ).trim();

        // A single goods record may list multiple target EU siteIds
        const siteIds = Array.isArray(g.siteIdList) && g.siteIdList.length > 0
          ? g.siteIdList
          : [g.siteId || g.site_id || 102];

        for (const sid of siteIds) {
          listings.push({
            marketplace: 'Temu',
            shopName: shopName || '',
            siteId: Number(sid) || 102,
            country: resolveCountryFromSiteOrText(sid, g.country || g.region),
            productId: goodsId,
            sku: primarySku,
            title: String(g.goodsName || g.goods_name || g.title || `Temu Product ${goodsId}`).trim(),
            description: String(g.goodsDesc || g.description || '').trim(),
            productImage: String(g.thumbUrl || g.imageUrl || g.hdThumbUrl || (Array.isArray(g.images) ? g.images[0] : '') || '').trim(),
            category: String(g.catName || g.categoryName || 'Dietary Supplements').trim(),
            price: Number(g.price || g.minPrice || variations[0]?.price || 0),
            stock: totalStock,
            variations,
            status: totalStock === 0 && normalizeListingStatus(rawStatus) === 'active' ? 'inactive' : normalizeListingStatus(rawStatus),
            rejectionReason: rejReason,
            sourceApi: ep.type,
            authoritativeStatus: true
          });
        }
      }
      diagnostics.liveItemsFound = listings.length;
      break;
    }
  }

  // Compliance/rejection fields are already returned inline by bg.local.goods.list.query / temu.local.goods.list.retrieve
  if (listings.some((l) => Boolean(l.rejectionReason))) {
    diagnostics.complianceApiAvailable = true;
  }

  return { listings, diagnostics };
}

/**
 * Sync EU Listings from:
 *  1) Live Temu Goods & Compliance Open API (if approved on the seller's Temu app)
 *  2) Real seller catalog discovered across TemuOrder history (all EU countries) + Inventory SKUs
 * Automatically triggers alerts for Suspended / Rejected / Inactive changes and refreshes today's Daily Report.
 */
async function syncUserEuListings(user) {
  const integrations = [];
  if (Array.isArray(user.temuIntegrations) && user.temuIntegrations.length > 0) {
    integrations.push(...user.temuIntegrations.filter((i) => i.isConnected && i.appKey && i.accessToken));
  } else if (user.temuIntegration?.isConnected && user.temuIntegration?.appKey && user.temuIntegration?.accessToken) {
    integrations.push(user.temuIntegration);
  }

  let created = 0;
  let updated = 0;
  let alertsTriggered = 0;
  const apiDiagnostics = [];

  // 1. Live Temu Goods & Compliance API across all connected Temu stores (batched in parallel for speed)
  const storeBatchSize = 6;
  for (let i = 0; i < integrations.length; i += storeBatchSize) {
    const batch = integrations.slice(i, i + storeBatchSize);
    const batchResults = await Promise.allSettled(batch.map((integ) => fetchLiveTemuEuGoods(integ)));
    for (let j = 0; j < batchResults.length; j++) {
      const integ = batch[j];
      const settled = batchResults[j];
      if (settled.status !== 'fulfilled') {
        apiDiagnostics.push({ shopName: integ.shopName || 'Temu', error: settled.reason?.message || 'Error' });
        continue;
      }
      const { listings, diagnostics } = settled.value;
      apiDiagnostics.push(diagnostics);
      for (const item of listings) {
        const res = await upsertEuListing(user, item, `Temu API (${integ.shopName || 'Store'})`);
        if (res.created) created++;
        if (res.updated) updated++;
        if (res.alerted) alertsTriggered++;
      }
    }
  }

  // 2. Real EU Country × Product Catalog Discovery from seller's TemuOrder history
  const orderGroups = await TemuOrder.aggregate([
    { $match: { user: user._id } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: {
          country: { $toUpper: { $ifNull: ['$country', 'DE'] } },
          sku: { $ifNull: ['$sku', ''] },
          articleName: { $ifNull: ['$articleName', ''] }
        },
        source: { $first: { $ifNull: ['$source', 'Temu'] } },
        productImage: { $first: '$productImage' },
        price: { $first: '$price' },
        variations: { $addToSet: '$variation' },
        ordersCount: { $sum: 1 },
        lastOrderAt: { $max: '$createdAt' }
      }
    },
    { $sort: { ordersCount: -1 } },
    { $limit: 400 }
  ]);

  // Also load Inventory items for accurate stock & pack info
  const invItems = await Inventory.find({ user: user._id }).lean().catch(() => []);
  const invBySku = new Map();
  for (const inv of invItems) {
    if (inv.sku) invBySku.set(String(inv.sku).trim().toLowerCase(), inv);
    if (inv.barcode) invBySku.set(String(inv.barcode).trim().toLowerCase(), inv);
  }

  const knownEuCodes = new Set(EU_MARKETPLACES.map((m) => m.code));

  const catalogPayload = [];
  for (const grp of orderGroups) {
    const country = String(grp._id.country || 'DE').toUpperCase();
    if (!knownEuCodes.has(country)) continue;

    const sku = String(grp._id.sku || '').trim();
    const title = String(grp._id.articleName || '').trim();
    if (!title && !sku) continue;

    const productId = sku || `EU-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
    const matchedInv = sku ? invBySku.get(sku.toLowerCase()) : null;
    const stockVal = matchedInv ? Number(matchedInv.stock ?? matchedInv.quantity ?? 0) : 50;

    const variations = (grp.variations || [])
      .filter(Boolean)
      .slice(0, 10)
      .map((vName, idx) => ({
        skuId: sku ? `${sku}-${idx + 1}` : '',
        skuCode: sku,
        variationName: String(vName).trim() || 'Standard',
        packSize: (String(vName).match(/(\d+\s*(?:pack|pcs|capsules|gummies|softgels|tablets|ml|g))/i)?.[1]) || '',
        price: Number(grp.price) || 0,
        stock: stockVal,
        status: 'active'
      }));

    if (variations.length === 0) {
      variations.push({
        skuId: sku,
        skuCode: sku,
        variationName: 'Standard',
        packSize: '',
        price: Number(grp.price) || 0,
        stock: stockVal,
        status: 'active'
      });
    }

    catalogPayload.push({
      marketplace: grp.source || 'Temu',
      country,
      productId,
      sku,
      title: title || `Product ${sku}`,
      productImage: grp.productImage || matchedInv?.image || '',
      price: Number(grp.price) || Number(matchedInv?.price) || 0,
      stock: stockVal,
      variations,
      status: 'active',
      ordersCount: grp.ordersCount || 0,
      sourceApi: 'order_catalog',
      authoritativeStatus: false
    });
  }

  // Bulk-upsert catalog listings in one fast MongoDB round-trip (preserving any existing status/issues!)
  if (catalogPayload.length > 0) {
    const now = new Date();
    const ops = catalogPayload.map((item) => ({
      updateOne: {
        filter: {
          user: user._id,
          marketplace: item.marketplace,
          country: item.country,
          productId: item.productId
        },
        update: {
          $setOnInsert: {
            user: user._id,
            marketplace: item.marketplace,
            country: item.country,
            productId: item.productId,
            sku: item.sku,
            title: item.title,
            productImage: item.productImage,
            category: 'Dietary Supplements',
            price: item.price,
            currency: 'EUR',
            stock: item.stock,
            variations: item.variations,
            status: 'active',
            sourceApi: 'order_catalog',
            issueHistory: [],
            complianceIssues: []
          },
          $set: {
            lastSyncedAt: now
          },
          $max: {
            ordersCount: item.ordersCount
          }
        },
        upsert: true
      }
    }));

    const bulkRes = await EuListing.bulkWrite(ops, { ordered: false }).catch((err) => {
      console.warn('⚠️ EU catalog bulkWrite partial warning:', err.message);
      return null;
    });
    if (bulkRes) {
      created += bulkRes.upsertedCount || 0;
      updated += bulkRes.modifiedCount || 0;
    }
  }

  // 3. Automatically refresh today's Daily Report
  const report = await generateDailyReport(user._id, 'sync');

  return {
    created,
    updated,
    alertsTriggered,
    apiDiagnostics,
    report
  };
}

/**
 * Generate (or refresh) the Daily Listing Changes Report for a given date (default: today UTC YYYY-MM-DD).
 */
async function generateDailyReport(userId, triggerType = 'manual', dateStrInput = null) {
  const now = new Date();
  const reportDate = dateStrInput || now.toISOString().slice(0, 10);
  const dayStart = new Date(`${reportDate}T00:00:00.000Z`);
  const dayEnd = new Date(`${reportDate}T23:59:59.999Z`);
  const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const windowStart = reportDate === now.toISOString().slice(0, 10) ? last24h : dayStart;

  const listings = await EuListing.find({ user: userId }).lean();

  const totals = {
    totalListings: listings.length,
    active: 0,
    suspended: 0,
    rejected: 0,
    inactive: 0,
    underReview: 0,
    countriesCovered: 0,
    openViolations: 0
  };

  const countryMap = new Map();
  const changes = {
    newlySuspended: 0,
    newlyRejected: 0,
    newlyInactive: 0,
    newlyUnderReview: 0,
    recoveredToActive: 0,
    newViolations: 0,
    resolvedViolations: 0
  };
  const highlights = [];

  for (const item of listings) {
    if (item.status === 'active') totals.active++;
    else if (item.status === 'suspended') totals.suspended++;
    else if (item.status === 'rejected') totals.rejected++;
    else if (item.status === 'inactive') totals.inactive++;
    else if (item.status === 'under_review') totals.underReview++;

    const openIssuesCount = (item.complianceIssues || []).filter((i) => i.status === 'open').length;
    totals.openViolations += openIssuesCount;

    const c = item.country || 'DE';
    if (!countryMap.has(c)) {
      countryMap.set(c, { country: c, total: 0, active: 0, suspended: 0, rejected: 0, inactive: 0, underReview: 0 });
    }
    const cRow = countryMap.get(c);
    cRow.total++;
    if (item.status === 'active') cRow.active++;
    else if (item.status === 'suspended') cRow.suspended++;
    else if (item.status === 'rejected') cRow.rejected++;
    else if (item.status === 'inactive') cRow.inactive++;
    else if (item.status === 'under_review') cRow.underReview++;

    for (const ev of item.issueHistory || []) {
      const evDate = ev.createdAt ? new Date(ev.createdAt) : null;
      if (!evDate || evDate < windowStart || evDate > dayEnd) continue;

      if (ev.eventType === 'status_changed') {
        if (ev.toStatus === 'suspended') changes.newlySuspended++;
        else if (ev.toStatus === 'rejected') changes.newlyRejected++;
        else if (ev.toStatus === 'inactive') changes.newlyInactive++;
        else if (ev.toStatus === 'under_review') changes.newlyUnderReview++;
        else if (ev.toStatus === 'active' && ev.fromStatus && ev.fromStatus !== 'active') changes.recoveredToActive++;
      } else if (ev.eventType === 'violation_detected') {
        changes.newViolations++;
      } else if (ev.eventType === 'resolved' || ev.eventType === 'correction_applied') {
        changes.resolvedViolations++;
      }

      if (['status_changed', 'violation_detected', 'resolved', 'correction_applied'].includes(ev.eventType)) {
        highlights.push({
          listingId: item._id,
          productId: item.productId,
          sku: item.sku,
          title: item.title,
          country: item.country,
          eventType: ev.eventType,
          fromStatus: ev.fromStatus || '',
          toStatus: ev.toStatus || item.status,
          reason: ev.reason || ev.correctionSummary || '',
          changedAt: evDate
        });
      }
    }
  }

  totals.countriesCovered = countryMap.size;
  highlights.sort((a, b) => new Date(b.changedAt) - new Date(a.changedAt));

  const countryBreakdown = Array.from(countryMap.values()).sort((a, b) => b.total - a.total);
  const flaggedTotal = totals.suspended + totals.rejected + totals.inactive;
  const summaryText =
    `Daily EU Listing Report (${reportDate}): Monitoring ${totals.totalListings} listings across ${totals.countriesCovered} EU markets — ` +
    `${totals.active} Active, ${totals.suspended} Suspended, ${totals.rejected} Rejected, ${totals.inactive} Inactive, ${totals.underReview} Under Review ` +
    `(${totals.openViolations} open compliance issues). Last 24h changes: ` +
    `+${changes.newlySuspended} suspended, +${changes.newlyRejected} rejected, +${changes.newlyInactive} inactive, ${changes.recoveredToActive} recovered to active` +
    (flaggedTotal > 0 ? `. Action required on ${flaggedTotal} non-active listing(s).` : '. All monitored listings are healthy.');

  const report = await EuListingReport.findOneAndUpdate(
    { user: userId, reportDate },
    {
      $set: {
        triggerType,
        totals,
        changes,
        countryBreakdown,
        highlights: highlights.slice(0, 60),
        summaryText,
        generatedAt: new Date()
      }
    },
    { upsert: true, new: true }
  );

  return report;
}

/**
 * Lightweight background monitor: checks connected users' EU listings every 30 minutes
 * and refreshes today's Daily Report automatically (triggering instant notifications
 * if any listing transitions to Suspended, Rejected, or Inactive).
 */
let euMonitorStarted = false;
function startEuComplianceBackgroundMonitor() {
  if (euMonitorStarted) return;
  euMonitorStarted = true;

  const runSweep = async () => {
    try {
      const User = require('../models/user.model');
      const users = await User.find({
        $or: [
          { 'temuIntegration.isConnected': true },
          { 'temuIntegrations.isConnected': true }
        ]
      });
      for (const u of users) {
        await syncUserEuListings(u).catch((err) => {
          console.warn(`⚠️ [EU Compliance Monitor] Sync failed for ${u.email}:`, err.message);
        });
      }
    } catch (err) {
      console.warn('⚠️ [EU Compliance Monitor] Sweep error:', err.message);
    }
  };

  // Run first background check 3 minutes after boot, then every 30 minutes
  setTimeout(runSweep, 3 * 60 * 1000);
  setInterval(runSweep, 30 * 60 * 1000);
}

module.exports = {
  EU_MARKETPLACES,
  ALERT_TRIGGER_STATUSES,
  STATUS_LABELS,
  normalizeListingStatus,
  triggerListingAlert,
  upsertEuListing,
  syncUserEuListings,
  generateDailyReport,
  startEuComplianceBackgroundMonitor
};
