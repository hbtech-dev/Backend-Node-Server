const mongoose = require('mongoose');

const temuOrderSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    orderNum: {
      type: String,
      required: true
    },
    temuOrderId: {
      type: String,
      default: ''
    },
    orderDate: {
      type: String,
      default: () => new Date().toLocaleDateString('de-DE')
    },
    name: {
      type: String,
      required: true
    },
    recipientName: {
      type: String,
      default: ''
    },
    buyerName: {
      type: String,
      default: ''
    },
    country: {
      type: String,
      default: 'DE'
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
    address: {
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
    sku: {
      type: String,
      default: ''
    },
    quantity: {
      type: Number,
      default: 1
    },
    productImage: {
      type: String,
      default: ''
    },
    variation: {
      type: String,
      default: ''
    },
    items: [
      {
        sku: { type: String, default: '' },
        goodsId: { type: String, default: '' },
        articleName: { type: String, default: '' },
        quantity: { type: Number, default: 1 },
        variation: { type: String, default: '' },
        price: { type: Number, default: 0 },
        productImage: { type: String, default: '' }
      }
    ],
    packaging: {
      type: String,
      default: 'Small Parcel (25×18×10cm)'
    },
    price: {
      type: Number,
      default: 0
    },
    currency: {
      type: String,
      default: 'EUR'
    },
    shippingPaid: {
      type: Number,
      default: 0
    },
    taxAmount: {
      type: Number,
      default: 0
    },
    discountAmount: {
      type: Number,
      default: 0
    },
    settlementAmount: {
      type: Number,
      default: 0
    },
    hasShippingFee: {
      type: Boolean,
      default: false
    },
    priceSource: {
      type: String,
      default: ''
    },
    weight: {
      type: String,
      default: '0.10 kg'
    },
    shippingMethod: {
      type: String,
      default: 'DHL EDER International'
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
    dhlShipmentId: {
      type: String,
      default: ''
    },
    packetaPacketId: { type: String, default: '' },
    packetaBarcode: { type: String, default: '' },
    packetaCarrierId: { type: String, default: '' },
    packetaLabelUrl: { type: String, default: '' },
    externalTrackingCode: { type: String, default: '' },
    temuCourierName: { type: String, default: '' },
    dhlLabelUrl: {
      type: String,
      default: ''
    },
    shippedAt: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: ['open', 'created_label', 'printed', 'canceled'],
      default: 'open'
    },
    source: {
      type: String,
      default: 'Temu'
    },
    trackingUploadedToTemu: {
      type: Boolean,
      default: false
    },
    trackingUploadedAt: {
      type: Date,
      default: null
    },
    ederlandOrderId: {
      type: String,
      default: ''
    },
    trackingUploadedToEderland: {
      type: Boolean,
      default: false
    },
    trackingUploadedToEderlandAt: {
      type: Date,
      default: null
    },
    ederlandSyncError: {
      type: String,
      default: ''
    },
    manuallyRevertedToOpen: {
      type: Boolean,
      default: false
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

temuOrderSchema.index({ user: 1, orderNum: 1 }, { unique: true });
temuOrderSchema.index({ user: 1, status: 1, createdAt: -1 });
temuOrderSchema.index({ user: 1, status: 1, shippedAt: -1, updatedAt: -1, createdAt: -1 });
temuOrderSchema.index({ user: 1, isDispatched: 1, shippedAt: -1 });
temuOrderSchema.index({ user: 1, status: 1, country: 1, createdAt: -1 });
temuOrderSchema.index({ user: 1, createdAt: -1 });

module.exports = mongoose.model('TemuOrder', temuOrderSchema);
