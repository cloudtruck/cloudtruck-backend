import express from 'express';
import * as organizationController from '../controllers/organization.controller.js';
import { getAddresses, addAddress, updateAddress, deleteAddress, setPrimaryAddress } from '../controllers/organization.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { isSuperAdmin } from '../middlewares/roleCheck.middleware.js';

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
  organizationController.updateSettings
);

router.patch(
  '/settings/company',
  requirePermission('staff', 'manage'),
  organizationController.updateCompanyInfo
);

router.patch(
  '/settings/bank',
  requirePermission('staff', 'manage'),
  organizationController.updateBankDetails
);

router.patch(
  '/settings/booking-config',
  requirePermission('staff', 'manage'),
  organizationController.updateBookingConfig
);

router.patch(
  '/settings/operational',
  requirePermission('staff', 'manage'),
  organizationController.updateOperationalSettings
);

router.patch(
  '/settings/notifications',
  requirePermission('staff', 'manage'),
  organizationController.updateNotificationSettings
);

router.patch(
  '/settings/tax',
  requirePermission('staff', 'manage'),
  organizationController.updateTaxSettings
);

router.patch(
  '/settings/deletion-policy',
  isSuperAdmin,
  organizationController.updateDeletionPolicy
);

// Address routes
router.get('/addresses', checkRole('staff', 'internal', 'super-admin'), getAddresses);
router.post('/addresses', isSuperAdmin, addAddress);
router.patch('/addresses/:addressId', isSuperAdmin, updateAddress);
router.delete('/addresses/:addressId', isSuperAdmin, deleteAddress);
router.patch('/addresses/:addressId/primary', isSuperAdmin, setPrimaryAddress);

export default router;
