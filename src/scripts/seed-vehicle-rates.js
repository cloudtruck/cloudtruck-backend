/**
 * seed-vehicle-rates.js
 *
 * Indicative ₹/km per truck type — the input to GET /rate-estimates.
 *
 * INSERT-ONLY. A rate that already exists is never retouched, so re-running this
 * (or running the full seed after a super admin has edited a rate in the CRM)
 * cannot overwrite their pricing. Change rates in the CRM, not here.
 *
 * The numbers are anchored to the long-haul ₹/km implied by seed-market-rates so
 * the two pricing sources do not contradict each other: 32ft MXL Mumbai→Delhi is
 * ₹42,000 for 1,400 km ≈ ₹30/km, hence ₹31/km here.
 *
 * minimumFare is a FLOOR, not an addend: a trip is billed at max(km × rate, minimum).
 * Without it a short haul is badly underquoted — Mumbai→Pune is ₹8,500 in market
 * rates but 150 km × ₹24 = ₹3,600. Each floor is roughly 350 km of that type's rate
 * (rounded to ₹500), which reproduces ₹8,500 for a 17ft on that route and leaves
 * long hauls untouched.
 *
 * Run: node --env-file .env src/scripts/seed-vehicle-rates.js
 */
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import VehicleRate from '../models/vehicleRate.model.js';
import MasterData from '../models/masterData.model.js';

dotenv.config();

// Ordered by size; ₹/km and the ₹ floor, indicative, exclusive of tolls, fuel and GST.
export const VEHICLE_RATES = [
  { truckType: 'tata-ace', ratePerKm: 14, minimumFare: 5000 },
  { truckType: 'pickup-8ft', ratePerKm: 15, minimumFare: 5500 },
  { truckType: 'pickup-10ft', ratePerKm: 17, minimumFare: 6000 },
  { truckType: 'tata-407', ratePerKm: 20, minimumFare: 7000 },
  { truckType: 'eicher-14ft', ratePerKm: 22, minimumFare: 7500 },
  { truckType: 'eicher-17ft', ratePerKm: 24, minimumFare: 8500 },
  { truckType: 'eicher-19ft', ratePerKm: 26, minimumFare: 9000 },
  { truckType: 'taurus-16', ratePerKm: 27, minimumFare: 9500 },
  { truckType: 'taurus-25', ratePerKm: 29, minimumFare: 10000 },
  { truckType: '32ft-sxl', ratePerKm: 29, minimumFare: 10000 },
  { truckType: '32ft-mxl', ratePerKm: 31, minimumFare: 11000 },
  { truckType: 'container-20ft', ratePerKm: 25, minimumFare: 9000 },
  { truckType: 'container-32ft', ratePerKm: 33, minimumFare: 11500 },
  { truckType: 'container-40ft', ratePerKm: 35, minimumFare: 12500 },
  // Legacy type that predates this list and carries displayOrder 0 in the CRM.
  { truckType: '22ft-odc', ratePerKm: 30, minimumFare: 10500 }
];

/**
 * Seeds the rates on an already-open mongoose connection.
 * @returns {Promise<{created: string[], skipped: string[], unknown: string[]}>}
 */
export async function seedVehicleRates() {
  // A rate may only exist for a real truck type — the same rule the API enforces.
  const known = await MasterData.find({ category: 'truck-type', isDeleted: false })
    .select('key')
    .lean();
  const knownKeys = new Set(known.map((type) => type.key));

  const created = [];
  const skipped = [];
  const unknown = [];

  for (const rate of VEHICLE_RATES) {
    if (!knownKeys.has(rate.truckType)) {
      unknown.push(rate.truckType);
      continue;
    }

    const result = await VehicleRate.updateOne(
      { truckType: rate.truckType },
      { $setOnInsert: { ...rate, isActive: true } },
      { upsert: true }
    );

    if (result.upsertedCount) {
      created.push(rate.truckType);
    } else {
      skipped.push(rate.truckType);
      // Rows created before the floor existed have no minimumFare. Fill only that gap:
      // a floor the super admin has already set is never touched, same rule as ratePerKm.
      await VehicleRate.updateOne(
        { truckType: rate.truckType, minimumFare: { $exists: false } },
        { $set: { minimumFare: rate.minimumFare } }
      );
    }
  }

  return { created, skipped, unknown };
}

const runStandalone = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/cloudtruck');
    console.log('Connected to MongoDB');

    const { created, skipped, unknown } = await seedVehicleRates();

    console.log(`Created ${created.length}, left ${skipped.length} existing rate(s) untouched`);
    created.forEach((truckType) => {
      const rate = VEHICLE_RATES.find((entry) => entry.truckType === truckType);
      console.log(`  + ${truckType} ₹${rate.ratePerKm}/km, min ₹${rate.minimumFare}`);
    });
    if (skipped.length) console.log(`  = ${skipped.join(', ')}`);
    if (unknown.length) {
      console.warn(`Skipped ${unknown.length} truck type(s) missing from MasterData: ${unknown.join(', ')}`);
    }

    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('Error seeding vehicle rates:', err);
    try { await mongoose.disconnect(); } catch { /* ignore */ }
    process.exit(1);
  }
};

// Only run when invoked directly; seed-fresh.js imports the function instead.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runStandalone();
}
