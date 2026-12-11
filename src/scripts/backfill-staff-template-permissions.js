/**
 * Backfill: propagates each role template's permissions to the staff assigned to it.
 *
 * Role templates are copied into Staff.permissions only when a template is assigned
 * or updated through the API. Templates changed by the seed script never reached
 * staff that already existed, which left them with 403s on permissions the template
 * grants. This script re-applies every active template to its staff.
 *
 * Safety:
 *   - Additive only: manually assigned permissions are never removed.
 *   - Idempotent: $addToSet means re-running changes nothing.
 *   - Requires MONGODB_URI in the environment (the npm script loads .env).
 *   - Staff without a roleTemplate cannot be backfilled automatically. They are
 *     listed in a warning so an admin can assign them a template.
 *
 * Usage (run from cloudtruck-backend):
 *   npm run backfill:staff-permissions
 */

import mongoose from 'mongoose';
import { fileURLToPath } from 'url';
import RoleTemplate from '../models/roleTemplate.model.js';
import Staff from '../models/staff.model.js';
import { grantTemplatePermissionsToStaff } from '../utils/staffPermissions.js';

const run = async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set. Run via `npm run backfill:staff-permissions` so .env is loaded.');
  }

  await mongoose.connect(uri);
  console.log(`Connected to database: ${mongoose.connection.name}`);

  const templates = await RoleTemplate.find({ isDeleted: false }).select('templateName permissions').lean();
  let totalUpdated = 0;

  for (const template of templates) {
    const updated = await grantTemplatePermissionsToStaff(template._id, template.permissions);
    totalUpdated += updated;
    console.log(`   ✓ ${template.templateName}: ${updated} staff updated`);
  }

  console.log(`\n✅ Backfill complete. Templates processed: ${templates.length}. Staff updated: ${totalUpdated}`);

  const unassignedStaff = await Staff.find({
    isDeleted: false,
    isActive: true,
    roleTemplate: null,
  }).select('name user').lean();

  if (unassignedStaff.length > 0) {
    console.warn(`\n⚠️  ${unassignedStaff.length} active staff have no role template and were not backfilled:`);
    unassignedStaff.forEach((staff) => console.warn(`   - ${staff.name} (user: ${staff.user})`));
  }

  await mongoose.disconnect();
  console.log('\n✓ Disconnected from MongoDB');
};

// Run only when executed directly (not when imported)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch(async (error) => {
    console.error('Backfill failed:', error.message);
    await mongoose.disconnect();
    process.exit(1);
  });
}

export default run;
