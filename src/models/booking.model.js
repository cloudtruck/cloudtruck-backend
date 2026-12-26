// models/booking.model.js
import mongoose from 'mongoose';
import { paginationPlugin } from '../utils/plugins/pagination.plugin.js';
import { generateSequentialId } from '../utils/generateSequentialId.js';
import LocationService from '../services/location.service.js';

const { Schema } = mongoose;

/**
 * Booking model (cleaned + safe)
 *
 * Notes:
 * - Uses an atomic counter in the 'counters' collection to generate bookingId safely.
 * - Uses GeoJSON fields pickup.location and drop.location (Point).
 * - Uses Document refs for files (cargo/loading/pod images & invoices) — change to your needs.
 * - Excludes heavy fields from default projections via `.select(false)` only where needed (none by default).
 */

const pointSchema = new Schema(
  {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: {
      type: [Number], // [lng, lat]
      validate: {
        validator: function (v) {
          return Array.isArray(v) && v.length === 2 && v[0] >= -180 && v[0] <= 180 && v[1] >= -90 && v[1] <= 90;
        },
        message: 'Invalid coordinates'
      }
    }
  },
  { _id: false }
);

const contactPersonSchema = new Schema(
  {
    name: String,
    phone: String,
    gstNumber: { type: String, trim: true }
  },
  { _id: false }
);

const addressBlockSchema = new Schema(
  {
    city: { type: String, trim: true, index: true },
    state: { type: String, trim: true },
    address: { type: String, trim: true },
    pincode: { type: String, trim: true, match: [/^\d{6}$/, 'Invalid pincode'] },
    landmark: String,
    contactPerson: { type: contactPersonSchema, default: {} },
    location: { type: pointSchema, required: true },
    placeId: String
  },
  { _id: false }
);

const bookingSchema = new Schema(
  {
    bookingId: { type: String, unique: true }, // unique already creates an index

    customer: { type: Schema.Types.ObjectId, ref: 'Customer', required: true }, // covered by compound index({ customer: 1, status: 1 }) below

    // Locations
    pickup: { type: addressBlockSchema, required: true },
    drop: { type: addressBlockSchema, required: true },

    // Distance
    estimatedDistance: {
      value: Number, // km
      calculatedAt: Date
    },

    materialType: {
      type: String,
      required: true,
      trim: true,
      index: true
    },

    weight: {
      value: { type: Number, required: true, min: 1 },
      unit: { type: String, enum: ['kg', 'tons', 'quintal'], default: 'kg' }
    },

    volume: {
      value: Number,
      unit: { type: String, enum: ['cubic-ft', 'cubic-meter'] }
    },

    quantity: {
      value: Number,
      unit: { type: String, enum: ['pieces', 'boxes', 'pallets', 'bags'] }
    },

    isHazardous: { type: Boolean, default: false },
    isFragile: { type: Boolean, default: false },

    requiresTemperatureControl: { type: Boolean, default: false },
    temperatureRange: {
      min: Number,
      max: Number,
      unit: { type: String, enum: ['celsius', 'fahrenheit'] }
    },

    // Truck Requirements
    truckTypeNeeded: { type: String, required: true, index: true },
    numberOfTrucks: { type: Number, default: 1, min: 1, max: 10 },
    bodyType: { type: String, required: true, enum: ['open', 'closed', 'container', 'tanker', 'flatbed'], index: true },
    specialRequirements: [String],

    // Scheduling
    loadDate: { type: Date, required: true }, // covered by compound index({ loadDate: 1 }) and ({ status: 1, loadDate: 1 }) below
    loadTime: { type: String, required: true },
    expectedDeliveryDate: Date,
    additionalInstructions: { type: String, maxlength: 1000 },

    // Assignment
    driver: { type: Schema.Types.ObjectId, ref: 'Driver', default: null }, // covered by compound index({ driver: 1, status: 1 }) below
    vehicle: { type: Schema.Types.ObjectId, ref: 'Vehicle', default: null },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'Staff', default: null },
    assignedAt: { type: Date },
    assignedBranch: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },

    // Status
    status: {
      type: String,
      enum: [
        'created',
        'under-review',
        'assigned',
        'driver-en-route',
        'reached-pickup',
        'loaded',
        'in-transit',
        'reached-destination',
        'unloading',
        'delivered',
        'pod-received',
        'closed',
        'cancelled'
      ],
      default: 'created',
      required: true,
      index: true
    },

    statusHistory: [
      {
        status: { type: String, required: true },
        timestamp: { type: Date, required: true, default: Date.now },
        updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        location: { type: pointSchema },
        notes: String,
        images: [{ type: Schema.Types.ObjectId, ref: 'Document' }]
      }
    ],

    // Pricing & Payment
    expectedAmount: { type: Number, min: 0 },
    advanceRequired: { type: Number, required: true, min: 0 },
    finalAmount: { type: Number, min: 0 },
    customerDetentionCharge: { type: Number, min: 0, default: null },
    supplierDetentionCharge: { type: Number, min: 0, default: null },
    pricingBreakdown: {
      baseFreight: Number,
      loadingCharges: Number,
      unloadingCharges: Number,
      tollCharges: Number,
      detentionCharges: Number,
      extraCharges: Number,
      discount: Number,
      gst: Number,
      totalAmount: Number
    },

    paymentStatus: { type: String, enum: ['unpaid', 'paid', 'partial', 'failed', 'refunded'], default: 'unpaid', required: true }, // covered by bookingSchema.index({ paymentStatus: 1 }) below
    payments: [{ type: Schema.Types.ObjectId, ref: 'Payment' }],

    // Documents - prefer Document refs (cloudinary/file metadata stored in Document docs)
    cargoDocuments: [{ type: Schema.Types.ObjectId, ref: 'Document' }],
    loadingDocuments: [{ type: Schema.Types.ObjectId, ref: 'Document' }],
    podDocuments: [{ type: Schema.Types.ObjectId, ref: 'Document' }],
    lrCopyDocuments: [{ type: Schema.Types.ObjectId, ref: 'Document' }],
    weightSlipDocuments: [{ type: Schema.Types.ObjectId, ref: 'Document' }],
    otherDocuments: [{ type: Schema.Types.ObjectId, ref: 'Document' }],
    invoices: [{ type: Schema.Types.ObjectId, ref: 'Document' }],
    invoicePdf: {
      cloudinaryId: String,
      url: String,
      generatedAt: Date,
    },
    customerInvoicePdf: {
      cloudinaryId: String,
      url: String,
      generatedAt: Date,
    },
    lrPdf: {
      cloudinaryId: String,
      url: String,
      generatedAt: Date,
    },

    // Payment Requests (driver requests payment for completed trip)
    paymentRequests: [{
      _id: { type: Schema.Types.ObjectId, auto: true },
      amount: { type: Number, required: true },
      note: { type: String },
      status: { type: String, enum: ['pending', 'paid', 'rejected'], default: 'pending' },
      requestedAt: { type: Date, default: Date.now },
      requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      processedAt: { type: Date },
      processedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      rejectionReason: { type: String },
    }],

    podUploadedAt: { type: Date },
    podUploadedBy: { type: Schema.Types.ObjectId, ref: 'User' },

    // POD
    podDetails: {
      receiverName: String,
      receiverPhone: String,
      receiverSignatureDocument: { type: Schema.Types.ObjectId, ref: 'Document' },
      deliveredAt: Date,
      remarks: String,
      courier: String,
      docketNo: String,
      ackNo: String,
    },

    // LR (Lorry Receipt)
    lrDetails: {
      lrNumber: { type: String, trim: true },
      lrDate: { type: Date },
      remarks: { type: String },
      documents: [{ type: Schema.Types.ObjectId, ref: 'Document' }], // array (Fix 5)
      uploadedAt: { type: Date },
      uploadedBy: { type: Schema.Types.ObjectId, ref: 'User' }
    },

    // Notes & issues
    staffNotes: [
      {
        note: { type: String, required: true },
        addedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        addedAt: { type: Date, default: Date.now },
        isInternal: { type: Boolean, default: true }
      }
    ],

    delays: [
      {
        reason: String,
        delayTime: Number, // in minutes
        reportedAt: Date,
        reportedBy: Schema.Types.ObjectId,
        resolved: { type: Boolean, default: false },
        resolvedAt: Date
      }
    ],

    issues: [
      {
        type: { type: String, enum: ['accident', 'breakdown', 'theft', 'damage', 'delay', 'other'] },
        description: String,
        severity: { type: String, enum: ['low', 'medium', 'high', 'critical'] },
        reportedAt: Date,
        reportedBy: Schema.Types.ObjectId,
        status: { type: String, enum: ['open', 'in-progress', 'resolved'], default: 'open' },
        resolvedAt: Date,
        resolution: String
      }
    ],

    // Ratings
    customerRating: {
      rating: { type: Number, min: 1, max: 5 },
      feedback: String,
      ratedAt: Date
    },

    driverRating: {
      rating: { type: Number, min: 1, max: 5 },
      feedback: String,
      ratedAt: Date
    },

    cancellationDetails: {
      cancelledBy: Schema.Types.ObjectId,
      cancelledAt: Date,
      reason: String,
      cancellationCharges: Number
    },

    // Real-time tracking
    lastKnownLocation: { type: pointSchema },
    lastLocationUpdate: Date,

    estimatedRoute: {
      polyline: String,
      distance: Number, // km
      duration: Number, // minutes
      calculatedAt: Date
    },

    // Geofence state — tracks which proximity alerts have been sent (one-shot per booking)
    geofenceAlerts: {
      pickup: { type: Boolean, default: false },
      pickupAt: Date,
      drop: { type: Boolean, default: false },
      dropAt: Date
    },

    bookingSource: { type: String, enum: ['web', 'mobile-app', 'phone', 'staff', 'api'], default: 'web' },
    priority: { type: String, enum: ['low', 'medium', 'high', 'urgent'], default: 'medium' },

    // Digitify fields
    laneCode:         { type: String, trim: true, index: true },
    isAdhoc:          { type: Boolean, default: false },
    loadType:         { type: String, enum: ['FTL', 'LTL', 'PTL'], default: null },
    indentType:       { type: String, enum: ['FTL', 'LTL', 'PTL'], default: null }, // legacy alias, kept for backward compat with existing documents
    exim:             { type: String, enum: ['domestic', 'import', 'export'], default: 'domestic' },
    supervisor:       { type: Schema.Types.ObjectId, ref: 'Staff', default: null },
    trafficController: { type: Schema.Types.ObjectId, ref: 'Staff', default: null },

    // PIN code of source and destination locations
    sourceCode:       { type: String, trim: true },
    destinationCode:  { type: String, trim: true },
    supplierEntity:   { type: Schema.Types.ObjectId, ref: 'Supplier', default: null, index: true },

    // Pricing
    supplierPrice:    { type: Number, default: 0 },  // What transporter gets paid (S Price)
    customerPrice:    { type: Number, default: 0 },  // What customer pays (C Price)
    quote: {
      quotedAt: Date,
      quotedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      note: { type: String, maxlength: 500 },
      acceptedAt: Date, // set by the customer; a staff revision replaces `quote` and so clears it
    },
    supplierTds:      { type: Number, default: null }, // % TDS deducted from supplier payment
    weightUnit:       { type: String, enum: ['kg', 'tons'], default: 'tons' },
    ratePerTon:       { type: Boolean, default: false },

    // Indent lifecycle
    expiryTime:       { type: Date },               // When this indent expires if unassigned
    postToSupplier:   { type: Boolean, default: true }, // Visible in driver Find Load
    remarks:          { type: String, trim: true },  // Internal remarks at creation

    // Post-creation operational fields (filled during trip lifecycle)
    boeNumber:        { type: String, trim: true },  // Bill of Entry / customer booking ref
    jobNo:            { type: String, trim: true },  // Internal job/trip number
    hireChallan:      { type: String, trim: true },  // Transporter payment challan
    invoiceNo:        { type: String, trim: true },  // Invoice number
    invoiceDate:      { type: Date },                // Custom invoice date
    invoiceDueDate:   { type: Date },                // Custom invoice due date
    ewayBillNo:       { type: String, trim: true },  // E-way bill number (for LR printing)
    shipmentNo:       { type: String, trim: true },  // Shipment number
    containerNo:      { type: String, trim: true },  // Container number
    poNumber:         { type: String, trim: true },  // Purchase order number
    actualKm:         { type: Number },              // Actual kilometers traveled

    // Audit
    createdByStaff:   { type: Schema.Types.ObjectId, ref: 'User' }, // Staff who created this indent

    // Financial breakdown (Direct Load / Direct Invoice)
    customerAdvancePct:   { type: Number, default: 0 },      // % of customerPrice paid as advance
    supplierAdvancePct:   { type: Number, default: 0 },      // % of supplierPrice paid as advance
    customerOnDelivery:   { type: Number, default: 0 },      // amount paid on delivery by customer
    customerPaysSupplier: { type: Number, default: 0 },
    supplierPaysSupplier: { type: Number, default: 0 },
    customerPodBalance:   { type: Number, default: 0 },
    supplierPodBalance:   { type: Number, default: 0 },
    invoiceTo:            { type: String, enum: ['Customer', 'Supplier', 'Both'], default: null },
    invoiceParty:         { type: String, enum: ['consignor', 'consignee', 'customer'], default: 'consignor' },
    payTo:                { type: String, enum: ['Supplier', 'Driver', 'Customer'], default: null },
    accountNo:            { type: String, default: null },
    podType:              { type: String, enum: ['Hard', 'Soft'], default: null },
    tripKm:               { type: Number, default: null },
    bookingType:          { type: String, enum: ['indent', 'direct-load', 'direct-invoice', 'direct-lr'], default: 'indent' },

    // Interested drivers / suppliers with optional offered price
    // driver: set for individual driver bids; supplier: set for company supplier bids
    interestedDrivers: [{
      driver:       { type: Schema.Types.ObjectId, ref: 'Driver', default: null },
      supplier:     { type: Schema.Types.ObjectId, ref: 'Supplier', default: null },
      offeredPrice: { type: Number, default: null },
      submittedAt:  { type: Date, default: Date.now },
    }],

    // Trip comments / notes
    notes: [{
      text: { type: String, required: true },
      addedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      addedAt: { type: Date, default: Date.now }
    }],

    // FreightTiger GPS tracking integration
    ftIntegration: {
      tripId:       { type: Number, default: null },
      feedUniqueId: { type: String, default: null },
      shareUrl:     { type: String, default: null },
      syncedAt:     { type: Date,   default: null },
      closedAt:     { type: Date,   default: null }, // set once FT accepted the close or cancel
      eta:          { type: Date },
      lastPosition: { type: [Number], default: undefined } // last [lng, lat] seen from FT
    },

    // Soft delete
    isDeleted: { type: Boolean, default: false, index: true },
    deletedAt: Date,
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Adds Booking.paginate()
bookingSchema.plugin(paginationPlugin);

/* Indexes */
// Geo indexes on pickup/drop location
bookingSchema.index({ 'pickup.location': '2dsphere' });
bookingSchema.index({ 'drop.location': '2dsphere' });
bookingSchema.index({ createdAt: -1 });
bookingSchema.index({ loadDate: 1 });
bookingSchema.index({ customer: 1, status: 1 });
bookingSchema.index({ supplierEntity: 1, status: 1 });
bookingSchema.index({ driver: 1, status: 1 });
bookingSchema.index({ status: 1, loadDate: 1 });
bookingSchema.index({ paymentStatus: 1 });
// Dashboard aggregation indexes
bookingSchema.index({ isDeleted: 1, status: 1 });
bookingSchema.index({ isDeleted: 1, createdAt: -1 });
bookingSchema.index({ isDeleted: 1, 'podDetails.deliveredAt': 1 });

/* Virtuals */
// totalPaid should be calculated by aggregating payments.
bookingSchema.virtual('totalPaid').get(function () {
  if (!this.payments || !Array.isArray(this.payments)) return 0;
  return this.payments.reduce((sum, p) => {
    // Check if it's populated and has status success
    if (p && p.status === 'success' && p.amount) {
      return sum + p.amount;
    }
    return sum;
  }, 0);
});

bookingSchema.virtual('balanceDue').get(function () {
  const freight = this.finalAmount || this.expectedAmount || 0;
  return Math.max(0, freight - (this.totalPaid || 0));
});

/* Helpers */

// Atomic booking id generator using a counters collection to avoid race conditions
function generateBookingId() {
  return generateSequentialId({ counterKey: 'booking', collection: 'bookings', idField: 'bookingId', prefix: 'BK' });
}

/* Pre-save hooks */

// Ensure bookingId created atomically
bookingSchema.pre('save', async function (next) {
  try {
    if (!this.bookingId) {
      this.bookingId = await generateBookingId();
    }
    // Auto-generate LR number and date if not present
    if (!this.lrDetails || !this.lrDetails.lrNumber) {
      this.lrDetails = this.lrDetails || {};
      this.lrDetails.lrNumber = this.bookingId;
      this.lrDetails.lrDate = this.createdAt || new Date();
    }
    // Sync customerPrice to expectedAmount to ensure compatibility with payment summary and invoicing
    if (this.customerPrice && (!this.expectedAmount || this.isModified('customerPrice'))) {
      this.expectedAmount = this.customerPrice;
    }
    // Clear cached PDFs on modification of critical fields
    if (
      !this.isNew &&
      (this.isModified('driver') ||
       this.isModified('vehicle') ||
       this.isModified('customerPrice') ||
       this.isModified('supplierPrice') ||
       this.isModified('expectedAmount') ||
       this.isModified('bookingType') ||
       this.isModified('invoiceNo') ||
       this.isModified('invoiceDate') ||
       this.isModified('invoiceDueDate') ||
       this.isModified('invoiceParty') ||
       this.isModified('ewayBillNo') ||
       this.isModified('status') ||
       this.isModified('pickup') ||
       this.isModified('drop') ||
       this.isModified('weight') ||
       this.isModified('weightUnit') ||
       this.isModified('materialType') ||
       this.isModified('lrDetails'))
    ) {
      this.lrPdf = undefined;
      this.invoicePdf = undefined;
      this.customerInvoicePdf = undefined;
    }
    next();
  } catch (err) {
    next(err);
  }
});

// Auto-calculate estimatedDistance on create or when pickup/drop changes
bookingSchema.pre('save', async function () {
  if (
    (this.isNew || this.isModified('pickup') || this.isModified('drop')) &&
    !this.estimatedDistance?.value &&
    this.pickup?.location?.coordinates?.length === 2 &&
    this.drop?.location?.coordinates?.length === 2
  ) {
    await this.calculateDistance();
  }
});

// Maintain statusHistory (add initial status entry on create and push on status changes)
bookingSchema.pre('save', function (next) {
  try {
    if (this.isNew) {
      // ensure statusHistory has initial entry
      this.statusHistory = this.statusHistory || [];
      const initial = {
        status: this.status,
        timestamp: new Date(),
        updatedBy: this.assignedBy || null
      };
      // do not duplicate if already same
      if (!this.statusHistory.length || this.statusHistory[this.statusHistory.length - 1].status !== this.status) {
        this.statusHistory.push(initial);
      }
    } else if (this.isModified('status')) {
      this.statusHistory = this.statusHistory || [];
      const last = this.statusHistory[this.statusHistory.length - 1];
      if (!last || last.status !== this.status) {
        this.statusHistory.push({
          status: this.status,
          timestamp: new Date(),
          updatedBy: this._updatingUser || this.assignedBy || null // optional: set updating user in code before save
        });
      }
    }
    next();
  } catch (err) {
    next(err);
  }
});

/* Statics */

// Find bookings by status
bookingSchema.statics.findByStatus = function (status, options = {}) {
  const query = { status, isDeleted: false };
  return this.find(query)
    .populate('customer', 'companyName phone')
    .populate('driver', 'name phone')
    .populate('vehicle', 'vehicleNumber truckType')
    .sort({ createdAt: -1 })
    .limit(options.limit || 50)
    .lean();
};

// Dashboard stats (cleaned aggregate)
bookingSchema.statics.getDashboardStats = async function (dateFrom, dateTo) {
  const matchQuery = { isDeleted: false };
  if (dateFrom || dateTo) {
    matchQuery.createdAt = {};
    if (dateFrom) matchQuery.createdAt.$gte = new Date(dateFrom);
    if (dateTo) matchQuery.createdAt.$lte = new Date(dateTo);
  }

  const bookingStats = await this.aggregate([
    { $match: matchQuery },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 },
        totalAmount: { $sum: { $ifNull: ['$finalAmount', 0] } }
      }
    }
  ]);

  const paymentStats = await this.aggregate([
    { $match: matchQuery },
    {
      $group: {
        _id: '$paymentStatus',
        count: { $sum: 1 },
        totalAmount: { $sum: { $ifNull: ['$finalAmount', 0] } }
      }
    }
  ]);

  return { bookingStats, paymentStats };
};

/* Instance methods */

// Compute and store estimatedDistance: road distance via Google Directions,
// falling back to Haversine x ROAD_DISTANCE_FACTOR when routing is unavailable.
bookingSchema.methods.calculateDistance = async function () {
  const [lon1, lat1] = this.pickup?.location?.coordinates || [];
  const [lon2, lat2] = this.drop?.location?.coordinates || [];
  if ([lat1, lon1, lat2, lon2].some((n) => typeof n !== 'number')) return 0;

  const { distanceKm } = await LocationService.roadDistance(
    { latitude: lat1, longitude: lon1 },
    { latitude: lat2, longitude: lon2 }
  );

  this.estimatedDistance = { value: Math.round(distanceKm * 10) / 10, calculatedAt: new Date() };
  return this.estimatedDistance.value;
};

bookingSchema.methods.addNote = function (note, userId, isInternal = true) {
  this.staffNotes = this.staffNotes || [];
  this.staffNotes.push({ note, addedBy: userId, isInternal });
  return this.save();
};

bookingSchema.methods.updateStatus = function (newStatus, userId, notes, location) {
  this.status = newStatus;
  const statusUpdate = {
    status: newStatus,
    timestamp: new Date(),
    updatedBy: userId
  };
  if (notes) statusUpdate.notes = notes;
  if (location) statusUpdate.location = location;
  this.statusHistory = this.statusHistory || [];
  this.statusHistory.push(statusUpdate);
  return this.save();
};

// Soft delete
bookingSchema.methods.softDelete = function (userId) {
  this.isDeleted = true;
  this.deletedAt = new Date();
  this.deletedBy = userId;
  this.status = 'cancelled';
  return this.save();
};

/* Static Methods */
bookingSchema.statics.findActive = function () {
  return this.find({ isDeleted: false });
};

export default mongoose.model('Booking', bookingSchema);
