import express from 'express';
import * as authController from '../controllers/auth.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { isSuperAdmin } from '../middlewares/roleCheck.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { authLimiter, refreshLimiter, otpLimiter, otpVerifyLimiter, pinLoginLimiter, pinStatusLimiter } from '../middlewares/rateLimiter.middleware.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  sendOTPSchema,
  verifyOTPSchema,
  pinStatusSchema,
  pinLoginSchema,
  setPinSchema,
  changePinSchema,
  resetPinSchema,
  staffLoginSchema,
  registerStaffSchema,
  refreshTokenSchema,
  changePasswordSchema,
  resetPasswordSchema,
  consumePasswordResetSchema,
  updateLanguageSchema,
  updateFcmTokenSchema,
  userIdParamSchema
} from '../validators/auth.validator.js';

const router = express.Router();

// Public routes
router.post('/otp/send', otpLimiter, validate(sendOTPSchema), authController.sendOTP);
router.post('/otp/resend', otpLimiter, validate(sendOTPSchema), authController.resendOTP);
router.post('/otp/verify', otpVerifyLimiter, validate(verifyOTPSchema), authController.verifyOTP);
router.post('/pin/status', pinStatusLimiter, validate(pinStatusSchema), authController.pinStatus);
router.post('/pin/login', pinLoginLimiter, validate(pinLoginSchema), authController.pinLogin);
router.post('/pin/reset', otpVerifyLimiter, validate(resetPinSchema), authController.resetPin);
router.post('/login/staff', authLimiter, validate(staffLoginSchema), authController.staffLogin);
router.post('/refresh-token', refreshLimiter, validate(refreshTokenSchema), authController.refreshAccessToken);
router.post('/reset-password', authLimiter, validate(resetPasswordSchema), authController.resetPassword);
router.post('/reset-password/consume', authLimiter, validate(consumePasswordResetSchema), authController.consumePasswordReset);

// Protected routes
router.post('/logout', verifyJWT, authController.logout);
router.post('/logout-all', verifyJWT, authController.logoutAllDevices);
router.post('/change-password', verifyJWT, validate(changePasswordSchema), authController.changePassword);
router.post('/pin/set', verifyJWT, validate(setPinSchema), authController.setPin);
router.post('/pin/change', verifyJWT, validate(changePinSchema), authController.changePin);
router.get('/me', verifyJWT, authController.getCurrentUser);
router.patch('/language', verifyJWT, validate(updateLanguageSchema), authController.updateLanguage);
router.patch('/fcm-token', verifyJWT, validate(updateFcmTokenSchema), authController.updateFcmToken);

// Staff/Admin only routes
router.post(
  '/register/staff',
  verifyJWT,
  isSuperAdmin,
  validate(registerStaffSchema),
  authController.registerStaff
);

router.post(
  '/verify/:userId',
  verifyJWT,
  checkRole('staff', 'internal', 'super-admin'),
  validate(userIdParamSchema),
  authController.verifyUser
);

router.post(
  '/block/:userId',
  verifyJWT,
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('staff', 'manage'),
  validate(userIdParamSchema),
  authController.blockUser
);

router.post(
  '/unblock/:userId',
  verifyJWT,
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('staff', 'manage'),
  validate(userIdParamSchema),
  authController.unblockUser
);

export default router;
