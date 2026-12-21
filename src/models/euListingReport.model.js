const mongoose = require('mongoose');

const euListingReportSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    reportDate: {
      type: String, // YYYY-MM-DD
      required: true
    },
    triggerType: {
      type: String,
      enum: ['auto_daily', 'sync', 'manual'],
      default: 'manual'
    },
    totals: {
      totalListings: { type: Number, default: 0 },
      active: { type: Number, default: 0 },
      suspended: { type: Number, default: 0 },
      rejected: { type: Number, default: 0 },
      inactive: { type: Number, default: 0 },
      underReview: { type: Number, default: 0 },
      countriesCovered: { type: Number, default: 0 },
      openViolations: { type: Number, default: 0 }
    },
    changes: {
      newlySuspended: { type: Number, default: 0 },
      newlyRejected: { type: Number, default: 0 },
      newlyInactive: { type: Number, default: 0 },
      newlyUnderReview: { type: Number, default: 0 },
      recoveredToActive: { type: Number, default: 0 },
      newViolations: { type: Number, default: 0 },
      resolvedViolations: { type: Number, default: 0 }
    },
    countryBreakdown: [
      {
        country: { type: String, default: '' },
        total: { type: Number, default: 0 },
        active: { type: Number, default: 0 },
        suspended: { type: Number, default: 0 },
        rejected: { type: Number, default: 0 },
        inactive: { type: Number, default: 0 },
        underReview: { type: Number, default: 0 }
      }
    ],
    highlights: [
      {
        listingId: { type: mongoose.Schema.Types.ObjectId, ref: 'EuListing' },
        productId: { type: String, default: '' },
        sku: { type: String, default: '' },
        title: { type: String, default: '' },
        country: { type: String, default: '' },
        eventType: { type: String, default: 'status_changed' },
        fromStatus: { type: String, default: '' },
        toStatus: { type: String, default: '' },
        reason: { type: String, default: '' },
        changedAt: { type: Date, default: Date.now }
      }
    ],
    summaryText: {
      type: String,
      default: ''
    },
    generatedAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: true
  }
);

euListingReportSchema.index({ user: 1, reportDate: 1 }, { unique: true });

module.exports = mongoose.model('EuListingReport', euListingReportSchema);
