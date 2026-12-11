import express from 'express';
import * as accountController from '../controllers/account.controller.js';
import { verifyJWT } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { requireDeleteApproval } from '../middlewares/requireDeleteApproval.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  accountIdParamSchema,
  getAccountsQuerySchema,
  createAccountSchema,
  updateAccountSchema
} from '../validators/account.validator.js';

const router = express.Router();

// All routes require authentication
router.use(verifyJWT);

// Get primary account (staff can view)
router.get(
  '/primary',
  requirePermission('organization', 'read'),
  accountController.getPrimaryAccount
);

// Super-admin only routes
router.get(
  '/',
  requirePermission('staff', 'manage'),
  validate(getAccountsQuerySchema),
  accountController.getAccounts
);

router.get(
  '/:id',
  requirePermission('staff', 'manage'),
  validate(accountIdParamSchema),
  accountController.getAccount
);

router.post(
  '/',
  requirePermission('staff', 'manage'),
  validate(createAccountSchema),
  accountController.createAccount
);

router.patch(
  '/:id',
  requirePermission('staff', 'manage'),
  validate(updateAccountSchema),
  accountController.updateAccount
);

router.patch(
  '/:id/primary',
  requirePermission('staff', 'manage'),
  validate(accountIdParamSchema),
  accountController.setPrimaryAccount
);

router.delete(
  '/:id',
  requirePermission('staff', 'manage'),
  validate(accountIdParamSchema),
  requireDeleteApproval('account', 'Account'),
  accountController.deleteAccount
);

export default router;
