import Staff from '../models/staff.model.js';

/**
 * Whether a staff user holds a permission key (resource.action).
 * Used by service-level ownership-or-permission checks (C9, C10, C11, C12).
 * requirePermission keeps its own route-level lookup; consolidating it onto this helper is a follow-up.
 *
 * @param {string} userId - User _id of the requester
 * @param {string} resource - e.g. 'booking', 'payment'
 * @param {string} action - e.g. 'cancel', 'read'
 * @returns {Promise<boolean>}
 */
export const staffHasPermission = async (userId, resource, action) => {
  const staff = await Staff.findOne({ user: userId })
    .populate('permissions', 'resource action')
    .lean();
  if (!staff) return false;
  // A `manage` permission on the resource satisfies any action on that resource.
  return staff.permissions.some(
    (permission) =>
      permission?.resource === resource &&
      (permission?.action === action || permission?.action === 'manage')
  );
};

export default staffHasPermission;
