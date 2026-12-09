/**
 * Backfill for supplier RBAC: ensures the supplier.* permission set exists and
 * that active staff who need supplier self-service access actually hold
 * `supplier.read` (plus all supplier.* permissions for the full-access template).
 *
 * For each active, non-deleted Staff record:
 *   - Adds `supplier.read` if missing (self-service supplier access).
 *   - If the staff belongs to the 'Internal (full access)' role template, adds
 *     every missing supplier.* permission.
 *
 * Safety:
 *   - Dry run by default. Nothing is written unless --apply is passed.
 *   - Requires MONGODB_URI in the environment. It does NOT read .env, so it cannot
 *     silently connect to the development database.
 *   - Idempotent: re-running after --apply changes nothing.
 *
 * Usage (run from cloudtruck-backend, with the PRODUCTION URI exported in your shell):
 *   node src/scripts/backfill-supplier-permissions.js          # dry run, prints what would change
 *   node src/scripts/backfill-supplier-permissions.js --apply  # performs the writes
 */

import mongoose from 'mongoose';
import Staff from '../models/staff.model.js';
import RoleTemplate from '../models/roleTemplate.model.js';
import Permission from '../models/permission.model.js';

export const FULL_ACCESS_TEMPLATE_NAME = 'Internal (full access)';

export const SUPPLIER_PERMISSION_KEYS = [
  'supplier.create',
  'supplier.read',
  'supplier.update',
  'supplier.delete',
  'supplier.approve',
  'supplier.reject',
  'supplier.block',
  'supplier.manage',
];

const run = async ({ apply }) => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set. Export the target URI in your shell; this script does not read .env.');
  }

  await mongoose.connect(uri);
  console.log(`Connected to database: ${mongoose.connection.name}`);
  console.log(apply ? 'MODE: APPLY (writes enabled)' : 'MODE: DRY RUN (no writes). Pass --apply to write.');

  // 1. Supplier permissions must exist before staff can hold them.
  const supplierPermissions = [];
  for (const key of SUPPLIER_PERMISSION_KEYS) {
    const perm = await Permission.findOne({ key, isDeleted: false }).lean();
    if (!perm) {
      console.error(`❌ Supplier permission "${key}" was not found.`);
      console.error('   Run the seed script first: npm run seed:permissions');
      await mongoose.disconnect();
      process.exit(1);
    }
    supplierPermissions.push({ key, id: perm._id });
  }
  console.log(`✓ Supplier permissions verified: ${supplierPermissions.length}`);

  const supplierPermIdByKey = new Map(supplierPermissions.map((p) => [p.key, p.id]));
  const keyByPermId = new Map(supplierPermissions.map((p) => [String(p.id), p.key]));

  // 2. Find active, non-deleted staff and decide what needs supplier access.
  const fullAccessTemplate = await RoleTemplate.findOne({ templateName: FULL_ACCESS_TEMPLATE_NAME });
  const staffList = await Staff.find({ isActive: true, isDeleted: false }).lean();

  const planned = [];
  let appliedCount = 0;
  let plannedSupplierReadCount = 0;
  let plannedFullAccessCount = 0;

  for (const staff of staffList) {
    const heldSupplierKeys = new Set(
      (staff.permissions || [])
        .map((id) => keyByPermId.get(String(id)))
        .filter(Boolean)
    );
    const missingKeys = SUPPLIER_PERMISSION_KEYS.filter((key) => !heldSupplierKeys.has(key));
    const isFullAccess = Boolean(
      staff.roleTemplate && fullAccessTemplate && String(staff.roleTemplate) === String(fullAccessTemplate._id)
    );

    // Full-access staff get all supplier.* permissions; everyone else missing
    // `supplier.read` gets it (self-service supplier access).
    const keysToAdd = new Set();
    if (isFullAccess) {
      missingKeys.forEach((key) => keysToAdd.add(key));
    } else if (missingKeys.includes('supplier.read')) {
      keysToAdd.add('supplier.read');
    }

    if (keysToAdd.size === 0) continue;

    if (isFullAccess) plannedFullAccessCount++;
    else plannedSupplierReadCount++;

    if (!apply) {
      planned.push({ staffId: String(staff._id), name: staff.name, keys: Array.from(keysToAdd) });
      continue;
    }

    await Staff.updateOne(
      { _id: staff._id },
      { $addToSet: { permissions: Array.from(keysToAdd).map((key) => supplierPermIdByKey.get(key)) } }
    );
    appliedCount++;
  }

  console.log(`\n✅ Supplier permission backfill ${apply ? 'applied' : 'plan'} complete!`);
  console.log(`   👥 Staff scanned (active, non-deleted): ${staffList.length}`);
  console.log(`   ➕ Staff needing supplier.read added: ${plannedSupplierReadCount}`);
  console.log(`   📋 Staff needing full supplier grant (Internal full access): ${plannedFullAccessCount}`);
  console.log(`   ✏️  Changes applied: ${appliedCount}`);

  if (planned.length > 0) {
    console.log('   Planned changes:');
    planned.forEach((p) => console.log(`      - ${p.name} (${p.staffId}): + ${p.keys.join(', ')}`));
  }

  if (!apply) {
    console.log('Dry run complete. Nothing was written.');
  }

  await mongoose.disconnect();
  console.log('\n✓ Disconnected from MongoDB');
};

const isMain = process.argv[1] && process.argv[1].endsWith('backfill-supplier-permissions.js');
if (isMain) {
  run({ apply: process.argv.includes('--apply') })
    .then(() => mongoose.disconnect())
    .catch(async (err) => {
      console.error('Backfill failed:', err.message);
      await mongoose.disconnect();
      process.exit(1);
    });
}
