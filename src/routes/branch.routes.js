import express from 'express';
import * as branchController from '../controllers/branch.controller.js';
import { verifyJWT } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { requireDeleteApproval } from '../middlewares/requireDeleteApproval.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  branchIdParamSchema,
  branchStaffParamSchema,
  getBranchesQuerySchema,
  createBranchSchema,
  updateBranchSchema
} from '../validators/branch.validator.js';

const router = express.Router();

// All routes require authentication
router.use(verifyJWT);

// Super-admin only routes
router.get(
  '/',
  requirePermission('staff', 'manage'),
  validate(getBranchesQuerySchema),
  branchController.getBranches
);

router.get(
  '/:id',
  requirePermission('staff', 'manage'),
  validate(branchIdParamSchema),
  branchController.getBranch
);

router.post(
  '/',
  requirePermission('staff', 'manage'),
  validate(createBranchSchema),
  branchController.createBranch
);

router.patch(
  '/:id',
  requirePermission('staff', 'manage'),
  validate(updateBranchSchema),
  branchController.updateBranch
);

router.delete(
  '/:id',
  requirePermission('staff', 'manage'),
  validate(branchIdParamSchema),
  requireDeleteApproval('branch', 'Branch'),
  branchController.deleteBranch
);

// Employee assignment
router.patch(
  '/:id/employees/:staffId',
  requirePermission('staff', 'manage'),
  validate(branchStaffParamSchema),
  branchController.assignEmployee
);

router.delete(
  '/:id/employees/:staffId',
  requirePermission('staff', 'manage'),
  validate(branchStaffParamSchema),
  branchController.removeEmployee
);

// Metrics
router.get(
  '/:id/metrics',
  requirePermission('staff', 'manage'),
  validate(branchIdParamSchema),
  branchController.getBranchMetrics
);

export default router;
