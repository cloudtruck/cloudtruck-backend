import mongoose from 'mongoose';
import { paginationPlugin } from '../utils/plugins/pagination.plugin.js';
import { regexContains } from '../utils/escapeRegex.js';
import { panFromGst } from '../utils/pan.js';

const addressSchema = new mongoose.Schema({
  street: String,
  city: String,
  state: String,
  pincode: String,
  location: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number], index: '2dsphere' } // [lng, lat]
  }
}, { _id: false });

// Verified PAN from GrowAPI. Holder name is kept for display only (masked in API responses).
const panVerificationSchema = new mongoose.Schema({
  pan: { type: String, required: true },
  holderName: String,
  referenceId: String,
  consentAt: Date,
  verifiedAt: Date
}, { _id: false });

const customerSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  companyName: { type: String, required: true }, // indexed via customerSchema.index({ companyName: 1 }) below
  companyType: String, // e.g., 'proprietorship', 'private_limited'
  gst: { type: String }, // indexed via customerSchema.index({ gst: 1 }, partialFilter) below
  contactPerson: {
    name: String,
    phone: String,
    email: String
  },
  address: addressSchema,
  billingAddress: addressSchema,
  
  // Reference KYC documents stored in Document collection
  kycDocuments: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Document' }],
  isVerified: { type: Boolean, default: false },
  verifiedAt: Date,
  
  // Business Metrics
  businessMetrics: {
    totalBookings: { type: Number, default: 0 },
    completedBookings: { type: Number, default: 0 },
    cancelledBookings: { type: Number, default: 0 },
    totalSpent: { type: Number, default: 0 },
    averageBookingValue: { type: Number, default: 0 }
  },
  
  // Credit Management
  creditLimit: {
    amount: { type: Number, default: 0 },
    currency: { type: String, default: 'INR' },
    utilized: { type: Number, default: 0 }
  },

  // Amount owed to the organization. Adjusted atomically ($inc) on payment
  // settlement and refund reversal in PaymentService.
  outstandingAmount: { type: Number, default: 0 },
  
  // Payment Terms
  paymentTerms: {
    type: String,
    enum: ['prepaid', 'postpaid', 'credit'],
    default: 'prepaid'
  },
  
  // Rating from staff/drivers
  rating: {
    average: { type: Number, default: 0, min: 0, max: 5 },
    count: { type: Number, default: 0 }
  },
  
  // Account Manager
  accountManager: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Staff'
  },
  
  // Bank Details
  bankDetails: [{
    accountNumber: { type: String, required: true, trim: true },
    ifscCode: { type: String, required: true, trim: true, uppercase: true },
    accountHolderName: { type: String, required: true, trim: true },
    bankName: { type: String, required: true, trim: true },
    branchName: { type: String, trim: true },
    accountType: { type: String, enum: ['savings', 'current', 'od'], default: 'current' },
    upiId: { type: String, trim: true },
    isPrimary: { type: Boolean, default: false }
  }],

  // Extended profile fields
  pan: { type: String },
  panVerification: panVerificationSchema, // set only by PanVerificationService flow; locked once set
  transporter: { type: String },
  customerType: { type: String }, // Shipper/Consignee/Both
  podType: { type: String, enum: ['Hard', 'Soft'] },
  customerAdmin: { type: String },
  materialType: { type: String },
  customerCode: { type: String },

  // Sub-resource arrays
  locations: [{
    source: String,
    pincode: String,
    loadingPoint: String,
    locationName: String,
    address: String,
    supervisor: String,
    createdAt: { type: Date, default: Date.now }
  }],
  charges: [{
    type: String,
    amount: Number,
    remarks: String,
    chargeType: { type: String, enum: ['add', 'reduce'], default: 'add' },
    createdAt: { type: Date, default: Date.now }
  }],
  comments: [{
    topic: String,
    comment: String,
    createdBy: String,
    createdAt: { type: Date, default: Date.now }
  }],

  // Soft Delete
  isDeleted: { type: Boolean, default: false }, // covered by compound index({ isDeleted: 1, createdAt: -1 }) below
  deletedAt: Date,
  deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  
  // Audit Tracking
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  
  metadata: { type: Object }
}, { 
  timestamps: true,
  toJSON: {
    virtuals: true,
    // Raw JSON must not expose the unmasked holder name (mapCustomer covers the API shape).
    transform: (_doc, ret) => {
      delete ret.panVerification;
      return ret;
    }
  },
  toObject: { virtuals: true }
});

// Useful indexes
customerSchema.index({ companyName: 1 });
customerSchema.index({ gst: 1 }, { partialFilterExpression: { gst: { $type: 'string' } } });
customerSchema.index({ isDeleted: 1, createdAt: -1 });
customerSchema.index({ 'businessMetrics.totalSpent': -1 });
// One live customer per verified PAN. Separate from `pan`, which is GST-derived and may repeat.
customerSchema.index(
  { 'panVerification.pan': 1 },
  { unique: true, partialFilterExpression: { 'panVerification.pan': { $type: 'string' }, isDeleted: false } }
);

/* Virtual Fields */

// Available Credit
customerSchema.virtual('availableCredit').get(function() {
  return this.creditLimit.amount - this.creditLimit.utilized;
});

// Credit Utilization Percentage
customerSchema.virtual('creditUtilization').get(function() {
  if (this.creditLimit.amount === 0) return 0;
  return (this.creditLimit.utilized / this.creditLimit.amount) * 100;
});

/* Static Methods */

// Find active customers
customerSchema.statics.findActive = function() {
  return this.find({ isDeleted: false });
};

// Find verified customers
customerSchema.statics.findVerified = function() {
  return this.find({ isDeleted: false, isVerified: true });
};

// Search customers
customerSchema.statics.search = function(searchTerm) {
  const pattern = regexContains(searchTerm);
  return this.find({
    isDeleted: false,
    $or: [
      { companyName: pattern },
      { gst: pattern },
      { 'contactPerson.name': pattern },
      { 'contactPerson.phone': pattern }
    ]
  });
};

/* Instance Methods */

// Soft delete
customerSchema.methods.softDelete = function(userId) {
  this.isDeleted = true;
  this.deletedAt = new Date();
  this.deletedBy = userId;
  return this.save();
};

// Update business metrics
customerSchema.methods.updateMetrics = async function(bookingData) {
  this.businessMetrics.totalBookings += 1;
  
  if (bookingData.status === 'closed' || bookingData.status === 'delivered') {
    this.businessMetrics.completedBookings += 1;
  } else if (bookingData.status === 'cancelled') {
    this.businessMetrics.cancelledBookings += 1;
  }
  
  if (bookingData.finalAmount) {
    this.businessMetrics.totalSpent += bookingData.finalAmount;
    this.businessMetrics.averageBookingValue = 
      this.businessMetrics.totalSpent / this.businessMetrics.completedBookings;
  }
  
  return this.save();
};

// Update credit utilization
customerSchema.methods.updateCreditUtilization = function(amount, operation = 'increase') {
  if (operation === 'increase') {
    this.creditLimit.utilized += amount;
  } else if (operation === 'decrease') {
    this.creditLimit.utilized = Math.max(0, this.creditLimit.utilized - amount);
  }
  return this.save();
};

// Update rating
customerSchema.methods.updateRating = function(newRating) {
  const totalRating = (this.rating.average * this.rating.count) + newRating;
  this.rating.count += 1;
  this.rating.average = totalRating / this.rating.count;
  return this.save();
};

// Pre-save hook to extract PAN from GST if not explicitly provided
customerSchema.pre('save', function (next) {
  const verifiedPan = this.panVerification?.pan;
  // Staff edited the PAN on an existing record: keep their value instead of re-deriving it from GST.
  // '' means staff removed it, so only a missing PAN (or a new GSTIN) is derived.
  const panEdited = !this.isNew && this.isModified('pan');
  if (this.gst && !verifiedPan && !panEdited && (this.pan == null || (this.isNew && !this.pan) || (this.isModified('gst') && !this.isModified('pan')))) {
    this.pan = panFromGst(this.gst) || this.pan;
  }
  // A verified PAN no longer matches the stored one: the verification no longer applies.
  if (verifiedPan && this.pan !== verifiedPan) {
    this.panVerification = undefined;
  }
  next();
});

// Adds Customer.paginate()
customerSchema.plugin(paginationPlugin);

export default mongoose.model('Customer', customerSchema);
