const User = require('../models/user.model');
const EuListing = require('../models/euListing.model');
const EuListingReport = require('../models/euListingReport.model');
const Notification = require('../models/notification.model');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const geminiService = require('../services/gemini.service');
const {
  EU_MARKETPLACES,
  ALERT_TRIGGER_STATUSES,
  STATUS_LABELS,
  normalizeListingStatus,
  triggerListingAlert,
  syncUserEuListings,
  generateDailyReport
} = require('../services/euCompliance.service');

/**
 * GET /api/v1/eu-compliance/listings
 * Returns listings, status KPI counts, per-country counts, and EU marketplace metadata.
 */
exports.getListings = catchAsync(async (req, res) => {
  const userId = req.user.id;
  const { country = 'all', status = 'all', search = '', marketplace = 'all', onlyIssues = 'false' } = req.query;

  const baseFilter = { user: userId };
  const queryFilter = { user: userId };

  if (country && country !== 'all') {
    queryFilter.country = String(country).toUpperCase();
  }
  if (status && status !== 'all') {
    queryFilter.status = String(status).toLowerCase();
  }
  if (marketplace && marketplace !== 'all') {
    queryFilter.marketplace = marketplace;
  }
  if (onlyIssues === 'true') {
    queryFilter.$or = [
      { status: { $in: ['suspended', 'rejected', 'inactive', 'under_review'] } },
      { 'complianceIssues.status': 'open' }
    ];
  }
  if (search && String(search).trim()) {
    const safeRegex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const searchOr = [
      { title: safeRegex },
      { productId: safeRegex },
      { sku: safeRegex },
      { rejectionReason: safeRegex },
      { 'variations.skuCode': safeRegex },
      { 'variations.variationName': safeRegex }
    ];
    if (queryFilter.$or) {
      queryFilter.$and = [{ $or: queryFilter.$or }, { $or: searchOr }];
      delete queryFilter.$or;
    } else {
      queryFilter.$or = searchOr;
    }
  }

  const [listings, allUserListings] = await Promise.all([
    EuListing.find(queryFilter).sort({ updatedAt: -1, ordersCount: -1 }).limit(2500).lean(),
    EuListing.find(baseFilter, { status: 1, country: 1, complianceIssues: 1, updatedAt: 1 }).lean()
  ]);

  const counts = {
    total: allUserListings.length,
    active: 0,
    suspended: 0,
    rejected: 0,
    inactive: 0,
    under_review: 0,
    openViolations: 0,
    countriesActive: 0
  };
  const countryStats = {};

  for (const l of allUserListings) {
    if (counts[l.status] !== undefined) counts[l.status]++;
    const openV = (l.complianceIssues || []).filter((i) => i.status === 'open').length;
    counts.openViolations += openV;

    const c = l.country || 'DE';
    if (!countryStats[c]) {
      countryStats[c] = { country: c, total: 0, active: 0, suspended: 0, rejected: 0, inactive: 0, under_review: 0, openViolations: 0 };
    }
    countryStats[c].total++;
    if (countryStats[c][l.status] !== undefined) countryStats[c][l.status]++;
    countryStats[c].openViolations += openV;
  }
  counts.countriesActive = Object.keys(countryStats).length;

  res.status(200).json({
    status: 'success',
    data: {
      listings,
      counts,
      countryStats,
      marketplaces: EU_MARKETPLACES
    }
  });
});

/**
 * POST /api/v1/eu-compliance/sync
 * Syncs EU listings from connected Temu Goods/Compliance APIs + real seller EU order catalog.
 */
exports.syncListings = catchAsync(async (req, res) => {
  const user = await User.findById(req.user.id);
  const result = await syncUserEuListings(user);

  res.status(200).json({
    status: 'success',
    message: `EU listings synced (${result.created} new, ${result.updated} updated${result.alertsTriggered > 0 ? `, ${result.alertsTriggered} alert(s) triggered` : ''}).`,
    data: result
  });
});

/**
 * POST /api/v1/eu-compliance/listings
 * Create or log a new EU listing manually (useful for pre-publication compliance review or manual Temu notices).
 */
exports.createListing = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id);
  const {
    country = 'DE',
    marketplace = 'Temu',
    productId,
    sku = '',
    title,
    description = '',
    category = 'Dietary Supplements',
    price = 0,
    stock = 0,
    status = 'active',
    rejectionReason = '',
    variations = []
  } = req.body || {};

  if (!title || !String(title).trim()) {
    return next(new AppError('Product title is required.', 400));
  }

  const normalizedCountry = String(country || 'DE').toUpperCase().trim();
  const normalizedStatus = normalizeListingStatus(status);
  const finalProductId = String(productId || sku || `MAN-${Date.now()}`).trim();
  const reason = String(rejectionReason || '').trim();

  const existing = await EuListing.findOne({
    user: user._id,
    marketplace,
    country: normalizedCountry,
    productId: finalProductId
  });
  if (existing) {
    return next(new AppError(`Listing ${finalProductId} already exists for ${normalizedCountry} (${marketplace}).`, 409));
  }

  const complianceIssues = reason
    ? [{
        category: 'Manual Compliance Entry',
        severity: normalizedStatus === 'suspended' ? 'critical' : normalizedStatus === 'rejected' ? 'high' : 'medium',
        reason,
        status: 'open',
        detectedAt: new Date()
      }]
    : [];

  const issueHistory = [{
    eventType: reason ? 'violation_detected' : 'status_changed',
    fromStatus: '',
    toStatus: normalizedStatus,
    reason: reason || `Listing added with status: ${STATUS_LABELS[normalizedStatus] || normalizedStatus}`,
    actor: user.email || 'User',
    createdAt: new Date()
  }];

  const listing = await EuListing.create({
    user: user._id,
    marketplace,
    country: normalizedCountry,
    productId: finalProductId,
    sku: String(sku || '').trim(),
    title: String(title).trim(),
    description: String(description || '').trim(),
    category,
    price: Number(price) || 0,
    stock: Number(stock) || 0,
    variations: Array.isArray(variations) && variations.length > 0
      ? variations
      : [{ skuId: sku || finalProductId, skuCode: sku || finalProductId, variationName: 'Standard', price: Number(price) || 0, stock: Number(stock) || 0, status: normalizedStatus }],
    status: normalizedStatus,
    rejectionReason: reason,
    complianceIssues,
    issueHistory,
    sourceApi: 'manual',
    lastSyncedAt: new Date()
  });

  if (ALERT_TRIGGER_STATUSES.has(normalizedStatus)) {
    const alerted = await triggerListingAlert(user, listing, '', normalizedStatus, reason);
    if (alerted) {
      listing.lastAlertSentAt = new Date();
      await listing.save().catch(() => {});
    }
  }

  await generateDailyReport(user._id, 'manual').catch(() => {});

  res.status(201).json({
    status: 'success',
    message: 'EU listing added successfully.',
    data: { listing }
  });
});

/**
 * PATCH /api/v1/eu-compliance/listings/:id
 * Update listing status, rejection/violation reason, log correction, or resolve compliance issues.
 * Automatically triggers instant alerts when status changes to Suspended, Rejected, or Inactive!
 */
exports.updateListing = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id);
  const listing = await EuListing.findOne({ _id: req.params.id, user: user._id });
  if (!listing) {
    return next(new AppError('EU listing not found.', 404));
  }

  const {
    status,
    title,
    description,
    sku,
    price,
    stock,
    rejectionReason,
    violationCategory,
    violationSeverity,
    correctionSummary,
    resolveIssueId,
    resolveAllIssues
  } = req.body || {};

  const prevStatus = listing.status;
  let alerted = false;
  const actor = user.email || 'User';

  if (title !== undefined && String(title).trim()) listing.title = String(title).trim();
  if (description !== undefined) listing.description = String(description).trim();
  if (sku !== undefined) listing.sku = String(sku).trim();
  if (price !== undefined) listing.price = Number(price) || 0;
  if (stock !== undefined) listing.stock = Number(stock) || 0;

  if (status) {
    const nextStatus = normalizeListingStatus(status);
    if (nextStatus !== prevStatus) {
      listing.previousStatus = prevStatus;
      listing.status = nextStatus;

      listing.issueHistory.unshift({
        eventType: nextStatus === 'active' ? 'resolved' : 'status_changed',
        fromStatus: prevStatus,
        toStatus: nextStatus,
        reason: String(rejectionReason || '').trim() || `Status updated from ${STATUS_LABELS[prevStatus] || prevStatus} to ${STATUS_LABELS[nextStatus] || nextStatus}`,
        correctionSummary: String(correctionSummary || '').trim(),
        actor,
        createdAt: new Date()
      });

      if (ALERT_TRIGGER_STATUSES.has(nextStatus)) {
        alerted = await triggerListingAlert(
          user,
          listing,
          prevStatus,
          nextStatus,
          String(rejectionReason || listing.rejectionReason || '').trim()
        );
        if (alerted) listing.lastAlertSentAt = new Date();
      }
    }
  }

  // Add a new compliance issue if a new rejection/violation reason was supplied
  if (rejectionReason !== undefined) {
    const trimmedReason = String(rejectionReason).trim();
    listing.rejectionReason = trimmedReason;
    if (trimmedReason) {
      const existsOpen = (listing.complianceIssues || []).some(
        (i) => i.status === 'open' && String(i.reason).trim().toLowerCase() === trimmedReason.toLowerCase()
      );
      if (!existsOpen) {
        listing.complianceIssues.unshift({
          category: violationCategory || 'Marketplace Compliance',
          severity: violationSeverity || (listing.status === 'suspended' ? 'critical' : 'high'),
          reason: trimmedReason,
          status: 'open',
          detectedAt: new Date()
        });
        if (!status || normalizeListingStatus(status) === prevStatus) {
          listing.issueHistory.unshift({
            eventType: 'violation_detected',
            fromStatus: prevStatus,
            toStatus: listing.status,
            reason: trimmedReason,
            actor,
            createdAt: new Date()
          });
        }
      }
    }
  }

  // Record a correction applied
  if (correctionSummary && String(correctionSummary).trim()) {
    listing.issueHistory.unshift({
      eventType: 'correction_applied',
      fromStatus: prevStatus,
      toStatus: listing.status,
      reason: listing.rejectionReason || '',
      correctionSummary: String(correctionSummary).trim(),
      actor,
      createdAt: new Date()
    });
  }

  // Resolve a single issue or all open issues
  if (resolveIssueId) {
    const targetIssue = listing.complianceIssues.id(resolveIssueId);
    if (targetIssue && targetIssue.status !== 'resolved') {
      targetIssue.status = 'resolved';
      targetIssue.resolvedAt = new Date();
      targetIssue.resolutionNote = String(correctionSummary || 'Marked resolved').trim();
      listing.issueHistory.unshift({
        eventType: 'resolved',
        fromStatus: prevStatus,
        toStatus: listing.status,
        reason: targetIssue.reason,
        correctionSummary: targetIssue.resolutionNote,
        actor,
        createdAt: new Date()
      });
    }
  } else if (resolveAllIssues === true) {
    for (const iss of listing.complianceIssues || []) {
      if (iss.status === 'open') {
        iss.status = 'resolved';
        iss.resolvedAt = new Date();
        iss.resolutionNote = String(correctionSummary || 'Resolved').trim();
      }
    }
    listing.rejectionReason = '';
  }

  await listing.save();
  await generateDailyReport(user._id, 'manual').catch(() => {});

  res.status(200).json({
    status: 'success',
    message: alerted
      ? `Listing updated & instant alert triggered (${STATUS_LABELS[listing.status] || listing.status}).`
      : 'Listing updated successfully.',
    data: { listing, alerted }
  });
});

/**
 * DELETE /api/v1/eu-compliance/listings/:id
 */
exports.deleteListing = catchAsync(async (req, res, next) => {
  const deleted = await EuListing.findOneAndDelete({ _id: req.params.id, user: req.user.id });
  if (!deleted) {
    return next(new AppError('EU listing not found.', 404));
  }
  res.status(200).json({
    status: 'success',
    message: 'EU listing deleted.'
  });
});

/**
 * POST /api/v1/eu-compliance/listings/:id/ai-suggest
 * Module 9: AI Compliance Assistant — analyzes rejected/suspended/inactive listing
 * with Gemini AI and returns EU-compliant title, bullets, root cause & fix checklist.
 */
exports.generateAiFix = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id).select('geminiApiKey geminiModel email');
  const listing = await EuListing.findOne({ _id: req.params.id, user: req.user.id });
  if (!listing) {
    return next(new AppError('EU listing not found.', 404));
  }

  const customReason = String(req.body?.rejectionReason || '').trim();
  const suggestion = await geminiService.generateComplianceSuggestions({
    title: listing.title,
    description: listing.description,
    country: listing.country,
    marketplace: listing.marketplace,
    sku: listing.sku,
    productId: listing.productId,
    status: listing.status,
    rejectionReason: customReason || listing.rejectionReason,
    complianceIssues: listing.complianceIssues,
    variations: listing.variations,
    apiKey: user?.geminiApiKey || process.env.GEMINI_API_KEY,
    model: user?.geminiModel || geminiService.DEFAULT_MODEL
  });

  listing.aiLastSuggestion = suggestion;
  listing.issueHistory.unshift({
    eventType: 'ai_suggestion_generated',
    fromStatus: listing.status,
    toStatus: listing.status,
    reason: customReason || listing.rejectionReason || `AI compliance review (${listing.status})`,
    correctionSummary: suggestion.summary,
    actor: `AI Assistant (${suggestion.model})`,
    createdAt: new Date()
  });
  await listing.save();

  res.status(200).json({
    status: 'success',
    message: suggestion.aiGenerated
      ? 'AI Compliance suggestions generated with Gemini.'
      : 'EU Compliance suggestions generated (configure Gemini API key in Settings for custom AI rewrites).',
    data: {
      suggestion,
      listing
    }
  });
});

/**
 * GET /api/v1/eu-compliance/history
 * Module 8: Issue History — aggregated timeline of violations, status transitions, and corrections.
 */
exports.getIssueHistory = catchAsync(async (req, res) => {
  const { country = 'all', eventType = 'all', limit = 150 } = req.query;
  const matchFilter = { user: req.user.id };
  if (country && country !== 'all') matchFilter.country = String(country).toUpperCase();

  const listings = await EuListing.find(matchFilter, {
    productId: 1,
    sku: 1,
    title: 1,
    country: 1,
    marketplace: 1,
    status: 1,
    issueHistory: 1
  }).lean();

  const timeline = [];
  for (const l of listings) {
    for (const ev of l.issueHistory || []) {
      if (eventType && eventType !== 'all' && ev.eventType !== eventType) continue;
      timeline.push({
        id: ev._id,
        listingId: l._id,
        productId: l.productId,
        sku: l.sku,
        title: l.title,
        country: l.country,
        marketplace: l.marketplace,
        currentStatus: l.status,
        eventType: ev.eventType,
        fromStatus: ev.fromStatus,
        toStatus: ev.toStatus,
        reason: ev.reason,
        correctionSummary: ev.correctionSummary,
        actor: ev.actor,
        createdAt: ev.createdAt
      });
    }
  }

  timeline.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  res.status(200).json({
    status: 'success',
    data: {
      history: timeline.slice(0, Math.min(Number(limit) || 150, 500)),
      total: timeline.length
    }
  });
});

/**
 * GET /api/v1/eu-compliance/reports
 * Module 7: Daily Reports — returns stored daily reports (auto-generating today's if missing).
 */
exports.getDailyReports = catchAsync(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const existingToday = await EuListingReport.findOne({ user: req.user.id, reportDate: today }).lean();
  if (!existingToday) {
    await generateDailyReport(req.user.id, 'auto_daily', today).catch(() => {});
  }

  const reports = await EuListingReport.find({ user: req.user.id })
    .sort({ reportDate: -1 })
    .limit(30)
    .lean();

  res.status(200).json({
    status: 'success',
    data: { reports }
  });
});

/**
 * POST /api/v1/eu-compliance/reports/generate
 * Generates/refreshes today's Daily Report on demand.
 */
exports.triggerDailyReport = catchAsync(async (req, res) => {
  const report = await generateDailyReport(req.user.id, 'manual', req.body?.reportDate || null);
  res.status(200).json({
    status: 'success',
    message: `Daily EU Listing Report (${report.reportDate}) generated!`,
    data: { report }
  });
});

/**
 * GET /api/v1/eu-compliance/alerts
 * Module 6: Notifications feed specifically for EU Listing alerts (Suspended, Rejected, Inactive).
 */
exports.getAlerts = catchAsync(async (req, res) => {
  const alerts = await Notification.find({
    user: req.user.id,
    title: /EU Listing/i
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  res.status(200).json({
    status: 'success',
    data: { alerts }
  });
});

/**
 * GET /api/v1/eu-compliance/debug-probe
 * Probes 1 connected Temu shop (optional ?region=DE) and returns raw Temu Goods & Compliance diagnostics.
 */
exports.debugProbe = catchAsync(async (req, res) => {
  const { fetchLiveTemuEuGoods, callTemuEuApi } = require('../services/euCompliance.service');
  const user = await User.findById(req.user.id).lean();
  const shops = (user?.temuIntegrations || []).filter((s) => s.isConnected && s.accessToken);
  const targetRegion = String(req.query.region || '').toUpperCase();
  const shop = (targetRegion ? shops.find((s) => String(s.region || '').toUpperCase() === targetRegion) : null) || shops[0];
  if (!shop) {
    return res.status(200).json({ status: 'success', data: { message: 'No connected Temu shop found' } });
  }
  if (req.query.raw === '1') {
    const [activeRes, inactiveRes, incompleteRes, draftRes, compRes] = await Promise.all([
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'temu.local.goods.list.retrieve', { goodsSearchType: 'ACTIVE', pageSize: 5 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'temu.local.goods.list.retrieve', { goodsSearchType: 'INACTIVE', pageSize: 5 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'temu.local.goods.list.retrieve', { goodsSearchType: 'INCOMPLETE', pageSize: 5 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'temu.local.goods.list.retrieve', { goodsSearchType: 'DRAFT', pageSize: 5 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'bg.local.compliance.goods.list.query', { pageNo: 1, pageSize: 5 })
    ]);
    return res.status(200).json({
      status: 'success',
      data: {
        shopName: shop.shopName,
        region: shop.region,
        activeSample: activeRes,
        inactiveSample: inactiveRes,
        incompleteSample: incompleteRes,
        draftSample: draftRes,
        complianceSample: compRes
      }
    });
  }
  const probe = await fetchLiveTemuEuGoods(shop);
  res.status(200).json({
    status: 'success',
    data: {
      shopName: shop.shopName,
      region: shop.region,
      diagnostics: probe.diagnostics,
      sampleListings: probe.listings.slice(0, 10)
    }
  });
});
