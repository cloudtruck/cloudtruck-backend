import mongoose from 'mongoose';

/**
 * Per-km rate for one truck type. Truck types live in MasterData
 * (category 'truck-type'); this collection only stores the rate for them.
 */
const vehicleRateSchema = new mongoose.Schema(
  {
    // MasterData key from the 'truck-type' category (e.g. '32ft-mxl').
    truckType: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true
    },
    // Typo guard, not a pricing policy: a dropped decimal point (29 -> 290) is the
    // only rate error a customer ever sees.
    ratePerKm: {
      type: Number,
      required: true,
      min: 1,
      max: 500
    },
    // Fare floor in ₹, not an addend: a trip is billed at max(km x ratePerKm, this).
    // The first stretch of any trip is fixed cost (driver reporting, empty run), so
    // distance alone underquotes short hauls — Mumbai→Pune at ₹24/km came to ₹3,600
    // against ₹8,500 in MarketRate. 0 means "no floor" and is the default for rows
    // created before this field existed.
    minimumFare: {
      type: Number,
      min: 0,
      max: 100000,
      default: 0
    },
    isActive: {
      type: Boolean,
      default: true
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    }
  },
  { timestamps: true }
);

/* Statics */

vehicleRateSchema.statics.findActive = function findActive(truckType) {
  const query = { isActive: true };
  if (truckType) query.truckType = truckType;
  return this.find(query).sort({ truckType: 1 }).lean();
};

export default mongoose.model('VehicleRate', vehicleRateSchema);
