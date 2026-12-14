import mongoose from 'mongoose';

/**
 * Cached road distance for a city pair, so repeat estimates do not spend a Directions
 * call. Only Google road distances are persisted: a Haversine fallback is free to
 * recompute, and caching one would freeze a ~20% error on the busiest pairs.
 */
const cityDistanceSchema = new mongoose.Schema(
  {
    // Sorted city keys: "delhi|delhi::mumbai|maharashtra". Distances are symmetric.
    pairKey: {
      type: String,
      required: true,
      unique: true
    },
    fromCity: String,
    toCity: String,
    distanceKm: {
      type: Number,
      required: true
    },
    // null when Google returned no duration for the leg.
    durationMinutes: Number,
    resolvedAt: {
      type: Date,
      default: Date.now
    }
  },
  { timestamps: true }
);

export default mongoose.model('CityDistance', cityDistanceSchema);
