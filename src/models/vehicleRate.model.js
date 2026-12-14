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
