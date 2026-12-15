/**
 * seed-truck-specs.js
 *
 * Sets capacity, length and body type on truck-type MasterData rows so the
 * customer app can show specs on each truck card.
 *
 * Only metadata.capacityKg, metadata.lengthFt and metadata.bodyType are written,
 * each with a dotted $set, so any other metadata on a row is kept. Idempotent.
 * Keys that do not exist in MasterData are skipped and reported.
 *
 * The values are standard Indian truck figures, pending ops confirmation.
 *
 * Run: node --env-file .env src/scripts/seed-truck-specs.js
 */
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import MasterData from '../models/masterData.model.js';

dotenv.config();

// Standard figures pending ops confirmation. bodyType: open | closed | container.
export const TRUCK_SPECS = [
  { key: 'tata-ace', capacityKg: 750, lengthFt: 7, bodyType: 'open' },
  { key: 'pickup-8ft', capacityKg: 1250, lengthFt: 8, bodyType: 'open' },
  { key: 'pickup-10ft', capacityKg: 1500, lengthFt: 10, bodyType: 'open' },
  { key: 'tata-407', capacityKg: 2500, lengthFt: 9, bodyType: 'open' },
  { key: 'eicher-14ft', capacityKg: 4000, lengthFt: 14, bodyType: 'closed' },
  { key: 'eicher-17ft', capacityKg: 5000, lengthFt: 17, bodyType: 'closed' },
  { key: 'eicher-19ft', capacityKg: 7000, lengthFt: 19, bodyType: 'closed' },
  { key: 'taurus-16', capacityKg: 16000, lengthFt: 22, bodyType: 'open' },
  { key: 'taurus-25', capacityKg: 25000, lengthFt: 28, bodyType: 'open' },
  { key: '32ft-sxl', capacityKg: 7000, lengthFt: 32, bodyType: 'container' },
  { key: '32ft-mxl', capacityKg: 15000, lengthFt: 32, bodyType: 'container' },
  { key: 'container-20ft', capacityKg: 10000, lengthFt: 20, bodyType: 'container' },
  { key: 'container-32ft', capacityKg: 15000, lengthFt: 32, bodyType: 'container' },
  { key: 'container-40ft', capacityKg: 26000, lengthFt: 40, bodyType: 'container' }
];

/**
 * Writes the specs on an already-open mongoose connection.
 * @returns {Promise<{updated: string[], skipped: string[]}>}
 */
export async function seedTruckSpecs() {
  const updated = [];
  const skipped = [];

  for (const spec of TRUCK_SPECS) {
    const result = await MasterData.updateOne(
      { category: 'truck-type', key: spec.key },
      {
        $set: {
          'metadata.capacityKg': spec.capacityKg,
          'metadata.lengthFt': spec.lengthFt,
          'metadata.bodyType': spec.bodyType
        }
      }
    );
    (result.matchedCount ? updated : skipped).push(spec.key);
  }

  return { updated, skipped };
}

const runStandalone = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/cloudtruck');
    console.log('Connected to MongoDB');

    const { updated, skipped } = await seedTruckSpecs();

    console.log(`Updated specs on ${updated.length} truck type(s)`);
    if (skipped.length) {
      console.warn(`Skipped ${skipped.length} key(s) not found in MasterData: ${skipped.join(', ')}`);
    }

    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('Error seeding truck specs:', err);
    try { await mongoose.disconnect(); } catch { /* ignore */ }
    process.exit(1);
  }
};

// Only run when invoked directly, so importing the table in tests does not connect.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runStandalone();
}
