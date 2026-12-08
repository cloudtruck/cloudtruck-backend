/**
 * Backfill for migration step 2 of docs/RBAC_FIX_PLAN.md.
 *
 * Before the 'internal' permission bypass is removed, every internal user must
 * have a Staff record with a role template and granted permissions. Otherwise
 * they lose all access when the bypass is gone.
 *
 * For each user with role 'internal':
 *   - Creates the 'Internal (full access)' role template if it does not exist,
 *     containing every Permission document (so current access is preserved).
 *   - Creates a Staff record if none exists (or if it is soft-deleted and must be restored).
 *   - Sets Staff.roleTemplate and Staff.permissions to the full-access set.
 *
 * Safety:
 *   - Dry run by default. Nothing is written unless --apply is passed.
 *   - Requires MONGODB_URI in the environment. It does NOT read .env, so it cannot
 *     silently connect to the development database.
 *   - Idempotent: re-running after --apply changes nothing.
 *
 * Usage (run from cloudtruck-backend, with the PRODUCTION URI exported in your shell):
 *   node src/scripts/backfill-internal-users.js          # dry run, prints what would change
 *   node src/scripts/backfill-internal-users.js --apply  # performs the writes
 */

import mongoose from 'mongoose';
import User from '../models/user.model.js';
import Staff from '../models/staff.model.js';
import RoleTemplate from '../models/roleTemplate.model.js';
import Permission from '../models/permission.model.js';

export const FULL_ACCESS_TEMPLATE_NAME = 'Internal (full access)';

/**
 * Pure planning step: decides what would change for each internal user.
 * Returns the list of actions without touching the database.
 * @param {{ _id: unknown, name?: string }[]} users
 * @param {Map<string, { _id: unknown, roleTemplate?: unknown, permissions?: unknown[], isDeleted?: boolean }>} staffByUserId
 * @returns {{ userId: string, action: 'create-staff' | 'restore-staff' | 'update-staff' | 'noop' }[]}
 */
export function planUserActions(users, staffByUserId) {
  return users.map((user) => {
    const userId = String(user._id);
    const staff = staffByUserId.get(userId);
    if (!staff) return { userId, action: 'create-staff' };
    if (staff.isDeleted) return { userId, action: 'restore-staff' };
    return { userId, action: 'update-staff' };
  });
}

async function ensureFullAccessTemplate(apply, allPermissionIds) {
  const existing = await RoleTemplate.findOne({ templateName: FULL_ACCESS_TEMPLATE_NAME });
  if (existing) {
    if (apply) {
      existing.permissions = allPermissionIds;
      existing.isDeleted = false;
      existing.isActive = true;
      await existing.save();
    }
    return existing;
  }
  if (!apply) {
    return { _id: null, templateName: FULL_ACCESS_TEMPLATE_NAME, permissions: allPermissionIds };
  }
  return RoleTemplate.create({
    templateName: FULL_ACCESS_TEMPLATE_NAME,
    description: 'Full access for users migrated from the legacy internal role. Created by backfill-internal-users.js.',
    category: 'admin',
    permissions: allPermissionIds,
    isActive: true
  });
}

async function run({ apply }) {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set. Export the target URI in your shell; this script does not read .env.');
  }

  await mongoose.connect(uri);
  console.log(`Connected to database: ${mongoose.connection.name}`);
  console.log(apply ? 'MODE: APPLY (writes enabled)' : 'MODE: DRY RUN (no writes). Pass --apply to write.');

  const users = await User.find({ role: 'internal' }).select('_id name').lean();
  console.log(`Internal users found: ${users.length}`);
  if (users.length === 0) {
    // Nothing to migrate. Return before creating the template so an empty database stays untouched.
    console.log('No internal users; nothing to do. Nothing was written.');
    return;
  }

  const allPermissionIds = (await Permission.find({}).select('_id').lean()).map((p) => p._id);
  console.log(`Permissions in full-access set: ${allPermissionIds.length}`);

  const staffRecords = await Staff.find({ user: { $in: users.map((u) => u._id) } }).lean();
  const staffByUserId = new Map(staffRecords.map((s) => [String(s.user), s]));

  const template = await ensureFullAccessTemplate(apply, allPermissionIds);
  console.log(`Template "${FULL_ACCESS_TEMPLATE_NAME}": ${apply ? 'ready' : (template._id ? 'exists (would update permissions)' : 'would be created')}`);

  const plan = planUserActions(users, staffByUserId);
  const counts = plan.reduce((acc, { action }) => ({ ...acc, [action]: (acc[action] || 0) + 1 }), {});
  console.log('Planned actions:', JSON.stringify(counts));

  if (!apply) {
    console.log('Dry run complete. Nothing was written.');
    return;
  }

  for (const { userId, action } of plan) {
    const user = users.find((u) => String(u._id) === userId);
    if (action === 'create-staff') {
      await Staff.create({
        user: user._id,
        name: user.name || 'Internal user',
        roleTemplate: template._id,
        permissions: allPermissionIds,
        isActive: true
      });
    } else {
      const staff = staffByUserId.get(userId);
      await Staff.updateOne({ _id: staff._id }, {
        $set: {
          roleTemplate: template._id,
          permissions: allPermissionIds,
          ...(action === 'restore-staff' ? { isDeleted: false, isActive: true } : {})
        },
        $unset: action === 'restore-staff' ? { deletedAt: '', deletedBy: '' } : {}
      });
    }
  }

  console.log(`Applied ${plan.length} change(s).`);
}

const isMain = process.argv[1] && process.argv[1].endsWith('backfill-internal-users.js');
if (isMain) {
  run({ apply: process.argv.includes('--apply') })
    .then(() => mongoose.disconnect())
    .catch(async (err) => {
      console.error('Backfill failed:', err.message);
      await mongoose.disconnect();
      process.exit(1);
    });
}
