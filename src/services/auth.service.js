import mongoose from 'mongoose';
import User from '../models/user.model.js';
import Customer from '../models/customer.model.js';
import Driver from '../models/driver.model.js';
import Supplier from '../models/supplier.model.js';
import Staff from '../models/staff.model.js';
import Permission from '../models/permission.model.js';
import RefreshToken from '../models/refreshToken.model.js';
import ApiError from '../utils/ApiError.js';
import { normalizePhone } from '../utils/phone.js';
import logger from '../utils/logger.js';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';

dotenv.config();
/**
 * Authentication Service
 * Handles user authentication, registration, and token management
 */
class AuthService {
  /**
   * Helper to calculate expiry date from string (e.g. '7d', '15m')
   * @param {string} expiryString
   * @returns {Date}
   */
  static getExpiryDate(expiryString) {
    const unit = expiryString.slice(-1);
    const value = parseInt(expiryString.slice(0, -1));
    const now = new Date();
    
    if (isNaN(value)) return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    switch(unit) {
      case 'd': return new Date(now.getTime() + value * 24 * 60 * 60 * 1000);
      case 'h': return new Date(now.getTime() + value * 60 * 60 * 1000);
      case 'm': return new Date(now.getTime() + value * 60 * 1000);
      case 's': return new Date(now.getTime() + value * 1000);
      default: return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    }
  }

  /**
   * Mobile Login after OTP Verification
   * @param {string} phone - Verified phone number
   * @param {string} role - User role (customer/driver)
   * @param {Object} deviceInfo - Device information
   * @returns {Promise<Object>} User and tokens
   */
  static async mobileLogin(phone, role, deviceInfo = {}) {
    try {
      if (!phone) {
        throw new ApiError(400, 'Phone number is required');
      }

      phone = normalizePhone(phone);

      // Find or create user (identity is phone + role)
      let user = await User.findOne({ phone, role, isDeleted: false }).select('+pin');
      let created = false;

      if (!user) {
        // Create new user
        try {
          user = await User.create({
            phone,
            role,
            status: 'pending-verification',
            fcmToken: deviceInfo.fcmToken
          });
          created = true;
        } catch (err) {
          if (err?.code !== 11000) throw err;
          // Concurrent create for the same (phone, role): continue as login if it now exists
          user = await User.findOne({ phone, role, isDeleted: false }).select('+pin');
          if (!user) {
            throw new ApiError(409, 'An account with this phone number and role already exists');
          }
        }
      }

      if (created) {
        // Create corresponding profile based on role
        if (role === 'customer') {
          await Customer.create({
            user: user._id,
            companyName: 'New Customer', // Placeholder
            createdBy: user._id
          });
        } else if (role === 'driver') {
          await Driver.create({
            user: user._id,
            name: 'New Driver', // Placeholder
            licenseNumber: `PENDING_${user._id}`,
            createdBy: user._id
          });
        } else if (role === 'supplier') {
          await Supplier.create({
            user: user._id,
            supplierType: 'company',
            displayName: 'New Fleet Owner',
            phone,
            createdBy: user._id
          });
        }
      } else {
        // Check if account is locked
        if (user.isLocked) {
          throw new ApiError(403, 'Account locked due to multiple failed login attempts');
        }

        // Ensure profile exists for existing users (guards against orphaned User records)
        if (role === 'customer') {
          const existingCustomer = await Customer.findOne({ user: user._id });
          if (!existingCustomer) {
            await Customer.create({ user: user._id, companyName: 'New Customer', createdBy: user._id });
          }
        } else if (role === 'driver') {
          const existingDriver = await Driver.findOne({ user: user._id });
          if (!existingDriver) {
            await Driver.create({ user: user._id, name: 'New Driver', licenseNumber: `PENDING_${user._id}`, createdBy: user._id });
          }
        } else if (role === 'supplier') {
          const existingSupplier = await Supplier.findOne({ user: user._id });
          if (!existingSupplier) {
            await Supplier.create({
              user: user._id,
              supplierType: 'company',
              displayName: 'New Fleet Owner',
              phone: user.phone,
              createdBy: user._id
            });
          }
        }

        // Update FCM token if provided
        if (deviceInfo.fcmToken && user.fcmToken !== deviceInfo.fcmToken) {
          user.fcmToken = deviceInfo.fcmToken;
        }

        // Update last login
        user.lastLogin = new Date();
        user.sessionMeta = {
          deviceModel: deviceInfo.deviceModel,
          lastIp: deviceInfo.ipAddress
        };
        await user.save();
      }

      // A device token belongs to one role at a time: clear it from this phone's other roles
      if (deviceInfo.fcmToken) {
        await User.updateMany(
          { phone, role: { $ne: role }, isDeleted: false, fcmToken: deviceInfo.fcmToken },
          { $unset: { fcmToken: 1 } }
        );
      }

      return await this.issueSession(user, deviceInfo);
    } catch (error) {
      throw error;
    }
  }

  /**
   * Mint tokens for an authenticated user and return the safe user object.
   * `hasPin` tells clients whether to prompt for PIN setup after OTP login.
   */
  static async issueSession(user, deviceInfo = {}) {
    const accessToken = user.generateAccessToken();
    const refreshToken = user.generateRefreshToken();

    const tokenHash = crypto
      .createHash('sha256')
      .update(refreshToken)
      .digest('hex');

    await RefreshToken.create({
      user: user._id,
      tokenHash,
      deviceInfo: {
        model: deviceInfo.deviceModel,
        os: deviceInfo.os,
        appVersion: deviceInfo.appVersion
      },
      ipAddress: deviceInfo.ipAddress,
      expiresAt: this.getExpiryDate(process.env.REFRESH_TOKEN_EXPIRY || '30d')
    });

    const userObject = user.toObject();
    delete userObject.password;
    delete userObject.pin;
    userObject.hasPin = !!user.pin;

    return {
      user: userObject,
      accessToken,
      refreshToken
    };
  }

  /**
   * Whether a non-deleted (phone, role) account has a PIN. Unknown numbers return
   * false, so callers cannot tell them apart from known numbers without a PIN.
   */
  static async hasPin(phone, role) {
    const user = await User.findOne({ phone: normalizePhone(phone), role, isDeleted: false }).select('+pin');
    return !!user?.pin;
  }

  /**
   * Mobile Login with phone + 4-digit PIN
   */
  static async pinLogin(phone, role, pin, deviceInfo = {}) {
    if (!phone || !pin) {
      throw new ApiError(400, 'Phone number and PIN are required');
    }

    phone = normalizePhone(phone);
    const user = await User.findOne({ phone, role, isDeleted: false }).select('+pin');

    if (!user || !user.pin) {
      throw new ApiError(401, 'Incorrect phone number or PIN');
    }

    this.assertUserCanAuthenticate(user);

    const isValid = await user.comparePin(pin);
    if (!isValid) {
      await user.incLoginAttempts();
      throw new ApiError(401, 'Incorrect phone number or PIN');
    }

    await user.resetLoginAttempts();

    if (deviceInfo.fcmToken && user.fcmToken !== deviceInfo.fcmToken) {
      user.fcmToken = deviceInfo.fcmToken;
    }
    user.lastLogin = new Date();
    user.sessionMeta = {
      deviceModel: deviceInfo.deviceModel,
      lastIp: deviceInfo.ipAddress
    };
    await user.save();

    if (deviceInfo.fcmToken) {
      await User.updateMany(
        { phone, role: { $ne: role }, isDeleted: false, fcmToken: deviceInfo.fcmToken },
        { $unset: { fcmToken: 1 } }
      );
    }

    return this.issueSession(user, deviceInfo);
  }

  /**
   * Set the first PIN (after OTP login). Refuses to overwrite an existing PIN.
   */
  static async setPin(userId, pin) {
    const user = await User.findById(userId).select('+pin');
    if (!user || user.isDeleted) {
      throw new ApiError(404, 'User not found');
    }
    if (user.pin) {
      throw new ApiError(400, 'PIN is already set for this account');
    }

    user.pin = pin;
    await user.save();
    await user.resetLoginAttempts();

    return { hasPin: true };
  }

  /**
   * Change PIN from Settings. Requires the current PIN; revokes other sessions.
   */
  static async changePin(userId, currentPin, newPin) {
    const user = await User.findById(userId).select('+pin');
    if (!user || user.isDeleted) {
      throw new ApiError(404, 'User not found');
    }
    if (user.isLocked) {
      throw new ApiError(403, 'Account locked due to multiple failed login attempts');
    }
    if (!user.pin) {
      throw new ApiError(400, 'No PIN is set for this account');
    }

    const isValid = await user.comparePin(currentPin);
    if (!isValid) {
      await user.incLoginAttempts();
      throw new ApiError(401, 'Current PIN is incorrect');
    }

    user.pin = newPin;
    await user.save();
    await user.resetLoginAttempts();

    // Same policy as password change: a credential change signs out other sessions.
    await this.logoutAllDevices(userId);

    return { hasPin: true };
  }

  /**
   * Forgot PIN: OTP was already verified by the caller. Log the user in and set
   * the new PIN in one step.
   */
  static async resetPinAfterOtp(phone, role, newPin, deviceInfo = {}) {
    const result = await this.mobileLogin(phone, role, deviceInfo);

    const user = await User.findById(result.user._id).select('+pin');
    if (!user) {
      throw new ApiError(404, 'User not found');
    }

    user.pin = newPin;
    await user.save();
    await user.resetLoginAttempts();

    result.user.hasPin = true;
    return result;
  }

  /**
   * Return the current user with the non-sensitive `hasPin` flag.
   */
  static async getUserProfile(userId) {
    const user = await User.findById(userId).select('+pin');
    if (!user) {
      throw new ApiError(404, 'User not found');
    }
    const userObject = user.toObject();
    delete userObject.password;
    delete userObject.pin;
    userObject.hasPin = !!user.pin;
    return userObject;
  }

  /**
   * Staff Login with Email/Password
   * @param {string} email - Staff email
   * @param {string} password - Staff password
   * @param {Object} deviceInfo - Device information
   * @returns {Promise<Object>} User and tokens
   */
  static assertUserCanAuthenticate(user) {
    if (!user || user.isDeleted) {
      throw new ApiError(401, 'Invalid token - User not found');
    }

    if (user.status === 'blocked') {
      throw new ApiError(403, 'Account blocked - Please contact support');
    }

    if (user.status === 'inactive') {
      throw new ApiError(403, 'Account inactive - Please contact support');
    }

    if (user.isLocked) {
      throw new ApiError(403, 'Account locked due to multiple failed login attempts');
    }
  }

  static async staffLogin(email, password, deviceInfo = {}) {
    // Find user by email
    const user = await User.findOne({
      email,
      role: { $in: ['staff', 'internal', 'super-admin'] },
      isDeleted: false
    }).select('+password');

    if (!user) {
      throw new ApiError(401, 'Invalid email or password');
    }

    this.assertUserCanAuthenticate(user);

    // Verify password
    const isPasswordValid = await user.comparePassword(password);

    if (!isPasswordValid) {
      // Increment login attempts
      await user.incLoginAttempts();
      throw new ApiError(401, 'Invalid email or password');
    }

    // Reset login attempts on successful login
    await user.resetLoginAttempts();

    // Update last login
    user.lastLogin = new Date();
    user.sessionMeta = {
      deviceModel: deviceInfo.deviceModel,
      lastIp: deviceInfo.ipAddress
    };
    await user.save();

    // Generate tokens
    const accessToken = user.generateAccessToken();
    const refreshToken = user.generateRefreshToken();

    // Store refresh token hash
    const tokenHash = crypto
      .createHash('sha256')
      .update(refreshToken)
      .digest('hex');

    await RefreshToken.create({
      user: user._id,
      tokenHash,
      deviceInfo: {
        model: deviceInfo.deviceModel,
        os: deviceInfo.os,
        appVersion: deviceInfo.appVersion
      },
      ipAddress: deviceInfo.ipAddress,
      expiresAt: this.getExpiryDate(process.env.REFRESH_TOKEN_EXPIRY || '30d')
    });

    // Remove sensitive data
    const userObject = user.toObject();
    delete userObject.password;

    return {
      user: userObject,
      accessToken,
      refreshToken
    };
  }

  /**
   * Register Staff/Internal User
   * @param {Object} data - User data
   * @param {string} createdBy - ID of user creating this account
   * @returns {Promise<Object>} Created user
   */
  static async registerStaff(data, createdBy) {
    const {
      email,
      phone,
      password,
      role,
      name,
      department,
      title,
      reportingManager,
      workingHours,
      permissions
    } = data;

    // Validate role
    if (!['staff', 'internal'].includes(role)) {
      throw new ApiError(400, 'Invalid role for staff registration');
    }

    const session = await mongoose.startSession();
    let userObject;

    try {
      await session.withTransaction(async () => {
        // Check if email already exists
        if (email) {
          const existingUser = await User.findOne({ email, isDeleted: false }).session(session);
          if (existingUser) {
            throw new ApiError(400, 'Email already registered');
          }
        }

        // Check if phone number already exists (Global unique check)
        if (phone) {
          const normalizedPhone = normalizePhone(phone);
          const existingPhoneUser = await User.findOne({ phone: normalizedPhone, isDeleted: false }).session(session);
          if (existingPhoneUser) {
            throw new ApiError(400, `Phone number already registered with role (${existingPhoneUser.role})`);
          }
        }

        // Verify reporting manager if provided
        if (reportingManager) {
          const manager = await Staff.findById(reportingManager).session(session);
          if (!manager || manager.isDeleted) {
            throw new ApiError(404, 'Reporting manager not found');
          }
        }

        // Verify permissions if provided
        if (permissions && permissions.length > 0) {
          const validPermissions = await Permission.find({
            _id: { $in: permissions },
            isDeleted: false
          }).session(session);
          if (validPermissions.length !== permissions.length) {
            throw new ApiError(400, 'One or more invalid permissions');
          }
        }

        // Create user
        const [user] = await User.create([{
          email,
          phone,
          password,
          role,
          status: 'active',
          createdBy
        }], { session });

        // Create staff profile
        await Staff.create([{
          user: user._id,
          name,
          department,
          title,
          reportingManager,
          workingHours,
          permissions: permissions || [],
          isActive: true,
          createdBy
        }], { session });

        // Remove sensitive data
        userObject = user.toObject();
        delete userObject.password;
      });
    } finally {
      await session.endSession();
    }

    return userObject;
  }

  /**
   * Refresh Access Token with Rotation and Reuse Detection
   * @param {string} refreshToken - Refresh token
   * @returns {Promise<Object>} New access and refresh tokens
   */
  static async refreshAccessToken(refreshToken) {
    if (!refreshToken) {
      throw new ApiError(401, 'Refresh token required');
    }

    try {
      // Verify refresh token using JWT (not Firebase)
      const decoded = jwt.verify(refreshToken, process.env.REFRESH_TOKEN_SECRET);

      // Hash the refresh token to find it in DB
      const tokenHash = crypto
        .createHash('sha256')
        .update(refreshToken)
        .digest('hex');

      // Atomically claim the refresh token so it cannot be rotated twice.
      const storedToken = await RefreshToken.findOneAndUpdate(
        {
          user: decoded._id,
          tokenHash,
          isRevoked: false,
          expiresAt: { $gt: new Date() },
          revokedReason: { $ne: 'password_reset_pending' }
        },
        {
          $set: {
            isRevoked: true,
            revokedAt: new Date(),
            revokedReason: 'token_refresh_rotation',
            lastUsedAt: new Date()
          }
        },
        { new: false }
      );

      if (!storedToken) {
        const existingToken = await RefreshToken.findOne({ user: decoded._id, tokenHash }).select('+tokenHash');

        if (!existingToken) {
          throw new ApiError(401, 'Invalid refresh token');
        }

        // REUSE DETECTION: If token is already revoked, it might be a stolen token being reused
        if (existingToken.isRevoked) {
          // Revoke ALL tokens for this user as a security measure
          await this.logoutAllDevices(decoded._id);
          throw new ApiError(401, 'Refresh token has been reused. All sessions revoked for security.');
        }

        if (existingToken.expiresAt < new Date()) {
          throw new ApiError(401, 'Refresh token expired');
        }

        throw new ApiError(401, 'Invalid refresh token');
      }

      // Get user
      const user = await User.findById(decoded._id).select('+pin');
      this.assertUserCanAuthenticate(user);

      // Generate new tokens
      const newAccessToken = user.generateAccessToken();
      const newRefreshToken = user.generateRefreshToken();

      // Store new refresh token hash
      const newTokenHash = crypto
        .createHash('sha256')
        .update(newRefreshToken)
        .digest('hex');

      await RefreshToken.create({
        user: user._id,
        tokenHash: newTokenHash,
        deviceInfo: storedToken.deviceInfo,
        ipAddress: storedToken.ipAddress,
        expiresAt: this.getExpiryDate(process.env.REFRESH_TOKEN_EXPIRY || '30d')
      });

      // The admin keeps its access token in memory only, so a page reload restores the
      // session from this response: return the fresh profile, as login does.
      const userObject = user.toJSON();
      userObject.hasPin = !!user.pin;
      return {
        user: userObject,
        accessToken: newAccessToken,
        refreshToken: newRefreshToken
      };
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        throw new ApiError(401, 'Refresh token expired');
      }
      if (error.name === 'JsonWebTokenError') {
        throw new ApiError(401, 'Invalid refresh token');
      }
      throw error;
    }
  }

  /**
   * Logout User
   * @param {string} userId - User ID
   * @param {string} refreshToken - Refresh token to revoke
   * @returns {Promise<void>}
   */
  static async logout(userId, refreshToken) {
    if (refreshToken) {
      // Hash the refresh token
      const tokenHash = crypto
        .createHash('sha256')
        .update(refreshToken)
        .digest('hex');

      // Find and revoke the token
      const storedToken = await RefreshToken.findOne({
        user: userId,
        tokenHash
      });

      if (storedToken) {
        await storedToken.revoke('user_logout');
      }
    }

    // A cleared push token stops notifications reaching a logged-out device
    await User.findByIdAndUpdate(userId, { $unset: { fcmToken: 1 } });
    // Could also add user to a blacklist here if needed
  }

  /**
   * Store the device FCM token on a user. A device token belongs to one user,
   * so it is removed from any other user first.
   * @param {string} userId
   * @param {string} fcmToken
   */
  static async updateFcmToken(userId, fcmToken) {
    await User.updateMany({ _id: { $ne: userId }, fcmToken }, { $unset: { fcmToken: 1 } });
    await User.findByIdAndUpdate(userId, { fcmToken });
  }

  /**
   * Logout from all devices
   * @param {string} userId - User ID
   * @returns {Promise<void>}
   */
  static async logoutAllDevices(userId) {
    // Revoke all refresh tokens for the user
    await RefreshToken.updateMany(
      { user: userId, isRevoked: false },
      {
        $set: {
          isRevoked: true,
          revokedAt: new Date(),
          revokedReason: 'logout_all_devices'
        }
      }
    );
    await User.findByIdAndUpdate(userId, { $unset: { fcmToken: 1 } });
  }

  /**
   * Change Password
   * @param {string} userId - User ID
   * @param {string} currentPassword - Current password
   * @param {string} newPassword - New password
   * @returns {Promise<void>}
   */
  static async changePassword(userId, currentPassword, newPassword) {
    const user = await User.findById(userId).select('+password');

    if (!user) {
      throw new ApiError(404, 'User not found');
    }

    // Verify current password
    const isPasswordValid = await user.comparePassword(currentPassword);
    if (!isPasswordValid) {
      throw new ApiError(401, 'Current password is incorrect');
    }

    // Update password
    user.password = newPassword;
    await user.save();

    // Revoke all existing refresh tokens
    await this.logoutAllDevices(userId);
  }

  /**
   * Issue a single-use, time-limited password reset token.
   * The active password is not changed here.
   * @param {string} email - User email
   * @returns {Promise<Object>} Generic response
   */
  static async resetPassword(email) {
    const genericResponse = {
      message: 'If this email exists, password reset instructions have been sent'
    };

    const user = await User.findOne({
      email,
      role: { $in: ['staff', 'internal', 'super-admin'] },
      isDeleted: false
    });

    if (!user) {
      return genericResponse;
    }

    // Revoke previously issued unused reset tokens for this user.
    await RefreshToken.updateMany(
      { user: user._id, isRevoked: false, revokedReason: 'password_reset_pending' },
      {
        $set: {
          isRevoked: true,
          revokedAt: new Date(),
          revokedReason: 'password_reset_replaced'
        }
      }
    );

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    await RefreshToken.create({
      user: user._id,
      tokenHash,
      deviceInfo: { model: 'PASSWORD_RESET' },
      expiresAt,
      isRevoked: false,
      revokedReason: 'password_reset_pending'
    });

    // TODO: Deliver the reset token via email/SMS. Do not log the raw token.
    logger.info('Password reset token issued', { userId: user._id.toString() });

    return genericResponse;
  }

  /**
   * Consume a password reset token: set the new password, revoke every other
   * session, and mint a fresh one (same shape as staffLogin).
   * The token is claimed atomically so it can be used exactly once.
   * @param {string} rawToken - Reset token delivered to the user out-of-band
   * @param {string} newPassword - New password (plaintext; hashed by User pre-save)
   * @param {Object} [deviceInfo]
   * @returns {Promise<Object>} User and tokens
   */
  static async consumePasswordReset(rawToken, newPassword, deviceInfo = {}) {
    if (!rawToken) {
      throw new ApiError(400, 'Invalid or expired password reset token');
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const now = new Date();

    // Pre-read (unclaimed) to validate the account before burning the token.
    const pending = await RefreshToken.findOne({
      tokenHash,
      isRevoked: false,
      expiresAt: { $gt: now },
      revokedReason: 'password_reset_pending'
    }).select('+tokenHash');
    if (!pending) {
      throw new ApiError(400, 'Invalid or expired password reset token');
    }

    const user = await User.findOne({
      _id: pending.user,
      role: { $in: ['staff', 'internal', 'super-admin'] },
      isDeleted: false
    }).select('+password');
    if (!user) {
      throw new ApiError(400, 'Invalid or expired password reset token');
    }
    if (user.status === 'blocked' || user.status === 'inactive') {
      this.assertUserCanAuthenticate(user);
    }

    // Atomically claim the token so a replay (or a concurrent consume) loses.
    const claimed = await RefreshToken.findOneAndUpdate(
      {
        _id: pending._id,
        tokenHash,
        isRevoked: false,
        expiresAt: { $gt: now },
        revokedReason: 'password_reset_pending'
      },
      {
        $set: {
          isRevoked: true,
          revokedAt: now,
          revokedReason: 'password_reset_consumed',
          lastUsedAt: now
        }
      },
      { new: true }
    );
    if (!claimed) {
      throw new ApiError(400, 'Invalid or expired password reset token');
    }

    // Setting the password re-hashes via the User pre-save hook.
    user.password = newPassword;
    user.lastLogin = new Date();
    user.sessionMeta = {
      deviceModel: deviceInfo.deviceModel,
      lastIp: deviceInfo.ipAddress
    };
    await user.save();
    await user.resetLoginAttempts();

    // A password reset revokes every other session (and any other pending
    // reset tokens issued for this account).
    await this.logoutAllDevices(user._id);

    const accessToken = user.generateAccessToken();
    const refreshToken = user.generateRefreshToken();
    const newTokenHash = crypto
      .createHash('sha256')
      .update(refreshToken)
      .digest('hex');

    await RefreshToken.create({
      user: user._id,
      tokenHash: newTokenHash,
      deviceInfo: {
        model: deviceInfo.deviceModel,
        os: deviceInfo.os,
        appVersion: deviceInfo.appVersion
      },
      ipAddress: deviceInfo.ipAddress,
      expiresAt: this.getExpiryDate(process.env.REFRESH_TOKEN_EXPIRY || '30d')
    });

    const userObject = user.toObject();
    delete userObject.password;

    logger.info('Password reset consumed', { userId: user._id.toString() });

    return {
      user: userObject,
      accessToken,
      refreshToken
    };
  }

  /**
   * Verify User Account
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Updated user
   */
  static async verifyUser(userId) {
    const user = await User.findById(userId);

    if (!user) {
      throw new ApiError(404, 'User not found');
    }

    user.status = 'active';
    await user.save();

    // Update corresponding profile
    if (user.role === 'customer') {
      const customer = await Customer.findOne({ user: userId });
      if (customer) {
        customer.isVerified = true;
        customer.verifiedAt = new Date();
        await customer.save();
      }
    } else if (user.role === 'driver') {
      const driver = await Driver.findOne({ user: userId });
      if (driver) {
        driver.isVerified = true;
        driver.verifiedAt = new Date();
        await driver.save();
      }
    }

    return user.toObject();
  }

  /**
   * Only super-admin may block or unblock staff, internal, super-admin, or supplier accounts.
   * Staff with staff.manage may still block customer and driver accounts.
   * @param {{ role: string }} target - Account being blocked or unblocked
   * @param {{ role: string }} caller - Authenticated user performing the action
   */
  static assertCanManageAccount(target, caller) {
    const protectedRoles = ['staff', 'internal', 'super-admin', 'supplier'];
    if (protectedRoles.includes(target.role) && caller.role !== 'super-admin') {
      throw new ApiError(403, 'Only super-admin can block or unblock staff or supplier accounts');
    }
  }

  /**
   * Block User Account
   * @param {string} userId - User ID to block
   * @param {{ role: string }} caller - Authenticated user performing the action
   * @returns {Promise<Object>} Updated user
   */
  static async blockUser(userId, caller) {
    const user = await User.findById(userId);

    if (!user) {
      throw new ApiError(404, 'User not found');
    }

    this.assertCanManageAccount(user, caller);

    user.status = 'blocked';
    await user.save();

    // Revoke all tokens
    await this.logoutAllDevices(userId);

    return user.toObject();
  }

  /**
   * Unblock User Account
   * @param {string} userId - User ID to unblock
   * @param {{ role: string }} caller - Authenticated user performing the action
   * @returns {Promise<Object>} Updated user
   */
  static async unblockUser(userId, caller) {
    const user = await User.findById(userId);

    if (!user) {
      throw new ApiError(404, 'User not found');
    }

    this.assertCanManageAccount(user, caller);

    user.status = 'active';
    await user.save();

    return user.toObject();
  }
}

export default AuthService;
