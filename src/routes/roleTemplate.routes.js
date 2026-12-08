import express from 'express';
import * as roleTemplateController from '../controllers/roleTemplate.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { isSuperAdmin } from '../middlewares/roleCheck.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';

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
  roleTemplateController.getRoleTemplate
);

// Write: super-admin only

router.post(
  '/',
  isSuperAdmin,
  roleTemplateController.createRoleTemplate
);

router.patch(
  '/:id',
  isSuperAdmin,
  roleTemplateController.updateRoleTemplate
);

router.delete(
  '/:id',
  isSuperAdmin,
  roleTemplateController.deleteRoleTemplate
);

export default router;
