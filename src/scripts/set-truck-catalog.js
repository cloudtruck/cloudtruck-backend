/**
 * Sets the customer-app truck catalog: 12 trucks in a fixed order (3 per row),
 * new render images, new types added, every other truck type hidden (isActive=false).
 * Idempotent. Uploads renders from docs/truck-renders to Cloudinary.
 *
 *   node src/scripts/set-truck-catalog.js            # dry run, prints the plan
 *   node src/scripts/set-truck-catalog.js --apply    # uploads + writes MongoDB
 *
 * Rates are not touched: new types have none, so they show "Get quote" until priced.
 */
import 'dotenv/config'; // first: cloudinary config reads env at import time
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import cloudinary from '../config/cloudinary.js';
import MasterData from '../models/masterData.model.js';

const RENDERS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/truck-renders');

// Order = displayOrder. `image: null` keeps the truck's current image (no new render for 25 Ton).
export const CATALOG = [
  { key: 'eicher-14ft', displayName: '14ft', image: 'Goods_truck_studio_render_7235cfeb.png' },
  { key: 'pickup-10ft', displayName: '10ft', image: 'Goods_truck_studio_render_68a87faf.png' },
  { key: 'pickup-8ft', displayName: '8ft', image: 'Mini_truck_studio_render_453f86c9.png' },
  { key: '22ft-odc', displayName: '32ft ODC', image: 'Goods_truck_studio_render_b4a45943.png', metadata: { lengthFt: 32, bodyType: 'open' } },
  { key: '40ft-trailer', displayName: '40ft Trailer', image: 'Goods_truck_in_studio_render_21739a89.png', metadata: { lengthFt: 40, bodyType: 'flatbed' } },
  { key: '40ft-low-bed-trailer', displayName: '40ft Low Bed Trailer', image: 'Goods_truck_3D_studio_render_38ea1d6a.png', metadata: { lengthFt: 40, bodyType: 'flatbed' } },
  { key: '32ft-sxl', displayName: '32ft Container SXL', image: 'Goods_truck_3D_render_6dfc1515.png' },
  { key: 'container-20ft', displayName: '20ft Container', image: 'Truck_studio_render_0749aa00.png' },
  { key: '32ft-mxl', displayName: '32ft MXL', image: 'Goods_truck_studio_render_0ba5af5e.png' },
  { key: '30-ton', displayName: '30 Ton', image: 'Goods_truck_studio_render_6962c85d.png', metadata: { capacityKg: 30000, bodyType: 'open' } },
  { key: 'taurus-25', displayName: '25 Ton', image: null },
  { key: '18-mt', displayName: '18 MT', image: 'Goods_truck_studio_render_2261b8ea.png', metadata: { capacityKg: 18000, bodyType: 'open' } },
];

const upload = async (file, key) => {
  const res = await cloudinary.uploader.upload(path.join(RENDERS, file), {
    folder: 'cloudtruck/master-data',
    public_id: `master-data_${key}_${Date.now()}`,
    transformation: [{ width: 800, crop: 'limit', fetch_format: 'webp', quality: 'auto' }],
  });
  return res.secure_url;
};

const run = async () => {
  const apply = process.argv.includes('--apply');
  const keys = CATALOG.map((c) => c.key);
  console.log(apply ? 'APPLY' : 'DRY RUN');
  CATALOG.forEach((c, i) => console.log(`${i + 1}. ${c.key} → "${c.displayName}" ${c.image ?? '(keep image)'}`));
  if (!apply) return console.log('Everything else would be hidden. Re-run with --apply.');

  await mongoose.connect(process.env.MONGODB_URI);
  for (const [i, c] of CATALOG.entries()) {
    const set = { displayName: c.displayName, displayOrder: i + 1, isActive: true, isDeleted: false };
    if (c.image) set.imageUrl = await upload(c.image, c.key);
    for (const [k, v] of Object.entries(c.metadata ?? {})) set[`metadata.${k}`] = v;
    await MasterData.updateOne({ category: 'truck-type', key: c.key }, { $set: set, $setOnInsert: { category: 'truck-type', key: c.key } }, { upsert: true });
    console.log(`ok ${c.key}`);
  }
  const hidden = await MasterData.updateMany({ category: 'truck-type', key: { $nin: keys } }, { $set: { isActive: false } });
  console.log(`hidden ${hidden.modifiedCount} other truck types`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => mongoose.disconnect());
}
