import express from 'express';
import * as exportController from '../controllers/export.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import { exportQuerySchema } from '../validators/export.validator.js';

const router = express.Router();

// All export routes are restricted to staff, internal, and super-admin
router.use(verifyJWT);
router.use(checkRole('staff', 'internal', 'super-admin'));
router.use(requirePermission('reports', 'export'));

router.get('/bookings', validate(exportQuerySchema), exportController.exportBookings);
router.get('/payments', validate(exportQuerySchema), exportController.exportPayments);
router.get('/drivers', validate(exportQuerySchema), exportController.exportDrivers);
router.get('/customers', validate(exportQuerySchema), exportController.exportCustomers);

export default router;
