const mongoose = require('mongoose');

const variationSchema = new mongoose.Schema(
  {
    skuId: { type: String, default: '' },
    skuCode: { type: String, default: '' },
    variationName: { type: String, default: 'Standard' },
    packSize: { type: String, default: '' },
    price: { type: Number, default: 0 },
    stock: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['active', 'suspended', 'rejected', 'inactive', 'under_review'],
      default: 'active'
    }
  },
  { _id: false }
);

const complianceIssueSchema = new mongoose.Schema(
  {
    code: { type: String, default: '' },
    category: { type: String, default: 'Product Compliance' },
    severity: {
      type: String,
      enum: ['critical', 'high', 'medium', 'low'],
      default: 'high'
    },
    reason: { type: String, required: true },
    field: { type: String, default: '' },
    status: {
      type: String,
      enum: ['open', 'resolved'],
      default: 'open'
    },
    detectedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null },
    resolutionNote: { type: String, default: '' }
  },
  { _id: true }
);

const issueHistoryEntrySchema = new mongoose.Schema(
  {
    eventType: {
      type: String,
      enum: [
        'status_changed',
        'violation_detected',
        'correction_applied',
        'ai_suggestion_generated',
        'resolved',
        'manual_note'
      ],
      default: 'status_changed'
    },
    fromStatus: { type: String, default: '' },
    toStatus: { type: String, default: '' },
    reason: { type: String, default: '' },
    correctionSummary: { type: String, default: '' },
    actor: { type: String, default: 'System' },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: true }
);

const euListingSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    marketplace: {
      type: String,
      default: 'Temu'
    },
    shopName: {
      type: String,
      default: ''
    },
    country: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      default: 'DE'
    },
    siteId: {
      type: Number,
      default: 0
    },
    productId: {
      type: String,
      required: true,
      trim: true
    },
    sku: {
      type: String,
      default: '',
      trim: true
    },
    title: {
      type: String,
      required: true,
      trim: true
    },
    description: {
      type: String,
      default: ''
    },
    productImage: {
      type: String,
      default: ''
    },
    category: {
      type: String,
      default: 'Dietary Supplements'
    },
    price: {
      type: Number,
      default: 0
    },
    currency: {
      type: String,
      default: 'EUR'
    },
    stock: {
      type: Number,
      default: 0
    },
    variations: {
      type: [variationSchema],
      default: []
    },
    status: {
      type: String,
      enum: ['active', 'suspended', 'rejected', 'inactive', 'under_review'],
      default: 'active',
      index: true
    },
    previousStatus: {
      type: String,
      default: ''
    },
    rejectionReason: {
      type: String,
      default: ''
    },
    complianceIssues: {
      type: [complianceIssueSchema],
      default: []
    },
    issueHistory: {
      type: [issueHistoryEntrySchema],
      default: []
    },
    aiLastSuggestion: {
      summary: { type: String, default: '' },
      rootCause: { type: String, default: '' },
      suggestedTitle: { type: String, default: '' },
      suggestedBullets: { type: [String], default: [] },
      checklist: { type: [String], default: [] },
      regulatoryNotes: { type: String, default: '' },
      generatedAt: { type: Date, default: null },
      model: { type: String, default: '' },
      aiGenerated: { type: Boolean, default: false }
    },
    sourceApi: {
      type: String,
      default: 'order_catalog'
    },
    ordersCount: {
      type: Number,
      default: 0
    },
    lastAlertSentAt: {
      type: Date,
      default: null
    },
    lastSyncedAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: true
  }
);

euListingSchema.index({ user: 1, marketplace: 1, country: 1, productId: 1 }, { unique: true });
euListingSchema.index({ user: 1, status: 1, country: 1 });
euListingSchema.index({ user: 1, updatedAt: -1 });

module.exports = mongoose.model('EuListing', euListingSchema);
