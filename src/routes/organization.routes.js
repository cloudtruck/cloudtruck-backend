import express from 'express';
import * as organizationController from '../controllers/organization.controller.js';
import { getAddresses, addAddress, updateAddress, deleteAddress, setPrimaryAddress } from '../controllers/organization.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { isSuperAdmin } from '../middlewares/roleCheck.middleware.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  updateSettingsSchema,
  updateCompanyInfoSchema,
  updateBankDetailsSchema,
  updateBookingConfigSchema,
  updateOperationalSettingsSchema,
  updateNotificationSettingsSchema,
  updateTaxSettingsSchema,
  updateDeletionPolicySchema,
  addressIdParamSchema,
  addAddressSchema,
  updateAddressSchema
} from '../validators/organization.validator.js';

const router = express.Router();

// All routes require authentication
router.use(verifyJWT);

// Get settings (staff can view)
router.get(
  '/settings',
  requirePermission('organization', 'read'),
  organizationController.getSettings
);

// Get next booking number (staff can use)
router.get(
  '/settings/next-booking-number',
  requirePermission('booking', 'create'),
  organizationController.getNextBookingNumber
);

// Super-admin only routes
router.patch(
  '/settings',
  requirePermission('staff', 'manage'),
  validate(updateSettingsSchema),
  organizationController.updateSettings
);

router.patch(
  '/settings/company',
  requirePermission('staff', 'manage'),
  validate(updateCompanyInfoSchema),
  organizationController.updateCompanyInfo
);

router.patch(
  '/settings/bank',
  requirePermission('staff', 'manage'),
  validate(updateBankDetailsSchema),
  organizationController.updateBankDetails
);

router.patch(
  '/settings/booking-config',
  requirePermission('staff', 'manage'),
  validate(updateBookingConfigSchema),
  organizationController.updateBookingConfig
);

router.patch(
  '/settings/operational',
  requirePermission('staff', 'manage'),
  validate(updateOperationalSettingsSchema),
  organizationController.updateOperationalSettings
);

router.patch(
  '/settings/notifications',
  requirePermission('staff', 'manage'),
  validate(updateNotificationSettingsSchema),
  organizationController.updateNotificationSettings
);

router.patch(
  '/settings/tax',
  requirePermission('staff', 'manage'),
  validate(updateTaxSettingsSchema),
  organizationController.updateTaxSettings
);

router.patch(
  '/settings/deletion-policy',
  isSuperAdmin,
  validate(updateDeletionPolicySchema),
  organizationController.updateDeletionPolicy
);

// Address routes
router.get('/addresses', checkRole('staff', 'internal', 'super-admin'), getAddresses);
router.post('/addresses', isSuperAdmin, validate(addAddressSchema), addAddress);
router.patch('/addresses/:addressId', isSuperAdmin, validate(updateAddressSchema), updateAddress);
router.delete('/addresses/:addressId', isSuperAdmin, validate(addressIdParamSchema), deleteAddress);
router.patch('/addresses/:addressId/primary', isSuperAdmin, validate(addressIdParamSchema), setPrimaryAddress);

export default router;
