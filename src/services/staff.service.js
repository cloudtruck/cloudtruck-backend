import Staff from '../models/staff.model.js';
import User from '../models/user.model.js';
import Booking from '../models/booking.model.js';
import Permission from '../models/permission.model.js';
import RoleTemplate from '../models/roleTemplate.model.js';
import AuditLog from '../models/auditLog.model.js';
import RefreshToken from '../models/refreshToken.model.js';
import NotificationService from './notification.service.js';
import ApiError from '../utils/ApiError.js';
import { staffPermissionKeys } from '../utils/staffPermissions.js';
import { escapeRegex, regexContains } from '../utils/escapeRegex.js';

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

// Accept either a full acting user (req.user from the controller) or a bare
// user id (legacy call sites / scripts), and normalise it for the guards below.
const getActorId = (actor) => {
  if (!actor) return null;
  if (typeof actor === 'object') {
    if (actor._id || actor.id) return actor._id || actor.id;
    // A bare ObjectId passed directly (legacy call sites passed user._id)
    const asString = actor.toString?.();
    return asString && OBJECT_ID_RE.test(asString) ? actor : null;
  }
  return actor;
};

const getActorRole = async (actor) => {
  if (actor && typeof actor === 'object' && actor.role) return actor.role;
  const actorId = getActorId(actor);
  if (!actorId) return null;
  const user = await User.findById(actorId).select('role').lean();
  return user?.role || null;
};

// Nobody may modify a super-admin's staff record unless they are one themselves.
const assertNotSuperAdminTarget = async (targetUserId, actor) => {
  if (!targetUserId || !getActorId(actor)) return;
  const target = await User.findById(targetUserId).select('role').lean();
  if (target?.role !== 'super-admin') return;
  const actorRole = await getActorRole(actor);
  if (actorRole !== 'super-admin') {
    throw new ApiError(403, 'You cannot modify a super-admin account');
  }
};

// A non-super-admin may not grant a permission they do not themselves hold.
// Holding `<resource>.manage` counts as holding every action on that resource.
const assertCanGrantPermissions = async (actor, permissionDocs) => {
  const actorId = getActorId(actor);
  if (!actorId || !permissionDocs?.length) return;
  if ((await getActorRole(actor)) === 'super-admin') return;

  const heldKeys = await staffPermissionKeys(actorId);
  for (const permission of permissionDocs) {
    const key = permission.key
      || (permission.resource && permission.action
        ? `${permission.resource}.${permission.action}`
        : null);
    if (key && heldKeys.has(key)) continue;
    if (permission.resource && heldKeys.has(`${permission.resource}.manage`)) continue;
    if (key && heldKeys.has(`${key.split('.')[0]}.manage`)) continue;
    throw new ApiError(
      403,
      `You cannot grant permission${key ? ` ${key}` : ''} that you do not hold`
    );
  }
};

const revokeUserRefreshTokens = async (userId, reason) => {
  if (!userId) return;
  await RefreshToken.updateMany(
    { user: userId, isRevoked: false },
    { $set: { isRevoked: true, revokedAt: new Date(), revokedReason: reason } }
  );
};

/**
 * Staff Service
 * Handles staff/operations team management
 */
class StaffService {
  static async _findStaffByStaffIdOrUserId(staffIdOrUserId) {
    return Staff.findOne({
      $or: [{ _id: staffIdOrUserId }, { user: staffIdOrUserId }],
      isDeleted: false
    });
  }

  /**
   * Create staff profile
   * @param {Object} data - Staff data
   * @param {string} createdBy - User ID
   * @returns {Promise<Object>} Created staff
   */
  static async createStaff(data, actingUser) {
    const createdBy = getActorId(actingUser);
    let {
      userId,
      email,
      password,
      phone,
      name,
      department,
      title,
      roleTemplate: templateIdOrName,
      reportingManager,
      workingHours,
      permissions
    } = data;

    // Resolve and validate the role template and permissions *before* creating
    // any user, so a rejected request cannot orphan a login account. Only an
    // active, non-deleted template may be assigned; anything else is rejected
    // rather than silently dropped.
    let resolvedRoleTemplateId = null;
    let templateEntity = null;
    if (templateIdOrName) {
      // Check if it's an ObjectId or a name
      if (OBJECT_ID_RE.test(String(templateIdOrName))) {
        templateEntity = await RoleTemplate.findOne({
          _id: templateIdOrName,
          isDeleted: false,
          isActive: true
        });
      } else {
        templateEntity = await RoleTemplate.findOne({
          templateName: new RegExp(`^${escapeRegex(templateIdOrName)}$`, 'i'),
          isDeleted: false,
          isActive: true
        });
      }

      if (!templateEntity) {
        throw new ApiError(400, 'Role template not found or inactive');
      }

      resolvedRoleTemplateId = templateEntity._id;
      // If title not provided, use template name as title
      if (!title) title = templateEntity.templateName;
      // If permissions not provided, use template permissions
      if (!permissions || permissions.length === 0) {
        permissions = templateEntity.permissions.map(p => p.toString());
      }
    }

    // Verify permissions if provided manually or through template
    let permissionIds = permissions;
    if (permissions && permissions.length > 0) {
      const uniquePermissions = [...new Set(permissions.map((p) => p.toString()))];
      const validPermissions = await Permission.find({
        _id: { $in: uniquePermissions },
        isDeleted: false
      });
      if (validPermissions.length !== uniquePermissions.length) {
        throw new ApiError(400, 'One or more invalid permissions');
      }
      // Nobody may grant permissions above their own authority (super-admin exempt).
      await assertCanGrantPermissions(actingUser, validPermissions);
      permissionIds = validPermissions.map((perm) => perm._id);
    }

    let targetUserId = userId;

    // If userId not provided, create a user first
    if (!targetUserId) {
      if (!email || !password) {
        throw new ApiError(400, 'Either userId or email and password must be provided');
      }

      // Check if user already exists
      const existingUser = await User.findOne({ email, isDeleted: false });
      if (existingUser) {
        throw new ApiError(400, 'User with this email already exists');
      }

      const user = await User.create({
        email,
        phone,
        password,
        role: 'staff',
        status: 'active',
        createdBy
      });
      targetUserId = user._id;
    }

    // Check if staff profile already exists
    const existingStaff = await Staff.findOne({ user: targetUserId });
    if (existingStaff) {
      throw new ApiError(400, 'Staff profile already exists for this user');
    }

    // Verify user exists and has appropriate role
    const user = await User.findById(targetUserId);
    if (!user || user.isDeleted) {
      throw new ApiError(404, 'User not found');
    }

    if (!['staff', 'internal', 'super-admin'].includes(user.role)) {
      throw new ApiError(400, 'User role not eligible for staff profile');
    }

    // A non-super-admin may not act on a super-admin's staff record.
    await assertNotSuperAdminTarget(targetUserId, actingUser);

    // Verify reporting manager if provided
    if (reportingManager) {
      // Check for self-reporting
      if (reportingManager.toString() === targetUserId.toString()) {
        throw new ApiError(400, 'Staff member cannot report to themselves');
      }
      
      const manager = await Staff.findById(reportingManager);
      if (!manager || manager.isDeleted) {
        throw new ApiError(404, 'Reporting manager not found');
      }
    }

    // Create staff
    const staff = await Staff.create({
      user: targetUserId,
      name,
      department,
      title: title || 'Staff Member',
      roleTemplate: resolvedRoleTemplateId,
      reportingManager,
      workingHours,
      permissions: permissionIds || []
    });

    // Audit log for creation
    await AuditLog.create({
      user: createdBy,
      action: 'CREATE_STAFF_PROFILE',
      entityType: 'staff',
      entityId: staff._id,
      changes: {
        before: null,
        after: staff.toObject()
      }
    });

    return staff;
  }

  /**
   * Get staff by ID
   * @param {string} staffId - Staff ID or User ID
   * @returns {Promise<Object>} Staff details
   */
  static async getStaffById(staffId) {
    const staff = await Staff.findOne({
      $or: [{ _id: staffId }, { user: staffId }],
      isDeleted: false
    })
      .populate('user', 'email phone status lastLogin role')
      .populate('reportingManager', 'name department title')
      .populate('permissions', 'name key description')
      .populate('roleTemplate', 'templateName description')
      .populate({
        path: 'assignedBookings',
        select: 'bookingId status pickup drop customer',
        populate: { path: 'customer', select: 'companyName' }
      });

    if (!staff) {
      throw new ApiError(404, 'Staff not found');
    }

    return staff;
  }

  /**
   * Get staff list with filters
   * @param {Object} filters - Query filters
   * @param {Object} pagination - Pagination options
   * @returns {Promise<Object>} Staff list
   */
  static async getStaff(filters = {}, pagination = {}) {
    const {
      department,
      isActive,
      reportingManager,
      search
    } = filters;

    const query = { isDeleted: false };

    if (department) query.department = department;
    if (typeof isActive === 'boolean') query.isActive = isActive;
    if (reportingManager) query.reportingManager = reportingManager;

    // Search by name or title
    if (search) {
      query.$or = [
        { name: regexContains(search) },
        { title: regexContains(search) }
      ];
    }

    const result = await Staff.paginate(query, {
      page: pagination.page || 1,
      limit: pagination.limit || 20,
      sort: pagination.sort || { createdAt: -1 },
      populate: [
        { path: 'user', select: 'email phone status role' },
        { path: 'reportingManager', select: 'name department' },
        { path: 'permissions', select: 'name key' },
        { path: 'roleTemplate', select: 'templateName description' },
      ],
    });

    return result;
  }

  /**
   * Update staff profile
   * @param {string} staffId - Staff ID
   * @param {Object} updateData - Data to update
   * @param {string} userId - User performing update
   * @returns {Promise<Object>} Updated staff
   */
  static async updateStaff(staffId, updateData, actingUser) {
    const actorId = getActorId(actingUser);
    const staff = await Staff.findOne({
      $or: [{ _id: staffId }, { user: staffId }],
      isDeleted: false
    });

    if (!staff) {
      throw new ApiError(404, 'Staff not found');
    }

    // A non-super-admin may not modify a super-admin's staff record.
    await assertNotSuperAdminTarget(staff.user, actingUser);

    const oldData = staff.toObject();

    // Role template: handled separately so a *newly selected* active template's
    // permissions are copied onto the staff record. Re-submitting the current
    // template (as the edit form does on every save) must not clobber manually
    // assigned permissions, and an empty/null value clears the assignment
    // while leaving the existing permissions untouched.
    if (updateData.roleTemplate !== undefined) {
      const requestedTemplate = updateData.roleTemplate;
      if (requestedTemplate === null || requestedTemplate === '') {
        staff.roleTemplate = null;
      } else if (!OBJECT_ID_RE.test(String(requestedTemplate))) {
        throw new ApiError(400, 'Invalid role template ID');
      } else if (staff.roleTemplate?.toString() !== String(requestedTemplate)) {
        if (actorId && staff.user.toString() === actorId.toString()) {
          throw new ApiError(403, 'You cannot change your own role template or permissions');
        }
        const template = await RoleTemplate.findOne({
          _id: requestedTemplate,
          isDeleted: false,
          isActive: true
        });
        if (!template) {
          throw new ApiError(400, 'Role template not found or inactive');
        }
        const templatePermissionIds = [
          ...new Set((template.permissions || []).map((p) => p.toString()))
        ];
        let validTemplatePermissions = [];
        if (templatePermissionIds.length > 0) {
          validTemplatePermissions = await Permission.find({
            _id: { $in: templatePermissionIds },
            isDeleted: false
          });
          if (validTemplatePermissions.length !== templatePermissionIds.length) {
            throw new ApiError(400, 'Role template contains invalid permissions');
          }
          await assertCanGrantPermissions(actingUser, validTemplatePermissions);
        }
        staff.roleTemplate = template._id;
        staff.permissions = templatePermissionIds;
      }
    }

    // Update allowed fields (roleTemplate, isActive and status are handled above/below)
    const allowedFields = [
      'name',
      'department',
      'title',
      'reportingManager',
      'workingHours',
    ];

    allowedFields.forEach((field) => {
      if (updateData[field] !== undefined) {
        staff[field] = updateData[field];
      }
    });

    // Keep Staff.isActive and the linked User.status in sync. An explicit
    // `status` wins: 'active' activates, anything else deactivates.
    const hasStatus = updateData.status !== undefined;
    const hasIsActive = updateData.isActive !== undefined;
    if (hasStatus) {
      staff.isActive = updateData.status === 'active';
    } else if (hasIsActive) {
      staff.isActive = updateData.isActive;
    }

    // Update associated User model if email, phone, status, or isActive is provided
    if (updateData.email || updateData.phone || hasStatus || hasIsActive) {
      const user = await User.findById(staff.user);
      if (user) {
        if (updateData.email) user.email = updateData.email;
        if (updateData.phone) user.phone = updateData.phone;
        if (hasStatus) user.status = updateData.status;
        else if (hasIsActive) user.status = updateData.isActive ? 'active' : 'inactive';
        await user.save();
      }
    }

    staff.updatedBy = actorId;
    await staff.save();

    // Deactivating (via isActive or a non-active status) revokes live sessions.
    const deactivated = hasStatus
      ? updateData.status !== 'active'
      : hasIsActive && !updateData.isActive;
    if (deactivated) {
      await revokeUserRefreshTokens(staff.user, 'staff_deactivated');
    }

    // Audit log
    await AuditLog.create({
      user: actorId,
      action: 'UPDATE_STAFF_PROFILE',
      entityType: 'staff',
      entityId: staff._id,
      changes: {
        before: oldData,
        after: staff.toObject()
      }
    });

    return staff;
  }

  /**
   * Assign permissions to staff
   * @param {string} staffId - Staff ID
   * @param {Array} permissionIds - Permission IDs
   * @param {string} userId - User performing update
   * @returns {Promise<Object>} Updated staff
   */
  static async assignPermissions(staffId, permissionIds, actingUser) {
    const actorId = getActorId(actingUser);
    const staff = await this._findStaffByStaffIdOrUserId(staffId);

    if (!staff) {
      throw new ApiError(404, 'Staff not found');
    }

    // Nobody may edit their own permission set.
    if (actorId && staff.user.toString() === actorId.toString()) {
      throw new ApiError(403, 'You cannot modify your own permissions');
    }

    // A non-super-admin may not modify a super-admin's permissions.
    await assertNotSuperAdminTarget(staff.user, actingUser);

    const uniquePermissionIds = [
      ...new Set((permissionIds || []).map((p) => p.toString()))
    ];

    // Verify all permissions exist
    const validPermissions = await Permission.find({
      _id: { $in: uniquePermissionIds },
      isDeleted: false
    });

    if (validPermissions.length !== uniquePermissionIds.length) {
      throw new ApiError(400, 'One or more invalid permissions');
    }

    // A non-super-admin may not grant permissions they do not hold themselves.
    await assertCanGrantPermissions(actingUser, validPermissions);

    const oldPermissions = [...staff.permissions];

    staff.permissions = uniquePermissionIds;
    staff.updatedBy = actorId;
    await staff.save();

    // Audit log
    await AuditLog.create({
      user: actorId,
      action: 'UPDATE_STAFF_PERMISSIONS',
      entityType: 'staff',
      entityId: staff._id,
      changes: {
        before: { permissions: oldPermissions },
        after: { permissions: uniquePermissionIds }
      }
    });

    return staff.populate('permissions', 'name key description');
  }

  /**
   * Check if staff has specific permission
   * @param {string} staffId - Staff ID
   * @param {string} permissionKey - Permission key (e.g., 'booking.assign')
   * @returns {Promise<boolean>} Has permission
   */
  static async hasPermission(staffId, permissionKey) {
    const staff = await (await this._findStaffByStaffIdOrUserId(staffId))?.populate('permissions', 'key');

    if (!staff || staff.isDeleted || !staff.isActive) {
      return false;
    }

    // Super admin has all permissions
    const user = await User.findById(staff.user);
    if (user && user.role === 'super-admin') {
      return true;
    }

    // Check if permission exists in staff's permissions
    const hasPermission = staff.permissions.some(p => p.key === permissionKey);

    return hasPermission;
  }

  /**
   * Get staff workload
   * @param {string} staffId - Staff ID
   * @returns {Promise<Object>} Workload details
   */
  static async getWorkload(staffId) {
    const staff = await this._findStaffByStaffIdOrUserId(staffId);

    if (!staff) {
      throw new ApiError(404, 'Staff not found');
    }

    // Get active bookings
    const activeBookings = await Booking.find({
      assignedBy: staff._id,
      status: { $nin: ['delivered', 'pod-received', 'closed', 'cancelled'] },
      isDeleted: false
    });

    // Get today's assigned bookings
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const todaysAssignments = await Booking.countDocuments({
      assignedBy: staff._id,
      assignedAt: { $gte: todayStart, $lte: todayEnd },
      isDeleted: false
    });

    return {
      staff: {
        name: staff.name,
        department: staff.department,
        title: staff.title
      },
      workload: {
        currentBookings: staff.currentWorkload,
        activeBookings: activeBookings.length,
        todaysAssignments,
        totalAssigned: staff.performance.bookingsAssigned
      },
      performance: staff.performance
    };
  }

  /**
   * Get staff performance metrics
   * @param {string} staffId - Staff ID
   * @param {Object} dateRange - Date range filter
   * @returns {Promise<Object>} Performance metrics
   */
  static async getPerformanceMetrics(staffId, dateRange = {}) {
    const staff = await this._findStaffByStaffIdOrUserId(staffId);

    if (!staff) {
      throw new ApiError(404, 'Staff not found');
    }

    const { startDate, endDate } = dateRange;
    const matchStage = {
      assignedBy: staff._id,
      isDeleted: false
    };

    if (startDate || endDate) {
      matchStage.assignedAt = {};
      if (startDate) matchStage.assignedAt.$gte = new Date(startDate);
      if (endDate) matchStage.assignedAt.$lte = new Date(endDate);
    }

    const stats = await Booking.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: null,
          totalAssigned: { $sum: 1 },
          completed: {
            $sum: {
              $cond: [
                { $in: ['$status', ['delivered', 'pod-received', 'closed']] },
                1,
                0
              ]
            }
          },
          cancelled: {
            $sum: {
              $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0]
            }
          },
          avgResolutionTime: {
            $avg: {
              $subtract: ['$actualDeliveryTime', '$assignedAt']
            }
          }
        }
      }
    ]);

    const result = stats[0] || {
      totalAssigned: 0,
      completed: 0,
      cancelled: 0,
      avgResolutionTime: 0
    };

    return {
      staff: {
        name: staff.name,
        department: staff.department
      },
      period: { startDate, endDate },
      metrics: {
        ...result,
        completionRate: result.totalAssigned > 0
          ? (result.completed / result.totalAssigned) * 100
          : 0,
        avgResolutionTimeHours: result.avgResolutionTime
          ? result.avgResolutionTime / (1000 * 60 * 60)
          : 0
      }
    };
  }

  /**
   * Get team hierarchy
   * @param {string} managerId - Manager staff ID
   * @returns {Promise<Array>} Team members
   */
  static async getTeam(managerId) {
    const manager = await this._findStaffByStaffIdOrUserId(managerId);

    if (!manager) {
      throw new ApiError(404, 'Manager not found');
    }

    const team = await Staff.find({
      reportingManager: manager._id,
      isDeleted: false
    })
      .populate('user', 'email phone status')
      .select('name department title isActive performance assignedBookings');

    return team;
  }

  /**
   * Activate/Deactivate staff
   * @param {string} staffId - Staff ID
   * @param {boolean} isActive - Active status
   * @param {string} userId - User performing action
   * @returns {Promise<Object>} Updated staff
   */
  static async setActiveStatus(staffId, isActive, actingUser) {
    const actorId = getActorId(actingUser);
    const staff = await this._findStaffByStaffIdOrUserId(staffId);

    if (!staff) {
      throw new ApiError(404, 'Staff not found');
    }

    // A non-super-admin may not modify a super-admin's staff record.
    await assertNotSuperAdminTarget(staff.user, actingUser);

    staff.isActive = isActive;
    staff.updatedBy = actorId;
    await staff.save();

    // Update user status
    await User.findByIdAndUpdate(staff.user, {
      status: isActive ? 'active' : 'inactive'
    });

    // Deactivation revokes live refresh-token sessions immediately.
    if (!isActive) {
      await revokeUserRefreshTokens(staff.user, 'staff_deactivated');
    }

    // Notify staff
    await NotificationService.sendNotification({
      recipient: staff.user,
      type: isActive ? 'account_activated' : 'account_deactivated',
      title: isActive ? 'Account Activated' : 'Account Deactivated',
      message: isActive
        ? 'Your account has been activated'
        : 'Your account has been deactivated',
      entityType: 'staff',
      entityId: staff._id,
      channels: ['in-app']
    });

    return staff;
  }

  /**
   * Soft delete staff
   * @param {string} staffId - Staff ID
   * @param {string} deletedBy - User ID
   * @returns {Promise<Object>} Deleted staff
   */
  static async deleteStaff(staffId, actingUser) {
    const deletedBy = getActorId(actingUser);
    const staff = await this._findStaffByStaffIdOrUserId(staffId);

    if (!staff) {
      throw new ApiError(404, 'Staff not found');
    }

    // Nobody may delete their own staff profile.
    if (deletedBy && staff.user.toString() === deletedBy.toString()) {
      throw new ApiError(403, 'You cannot delete your own staff profile');
    }

    // A non-super-admin may not delete a super-admin's staff record.
    await assertNotSuperAdminTarget(staff.user, actingUser);

    // Check for active assignments
    const activeAssignments = await Booking.countDocuments({
      assignedBy: staff._id,
      status: { $nin: ['delivered', 'pod-received', 'closed', 'cancelled'] },
      isDeleted: false
    });

    if (activeAssignments > 0) {
      throw new ApiError(
        400,
        'Cannot delete staff with active booking assignments. Please reassign bookings first.'
      );
    }

    const beforeDeletion = staff.toObject();

    await staff.softDelete(deletedBy);

    // Soft-deleting the staff profile must also lock out the linked account
    // and revoke every live refresh-token session.
    await User.findByIdAndUpdate(staff.user, {
      $set: {
        status: 'inactive',
        isDeleted: true,
        deletedAt: new Date(),
        deletedBy
      }
    });
    await revokeUserRefreshTokens(staff.user, 'staff_deleted');

    // Audit log
    await AuditLog.create({
      user: deletedBy,
      action: 'DELETE_STAFF',
      entityType: 'staff',
      entityId: staff._id,
      changes: {
        before: beforeDeletion,
        after: { isDeleted: true, status: 'inactive' }
      }
    });

    return staff;
  }
}

export default StaffService;
