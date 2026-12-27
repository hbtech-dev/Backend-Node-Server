const mongoose = require('mongoose');
const User = require('../models/user.model');
const EuListing = require('../models/euListing.model');
const EuListingReport = require('../models/euListingReport.model');
const Notification = require('../models/notification.model');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const geminiService = require('../services/gemini.service');
const emailService = require('../services/email.service');
const {
  EU_MARKETPLACES,
  ALERT_TRIGGER_STATUSES,
  STATUS_LABELS,
  getComplianceAlertEmails,
  normalizeListingStatus,
  triggerListingAlert,
  syncUserEuListings,
  generateDailyReport
} = require('../services/euCompliance.service');

// Fast server-side in-memory TTL cache (Redis-style key prefixing + instant invalidation on writes)
const euCache = new Map();
const EU_CACHE_TTL_MS = 120 * 1000; // 2 minutes for listings, stats, reports, history
const EU_ALERTS_CACHE_TTL_MS = 20 * 1000; // 20 seconds for alerts polling
const EU_CACHE_MAX_ENTRIES = 600;

function getEuCache(key, ttlMs = EU_CACHE_TTL_MS) {
  const entry = euCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > ttlMs) {
    euCache.delete(key);
    return null;
  }
  return entry.value;
}

function setEuCache(key, value) {
  if (euCache.size >= EU_CACHE_MAX_ENTRIES) {
    const oldestKey = euCache.keys().next().value;
    if (oldestKey) euCache.delete(oldestKey);
  }
  euCache.set(key, { value, ts: Date.now() });
}

function invalidateEuComplianceCache(userId) {
  if (!userId) {
    euCache.clear();
    return;
  }
  const prefix = `${String(userId)}:`;
  for (const key of euCache.keys()) {
    if (key.startsWith(prefix)) euCache.delete(key);
  }
}
exports.invalidateEuComplianceCache = invalidateEuComplianceCache;

/**
 * Compute per-user KPI counts & countryStats via fast MongoDB aggregation (cached per userId).
 */
async function getUserEuSummaryStats(userId, bypassCache = false) {
  const statsKey = `${String(userId)}:stats`;
  if (!bypassCache) {
    const cached = getEuCache(statsKey);
    if (cached) return cached;
  }

  const userObjectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;

  const grouped = await EuListing.aggregate([
    { $match: { user: userObjectId } },
    {
      $project: {
        country: { $ifNull: ['$country', 'DE'] },
        status: { $ifNull: ['$status', 'active'] },
        lastSyncedAt: '$lastSyncedAt',
        openViolations: {
          $size: {
            $filter: {
              input: { $ifNull: ['$complianceIssues', []] },
              as: 'iss',
              cond: { $eq: ['$$iss.status', 'open'] }
            }
          }
        }
      }
    },
    {
      $group: {
        _id: { country: '$country', status: '$status' },
        count: { $sum: 1 },
        openViolations: { $sum: '$openViolations' },
        lastSyncedAt: { $max: '$lastSyncedAt' }
      }
    }
  ]);

  const counts = {
    total: 0,
    active: 0,
    suspended: 0,
    rejected: 0,
    inactive: 0,
    under_review: 0,
    openViolations: 0,
    countriesActive: 0,
    lastSyncedAt: null,
    autoSyncIntervalMs: 4 * 60 * 60 * 1000
  };
  const countryStats = {};

  for (const row of grouped) {
    const c = row._id.country || 'DE';
    const st = row._id.status || 'active';
    const cnt = Number(row.count) || 0;
    const openV = Number(row.openViolations) || 0;

    counts.total += cnt;
    if (counts[st] !== undefined) counts[st] += cnt;
    counts.openViolations += openV;
    if (row.lastSyncedAt && (!counts.lastSyncedAt || new Date(row.lastSyncedAt) > new Date(counts.lastSyncedAt))) {
      counts.lastSyncedAt = row.lastSyncedAt;
    }

    if (!countryStats[c]) {
      countryStats[c] = { country: c, total: 0, active: 0, suspended: 0, rejected: 0, inactive: 0, under_review: 0, openViolations: 0 };
    }
    countryStats[c].total += cnt;
    if (countryStats[c][st] !== undefined) countryStats[c][st] += cnt;
    countryStats[c].openViolations += openV;
  }
  counts.countriesActive = Object.keys(countryStats).length;

  const result = { counts, countryStats };
  setEuCache(statsKey, result);
  return result;
}

/**
 * GET /api/v1/eu-compliance/listings
 * Returns paginated listings, cached KPI counts, per-country counts, and EU marketplace metadata.
 */
exports.getListings = catchAsync(async (req, res) => {
  const userId = req.user.id;
  const {
    country = 'all',
    status = 'all',
    search = '',
    marketplace = 'all',
    onlyIssues = 'false',
    page: rawPage,
    limit: rawLimit,
    force = 'false'
  } = req.query;

  const bypassCache = force === 'true';
  const page = Math.max(1, parseInt(rawPage, 10) || 1);
  // limit=0 means "All" (capped at 2500); default is 25 per page for instant rendering
  const parsedLimit = rawLimit !== undefined ? parseInt(rawLimit, 10) : 25;
  const limit = Number.isNaN(parsedLimit) ? 25 : (parsedLimit <= 0 ? 0 : Math.min(parsedLimit, 2500));

  const normCountry = String(country || 'all').toUpperCase();
  const normStatus = String(status || 'all').toLowerCase();
  const normSearch = String(search || '').trim();
  const normMarketplace = String(marketplace || 'all');
  const normOnlyIssues = onlyIssues === 'true' ? 'true' : 'false';

  const cacheKey = `${String(userId)}:listings:${normCountry}:${normStatus}:${normMarketplace}:${normOnlyIssues}:${normSearch.toLowerCase()}:p${page}:l${limit}`;
  if (!bypassCache) {
    const cachedPayload = getEuCache(cacheKey);
    if (cachedPayload) {
      return res.status(200).json(cachedPayload);
    }
  }

  const queryFilter = { user: userId };

  if (country && country !== 'all') {
    queryFilter.country = normCountry;
  }
  if (status && status !== 'all') {
    queryFilter.status = normStatus;
  }
  if (marketplace && marketplace !== 'all') {
    queryFilter.marketplace = normMarketplace;
  }
  if (normOnlyIssues === 'true') {
    queryFilter.$or = [
      { status: { $in: ['suspended', 'rejected', 'inactive', 'under_review'] } },
      { 'complianceIssues.status': 'open' }
    ];
  }
  if (normSearch) {
    const safeRegex = new RegExp(normSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const searchOr = [
      { title: safeRegex },
      { productId: safeRegex },
      { sku: safeRegex },
      { rejectionReason: safeRegex },
      { 'variations.skuId': safeRegex },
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

  const listQuery = EuListing.find(queryFilter, {
    issueHistory: { $slice: 8 },
    description: 0
  })
    .sort({ updatedAt: -1, ordersCount: -1 });

  if (limit > 0) {
    listQuery.skip((page - 1) * limit).limit(limit);
  } else {
    listQuery.limit(2500);
  }

  const [listings, filteredTotal, summary] = await Promise.all([
    listQuery.lean(),
    EuListing.countDocuments(queryFilter),
    getUserEuSummaryStats(userId, bypassCache)
  ]);

  const totalPages = limit > 0 ? Math.max(1, Math.ceil(filteredTotal / limit)) : 1;

  const payload = {
    status: 'success',
    data: {
      listings,
      pagination: {
        page: Math.min(page, totalPages),
        limit,
        total: filteredTotal,
        totalPages
      },
      counts: summary.counts,
      countryStats: summary.countryStats,
      marketplaces: EU_MARKETPLACES
    }
  };

  setEuCache(cacheKey, payload);
  res.status(200).json(payload);
});

/**
 * POST /api/v1/eu-compliance/sync
 * Syncs EU listings from connected Temu Goods/Compliance APIs + real seller EU order catalog.
 */
exports.syncListings = catchAsync(async (req, res) => {
  const user = await User.findById(req.user.id);
  const result = await syncUserEuListings(user);
  invalidateEuComplianceCache(req.user.id);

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
  invalidateEuComplianceCache(user._id);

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
  invalidateEuComplianceCache(user._id);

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
  invalidateEuComplianceCache(req.user.id);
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
  invalidateEuComplianceCache(req.user.id);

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
 * Module 8: Issue History — paginated & cached timeline of violations, status transitions, and corrections.
 */
exports.getIssueHistory = catchAsync(async (req, res) => {
  const userId = req.user.id;
  const { country = 'all', eventType = 'all', page: rawPage, limit: rawLimit, force = 'false' } = req.query;
  const page = Math.max(1, parseInt(rawPage, 10) || 1);
  const parsedLimit = rawLimit !== undefined ? parseInt(rawLimit, 10) : 25;
  const limit = Number.isNaN(parsedLimit) ? 25 : (parsedLimit <= 0 ? 250 : Math.min(parsedLimit, 500));

  const cacheKey = `${String(userId)}:history:${String(country).toUpperCase()}:${eventType}:p${page}:l${limit}`;
  if (force !== 'true') {
    const cached = getEuCache(cacheKey);
    if (cached) return res.status(200).json(cached);
  }

  const matchFilter = { user: userId, 'issueHistory.0': { $exists: true } };
  if (country && country !== 'all') matchFilter.country = String(country).toUpperCase();

  const listings = await EuListing.find(matchFilter, {
    productId: 1,
    sku: 1,
    title: 1,
    country: 1,
    marketplace: 1,
    status: 1,
    issueHistory: { $slice: 20 }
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

  const total = timeline.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limit;

  const payload = {
    status: 'success',
    data: {
      history: timeline.slice(start, start + limit),
      total,
      pagination: { page: safePage, limit, total, totalPages }
    }
  };
  setEuCache(cacheKey, payload);
  res.status(200).json(payload);
});

/**
 * GET /api/v1/eu-compliance/reports
 * Module 7: Daily Reports — cached list of stored daily reports (auto-generating today's if missing).
 */
exports.getDailyReports = catchAsync(async (req, res) => {
  const userId = req.user.id;
  const cacheKey = `${String(userId)}:reports`;
  if (req.query.force !== 'true') {
    const cached = getEuCache(cacheKey);
    if (cached) return res.status(200).json(cached);
  }

  const today = new Date().toISOString().slice(0, 10);
  const existingToday = await EuListingReport.findOne({ user: userId, reportDate: today }).lean();
  if (!existingToday) {
    await generateDailyReport(userId, 'auto_daily', today).catch(() => {});
  }

  const reports = await EuListingReport.find({ user: userId })
    .sort({ reportDate: -1 })
    .limit(30)
    .lean();

  const payload = {
    status: 'success',
    data: { reports }
  };
  setEuCache(cacheKey, payload);
  res.status(200).json(payload);
});

/**
 * POST /api/v1/eu-compliance/reports/generate
 * Generates/refreshes today's Daily Report on demand.
 */
exports.triggerDailyReport = catchAsync(async (req, res) => {
  const report = await generateDailyReport(req.user.id, 'manual', req.body?.reportDate || null);
  invalidateEuComplianceCache(req.user.id);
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
  const userId = req.user.id;
  const cacheKey = `${String(userId)}:alerts`;
  if (req.query.force !== 'true') {
    const cached = getEuCache(cacheKey, EU_ALERTS_CACHE_TTL_MS);
    if (cached) return res.status(200).json(cached);
  }

  const alerts = await Notification.find({
    user: userId,
    title: /EU Listing/i
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  const payload = {
    status: 'success',
    data: { alerts }
  };
  setEuCache(cacheKey, payload);
  res.status(200).json(payload);
});

/**
 * GET /api/v1/eu-compliance/email-settings
 * Returns the user's configured "Email compliances" recipients (never falls back to login email).
 */
exports.getEmailSettings = catchAsync(async (req, res) => {
  const user = await User.findById(req.user.id).select('euComplianceEmails').lean();
  const emails = getComplianceAlertEmails(user);
  res.status(200).json({
    status: 'success',
    data: { emails }
  });
});

/**
 * PUT /api/v1/eu-compliance/email-settings
 * Saves single or multiple "Email compliances" addresses (comma, semicolon, or newline separated).
 */
exports.updateEmailSettings = catchAsync(async (req, res, next) => {
  const rawInput = req.body?.emails;
  let tokens = [];
  if (Array.isArray(rawInput)) {
    tokens = rawInput.flatMap((x) => String(x || '').split(/[\s,;]+/));
  } else if (typeof rawInput === 'string') {
    tokens = rawInput.split(/[\s,;]+/);
  }
  const cleaned = tokens.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const invalid = cleaned.filter((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (invalid.length > 0) {
    return next(new AppError(`Invalid email address(es): ${invalid.join(', ')}`, 400));
  }
  const uniqueEmails = Array.from(new Set(cleaned));
  await User.findByIdAndUpdate(req.user.id, { $set: { euComplianceEmails: uniqueEmails } });
  invalidateEuComplianceCache(req.user.id);

  res.status(200).json({
    status: 'success',
    message: uniqueEmails.length > 0
      ? `Saved ${uniqueEmails.length} compliance email recipient(s).`
      : 'Cleared compliance email recipients (no automatic emails will be sent).',
    data: { emails: uniqueEmails }
  });
});

/**
 * POST /api/v1/eu-compliance/email-settings/test
 * Sends a test compliance alert email ONLY to the saved "Email compliances" recipients.
 */
exports.sendTestComplianceEmail = catchAsync(async (req, res, next) => {
  const user = await User.findById(req.user.id).select('euComplianceEmails').lean();
  const recipients = getComplianceAlertEmails(user);
  if (recipients.length === 0) {
    return next(new AppError('Please add and save at least one email in "Email compliances" first.', 400));
  }
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return next(new AppError('SMTP email service is not configured on the server.', 500));
  }
  const sendRes = await emailService.sendEmail({
    to: recipients.join(', '),
    subject: '[EderApp EU Compliance] Test Alert Email',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
        <div style="background: #4f46e5; color: #fff; padding: 18px 22px;">
          <h2 style="margin: 0; font-size: 18px;">🇪🇺 EderApp EU Compliance Alert Test</h2>
        </div>
        <div style="padding: 20px; color: #1e293b; font-size: 14px; line-height: 1.6;">
          <p style="margin-top: 0;">This is a confirmation that your <strong>Email compliances</strong> alert recipients are active:</p>
          <p style="font-family: monospace; background: #f8fafc; padding: 10px 12px; border-radius: 6px; border: 1px solid #e2e8f0;">${recipients.join(', ')}</p>
          <p>Whenever any EU listing becomes <strong>Suspended, Rejected, or Inactive</strong>, EderApp will automatically notify only these configured email address(es).</p>
          <p style="margin-top: 18px;">
            <a href="https://www.ederapp.de/dashboard/eu-compliance" style="background: #4f46e5; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 6px; font-weight: bold;">Open EU Compliance Center →</a>
          </p>
        </div>
      </div>
    `
  });
  if (!sendRes?.success) {
    return next(new AppError(sendRes?.error || 'Failed to send test compliance email.', 500));
  }
  res.status(200).json({
    status: 'success',
    message: `Test compliance email sent to ${recipients.join(', ')}!`,
    data: { recipients }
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
  if (req.query.checkSuspended === '1') {
    const [suspRet, violRet, delRet, q2, q3, q4, q6, compAll] = await Promise.all([
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'temu.local.goods.list.retrieve', { goodsSearchType: 'SUSPENDED', pageSize: 20 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'temu.local.goods.list.retrieve', { goodsSearchType: 'VIOLATION', pageSize: 20 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'temu.local.goods.list.retrieve', { goodsSearchType: 'DELETED', pageSize: 20 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'bg.local.goods.list.query', { pageNo: 1, pageSize: 50, goodsStatusFilterType: 2 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'bg.local.goods.list.query', { pageNo: 1, pageSize: 50, goodsStatusFilterType: 3 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'bg.local.goods.list.query', { pageNo: 1, pageSize: 50, goodsStatusFilterType: 4 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'bg.local.goods.list.query', { pageNo: 1, pageSize: 50, goodsStatusFilterType: 6 }),
      callTemuEuApi(shop.appKey, shop.appSecret, shop.accessToken, 'bg.local.compliance.goods.list.query', { pageNo: 1, pageSize: 100 })
    ]);
    const compList = compAll.result?.goodsList || compAll.result?.list || [];
    const compStatusTallies = {};
    for (const c of compList) {
      for (const k of ['gpsrInfoList', 'certificateInfoList', 'extraTemplateInfoList', 'repInfoList', 'actualPhotoList']) {
        for (const it of (c[k] || [])) {
          const sk = `${k}:${it.status}`;
          compStatusTallies[sk] = (compStatusTallies[sk] || 0) + 1;
        }
      }
    }
    const summarize = (r) => ({
      ok: r.ok,
      errorCode: r.errorCode,
      errorMsg: r.errorMsg,
      total: r.result?.total ?? (r.result?.goodsList || r.result?.list || []).length,
      sample: (r.result?.goodsList || r.result?.list || []).slice(0, 2).map((x) => ({
        goodsId: x.goodsId,
        goodsStatus: x.goodsStatus,
        goodsShowSubStatus: x.goodsShowSubStatus,
        goodsStatusChangeType: x.goodsStatusChangeType,
        offSaleReason: x.offSaleReason || x.violationReason || x.rejectReason || '',
        goodsName: String(x.goodsName || '').slice(0, 50)
      }))
    });
    return res.status(200).json({
      status: 'success',
      data: {
        shopName: shop.shopName,
        region: shop.region,
        retrieveSuspended: summarize(suspRet),
        retrieveViolation: summarize(violRet),
        retrieveDeleted: summarize(delRet),
        queryFilter2: summarize(q2),
        queryFilter3: summarize(q3),
        queryFilter4: summarize(q4),
        queryFilter6: summarize(q6),
        complianceTotal: compList.length,
        complianceStatusTallies: compStatusTallies
      }
    });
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
