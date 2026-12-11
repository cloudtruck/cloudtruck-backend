import Staff from '../models/staff.model.js';

/**
 * Permissions granted by role alone, without a Staff record.
 * Kept here so route middleware and service-level checks share one definition.
 */
export const IMPLICIT_PERMISSIONS = {
  customer: [
    ['booking', 'create'], ['booking', 'read'],
    ['customer', 'read'], ['customer', 'update'],
    ['document', 'read'],
    ['tracking', 'read'],
    ['payment', 'create'], ['payment', 'read'],
  ],
  driver: [
    ['booking', 'read'], ['booking', 'update'],
    ['driver', 'read'], ['driver', 'update'],
    ['document', 'create'], ['document', 'read'],
    ['tracking', 'create'], ['tracking', 'read'],
    ['vehicle', 'read'],
  ],
  supplier: [
    ['booking', 'read'],
    ['supplier', 'read'],
  ],
};

export const hasImplicitPermission = (role, resource, action) => {
  const list = IMPLICIT_PERMISSIONS[role];
  if (!list) return false;
  return list.some(([r, a]) => r === resource && a === action);
};

/**
 * The Staff profile backing a user, ignoring deactivated and soft-deleted records.
 * A staff member removed from the organization must lose API access immediately,
 * even while their existing JWT is still valid.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId - User _id of the requester
 * @returns {import('mongoose').Query}
 */
export const findActiveStaff = (userId) =>
  Staff.findOne({ user: userId, isDeleted: false, isActive: true });

/**
 * Whether a staff user holds a permission key (resource.action).
 * A `manage` permission on the resource satisfies every action on that resource.
 *
 * @param {string} userId - User _id of the requester
 * @param {string} resource - e.g. 'booking', 'payment'
 * @param {string} action - e.g. 'cancel', 'read'
 * @returns {Promise<boolean>}
 */
export const staffHasPermission = async (userId, resource, action) => {
  const staff = await findActiveStaff(userId)
    .populate('permissions', 'resource action')
    .lean();
  if (!staff) return false;
  return (staff.permissions || []).some(
    (permission) =>
      permission?.resource === resource &&
      (permission?.action === action || permission?.action === 'manage')
  );
};

/**
 * Every permission key held by a staff user (staff record + role template).
 * Used to stop a non-super-admin from granting permissions they do not hold.
 *
 * @param {string} userId
 * @returns {Promise<Set<string>>} set of `resource.action` keys
 */
export const staffPermissionKeys = async (userId) => {
  const staff = await findActiveStaff(userId)
    .populate('permissions', 'resource action')
    .lean();
  if (!staff) return new Set();
  return new Set(
    (staff.permissions || [])
      .filter((permission) => permission?.resource && permission?.action)
      .map((permission) => `${permission.resource}.${permission.action}`)
  );
};

/**
 * Additively grants a role template's permissions to every active-or-inactive,
 * non-deleted staff member on that template. Permissions assigned manually are
 * never removed, and $addToSet keeps the operation idempotent.
 *
 * @param {string|import('mongoose').Types.ObjectId} templateId - RoleTemplate _id
 * @param {Array<string|import('mongoose').Types.ObjectId>} permissionIds - Permission _ids to grant
 * @returns {Promise<number>} number of staff records modified
 */
export const grantTemplatePermissionsToStaff = async (templateId, permissionIds) => {
  if (!permissionIds?.length) return 0;
  const result = await Staff.updateMany(
    { roleTemplate: templateId, isDeleted: false },
    { $addToSet: { permissions: { $each: permissionIds } } },
    // Skip the updatedAt bump so modifiedCount reflects real permission changes only.
    { timestamps: false }
  );
  return result.modifiedCount;
};

export default staffHasPermission;
