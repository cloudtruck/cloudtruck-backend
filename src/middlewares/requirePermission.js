import asyncHandler from '../utils/asyncHandler.js';
import ApiError from '../utils/ApiError.js';
import {
  staffHasPermission,
  hasImplicitPermission,
} from '../utils/staffPermissions.js';

/**
 * Resolve one permission for an authenticated user.
 *
 * - super-admin holds every permission
 * - customer/driver/supplier hold the implicit permissions of their role
 * - staff/internal hold whatever their active Staff record grants
 *
 * Deactivated or soft-deleted staff resolve to false (see staffHasPermission).
 */
const userHasPermission = async (user, resource, action) => {
  if (user.role === 'super-admin') return true;
  if (hasImplicitPermission(user.role, resource, action)) return true;
  if (user.role === 'staff' || user.role === 'internal') {
    return staffHasPermission(user._id, resource, action);
  }
  return false;
};

const requireAuthenticatedUser = (req) => {
  if (!req.user) {
    throw new ApiError(401, 'Unauthorized - Authentication required');
  }
};

const describe = (permissions) =>
  permissions.map((p) => `${p.action} on ${p.resource}`).join(', ');

/**
 * Check if user has required permission
 * RBAC middleware for fine-grained access control
 *
 * @param {string} resource - Resource name (e.g., 'booking', 'driver', 'vehicle')
 * @param {string} action - Action name (e.g., 'create', 'read', 'update', 'delete')
 * @returns {Function} Express middleware
 *
 * @example
 * router.post('/bookings',
 *   verifyJWT,
 *   requirePermission('booking', 'create'),
 *   bookingController.create
 * );
 */
export const requirePermission = (resource, action) => {
  return asyncHandler(async (req, res, next) => {
    requireAuthenticatedUser(req);

    if (await userHasPermission(req.user, resource, action)) {
      return next();
    }

    throw new ApiError(
      403,
      `Access denied - Missing permission: ${action} on ${resource}`
    );
  });
};

/**
 * Check if user has any of the required permissions
 * User needs at least one of the specified permissions
 *
 * @param {Array<{resource: string, action: string}>} permissions - Array of permission objects
 * @returns {Function} Express middleware
 *
 * @example
 * router.get('/bookings',
 *   verifyJWT,
 *   requireAnyPermission([
 *     { resource: 'booking', action: 'read' },
 *     { resource: 'booking', action: 'readAll' }
 *   ]),
 *   bookingController.getAll
 * );
 */
export const requireAnyPermission = (permissions) => {
  return asyncHandler(async (req, res, next) => {
    requireAuthenticatedUser(req);

    const results = await Promise.all(
      permissions.map((p) => userHasPermission(req.user, p.resource, p.action))
    );

    if (results.some(Boolean)) {
      return next();
    }

    throw new ApiError(
      403,
      `Access denied - Need one of: ${describe(permissions)}`
    );
  });
};

/**
 * Check if user has all of the required permissions
 * User needs all specified permissions
 *
 * @param {Array<{resource: string, action: string}>} permissions - Array of permission objects
 * @returns {Function} Express middleware
 */
export const requireAllPermissions = (permissions) => {
  return asyncHandler(async (req, res, next) => {
    requireAuthenticatedUser(req);

    const results = await Promise.all(
      permissions.map((p) => userHasPermission(req.user, p.resource, p.action))
    );

    if (results.every(Boolean)) {
      return next();
    }

    throw new ApiError(
      403,
      `Access denied - Need all of: ${describe(permissions)}`
    );
  });
};

export default requirePermission;
