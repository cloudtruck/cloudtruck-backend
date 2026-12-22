import Customer from '../models/customer.model.js';
import User from '../models/user.model.js';
import Booking from '../models/booking.model.js';
import Route from '../models/route.model.js';
import AuditLog from '../models/auditLog.model.js';
import NotificationService from './notification.service.js';
import GSTVerificationService from './gstVerification.service.js';
import PanVerificationService from './panVerification.service.js';
import ApiError from '../utils/ApiError.js';
import { normalizePhone } from '../utils/phone.js';
import { regexContains } from '../utils/escapeRegex.js';
import { panFromGst } from '../utils/pan.js';
import logger from '../utils/logger.js';

// Audit snapshots must not carry the verified holder name.
const withoutPanVerification = (obj) => {
  const { panVerification, ...rest } = obj;
  return rest;
};

/**
 * Customer Service
 * Handles customer profile and business operations
 */
class CustomerService {
  /**
   * Create customer profile
   * @param {Object} data - Customer data
   * @param {Object} context
   * @param {string} context.actorUserId - Authenticated user creating this customer
   * @param {string|null} context.targetUserId - Target customer user (required for staff/admin unless phone is provided)
   * @returns {Promise<Object>} Created customer
   */
  static async createCustomer(data, { actorUserId, targetUserId }) {
    const {
      userId,
      phone,
      email,
      companyName,
      gstNumber,
      address,
      city,
      state,
      pincode,
      contactPerson,
      designation,
      alternatePhone,
      creditLimit,
      paymentTerms,
      pan,
      customerType,
      companyType,
      shortName,
      customerCode,
      city: cityParam
    } = data;

    let resolvedTargetUserId = targetUserId || userId || null;

    // Staff/admin flow can create by phone/email if userId not provided.
    if (!resolvedTargetUserId && phone) {
      const normalizedPhone = normalizePhone(phone);
      let existingUser = await User.findOne({ phone: normalizedPhone, role: 'customer', isDeleted: false });

      if (!existingUser) {
        try {
          existingUser = await User.create({
            phone: normalizedPhone,
            email,
            role: 'customer',
            status: 'pending-verification',
            createdBy: actorUserId
          });
        } catch (err) {
          if (err?.code === 11000) {
            throw new ApiError(409, 'A customer with this phone number or email already exists');
          }
          throw err;
        }
      }

      resolvedTargetUserId = existingUser._id;
    }

    if (!resolvedTargetUserId) {
      throw new ApiError(400, 'userId or phone is required to create a customer');
    }

    // If staff/admin is creating for an existing user, ensure it is a customer user.
    const targetUser = await User.findById(resolvedTargetUserId);
    if (!targetUser || targetUser.isDeleted) {
      throw new ApiError(404, 'User not found');
    }
    if (targetUser.role !== 'customer') {
      throw new ApiError(400, 'User role not eligible for customer profile');
    }

    // Check if customer profile already exists
    const existingCustomer = await Customer.findOne({ user: resolvedTargetUserId });
    if (existingCustomer) {
      throw new ApiError(409, 'Customer profile already exists');
    }

    // Verify GST number is unique if provided
    if (gstNumber) {
      const duplicateGST = await Customer.findOne({ gst: gstNumber, isDeleted: false });
      if (duplicateGST) {
        throw new ApiError(400, 'GST number already registered');
      }
    }

    // Verify GSTIN via ClearTax API (soft-fail pattern)
    let gstVerification = null;
    if (gstNumber) {
      try {
        gstVerification = await GSTVerificationService.verifyGstin(gstNumber);
        if (!gstVerification.verified && !gstVerification.skipped) {
          logger.warn(`GST verification failed for ${gstNumber}: ${gstVerification.error}`);
          // Continue with registration even if verification fails
        }
      } catch (error) {
        logger.error(`Error during GST verification for ${gstNumber}:`, error.message);
        // Don't block registration on verification errors
        gstVerification = {
          verified: false,
          error: 'Verification service unavailable',
          gstin: gstNumber
        };
      }
    }

    const normalizedContactPerson = typeof contactPerson === 'string'
      ? { name: contactPerson }
      : contactPerson;

    const normalizedPaymentTerms = paymentTerms === 'advance'
      ? 'prepaid'
      : paymentTerms === 'cod'
        ? 'postpaid'
        : paymentTerms === 'credit'
          ? 'credit'
          : undefined;

    // Create customer
    const customer = await Customer.create({
      user: resolvedTargetUserId,
      companyName,
      gst: gstNumber,
      address: (address || city || cityParam || state || pincode) ? {
        street: address,
        city: city || cityParam,
        state,
        pincode
      } : undefined,
      contactPerson: normalizedContactPerson,
      designation,
      alternatePhone,
      creditLimit: {
        amount: creditLimit || 0,
        currency: 'INR',
        utilized: 0
      },
      paymentTerms: normalizedPaymentTerms || 'prepaid',
      isVerified: false,
      pan,
      customerType,
      companyType,
      customerCode,
      createdBy: actorUserId,
      metadata: {
        gstVerification: gstVerification || undefined,
        shortName: shortName || undefined
      }
    });

    // Audit log
    await AuditLog.create({
      user: actorUserId,
      action: 'CREATE_CUSTOMER_PROFILE',
      entityType: 'customer',
      entityId: customer._id,
      changes: {
        before: null,
        after: customer.toObject()
      }
    });

    return customer;
  }

  /**
   * Get customer by ID
   * @param {string} customerId - Customer ID or User ID
   * @returns {Promise<Object>} Customer details
   */
  static async getCustomerById(customerId) {
    const customer = await Customer.findOne({
      $or: [{ _id: customerId }, { user: customerId }],
      isDeleted: false
    })
      .populate('user', 'phone email status')
      .populate('accountManager', 'name department phone')
      .populate('kycDocuments', 'type status fileUrl');

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    return customer;
  }

  /**
   * Get customers with filters
   * @param {Object} filters - Query filters
   * @param {Object} pagination - Pagination options
   * @returns {Promise<Object>} Customers list
   */
  static async getCustomers(filters = {}, pagination = {}) {
    const {
      isVerified,
      city,
      state,
      paymentTerms,
      minCreditLimit,
      accountManager,
      search
    } = filters;

    const query = { isDeleted: false };

    if (typeof isVerified === 'boolean') query.isVerified = isVerified;
    if (city) query['address.city'] = regexContains(city);
    if (state) query['address.state'] = regexContains(state);
    if (paymentTerms) query.paymentTerms = paymentTerms;
    if (minCreditLimit) query.creditLimit = { $gte: minCreditLimit };
    if (accountManager) query.accountManager = accountManager;

    // Search by company name or GST
    if (search) {
      const searchRegex = regexContains(search);
      query.$or = [
        { companyName: searchRegex },
        { gst: searchRegex }
      ];
    }

    const result = await Customer.paginate(query, {
      page: pagination.page || 1,
      limit: pagination.limit || 20,
      sort: pagination.sort || { createdAt: -1 },
      populate: [
        { path: 'user', select: 'phone email' },
        { path: 'accountManager', select: 'name department' }
      ]
    });

    return result;
  }

  /**
   * Update customer profile
   * @param {string} customerId - Customer ID
   * @param {Object} updateData - Data to update
   * @param {string} userId - User performing update
   * @returns {Promise<Object>} Updated customer
   */
  static async updateCustomer(customerId, updateData, userId) {
    const customer = await Customer.findOne({
      $or: [{ _id: customerId }, { user: customerId }],
      isDeleted: false
    });

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    const oldData = withoutPanVerification(customer.toObject());

    // A verified PAN survives this update only if the PAN is not being changed.
    const verifiedPan = customer.panVerification?.pan || null;
    const keptVerifiedPan = verifiedPan && (updateData.pan === undefined || updateData.pan === verifiedPan)
      ? verifiedPan
      : null;
    const gstPan = updateData.gstNumber !== undefined ? panFromGst(updateData.gstNumber) : null;
    if (keptVerifiedPan && gstPan && gstPan !== keptVerifiedPan) {
      throw new ApiError(400, 'GSTIN has a different PAN from your verified PAN');
    }

    // Fail the save if a verification landed after we read the customer (no lost update).
    customer.$where = { 'panVerification.pan': verifiedPan };

    // Update allowed fields
    const allowedFields = [
      'companyName',
      'gstNumber',
      'address',
      'contactPerson',
      'designation',
      'alternatePhone',
      'pan',
      'transporter',
      'customerType',
      'podType',
      'customerAdmin',
      'materialType',
      'customerCode',
      'locations',
      'charges',
      'comments'
    ];

    allowedFields.forEach(field => {
      if (updateData[field] !== undefined) {
        // Map gstNumber from request to gst model field
        const modelField = field === 'gstNumber' ? 'gst' : field;
        customer[modelField] = updateData[field];
      }
    });

    customer.updatedBy = userId;
    try {
      await customer.save();
    } catch (err) {
      if (err?.name === 'DocumentNotFoundError') {
        throw new ApiError(409, 'Your profile changed while saving. Please try again.');
      }
      throw err;
    }

    // Audit log
    await AuditLog.create({
      user: userId,
      action: 'UPDATE_CUSTOMER_PROFILE',
      entityType: 'customer',
      entityId: customer._id,
      changes: {
        before: oldData,
        after: withoutPanVerification(customer.toObject())
      }
    });

    return customer;
  }

  /**
   * Verify the customer's own PAN through GrowAPI (paid per successful check).
   * Locked once set: changes go through staff.
   * @param {string} userId - Authenticated customer user ID
   * @param {string} pan - Normalized PAN (uppercase, validated)
   * @returns {Promise<Object>} Updated customer
   */
  static async verifyMyPan(userId, pan) {
    const customer = await Customer.findOne({ user: userId, isDeleted: false }).populate('user', 'phone email');
    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    // All these checks run before the paid GrowAPI call.
    if (customer.panVerification?.pan) {
      throw new ApiError(409, 'PAN is already verified. Contact support to change it.');
    }
    const gstPan = customer.gst ? panFromGst(customer.gst) : null;
    if (gstPan && gstPan !== pan) {
      throw new ApiError(400, 'PAN does not match the PAN in your GSTIN');
    }
    const taken = await Customer.exists({ 'panVerification.pan': pan, isDeleted: false, _id: { $ne: customer._id } });
    if (taken) {
      throw new ApiError(409, 'This PAN is already verified on another account');
    }

    const { referenceId, holderName } = await PanVerificationService.verifyPan(pan, { customerId: customer._id });

    // Conditional write: fails if the GSTIN changed or another verification landed during the paid call.
    const now = new Date();
    let updated;
    try {
      updated = await Customer.findOneAndUpdate(
        {
          _id: customer._id,
          isDeleted: false,
          'panVerification.pan': { $exists: false },
          gst: customer.gst ?? null
        },
        {
          $set: {
            pan,
            panVerification: { pan, holderName, referenceId, consentAt: now, verifiedAt: now },
            updatedBy: userId
          }
        },
        { new: true }
      ).populate('user', 'phone email');
    } catch (err) {
      if (err?.code === 11000) {
        throw new ApiError(409, 'This PAN is already verified on another account');
      }
      throw err;
    }
    if (!updated) {
      throw new ApiError(409, 'Your profile changed while verifying. Please try again.');
    }

    // The audit entry records only the fact of verification, never the PAN or name.
    await AuditLog.create({
      user: userId,
      action: 'VERIFY_CUSTOMER_PAN',
      entityType: 'customer',
      entityId: customer._id,
      changes: {
        before: { panVerified: false },
        after: { panVerified: true }
      }
    });

    return updated;
  }

  /**
   * Update customer credit limit
   * @param {string} customerId - Customer ID
   * @param {number} creditLimit - New credit limit
   * @param {string} updatedBy - Staff ID
   * @returns {Promise<Object>} Updated customer
   */
  static async updateCreditLimit(customerId, creditLimit, updatedBy) {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    const oldLimit = customer.creditLimit;

    customer.creditLimit = creditLimit;
    customer.updatedBy = updatedBy;
    await customer.save();

    // Notify customer
    await NotificationService.sendNotification({
      recipient: customer.user,
      type: 'credit_limit_updated',
      title: 'Credit Limit Updated',
      message: `Your credit limit has been updated to ₹${creditLimit}`,
      entityType: 'customer',
      entityId: customer._id,
      channels: ['in-app']
    });

    // Audit log
    await AuditLog.create({
      user: updatedBy,
      action: 'UPDATE_CREDIT_LIMIT',
      entityType: 'customer',
      entityId: customer._id,
      changes: {
        before: { creditLimit: oldLimit },
        after: { creditLimit }
      }
    });

    return customer;
  }

  /**
   * Update customer outstanding amount
   * @param {string} customerId - Customer ID
   * @param {number} amount - Amount to add/subtract
   * @param {string} operation - 'add' or 'subtract'
   * @returns {Promise<Object>} Updated customer
   */
  static async updateOutstanding(customerId, amount, operation = 'add') {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    if (operation === 'add') {
      customer.outstandingAmount += amount;
    } else if (operation === 'subtract') {
      customer.outstandingAmount = Math.max(0, customer.outstandingAmount - amount);
    }

    await customer.save();

    return customer;
  }

  /**
   * Update customer business metrics
   * @param {string} customerId - Customer ID
   * @param {Object} metrics - Metrics to update
   * @returns {Promise<Object>} Updated customer
   */
  static async updateMetrics(customerId, metrics) {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    if (metrics.totalBookings !== undefined) {
      customer.businessMetrics.totalBookings = metrics.totalBookings;
    }
    if (metrics.completedBookings !== undefined) {
      customer.businessMetrics.completedBookings = metrics.completedBookings;
    }
    if (metrics.cancelledBookings !== undefined) {
      customer.businessMetrics.cancelledBookings = metrics.cancelledBookings;
    }
    if (metrics.totalSpent !== undefined) {
      customer.businessMetrics.totalSpent = metrics.totalSpent;
    }

    await customer.save();

    return customer;
  }

  /**
   * Add rating to customer
   * @param {string} customerId - Customer ID
   * @param {number} rating - Rating (1-5)
   * @returns {Promise<Object>} Updated customer
   */
  static async addRating(customerId, rating) {
    if (rating < 1 || rating > 5) {
      throw new ApiError(400, 'Rating must be between 1 and 5');
    }

    const customer = await Customer.findById(customerId);
    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    await customer.updateRating(rating);

    return customer;
  }

  /**
   * Verify customer
   * @param {string} customerId - Customer ID
   * @param {string} verifiedBy - Staff ID
   * @returns {Promise<Object>} Updated customer
   */
  static async verifyCustomer(customerId, verifiedBy) {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    customer.isVerified = true;
    customer.verifiedAt = new Date();
    customer.updatedBy = verifiedBy;
    await customer.save();

    // Update user status
    await User.findByIdAndUpdate(customer.user, { status: 'active' });

    // Audit log
    await AuditLog.create({
      user: verifiedBy,
      action: 'VERIFY_CUSTOMER',
      entityType: 'customer',
      entityId: customer._id,
      changes: {
        before: { isVerified: false },
        after: { isVerified: true }
      }
    });

    // Notify customer
    await NotificationService.sendNotification({
      recipient: customer.user,
      type: 'customer_verified',
      title: 'Profile Verified',
      message: 'Your profile has been verified. You can now create bookings.',
      entityType: 'customer',
      entityId: customer._id,
      channels: ['push', 'sms', 'in-app']
    });

    return customer;
  }

  /**
   * Assign account manager
   * @param {string} customerId - Customer ID
   * @param {string} staffId - Staff ID
   * @param {string} assignedBy - User ID
   * @returns {Promise<Object>} Updated customer
   */
  static async assignAccountManager(customerId, staffId, assignedBy) {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    customer.accountManager = staffId;
    customer.updatedBy = assignedBy;
    await customer.save();

    return customer;
  }

  /**
   * Get customer dashboard stats
   * @param {string} customerId - Customer ID
   * @returns {Promise<Object>} Dashboard stats
   */
  static async getDashboardStats(customerId) {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    // Get booking stats
    const bookingStats = await Booking.aggregate([
      { $match: { customer: customer.user, isDeleted: false } },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);

    const statusCounts = {};
    bookingStats.forEach(stat => {
      statusCounts[stat._id] = stat.count;
    });

    // Get recent bookings
    const recentBookings = await Booking.find({
      customer: customer.user,
      isDeleted: false
    })
      .sort({ createdAt: -1 })
      .limit(5)
      .select('bookingId status pickup drop loadDateTime');

    // Get saved routes
    const savedRoutes = await Route.find({
      customer: customerId,
      isDeleted: false
    })
      .sort({ usageCount: -1 })
      .limit(5);

    return {
      customer: {
        companyName: customer.companyName,
        rating: customer.businessMetrics.rating,
        creditLimit: customer.creditLimit,
        availableCredit: customer.availableCredit,
        outstandingAmount: customer.outstandingAmount
      },
      bookings: {
        total: customer.businessMetrics.totalBookings,
        completed: customer.businessMetrics.completedBookings,
        cancelled: customer.businessMetrics.cancelledBookings,
        byStatus: statusCounts
      },
      spending: {
        total: customer.businessMetrics.totalSpent,
        average: customer.businessMetrics.totalBookings > 0
          ? customer.businessMetrics.totalSpent / customer.businessMetrics.totalBookings
          : 0
      },
      recentBookings,
      savedRoutes
    };
  }

  /**
   * Get customer booking history
   * @param {string} customerId - Customer ID
   * @param {Object} filters - Filter options
   * @param {Object} pagination - Pagination options
   * @returns {Promise<Object>} Booking history
   */
  static async getBookingHistory(customerId, filters = {}, pagination = {}) {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    const query = {
      customer: customer._id,
      isDeleted: false
    };

    if (filters.status) {
      // Map customer-facing status labels to internal DB statuses
      const CUSTOMER_STATUS_MAP = {
        'in-transit': ['driver-en-route', 'reached-pickup', 'loaded', 'in-transit', 'reached-destination', 'unloading'],
        'delivered':  ['delivered', 'pod-received', 'closed']
      };
      const rawStatuses = Array.isArray(filters.status) ? filters.status : [filters.status];
      const expanded = rawStatuses.flatMap(s => CUSTOMER_STATUS_MAP[s] || [s]);
      query.status = { $in: expanded };
    }
    if (filters.truckType) {
      query.truckTypeNeeded = Array.isArray(filters.truckType) ? { $in: filters.truckType } : filters.truckType;
    }
    if (filters.podPending === true) {
      // Delivered but no POD documents uploaded yet
      query.status = query.status || { $in: ['delivered'] };
      query.$or = [
        { podDocuments: { $exists: false } },
        { podDocuments: { $size: 0 } }
      ];
    } else if (filters.podPending === false) {
      // Has POD documents
      query.podDocuments = { $exists: true, $not: { $size: 0 } };
    }
    if (filters.startDate || filters.endDate) {
      query.loadDate = {};
      if (filters.startDate) query.loadDate.$gte = new Date(filters.startDate);
      if (filters.endDate) query.loadDate.$lte = new Date(filters.endDate);
    }

    const result = await Booking.paginate(query, {
      page: pagination.page || 1,
      limit: pagination.limit || 20,
      sort: pagination.sort || { createdAt: -1 },
      populate: [
        { path: 'driver', select: 'name phone' },
        { path: 'vehicle', select: 'vehicleNumber truckType' }
      ]
    });

    return result;
  }

  /**
   * Get customer bank accounts
   */
  static async getBankAccounts(userId) {
    const customer = await Customer.findOne({ user: userId, isDeleted: false });
    if (!customer) throw new ApiError(404, 'Customer not found');
    return customer.bankDetails || [];
  }

  /**
   * Add bank account to customer
   */
  static async addBankAccount(userId, data) {
    const customer = await Customer.findOne({ user: userId, isDeleted: false });
    if (!customer) throw new ApiError(404, 'Customer not found');

    // If this is marked primary, unset others
    if (data.isPrimary) {
      customer.bankDetails.forEach(acc => { acc.isPrimary = false; });
    }

    // If this is the first account, make it primary
    if (customer.bankDetails.length === 0) {
      data.isPrimary = true;
    }

    customer.bankDetails.push(data);
    await customer.save();

    return customer.bankDetails[customer.bankDetails.length - 1];
  }

  /**
   * Update a specific bank account
   */
  static async updateBankAccount(userId, accountId, data) {
    const customer = await Customer.findOne({ user: userId, isDeleted: false });
    if (!customer) throw new ApiError(404, 'Customer not found');

    const account = customer.bankDetails.id(accountId);
    if (!account) throw new ApiError(404, 'Bank account not found');

    // If setting this as primary, unset others
    if (data.isPrimary) {
      customer.bankDetails.forEach(acc => { acc.isPrimary = false; });
    }

    Object.assign(account, data);
    await customer.save();

    return account;
  }

  /**
   * Remove a bank account
   */
  static async removeBankAccount(userId, accountId) {
    const customer = await Customer.findOne({ user: userId, isDeleted: false });
    if (!customer) throw new ApiError(404, 'Customer not found');

    const account = customer.bankDetails.id(accountId);
    if (!account) throw new ApiError(404, 'Bank account not found');

    const wasPrimary = account.isPrimary;
    customer.bankDetails.pull(accountId);

    // If removed account was primary, promote the first remaining
    if (wasPrimary && customer.bankDetails.length > 0) {
      customer.bankDetails[0].isPrimary = true;
    }

    await customer.save();
    return { message: 'Bank account removed successfully' };
  }

  /**
   * Set a bank account as primary
   */
  static async setPrimaryBankAccount(userId, accountId) {
    const customer = await Customer.findOne({ user: userId, isDeleted: false });
    if (!customer) throw new ApiError(404, 'Customer not found');

    const account = customer.bankDetails.id(accountId);
    if (!account) throw new ApiError(404, 'Bank account not found');

    customer.bankDetails.forEach(acc => { acc.isPrimary = false; });
    account.isPrimary = true;
    await customer.save();

    return account;
  }

  /**
   * Soft delete customer
   * @param {string} customerId - Customer ID
   * @param {string} deletedBy - User ID
   * @returns {Promise<Object>} Deleted customer
   */
  static async deleteCustomer(customerId, deletedBy) {
    const customer = await Customer.findById(customerId);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    // Check for active bookings
    const activeBookings = await Booking.countDocuments({
      customer: customer.user,
      status: { $nin: ['delivered', 'pod-received', 'closed', 'cancelled'] },
      isDeleted: false
    });

    if (activeBookings > 0) {
      throw new ApiError(400, 'Cannot delete customer with active bookings');
    }

    await customer.softDelete(deletedBy);

    // Audit log
    await AuditLog.create({
      user: deletedBy,
      action: 'DELETE_CUSTOMER',
      entityType: 'customer',
      entityId: customer._id,
      changes: {
        before: withoutPanVerification(customer.toObject()),
        after: { isDeleted: true }
      }
    });

    return customer;
  }
}

export default CustomerService;
