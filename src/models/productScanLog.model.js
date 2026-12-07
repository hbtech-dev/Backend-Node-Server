const mongoose = require('mongoose');

const productScanLogSchema = new mongoose.Schema(
  {
    scanId: {
      type: String,
      trim: true,
      default: '',
      index: true
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    inventoryItem: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryItem',
      required: true,
      index: true
    },
    productName: {
      type: String,
      required: true,
      trim: true
    },
    sku: {
      type: String,
      default: '',
      trim: true,
      index: true
    },
    barcode: {
      type: String,
      default: '',
      trim: true,
      index: true
    },
    unitNumber: {
      type: Number,
      default: null,
      index: true
    },
    unitSequenceNumber: {
      type: Number,
      default: null,
      index: true
    },
    expectedQuantity: {
      type: Number,
      default: null
    },
    batchId: {
      type: String,
      default: '',
      trim: true,
      index: true
    },
    scanMode: {
      type: String,
      enum: ['standard', 'static_sku_count'],
      default: 'standard',
      index: true
    },
    stockAction: {
      type: String,
      enum: ['count_only', 'increment_stock', 'decrement_stock'],
      default: 'count_only'
    },
    isOverScan: {
      type: Boolean,
      default: false
    },
    isUndone: {
      type: Boolean,
      default: false
    },
    barcodeFormat: {
      type: String,
      default: '',
      trim: true
    },
    scannedCode: {
      type: String,
      default: '',
      trim: true
    },
    previousStock: {
      type: Number,
      default: null
    },
    remainingStock: {
      type: Number,
      default: null
    },
    deviceType: {
      type: String,
      default: 'Mobile' // 'Mobile', 'Tablet', 'Desktop', 'Scanner Gun'
    },
    deviceModel: {
      type: String,
      default: 'Apple iPhone'
    },
    os: {
      type: String,
      default: 'iOS'
    },
    browser: {
      type: String,
      default: 'Safari'
    },
    ip: {
      type: String,
      default: ''
    },
    userAgent: {
      type: String,
      default: ''
    },
    scanMethod: {
      type: String,
      enum: ['camera_qr', 'camera_barcode', 'scanner_gun', 'in_app_scan', 'manual_lookup'],
      default: 'camera_qr'
    },
    location: {
      type: String,
      default: ''
    },
    scannedAt: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: true
  }
);

productScanLogSchema.index({ user: 1, scannedAt: -1 });
productScanLogSchema.index({ inventoryItem: 1, scannedAt: -1 });
productScanLogSchema.index({ user: 1, deviceType: 1 });
productScanLogSchema.index({ user: 1, scanMode: 1, scannedAt: -1 });
productScanLogSchema.index({ user: 1, inventoryItem: 1, batchId: 1, unitSequenceNumber: -1 });

module.exports = mongoose.model('ProductScanLog', productScanLogSchema);

