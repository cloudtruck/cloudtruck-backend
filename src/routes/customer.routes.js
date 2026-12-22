import express from 'express';
import * as customerController from '../controllers/customer.controller.js';

import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import { requireDeleteApproval } from '../middlewares/requireDeleteApproval.js';
import { panVerifyLimiter } from '../middlewares/rateLimiter.middleware.js';
import {
  createCustomerSchema,
  getCustomersQuerySchema,
  customerIdParamSchema,
  updateCustomerSchema,
  updateMyGstSchema,
  verifyMyPanSchema,
  updateCreditLimitSchema,
  assignAccountManagerSchema,
  getBookingHistoryQuerySchema,
  addBankAccountSchema,
  updateBankAccountSchema,
  bankAccountIdParamSchema,
  myLocationIdParamSchema,
  locationIdParamSchema,
  addMyLocationSchema,
  addCustomerLocationSchema,
  addCustomerChargeSchema,
  chargeIdParamSchema,
  addCustomerCommentSchema
} from '../validators/customer.validator.js';

const router = express.Router();

// Customer self-service routes
router.post('/', verifyJWT, checkRole('customer', 'staff', 'internal', 'super-admin'), validate(createCustomerSchema), customerController.createCustomer);
router.get('/my-profile', verifyJWT, checkRole('customer'), customerController.getMyProfile);
router.get('/my-dashboard', verifyJWT, checkRole('customer'), customerController.getMyDashboard);
router.get('/my-bookings', verifyJWT, checkRole('customer'), validate(getBookingHistoryQuerySchema), customerController.getMyBookingHistory);
router.patch('/my-gst', verifyJWT, checkRole('customer'), validate(updateMyGstSchema), customerController.updateMyGst);
// Must stay above POST /:id/verify, which would otherwise match "my-pan" as an id
router.post('/my-pan/verify', verifyJWT, checkRole('customer'), validate(verifyMyPanSchema), panVerifyLimiter, customerController.verifyMyPan);

// Customer self-service address book
router.get('/my-locations', verifyJWT, checkRole('customer'), customerController.getMyLocations);
router.post('/my-locations', verifyJWT, checkRole('customer'), validate(addMyLocationSchema), customerController.addMyLocation);
router.delete('/my-locations/:locId', verifyJWT, checkRole('customer'), validate(myLocationIdParamSchema), customerController.removeMyLocation);

// Customer bank account routes
router.get('/my-bank-accounts', verifyJWT, checkRole('customer'), customerController.getMyBankAccounts);
router.post('/my-bank-accounts', verifyJWT, checkRole('customer'), validate(addBankAccountSchema), customerController.addBankAccount);
router.patch('/my-bank-accounts/:accountId', verifyJWT, checkRole('customer'), validate(updateBankAccountSchema), customerController.updateBankAccount);
router.delete('/my-bank-accounts/:accountId', verifyJWT, checkRole('customer'), validate(bankAccountIdParamSchema), customerController.removeBankAccount);
router.patch('/my-bank-accounts/:accountId/primary', verifyJWT, checkRole('customer'), validate(bankAccountIdParamSchema), customerController.setPrimaryBankAccount);
router.get('/deposit-bank-details', verifyJWT, checkRole('customer', 'staff', 'internal', 'super-admin'), customerController.getDepositBankDetails);

// Staff/Admin routes - list and view
router.get('/', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'read'), validate(getCustomersQuerySchema), customerController.getAllCustomers);

// Sub-resource routes — must come BEFORE /:id to avoid path collisions
router.post('/:id/locations', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'create'), validate(addCustomerLocationSchema), customerController.addLocation);
router.delete('/:id/locations/:locId', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'delete'), validate(locationIdParamSchema), customerController.removeLocation);
router.post('/:id/charges', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'create'), validate(addCustomerChargeSchema), customerController.addCharge);
router.delete('/:id/charges/:chargeId', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'delete'), validate(chargeIdParamSchema), customerController.removeCharge);
router.post('/:id/comments', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'create'), validate(addCustomerCommentSchema), customerController.addComment);
router.get('/:id/comments', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'read'), validate(customerIdParamSchema), customerController.getComments);

router.get('/:id', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'read'), validate(customerIdParamSchema), customerController.getCustomerById);
router.get('/:id/dashboard', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'read'), validate(customerIdParamSchema), customerController.getDashboardStats);
router.get('/:id/bookings', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'read'), validate(customerIdParamSchema), validate(getBookingHistoryQuerySchema), customerController.getBookingHistory);

// Staff/Admin routes - update
router.patch('/:id', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'update'), validate(updateCustomerSchema), customerController.updateCustomer);
router.patch('/:id/credit-limit', verifyJWT, checkRole('internal', 'super-admin'), requirePermission('customer', 'update'), validate(updateCreditLimitSchema), customerController.updateCreditLimit);

// Staff/Admin routes - management
router.post('/:id/verify', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'approve'), validate(customerIdParamSchema), customerController.verifyCustomer);
router.patch('/:id/approve', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'approve'), validate(customerIdParamSchema), customerController.verifyCustomer);
router.post('/:id/assign-manager', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('customer', 'update'), validate(assignAccountManagerSchema), customerController.assignAccountManager);

// Admin only - delete (staff role requires approval from internal/super-admin)
router.delete('/:id', verifyJWT, checkRole('super-admin', 'internal', 'staff'), requirePermission('customer', 'delete'), validate(customerIdParamSchema), requireDeleteApproval('customer', 'Customer'), customerController.deleteCustomer);

export default router;
