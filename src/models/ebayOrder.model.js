const mongoose = require('mongoose');

const ebayOrderSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    ebayOrderId: {
      type: String,
      default: ''
    },
    lineItemId: {
      type: String,
      default: ''
    },
    orderNum: {
      type: String,
      required: true
    },
    orderDate: {
      type: String,
      default: () => new Date().toLocaleDateString('de-DE')
    },
    name: {
      type: String,
      required: true
    },
    country: {
      type: String,
      default: 'DE'
    },
    address: {
      type: String,
      default: ''
    },
    streetName: {
      type: String,
      default: ''
    },
    houseNumber: {
      type: String,
      default: ''
    },
    postcode: {
      type: String,
      default: ''
    },
    cityName: {
      type: String,
      default: ''
    },
    email: {
      type: String,
      default: ''
    },
    phone: {
      type: String,
      default: ''
    },
    articleName: {
      type: String,
      default: ''
    },
    productImage: {
      type: String,
      default: ''
    },
    sku: {
      type: String,
      default: ''
    },
    quantity: {
      type: Number,
      default: 1
    },
    price: {
      type: Number,
      default: 0
    },
    weight: {
      type: String,
      default: '0.10 kg'
    },
    shippingMethod: {
      type: String,
      default: 'DHL Paket International'
    },
    tracking: {
      type: String,
      default: ''
    },
    qrCodeData: {
      type: String,
      default: ''
    },
    barcodeData: {
      type: String,
      default: ''
    },
    status: {
      type: String,
      enum: ['open', 'created_label', 'printed', 'canceled'],
      default: 'open'
    },
    source: {
      type: String,
      default: 'eBay'
    },
    trackingUploadedToEbay: {
      type: Boolean,
      default: false
    },
    trackingUploadedAt: {
      type: Date,
      default: null
    },
    temuCourierName: {
      type: String,
      default: 'DHL'
    },
    externalTrackingCode: {
      type: String,
      default: ''
    },
    isDispatched: {
      type: Boolean,
      default: false
    },
    dispatchedAt: {
      type: Date,
      default: null
    },
    carrierStatus: {
      type: String,
      default: ''
    },
    carrierStatusCode: {
      type: String,
      default: ''
    },
    carrierStatusText: {
      type: String,
      default: ''
    },
    carrierStatusCheckedAt: {
      type: Date,
      default: null
    },
    packStatus: {
      type: String,
      enum: ['unpacked', 'in_progress', 'packed'],
      default: 'unpacked'
    },
    packedAt: {
      type: Date,
      default: null
    },
    packedBy: {
      type: String,
      default: ''
    },
    packedItems: [
      {
        sku: { type: String, default: '' },
        articleName: { type: String, default: '' },
        variation: { type: String, default: '' },
        requiredQty: { type: Number, default: 1 },
        scannedQty: { type: Number, default: 0 },
        lastScannedAt: { type: Date, default: null }
      }
    ]
  },
  {
    timestamps: true
  }
);

ebayOrderSchema.index({ user: 1, orderNum: 1 });
ebayOrderSchema.index({ user: 1, ebayOrderId: 1 });
ebayOrderSchema.index({ user: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('EbayOrder', ebayOrderSchema);
