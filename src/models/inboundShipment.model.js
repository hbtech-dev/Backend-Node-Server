const mongoose = require('mongoose');

const inboundShipmentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    inventoryOrderDate: {
      type: String,
      default: ''
    },
    shipperInventoryReceivedDate: {
      type: String,
      default: ''
    },
    departureDate: {
      type: String,
      default: ''
    },
    estDeliveryDate: {
      type: String,
      default: ''
    },
    manualDeliveryDate: {
      type: Boolean,
      default: false
    },
    manualStatus: {
      type: Boolean,
      default: false
    },
    supplier: {
      type: String,
      trim: true,
      default: ''
    },
    orderedProductName: {
      type: String,
      trim: true,
      required: [true, 'Ordered product name is required']
    },
    units: {
      type: Number,
      default: 0
    },
    individualProductName: {
      type: String,
      trim: true,
      default: ''
    },
    productUnits: {
      type: Number,
      default: null
    },
    cartons: {
      type: Number,
      default: null
    },
    status: {
      type: String,
      enum: ['Ordered', 'In Transit', 'Delivered'],
      default: 'Ordered'
    },
    trackingProvider: {
      type: String,
      trim: true,
      default: 'jh-speedy'
    },
    trackingWeblink: {
      type: String,
      trim: true,
      default: 'https://www.jh-speedy.cn/tracking'
    },
    trackingNumber: {
      type: String,
      trim: true,
      default: ''
    },
    upsTrackingNumber: {
      type: String,
      trim: true,
      default: ''
    },
    notes: {
      type: String,
      trim: true,
      default: ''
    },
    stockAdded: {
      type: Boolean,
      default: false
    },
    stockAddedAt: {
      type: Date,
      default: null
    },
    // Live carrier tracking telemetry (jh-speedy.cn, etc.)
    liveStatus: {
      type: String,
      default: ''
    },
    liveLocation: {
      type: String,
      default: ''
    },
    liveEventTitle: {
      type: String,
      default: ''
    },
    liveEventTime: {
      type: String,
      default: ''
    },
    distanceToWarehouseKm: {
      type: Number,
      default: null
    },
    liveEstDeliveryDate: {
      type: String,
      default: ''
    },
    liveEstDaysRemaining: {
      type: Number,
      default: null
    },
    liveEvents: [
      {
        time: { type: String, default: '' },
        title: { type: String, default: '' },
        description: { type: String, default: '' },
        location: { type: String, default: '' }
      }
    ],
    lastTrackedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

inboundShipmentSchema.index({ user: 1, createdAt: -1 });
inboundShipmentSchema.index({ user: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('InboundShipment', inboundShipmentSchema);
