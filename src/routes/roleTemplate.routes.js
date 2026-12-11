import express from 'express';
import * as roleTemplateController from '../controllers/roleTemplate.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { isSuperAdmin } from '../middlewares/roleCheck.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  createRoleTemplateSchema,
  updateRoleTemplateSchema,
  roleTemplateIdParamSchema
} from '../validators/roleTemplate.validator.js';

const router = express.Router();

// All routes require authentication
router.use(verifyJWT);

// Get categories (staff can view)
router.get('/categories', checkRole('staff', 'internal', 'super-admin'), roleTemplateController.getCategories);

// Read: staff holding staff.manage (they assign templates to employees)
router.get(
  '/',
  requirePermission('staff', 'manage'),
  roleTemplateController.getRoleTemplates
);

router.get(
  '/:id',
  requirePermission('staff', 'manage'),
  validate(roleTemplateIdParamSchema),
  roleTemplateController.getRoleTemplate
);

// Write: super-admin only

router.post(
  '/',
  isSuperAdmin,
  validate(createRoleTemplateSchema),
  roleTemplateController.createRoleTemplate
);

router.patch(
  '/:id',
  isSuperAdmin,
  validate(updateRoleTemplateSchema),
  roleTemplateController.updateRoleTemplate
);

router.delete(
  '/:id',
  isSuperAdmin,
  validate(roleTemplateIdParamSchema),
  roleTemplateController.deleteRoleTemplate
);

export default router;
