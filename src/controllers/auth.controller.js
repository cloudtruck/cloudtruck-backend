import AuthService from '../services/auth.service.js';
import * as otpService from '../services/otp.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import ApiResponse from '../utils/ApiResponse.js';
import ApiError from '../utils/ApiError.js';
import jwt from 'jsonwebtoken';
import {
  cookieScopeForRole,
  refreshCookieName,
  setAuthCookies,
  clearAuthCookies
} from '../utils/authCookies.js';

/**
 * Send OTP
 * POST /api/v1/auth/otp/send
 */
export const sendOTP = asyncHandler(async (req, res) => {
  const { phone } = req.body;
  
  const result = await otpService.sendOTP(phone);
  
  return res.status(200).json(
    new ApiResponse(200, { sessionId: result.sessionId }, 'OTP sent successfully')
  );
});

/**
 * Resend OTP
 * POST /api/v1/auth/otp/resend
 */
export const resendOTP = asyncHandler(async (req, res) => {
  const { phone } = req.body;
  
  const result = await otpService.resendOTP(phone);
  
  return res.status(200).json(
    new ApiResponse(200, null, 'OTP resent successfully')
  );
});

/**
 * Verify OTP and Login
 * POST /api/v1/auth/otp/verify
 */
export const verifyOTP = asyncHandler(async (req, res) => {
  const { phone, otp, role, deviceInfo } = req.body;

  const verification = await otpService.verifyOTP(phone, otp);

  if (!verification.success) {
    throw new ApiError(400, verification.message || 'Invalid OTP');
  }

  // If verification successful, perform login
  const result = await AuthService.mobileLogin(phone, role, deviceInfo);

  // Set tokens in cookies (the refresh cookie is scoped per app, see utils/authCookies.js)
  setAuthCookies(res, result, result.user?.role);

  return res.status(200).json(
    new ApiResponse(200, result, 'Login successful')
  );
});

/**
 * Does this phone + role have a PIN? Drives PIN-vs-OTP choice on the phone screen.
 * POST /api/v1/auth/pin/status
 */
export const pinStatus = asyncHandler(async (req, res) => {
  const { phone, role } = req.body;

  const hasPin = await AuthService.hasPin(phone, role);

  return res.status(200).json(
    new ApiResponse(200, { hasPin }, 'PIN status fetched')
  );
});

/**
 * Login with phone + 4-digit PIN
 * POST /api/v1/auth/pin/login
 */
export const pinLogin = asyncHandler(async (req, res) => {
  const { phone, pin, role, deviceInfo } = req.body;

  const result = await AuthService.pinLogin(phone, role, pin, deviceInfo);

  setAuthCookies(res, result, result.user?.role);

  return res.status(200).json(
    new ApiResponse(200, result, 'Login successful')
  );
});

/**
 * Set first PIN (after OTP login)
 * POST /api/v1/auth/pin/set
 */
export const setPin = asyncHandler(async (req, res) => {
  const { pin } = req.body;

  await AuthService.setPin(req.user._id, pin);

  return res.status(200).json(
    new ApiResponse(200, { hasPin: true }, 'PIN set successfully')
  );
});

/**
 * Change PIN (from Settings)
 * POST /api/v1/auth/pin/change
 */
export const changePin = asyncHandler(async (req, res) => {
  const { currentPin, newPin } = req.body;

  await AuthService.changePin(req.user._id, currentPin, newPin);

  return res.status(200).json(
    new ApiResponse(200, { hasPin: true }, 'PIN changed successfully')
  );
});

/**
 * Forgot PIN: verify OTP and set a new PIN
 * POST /api/v1/auth/pin/reset
 */
export const resetPin = asyncHandler(async (req, res) => {
  const { phone, otp, newPin, role, deviceInfo } = req.body;

  const verification = await otpService.verifyOTP(phone, otp);
  if (!verification.success) {
    throw new ApiError(400, verification.message || 'Invalid OTP');
  }

  const result = await AuthService.resetPinAfterOtp(phone, role, newPin, deviceInfo);

  setAuthCookies(res, result, result.user?.role);

  return res.status(200).json(
    new ApiResponse(200, result, 'PIN reset successfully')
  );
});

/**
 * Staff Login with Email/Password
 * POST /api/v1/auth/login/staff
 */
export const staffLogin = asyncHandler(async (req, res) => {
  const { email, password, deviceInfo } = req.body;

  const result = await AuthService.staffLogin(email, password, deviceInfo);

  // Set tokens in cookies (the refresh cookie is scoped per app, see utils/authCookies.js)
  setAuthCookies(res, result, result.user?.role);

  return res.status(200).json(
    new ApiResponse(200, result, 'Login successful')
  );
});

/**
 * Register Staff/Internal User
 * POST /api/v1/auth/register/staff
 */
export const registerStaff = asyncHandler(async (req, res) => {
  const staffData = req.body;
  const createdBy = req.user._id;

  const user = await AuthService.registerStaff(staffData, createdBy);

  return res.status(201).json(
    new ApiResponse(201, user, 'Staff registered successfully')
  );
});

/**
 * Refresh Access Token
 * POST /api/v1/auth/refresh-token
 */
export const refreshAccessToken = asyncHandler(async (req, res) => {
  const { scope } = req.body || {};

  // A web app that sends its scope only ever uses its own scoped cookie: never the legacy shared
  // cookie, another app's cookie or a body token. Mobile apps / old clients send no scope.
  const refreshToken = scope
    ? req.cookies?.[refreshCookieName(scope)]
    : req.cookies?.refreshToken || req.body?.refreshToken;

  const result = await AuthService.refreshAccessToken(refreshToken);

  // Set new tokens in cookies (Rotation); the role comes from the access token we just minted
  const role = jwt.decode(result.accessToken)?.role;
  setAuthCookies(res, result, role);

  return res.status(200).json(
    new ApiResponse(200, result, 'Token refreshed successfully')
  );
});

/**
 * Logout User
 * POST /api/v1/auth/logout
 */
export const logout = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const scope = cookieScopeForRole(req.user.role);
  const refreshToken =
    req.cookies?.[refreshCookieName(scope)] || req.cookies?.refreshToken || req.body.refreshToken;

  await AuthService.logout(userId, refreshToken);

  clearAuthCookies(res, req.user.role);

  return res.status(200).json(
    new ApiResponse(200, null, 'Logout successful')
  );
});

/**
 * Logout from All Devices
 * POST /api/v1/auth/logout-all
 */
export const logoutAllDevices = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  await AuthService.logoutAllDevices(userId);

  clearAuthCookies(res, req.user.role);

  return res.status(200).json(
    new ApiResponse(200, null, 'Logged out from all devices')
  );
});

/**
 * Change Password
 * POST /api/v1/auth/change-password
 */
export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const userId = req.user._id;

  await AuthService.changePassword(userId, currentPassword, newPassword);

  return res.status(200).json(
    new ApiResponse(200, null, 'Password changed successfully')
  );
});

/**
 * Reset Password
 * POST /api/v1/auth/reset-password
 */
export const resetPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  await AuthService.resetPassword(email);

  return res.status(200).json(
    new ApiResponse(200, null, 'Password reset instructions sent')
  );
});

/**
 * Consume Password Reset Token
 * POST /api/v1/auth/reset-password/consume
 */
export const consumePasswordReset = asyncHandler(async (req, res) => {
  const { token, newPassword, deviceInfo } = req.body;

  const result = await AuthService.consumePasswordReset(token, newPassword, deviceInfo);

  setAuthCookies(res, result, result.user?.role);

  return res.status(200).json(
    new ApiResponse(200, result, 'Password reset successfully')
  );
});

/**
 * Verify User Account
 * POST /api/v1/auth/verify/:userId
 */
export const verifyUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await AuthService.verifyUser(userId);

  return res.status(200).json(
    new ApiResponse(200, user, 'User verified successfully')
  );
});

/**
 * Block User Account
 * POST /api/v1/auth/block/:userId
 */
export const blockUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await AuthService.blockUser(userId, req.user);

  return res.status(200).json(
    new ApiResponse(200, user, 'User blocked successfully')
  );
});

/**
 * Unblock User Account
 * POST /api/v1/auth/unblock/:userId
 */
export const unblockUser = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await AuthService.unblockUser(userId, req.user);

  return res.status(200).json(
    new ApiResponse(200, user, 'User unblocked successfully')
  );
});

/**
 * Get Current User
 * GET /api/v1/auth/me
 */
export const getCurrentUser = asyncHandler(async (req, res) => {
  const user = await AuthService.getUserProfile(req.user._id);

  return res.status(200).json(
    new ApiResponse(200, user, 'User fetched successfully')
  );
});

/**
 * Update Language Preference
 * PATCH /api/v1/auth/language
 */
export const updateLanguage = asyncHandler(async (req, res) => {
  const { language } = req.body;

  req.user.preferredLanguage = language;
  await req.user.save();

  return res.status(200).json(
    new ApiResponse(200, { preferredLanguage: language }, 'Language updated successfully')
  );
});

/**
 * Update device FCM push token
 * PATCH /api/v1/auth/fcm-token
 */
export const updateFcmToken = asyncHandler(async (req, res) => {
  await AuthService.updateFcmToken(req.user._id, req.body.fcmToken);

  return res.status(200).json(
    new ApiResponse(200, null, 'FCM token updated successfully')
  );
});
