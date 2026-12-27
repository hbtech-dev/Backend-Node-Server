const crypto = require('crypto');
const httpFetch = require('../utils/httpHelper');
const EuListing = require('../models/euListing.model');
const EuListingReport = require('../models/euListingReport.model');
const TemuOrder = require('../models/temuOrder.model');
const Inventory = require('../models/inventoryItem.model');
const Notification = require('../models/notification.model');
const { TEMU_SITE_ID_TO_COUNTRY } = require('./temuSync.service');
const emailService = require('./email.service');

/**
 * Temu Open Platform EU router helper with proper JSON serialization for nested
 * arrays/objects in the MD5 signature and full error diagnostics.
 */
async function callTemuEuApi(appKey, appSecret, accessToken, type, params = {}) {
  const url = process.env.TEMU_ROUTER_URL || 'https://openapi-b-eu.temu.com/openapi/router';
  const payload = {
    app_key: String(appKey || '').trim(),
    access_token: String(accessToken || '').trim(),
    timestamp: Math.floor(Date.now() / 1000).toString(),
    type,
    ...params
  };

  // Remove undefined keys before signing
  for (const k of Object.keys(payload)) {
    if (payload[k] === undefined) delete payload[k];
  }

  const sortedKeys = Object.keys(payload).sort();
  const signStr =
    String(appSecret || '').trim() +
    sortedKeys
      .map((k) => {
        const v = payload[k];
        const serialized = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
        return `${k}${serialized}`;
      })
      .join('') +
    String(appSecret || '').trim();
  const sign = crypto.createHash('md5').update(signStr).digest('hex').toUpperCase();

  try {
    const res = await httpFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, sign }),
      timeout: 10000
    });
    if (!res || !res.ok) {
      return { ok: false, errorCode: res ? res.status : 0, errorMsg: `HTTP ${res ? res.status : 'TIMEOUT'}`, result: null };
    }
    const data = await res.json().catch(() => null);
    if (!data) {
      return { ok: false, errorCode: -1, errorMsg: 'Invalid JSON response', result: null };
    }
    const isOk = data.success === true || data.errorCode === 1000000 || data.errorCode === 0;
    if (!isOk) {
      return {
        ok: false,
        errorCode: data.errorCode || data.error_code || -1,
        errorMsg: data.errorMsg || data.error_msg || 'Temu API error',
        result: null,
        raw: data
      };
    }
    const result = data.result !== undefined && data.result !== null ? data.result : (data.response || data.data || data);
    return { ok: true, errorCode: 0, errorMsg: '', result };
  } catch (err) {
    return { ok: false, errorCode: -2, errorMsg: err.message || 'Network error', result: null };
  }
}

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
 * Return ONLY explicitly configured "Email compliances" recipients for EU Compliance alerts.
 * NEVER falls back to user.email (e.g. edergmbh01@gmail.com) or user.contactEmail.
 */
function getComplianceAlertEmails(user) {
  const raw = Array.isArray(user?.euComplianceEmails) ? user.euComplianceEmails : [];
  const seen = new Set();
  const valid = [];
  for (const entry of raw) {
    const clean = String(entry || '').trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      valid.push(clean);
    }
  }
  return valid;
}

const EU_COUNTRY_NAME_BY_CODE = EU_MARKETPLACES.reduce((acc, m) => {
  acc[m.code] = m.name;
  return acc;
}, {});

function getEuCountryName(code) {
  const iso = String(code || '').trim().toUpperCase();
  return EU_COUNTRY_NAME_BY_CODE[iso] || iso || 'EU';
}

function escapeEmailHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildListingDeepLink(listing) {
  const baseUrl = (process.env.FRONTEND_URL || 'https://www.ederapp.de').replace(/\/+$/, '');
  const params = new URLSearchParams();
  if (listing?.country) params.set('country', String(listing.country).trim().toUpperCase());
  if (listing?.productId) params.set('productId', String(listing.productId).trim());
  if (listing?.sku) params.set('sku', String(listing.sku).trim());
  const qs = params.toString();
  return `${baseUrl}/dashboard/eu-compliance${qs ? `?${qs}` : ''}`;
}

/**
 * Send instant in-app Notification (+ email ONLY to configured "Email compliances" recipients)
 * whenever a listing becomes Suspended, Rejected, or Inactive.
 */
async function triggerListingAlert(user, listing, fromStatus, toStatus, reason = '') {
  if (!user?._id || !listing) return false;
  if (!ALERT_TRIGGER_STATUSES.has(toStatus)) return false;

  const statusLabel = STATUS_LABELS[toStatus] || toStatus;
  const emoji = toStatus === 'suspended' ? '🚨' : toStatus === 'rejected' ? '❌' : '⚠️';
  const notifType = toStatus === 'inactive' ? 'warning' : 'error';
  const countryCode = String(listing.country || '').toUpperCase();
  const countryName = getEuCountryName(countryCode);
  const countryDisplay = countryName !== countryCode ? `${countryName} (${countryCode})` : countryCode;
  const productIdStr = String(listing.productId || '').trim();
  const skuStr = String(listing.sku || listing.variations?.[0]?.skuCode || listing.variations?.[0]?.skuId || '').trim();
  const titleStr = String(listing.title || 'EU Product').trim();
  const shortTitle = titleStr.length > 60 ? `${titleStr.slice(0, 57)}...` : titleStr;
  const deepLinkUrl = buildListingDeepLink({ country: countryCode, productId: productIdStr, sku: skuStr });

  const title = `${emoji} EU Listing ${statusLabel}: [${countryName}] ${titleStr.slice(0, 55)}`;
  const reasonText = reason ? ` Reason: ${reason}` : '';
  const fromLabel = fromStatus ? (STATUS_LABELS[fromStatus] || fromStatus) : '';
  const fromText = fromLabel ? ` (was ${fromLabel})` : '';
  const message = `${listing.marketplace} listing "${titleStr}" — Country: ${countryDisplay}, ID: ${productIdStr}${skuStr ? `, SKU: ${skuStr}` : ''} changed to ${statusLabel}${fromText}.${reasonText}`;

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

  // Dispatch email alert ONLY to explicitly configured "Email compliances" recipients (never to login email!)
  const complianceRecipients = getComplianceAlertEmails(user);
  if (complianceRecipients.length > 0 && process.env.SMTP_USER && process.env.SMTP_PASS) {
    const emailSubject = `[EderApp EU Alert] ${countryDisplay} — ${statusLabel} | ${shortTitle} | ID: ${productIdStr}${skuStr ? ` | SKU: ${skuStr}` : ''}`;
    emailService
      .sendEmail({
        to: complianceRecipients.join(', '),
        subject: emailSubject,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
            <div style="background: ${toStatus === 'inactive' ? '#d97706' : '#dc2626'}; color: #fff; padding: 18px 22px;">
              <h2 style="margin: 0; font-size: 18px;">${emoji} EU Listing ${escapeEmailHtml(statusLabel)} — ${escapeEmailHtml(countryDisplay)}</h2>
            </div>
            <div style="padding: 20px; color: #1e293b; font-size: 14px; line-height: 1.6;">
              <table style="width: 100%; border-collapse: collapse; margin-bottom: 16px;">
                <tr>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #64748b; width: 140px; vertical-align: top;"><strong>Country:</strong></td>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #0f172a;"><strong>${escapeEmailHtml(countryDisplay)}</strong> (${escapeEmailHtml(listing.marketplace || 'Temu')})</td>
                </tr>
                <tr>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #64748b; vertical-align: top;"><strong>Product Name:</strong></td>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #0f172a;">${escapeEmailHtml(titleStr)}</td>
                </tr>
                <tr>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #64748b; vertical-align: top;"><strong>Product ID:</strong></td>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; font-family: monospace; color: #0f172a;">${escapeEmailHtml(productIdStr)}</td>
                </tr>
                <tr>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #64748b; vertical-align: top;"><strong>SKU:</strong></td>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; font-family: monospace; color: #0f172a;">${escapeEmailHtml(skuStr || '-')}</td>
                </tr>
                <tr>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9; color: #64748b; vertical-align: top;"><strong>Status:</strong></td>
                  <td style="padding: 7px 10px; border-bottom: 1px solid #f1f5f9;">${fromLabel ? `${escapeEmailHtml(fromLabel)} → ` : ''}<strong>${escapeEmailHtml(statusLabel)}</strong></td>
                </tr>
                ${reason ? `
                <tr>
                  <td style="padding: 7px 10px; color: #64748b; vertical-align: top;"><strong>Reason:</strong></td>
                  <td style="padding: 7px 10px; color: #b91c1c;">${escapeEmailHtml(reason)}</td>
                </tr>` : ''}
              </table>
              <p style="margin: 18px 0 6px;">
                <a href="${deepLinkUrl}" style="display: inline-block; background: #4f46e5; color: #fff; text-decoration: none; padding: 11px 20px; border-radius: 6px; font-weight: bold;">Open This Listing${skuStr ? ` (SKU: ${escapeEmailHtml(skuStr)})` : ''} →</a>
              </p>
              <p style="margin: 8px 0 0; font-size: 12px; color: #64748b;">
                Direct link: <a href="${deepLinkUrl}" style="color: #4f46e5;">${escapeEmailHtml(deepLinkUrl)}</a>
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
async function upsertEuListing(user, data, actor = 'Temu Sync', options = {}) {
  const { deferAlerts = false } = options;
  const country = resolveCountryFromSiteOrText(data.siteId, data.country);
  const marketplace = data.marketplace || 'Temu';
  const productId = String(data.productId || data.sku || '').trim();
  if (!productId) return { created: false, updated: false, alerted: false, alertCandidate: null, listing: null };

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
    let alertCandidate = null;
    if (ALERT_TRIGGER_STATUSES.has(newStatus)) {
      if (deferAlerts) {
        alertCandidate = { listing: createdDoc, fromStatus: '', toStatus: newStatus, reason: incomingReason };
      } else {
        alerted = await triggerListingAlert(user, createdDoc, '', newStatus, incomingReason);
        if (alerted) {
          createdDoc.lastAlertSentAt = new Date();
          await createdDoc.save().catch(() => {});
        }
      }
    }

    return { created: true, updated: false, alerted, alertCandidate, listing: createdDoc };
  }

  // Existing listing: only overwrite status when authoritative live API reports it (not order catalog fallback!)
  const prevStatus = existing.status;
  let statusChanged = false;
  let alerted = false;
  let alertCandidate = null;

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
      if (deferAlerts) {
        alertCandidate = { listing: existing, fromStatus: prevStatus, toStatus: newStatus, reason: incomingReason };
      } else {
        alerted = await triggerListingAlert(user, existing, prevStatus, newStatus, incomingReason);
        if (alerted) existing.lastAlertSentAt = new Date();
      }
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

  return { created: false, updated: true, statusChanged, alerted, alertCandidate, listing: existing };
}

/**
 * Inspect a Temu EU compliance record from bg.local.compliance.goods.list.query.
 * Compliance statuses live inside sub-arrays (gpsrInfoList, extraTemplateInfoList,
 * repInfoList, actualPhotoList, certificateInfoList) where:
 *   1 = Not submitted / optional (IGNORE!)
 *   2 = To be reviewed
 *   3 = Reviewing
 *   4 = Action required
 *   5 = Approved (IGNORE!)
 *   6 = Rejected
 *   7 = To be updated
 */
function extractComplianceFindings(c) {
  const sections = [
    { key: 'gpsrInfoList', label: 'GPSR' },
    { key: 'certificateInfoList', label: 'Certificate' },
    { key: 'certInfoList', label: 'Certificate' },
    { key: 'extraTemplateInfoList', label: 'Compliance Template' },
    { key: 'repInfoList', label: 'EU Responsible Rep' },
    { key: 'actualPhotoList', label: 'Product Photo' },
    { key: 'complianceInfoList', label: 'Compliance' }
  ];

  const rejectedSections = new Set();
  const actionSections = new Set();
  const reviewSections = new Set();

  for (const sec of sections) {
    const arr = c[sec.key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const st = Number(item?.status ?? item?.auditStatus ?? 0);
      if (st === 6) rejectedSections.add(sec.label);
      else if (st === 4 || st === 7) actionSections.add(sec.label);
      else if (st === 2 || st === 3) reviewSections.add(sec.label);
    }
  }

  // Also check explicit top-level status ONLY if present & non-zero
  const topSt = Number(c.status ?? c.complianceStatus ?? c.auditStatus ?? 0);
  if (topSt === 6) rejectedSections.add('Compliance');
  else if (topSt === 4 || topSt === 7) actionSections.add('Compliance');
  else if (topSt === 2 || topSt === 3) reviewSections.add('Compliance');

  const explicitReason = String(
    c.rejectReason || c.rejectionReason || c.failReason || c.violationReason || c.reason || ''
  ).trim();

  if (rejectedSections.size > 0) {
    return {
      status: 'rejected',
      reason: explicitReason || `Temu EU Compliance Rejected (${Array.from(rejectedSections).join(', ')})`
    };
  }
  if (actionSections.size > 0) {
    return {
      status: 'suspended',
      reason: explicitReason || `Temu EU Compliance Action Required (${Array.from(actionSections).join(', ')})`
    };
  }
  if (reviewSections.size > 0) {
    return {
      status: 'under_review',
      reason: explicitReason || `Temu EU Compliance Under Review (${Array.from(reviewSections).join(', ')})`
    };
  }
  return null;
}

/**
 * Map a single raw Temu goods item into our canonical EU listing structure.
 */
function mapTemuGoodsRecord(g, integration, forcedStatus = null, sourceApi = 'temu.local.goods.list.retrieve') {
  const goodsId = String(g.goodsId || g.goods_id || g.productId || g.id || '').trim();
  if (!goodsId) return [];

  const rawSkus = g.skuList || g.sku_list || g.skus || g.skuInfoList || [];
  const variations = Array.isArray(rawSkus)
    ? rawSkus.map((sk) => {
        const skStock = Number(sk.quantity ?? sk.stock ?? sk.skuQuantity ?? sk.availableQuantity ?? 0);
        const skRawStatus = sk.status ?? sk.skuStatus ?? sk.saleStatus ?? g.goodsStatus ?? g.status;
        const specNames = Array.isArray(sk.specList)
          ? sk.specList.map((sp) => String(sp.specName || sp.specValue || '').trim()).filter(Boolean)
          : [];
        const variationName = specNames.length > 0
          ? specNames.join(' / ')
          : String(sk.specName || sk.variationName || sk.skuName || sk.spec || 'Standard').trim();
        const packSize =
          String(sk.packSize || sk.specValue || '').trim() ||
          (variationName.match(/(\d+\s*(?:pack|packung|pcs|capsules|gummies|softgels|tablets|ml|g|stück))/i)?.[1] || '');
        return {
          skuId: String(sk.skuId || sk.sku_id || '').trim(),
          skuCode: String(sk.outSkuSn || sk.skuSn || sk.skuCode || sk.skuId || '').trim(),
          variationName,
          packSize,
          price: Number(sk.price || sk.salePrice || sk.skuPrice || g.price || 0),
          stock: Number.isFinite(skStock) ? skStock : 0,
          status: forcedStatus || normalizeListingStatus(skRawStatus)
        };
      })
    : [];

  const primarySku = variations[0]?.skuCode || variations[0]?.skuId || String(g.outGoodsSn || g.sku || goodsId).trim();
  const skuStockSum = variations.reduce((s, v) => s + (Number(v.stock) || 0), 0);
  const rawStock = g.quantity ?? g.stock ?? g.availableQuantity;
  const totalStock = variations.length > 0 ? skuStockSum : (rawStock !== undefined ? Number(rawStock) : 0);

  const rawStatus =
    g.goodsStatus ??
    g.goodsStatusChangeType ??
    g.status ??
    g.auditStatus ??
    g.saleStatus ??
    g.statusDesc ??
    '';

  const rejReason = String(
    g.rejectReason ||
      g.rejectionReason ||
      g.auditFailReason ||
      g.violationReason ||
      g.illegalReason ||
      g.punishReason ||
      g.suspendReason ||
      g.offSaleReason ||
      g.inactiveReason ||
      ''
  ).trim();

  // Determine exact status:
  // 1) Explicit forcedStatus from Temu's search bucket (INACTIVE / DRAFT / INCOMPLETE / ACTIVE)
  // 2) Override to suspended/rejected if violation/rejection reason or raw status explicitly indicates it
  let resolvedStatus = forcedStatus || normalizeListingStatus(rawStatus);
  const rawLower = String(rawStatus).toLowerCase();
  const reasonLower = rejReason.toLowerCase();

  if (
    rawLower.includes('suspend') ||
    rawLower.includes('block') ||
    rawLower.includes('violat') ||
    rawLower.includes('punish') ||
    reasonLower.includes('suspend') ||
    reasonLower.includes('violation') ||
    reasonLower.includes('blocked')
  ) {
    resolvedStatus = 'suspended';
  } else if (
    rawLower.includes('reject') ||
    rawLower.includes('refus') ||
    rawLower.includes('audit_fail') ||
    reasonLower.includes('reject') ||
    reasonLower.includes('disapprov') ||
    (forcedStatus === 'under_review' && Boolean(rejReason))
  ) {
    resolvedStatus = 'rejected';
  } else if (
    forcedStatus === 'active' &&
    (g.isOnSale === false || g.onSale === false || String(g.saleStatus).toLowerCase() === 'off_sale')
  ) {
    resolvedStatus = 'inactive';
  }

  // Resolve target EU country: ALWAYS prefer the shop's mapped region (derived from its actual regional orders),
  // falling back to siteId/g.country only if integration.region is not set.
  const shopRegion = String(integration.region || '').toUpperCase().trim();
  const hasValidShopRegion = /^[A-Z]{2}$/.test(shopRegion);
  const siteIds = Array.isArray(g.siteIdList) && g.siteIdList.length > 0
    ? g.siteIdList
    : [g.siteId || g.site_id || integration.siteId || 0];

  return siteIds.map((sid) => {
    const resolvedCountry = hasValidShopRegion
      ? shopRegion
      : ((sid && TEMU_SITE_ID_TO_COUNTRY[Number(sid)]) ||
         resolveCountryFromSiteOrText(0, g.country || g.region || 'DE'));
    return {
      marketplace: 'Temu',
      shopName: integration.shopName || '',
      siteId: Number(sid) || Number(integration.siteId) || 0,
      country: resolvedCountry,
      productId: goodsId,
      sku: primarySku,
      allSkus: variations.map((v) => v.skuCode || v.skuId).filter(Boolean),
      title: String(g.goodsName || g.goods_name || g.title || `Temu Product ${goodsId}`).trim(),
      description: String(g.goodsDesc || g.description || '').trim(),
      productImage: String(
        g.thumbUrl || g.imageUrl || g.hdThumbUrl || g.mainImgUrl || (Array.isArray(g.images) ? g.images[0] : '') || ''
      ).trim(),
      category: String(g.catName || g.categoryName || 'Dietary Supplements').trim(),
      price: Number(g.price || g.minPrice || variations[0]?.price || 0),
      stock: Number.isFinite(totalStock) ? totalStock : 0,
      variations,
      status: resolvedStatus,
      rejectionReason: rejReason,
      sourceApi,
      authoritativeStatus: true
    };
  });
}

/**
 * Fetch ALL live Temu EU goods (Active, Inactive, Incomplete/Under Review, Draft, Rejected/Compliance)
 * for a connected store using official Temu Open Platform endpoints and required status filters.
 */
async function fetchLiveTemuEuGoods(integration) {
  const { appKey, appSecret, accessToken, shopName, region } = integration;
  const listingsByKey = new Map();
  const diagnostics = {
    shopName: shopName || appKey,
    region: region || '',
    goodsApiAvailable: false,
    complianceApiAvailable: false,
    endpointsChecked: [],
    errors: [],
    countsByBucket: { active: 0, inactive: 0, rejected: 0, suspended: 0, under_review: 0 },
    liveItemsFound: 0
  };

  const addMappedItems = (items) => {
    for (const item of items) {
      const k = `${item.country}|${item.productId}`;
      const prev = listingsByKey.get(k);
      // Higher-priority statuses (suspended > rejected > inactive > under_review > active) win if an item appears twice
      const priority = { suspended: 5, rejected: 4, inactive: 3, under_review: 2, active: 1 };
      if (!prev || (priority[item.status] || 0) >= (priority[prev.status] || 0)) {
        listingsByKey.set(k, prev ? { ...prev, ...item, rejectionReason: item.rejectionReason || prev.rejectionReason } : item);
      }
    }
  };

  // 1. Primary official Temu Local Goods Retrieve API + Compliance API:
  // Query ALL 4 status buckets (ACTIVE, INACTIVE, INCOMPLETE, DRAFT) + Compliance page 1 IN PARALLEL!
  const retrieveBuckets = [
    { searchType: 'ACTIVE', forcedStatus: 'active' },
    { searchType: 'INACTIVE', forcedStatus: 'inactive' },
    { searchType: 'INCOMPLETE', forcedStatus: 'under_review' },
    { searchType: 'DRAFT', forcedStatus: 'inactive' }
  ];

  const fetchBucketAllPages = async (bucket) => {
    diagnostics.endpointsChecked.push(`temu.local.goods.list.retrieve:${bucket.searchType}`);
    let pageToken = undefined;
    let pageCount = 0;
    const collected = [];
    let okAny = false;

    while (pageCount < 4) {
      pageCount++;
      const params = {
        goodsSearchType: bucket.searchType,
        pageSize: 100,
        ...(pageToken ? { pageToken } : {})
      };
      const res = await callTemuEuApi(appKey, appSecret, accessToken, 'temu.local.goods.list.retrieve', params);
      if (!res.ok) {
        if (pageCount === 1) {
          diagnostics.errors.push({
            endpoint: `temu.local.goods.list.retrieve:${bucket.searchType}`,
            errorCode: res.errorCode,
            errorMsg: res.errorMsg
          });
        }
        break;
      }
      okAny = true;
      const payload = res.result || {};
      const rawList =
        payload.goodsList ||
        payload.goods_list ||
        payload.data?.goodsList ||
        payload.list ||
        (Array.isArray(payload) ? payload : []);
      if (Array.isArray(rawList) && rawList.length > 0) {
        collected.push(...rawList);
      }
      const nextToken = payload.nextPageToken || payload.pageToken || '';
      if (!nextToken || nextToken === pageToken || !Array.isArray(rawList) || rawList.length < 100) {
        break;
      }
      pageToken = nextToken;
    }
    return { bucket, okAny, collected };
  };

  const fetchComplianceAllPages = async () => {
    diagnostics.endpointsChecked.push('bg.local.compliance.goods.list.query');
    const collected = [];
    let okAny = false;
    for (let compPage = 1; compPage <= 3; compPage++) {
      const compRes = await callTemuEuApi(appKey, appSecret, accessToken, 'bg.local.compliance.goods.list.query', {
        pageNo: compPage,
        pageSize: 100
      });
      if (!compRes.ok || !compRes.result) {
        if (compPage === 1 && !compRes.ok) {
          diagnostics.errors.push({
            endpoint: 'bg.local.compliance.goods.list.query',
            errorCode: compRes.errorCode,
            errorMsg: compRes.errorMsg
          });
        }
        break;
      }
      okAny = true;
      const payload = compRes.result;
      const compList =
        payload.goodsList ||
        payload.itemList ||
        payload.complianceList ||
        payload.data?.goodsList ||
        payload.list ||
        (Array.isArray(payload) ? payload : []);
      if (Array.isArray(compList) && compList.length > 0) {
        collected.push(...compList);
      }
      if (!Array.isArray(compList) || compList.length < 100) break;
    }
    return { okAny, collected };
  };

  const [bucketResults, complianceData] = await Promise.all([
    Promise.all(retrieveBuckets.map(fetchBucketAllPages)),
    fetchComplianceAllPages()
  ]);

  let retrieveWorked = false;
  for (const { bucket, okAny, collected } of bucketResults) {
    if (okAny) {
      retrieveWorked = true;
      diagnostics.goodsApiAvailable = true;
    }
    for (const g of collected) {
      addMappedItems(mapTemuGoodsRecord(g, integration, bucket.forcedStatus, 'temu.local.goods.list.retrieve'));
    }
  }

  // 2. Fallback: bg.local.goods.list.query with official goodsStatusFilterType values (1, 4, 5)
  // Only run if temu.local.goods.list.retrieve did NOT succeed for this store
  if (!retrieveWorked) {
    const queryFilters = [
      { filterType: 1, forcedStatus: null }, // Active + Off-shelf/Inactive
      { filterType: 4, forcedStatus: 'under_review' }, // Not yet published / Under Review
      { filterType: 5, forcedStatus: 'inactive' } // Draft / Inactive
    ];

    for (const qf of queryFilters) {
      diagnostics.endpointsChecked.push(`bg.local.goods.list.query:${qf.filterType}`);
      const res = await callTemuEuApi(appKey, appSecret, accessToken, 'bg.local.goods.list.query', {
        pageNo: 1,
        pageSize: 100,
        goodsStatusFilterType: qf.filterType
      });

      if (!res.ok) {
        diagnostics.errors.push({
          endpoint: `bg.local.goods.list.query:${qf.filterType}`,
          errorCode: res.errorCode,
          errorMsg: res.errorMsg
        });
        if ([5000003, 3000003, 3000011, 3000014, 3000015].includes(Number(res.errorCode))) {
          break;
        }
        continue;
      }

      diagnostics.goodsApiAvailable = true;
      const payload = res.result || {};
      const rawList =
        payload.goodsList ||
        payload.goods_list ||
        payload.data?.goodsList ||
        payload.list ||
        (Array.isArray(payload) ? payload : []);

      if (Array.isArray(rawList) && rawList.length > 0) {
        for (const g of rawList) {
          let inferred = qf.forcedStatus;
          if (qf.filterType === 1) {
            const gs = String(g.goodsStatus ?? g.saleStatus ?? '').toLowerCase();
            if (gs === '2' || gs === '3' || gs === '4' || gs.includes('off') || gs.includes('inact') || g.isOnSale === false) {
              inferred = 'inactive';
            }
          }
          addMappedItems(mapTemuGoodsRecord(g, integration, inferred, 'bg.local.goods.list.query'));
        }
      }
    }
  }

  // 3. Overlay Official Temu Compliance Findings (Rejected=6, Action/Update Required=4/7, Reviewing=2/3)
  // Ignores 1 (Not submitted optional templates) and 5 (Approved) so Active & Inactive items stay accurate!
  const shopRegionUpper = String(integration.region || '').toUpperCase().trim();
  const hasShopRegion = /^[A-Z]{2}$/.test(shopRegionUpper);

  if (complianceData.okAny) {
    diagnostics.complianceApiAvailable = true;
    for (const c of complianceData.collected) {
      const goodsId = String(c.goodsId || c.goods_id || c.productId || '').trim();
      if (!goodsId) continue;

      const finding = extractComplianceFindings(c);
      if (!finding) continue; // Approved (5) or optional unsubmitted (1) -> keep true active/inactive status!

      const country = hasShopRegion
        ? shopRegionUpper
        : ((c.siteId && TEMU_SITE_ID_TO_COUNTRY[Number(c.siteId)]) ||
           resolveCountryFromSiteOrText(0, c.country || 'DE'));
      const k = `${country}|${goodsId}`;
      const existingItem = listingsByKey.get(k);

      if (existingItem) {
        // Only promote under_review from active; never downgrade inactive/rejected/suspended to under_review!
        if (finding.status === 'rejected') {
          existingItem.status = 'rejected';
          existingItem.rejectionReason = finding.reason;
          existingItem.violationCategory = 'Temu EU Compliance';
        } else if (finding.status === 'suspended' && existingItem.status !== 'rejected') {
          existingItem.status = 'suspended';
          existingItem.rejectionReason = finding.reason;
          existingItem.violationCategory = 'Temu EU Compliance';
        } else if (finding.status === 'under_review' && existingItem.status === 'active') {
          existingItem.status = 'under_review';
          existingItem.rejectionReason = finding.reason;
          existingItem.violationCategory = 'Temu EU Compliance';
        } else if (!existingItem.rejectionReason && finding.reason) {
          existingItem.rejectionReason = finding.reason;
          existingItem.violationCategory = 'Temu EU Compliance';
        }
      } else {
        listingsByKey.set(k, {
          marketplace: 'Temu',
          shopName: shopName || '',
          siteId: Number(c.siteId || integration.siteId || 0),
          country,
          productId: goodsId,
          sku: String(c.outGoodsSn || c.skuId || c.outSkuSn || goodsId),
          title: String(c.goodsName || c.title || `Temu Product ${goodsId}`),
          productImage: String(c.thumbUrl || '').trim(),
          status: finding.status,
          rejectionReason: finding.reason,
          violationCategory: 'Temu EU Compliance',
          sourceApi: 'bg.local.compliance.goods.list.query',
          authoritativeStatus: true
        });
      }
    }
  }

  const finalListings = Array.from(listingsByKey.values());
  for (const item of finalListings) {
    if (diagnostics.countsByBucket[item.status] !== undefined) {
      diagnostics.countsByBucket[item.status]++;
    }
  }
  diagnostics.liveItemsFound = finalListings.length;

  return { listings: finalListings, diagnostics };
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
  const storeBatchSize = 8;
  const countriesWithLiveGoods = new Set();
  const pendingAlerts = [];
  const allLiveItemsMap = new Map();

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
        const country = resolveCountryFromSiteOrText(item.siteId, item.country);
        const marketplace = item.marketplace || 'Temu';
        const productId = String(item.productId || item.sku || '').trim();
        if (!productId) continue;

        countriesWithLiveGoods.add(country);
        const key = `${marketplace}|${country}|${productId}`;
        const prev = allLiveItemsMap.get(key);
        const priority = { suspended: 5, rejected: 4, inactive: 3, under_review: 2, active: 1 };
        if (!prev || (priority[item.status] || 0) >= (priority[prev.status] || 0)) {
          allLiveItemsMap.set(key, {
            ...item,
            country,
            marketplace,
            productId,
            actor: `Temu API (${integ.shopName || 'Store'})`
          });
        }
      }
    }
  }

  // Fast single-query load + single bulkWrite for ALL live Temu items (replaces 1,000+ sequential round-trips!)
  if (allLiveItemsMap.size > 0) {
    const existingDocs = await EuListing.find({ user: user._id }).lean();
    const existingByKey = new Map();
    for (const doc of existingDocs) {
      existingByKey.set(`${doc.marketplace || 'Temu'}|${doc.country}|${doc.productId}`, doc);
    }

    const now = new Date();
    const bulkOps = [];

    for (const [key, data] of allLiveItemsMap.entries()) {
      const existing = existingByKey.get(key);
      const newStatus = normalizeListingStatus(data.status, Boolean(data.isViolation));
      const incomingReason = String(data.rejectionReason || '').trim();
      const actor = data.actor || 'Temu API';

      if (!existing) {
        const initialHistory = [];
        if (newStatus !== 'active' || incomingReason) {
          initialHistory.push({
            eventType: incomingReason ? 'violation_detected' : 'status_changed',
            fromStatus: '',
            toStatus: newStatus,
            reason: incomingReason || `Initial sync status: ${STATUS_LABELS[newStatus] || newStatus}`,
            actor,
            createdAt: now
          });
        }

        const initialIssues = incomingReason
          ? [{
              code: data.violationCode || '',
              category: data.violationCategory || 'Temu EU Compliance',
              severity: newStatus === 'suspended' ? 'critical' : newStatus === 'rejected' ? 'high' : 'medium',
              reason: incomingReason,
              status: 'open',
              detectedAt: now
            }]
          : [];

        const newDoc = {
          user: user._id,
          marketplace: data.marketplace,
          shopName: data.shopName || '',
          country: data.country,
          siteId: Number(data.siteId) || 0,
          productId: data.productId,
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
          sourceApi: data.sourceApi || 'temu.local.goods.list.retrieve',
          ordersCount: Number(data.ordersCount) || 0,
          lastSyncedAt: now
        };

        bulkOps.push({
          updateOne: {
            filter: { user: user._id, marketplace: data.marketplace, country: data.country, productId: data.productId },
            update: { $setOnInsert: newDoc },
            upsert: true
          }
        });
        created++;

        if (ALERT_TRIGGER_STATUSES.has(newStatus)) {
          pendingAlerts.push({ listing: newDoc, fromStatus: '', toStatus: newStatus, reason: incomingReason });
        }
      } else {
        const prevStatus = existing.status;
        const setFields = {
          lastSyncedAt: now,
          sourceApi: data.sourceApi || existing.sourceApi || 'temu.local.goods.list.retrieve'
        };
        const historyToPrepend = [];
        const issuesToPrepend = [];

        if (data.title) setFields.title = String(data.title).trim();
        if (data.shopName) setFields.shopName = data.shopName;
        if (data.sku && !existing.sku) setFields.sku = String(data.sku).trim();
        if (data.productImage && !existing.productImage) setFields.productImage = String(data.productImage).trim();
        if (data.stock !== undefined) setFields.stock = Number(data.stock) || 0;
        if (Array.isArray(data.variations) && data.variations.length > 0) setFields.variations = data.variations;

        if (newStatus !== prevStatus) {
          setFields.previousStatus = prevStatus;
          setFields.status = newStatus;
          historyToPrepend.push({
            eventType: newStatus === 'active' ? 'resolved' : 'status_changed',
            fromStatus: prevStatus,
            toStatus: newStatus,
            reason: incomingReason || `Status changed from ${STATUS_LABELS[prevStatus] || prevStatus} to ${STATUS_LABELS[newStatus] || newStatus}`,
            actor,
            createdAt: now
          });
          if (ALERT_TRIGGER_STATUSES.has(newStatus)) {
            pendingAlerts.push({
              listing: { ...existing, title: setFields.title || existing.title, status: newStatus },
              fromStatus: prevStatus,
              toStatus: newStatus,
              reason: incomingReason
            });
          }
        }

        if (incomingReason && incomingReason !== existing.rejectionReason) {
          setFields.rejectionReason = incomingReason;
          const alreadyOpen = (existing.complianceIssues || []).some(
            (i) => i.status === 'open' && String(i.reason).trim().toLowerCase() === incomingReason.toLowerCase()
          );
          if (!alreadyOpen) {
            issuesToPrepend.push({
              code: data.violationCode || '',
              category: data.violationCategory || 'Temu EU Compliance',
              severity: newStatus === 'suspended' ? 'critical' : 'high',
              reason: incomingReason,
              status: 'open',
              detectedAt: now
            });
          }
        } else if (!incomingReason && existing.rejectionReason === 'Compliance review pending') {
          setFields.rejectionReason = '';
        } else if (newStatus === 'active' && !incomingReason && existing.rejectionReason) {
          setFields.rejectionReason = '';
        }

        const updateDoc = { $set: setFields };
        if (historyToPrepend.length > 0 || issuesToPrepend.length > 0) {
          updateDoc.$push = {};
          if (historyToPrepend.length > 0) {
            updateDoc.$push.issueHistory = { $each: historyToPrepend, $position: 0, $slice: 60 };
          }
          if (issuesToPrepend.length > 0) {
            updateDoc.$push.complianceIssues = { $each: issuesToPrepend, $position: 0, $slice: 30 };
          }
        }

        bulkOps.push({
          updateOne: {
            filter: { _id: existing._id },
            update: updateDoc
          }
        });
        updated++;
      }
    }

    if (bulkOps.length > 0) {
      await EuListing.bulkWrite(bulkOps, { ordered: false }).catch((err) => {
        console.warn('⚠️ Live EU listings bulkWrite warning:', err.message);
      });
    }

    // Remove legacy generic 'Compliance review pending' placeholder issues so only real Temu rejections/violations stay open
    await EuListing.updateMany(
      { user: user._id, 'complianceIssues.reason': 'Compliance review pending' },
      { $pull: { complianceIssues: { reason: 'Compliance review pending' } } }
    ).catch(() => {});
  }

  // Dispatch alerts cleanly: individual instant alerts for 1-3 changes, or 1 consolidated summary alert for bulk imports
  if (pendingAlerts.length > 0 && pendingAlerts.length <= 3) {
    for (const cand of pendingAlerts) {
      const sent = await triggerListingAlert(user, cand.listing, cand.fromStatus, cand.toStatus, cand.reason);
      if (sent) {
        alertsTriggered++;
        await EuListing.updateOne(
          {
            user: user._id,
            marketplace: cand.listing.marketplace || 'Temu',
            country: cand.listing.country,
            productId: cand.listing.productId
          },
          { $set: { lastAlertSentAt: new Date() } }
        ).catch(() => {});
      }
    }
  } else if (pendingAlerts.length > 3) {
    const byStatus = { suspended: 0, rejected: 0, inactive: 0 };
    const affectedCountries = new Set();
    for (const cand of pendingAlerts) {
      if (byStatus[cand.toStatus] !== undefined) byStatus[cand.toStatus]++;
      if (cand.listing?.country) affectedCountries.add(cand.listing.country);
    }
    const parts = [];
    if (byStatus.suspended > 0) parts.push(`${byStatus.suspended} Suspended`);
    if (byStatus.rejected > 0) parts.push(`${byStatus.rejected} Rejected`);
    if (byStatus.inactive > 0) parts.push(`${byStatus.inactive} Inactive`);

    const summaryTitle = `⚠️ EU Listing Sync Alert: ${parts.join(', ')} across ${affectedCountries.size} EU market(s)`;
    const summaryMsg = `Live Temu EU sync detected ${pendingAlerts.length} non-active listing(s): ${parts.join(', ')} across ${Array.from(affectedCountries).sort().join(', ')}. Open EU Compliance Center to review.`;
    try {
      await Notification.create({
        user: user._id,
        title: summaryTitle,
        message: summaryMsg,
        type: byStatus.suspended > 0 || byStatus.rejected > 0 ? 'error' : 'warning'
      });
      alertsTriggered = pendingAlerts.length;
    } catch (err) {
      console.warn('⚠️ Failed to create consolidated EU sync alert:', err.message);
    }

    const complianceRecipients = getComplianceAlertEmails(user);
    if (complianceRecipients.length > 0 && process.env.SMTP_USER && process.env.SMTP_PASS) {
      const firstCand = pendingAlerts[0];
      const firstCountryCode = String(firstCand?.listing?.country || '').toUpperCase();
      const firstCountryName = getEuCountryName(firstCountryCode);
      const firstTitle = String(firstCand?.listing?.title || 'EU Listing').slice(0, 45);
      const firstId = String(firstCand?.listing?.productId || '').trim();
      const firstSku = String(firstCand?.listing?.sku || firstCand?.listing?.variations?.[0]?.skuCode || '').trim();
      const remainingCount = Math.max(0, pendingAlerts.length - 1);

      const summarySubject = `[EderApp EU Alert] ${firstCountryName} (${firstCountryCode}) | ${firstTitle} | ID: ${firstId}${firstSku ? ` | SKU: ${firstSku}` : ''}${remainingCount > 0 ? ` (+${remainingCount} more)` : ''}`;

      const rowsHtml = pendingAlerts.slice(0, 30).map((cand) => {
        const l = cand.listing || {};
        const cCode = String(l.country || '').toUpperCase();
        const cName = getEuCountryName(cCode);
        const pId = String(l.productId || '').trim();
        const skuVal = String(l.sku || l.variations?.[0]?.skuCode || l.variations?.[0]?.skuId || '').trim();
        const stLabel = STATUS_LABELS[cand.toStatus] || cand.toStatus;
        const itemUrl = buildListingDeepLink({ country: cCode, productId: pId, sku: skuVal });
        return `
          <tr>
            <td style="padding: 8px; border-bottom: 1px solid #e2e8f0; white-space: nowrap;"><strong>${escapeEmailHtml(cName)}</strong> (${escapeEmailHtml(cCode)})</td>
            <td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${escapeEmailHtml(String(l.title || '').slice(0, 70))}${cand.reason ? `<div style="font-size: 11px; color: #b91c1c; margin-top: 2px;">${escapeEmailHtml(cand.reason)}</div>` : ''}</td>
            <td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-family: monospace; font-size: 12px;">${escapeEmailHtml(pId)}</td>
            <td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-family: monospace; font-size: 12px;">${escapeEmailHtml(skuVal || '-')}</td>
            <td style="padding: 8px; border-bottom: 1px solid #e2e8f0; white-space: nowrap;"><strong>${escapeEmailHtml(stLabel)}</strong></td>
            <td style="padding: 8px; border-bottom: 1px solid #e2e8f0; white-space: nowrap;">
              <a href="${itemUrl}" style="background: #4f46e5; color: #fff; text-decoration: none; padding: 5px 10px; border-radius: 5px; font-size: 12px;">Open →</a>
            </td>
          </tr>
        `;
      }).join('');

      const moreNote = pendingAlerts.length > 30
        ? `<p style="font-size: 12px; color: #64748b;">Showing first 30 of ${pendingAlerts.length} affected listings. Open EU Compliance Center to view all.</p>`
        : '';

      emailService
        .sendEmail({
          to: complianceRecipients.join(', '),
          subject: summarySubject,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 780px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
              <div style="background: ${byStatus.suspended > 0 || byStatus.rejected > 0 ? '#dc2626' : '#d97706'}; color: #fff; padding: 18px 22px;">
                <h2 style="margin: 0; font-size: 18px;">⚠️ EU Listing Alert: ${escapeEmailHtml(parts.join(', '))} across ${affectedCountries.size} EU Market(s)</h2>
              </div>
              <div style="padding: 18px 20px; color: #1e293b; font-size: 13px; line-height: 1.5;">
                <p style="margin-top: 0;">Click <strong>Open →</strong> on any row below to jump directly to that exact product listing & SKU in EderApp:</p>
                <div style="overflow-x: auto;">
                  <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
                    <thead>
                      <tr style="background: #f8fafc; text-align: left; color: #475569;">
                        <th style="padding: 8px; border-bottom: 2px solid #e2e8f0;">Country</th>
                        <th style="padding: 8px; border-bottom: 2px solid #e2e8f0;">Product Name</th>
                        <th style="padding: 8px; border-bottom: 2px solid #e2e8f0;">Product ID</th>
                        <th style="padding: 8px; border-bottom: 2px solid #e2e8f0;">SKU</th>
                        <th style="padding: 8px; border-bottom: 2px solid #e2e8f0;">Status</th>
                        <th style="padding: 8px; border-bottom: 2px solid #e2e8f0;">Link</th>
                      </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                  </table>
                </div>
                ${moreNote}
                <p style="margin-top: 18px;">
                  <a href="${(process.env.FRONTEND_URL || 'https://www.ederapp.de').replace(/\/+$/, '')}/dashboard/eu-compliance" style="display: inline-block; background: #4f46e5; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 6px; font-weight: bold;">Open Full EU Compliance Center →</a>
                </p>
              </div>
            </div>
          `
        })
        .catch(() => {});
    }
  }

  // Clean up any stale 'order_catalog' placeholder rows for countries where live Temu Goods API returned authoritative listings
  if (countriesWithLiveGoods.size > 0) {
    await EuListing.deleteMany({
      user: user._id,
      marketplace: 'Temu',
      sourceApi: 'order_catalog',
      country: { $in: Array.from(countriesWithLiveGoods) }
    }).catch(() => {});
  }

  // 2. Real EU Country × Product Catalog Discovery from seller's TemuOrder history
  // Only fills countries that did NOT return live Temu Goods API items (so live Inactive/Rejected/Suspended statuses stay authoritative!)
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
    // Skip Temu order_catalog fallback for countries already populated by live Temu Goods API!
    if ((grp.source || 'Temu') === 'Temu' && countriesWithLiveGoods.has(country)) continue;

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
 * Lightweight background monitor: checks connected users' EU listings every 4 hours
 * and refreshes today's Daily Report automatically (triggering instant notifications
 * if any listing transitions to Suspended, Rejected, or Inactive).
 */
const EU_AUTO_SYNC_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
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
        await syncUserEuListings(u)
          .then(() => {
            try {
              const ctrl = require('../controllers/euCompliance.controller');
              if (ctrl?.invalidateEuComplianceCache) ctrl.invalidateEuComplianceCache(u._id);
            } catch (_) {}
          })
          .catch((err) => {
            console.warn(`⚠️ [EU Compliance Monitor] Sync failed for ${u.email}:`, err.message);
          });
      }
    } catch (err) {
      console.warn('⚠️ [EU Compliance Monitor] Sweep error:', err.message);
    }
  };

  // Run first background check 3 minutes after boot, then every 4 hours
  setTimeout(runSweep, 3 * 60 * 1000);
  setInterval(runSweep, EU_AUTO_SYNC_INTERVAL_MS);
}

module.exports = {
  EU_MARKETPLACES,
  ALERT_TRIGGER_STATUSES,
  STATUS_LABELS,
  getComplianceAlertEmails,
  normalizeListingStatus,
  triggerListingAlert,
  upsertEuListing,
  syncUserEuListings,
  generateDailyReport,
  startEuComplianceBackgroundMonitor,
  fetchLiveTemuEuGoods,
  callTemuEuApi
};
