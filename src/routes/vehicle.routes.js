import express from 'express';
import * as vehicleController from '../controllers/vehicle.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import { requireDeleteApproval } from '../middlewares/requireDeleteApproval.js';
import {
  createVehicleSchema,
  getVehiclesQuerySchema,
  vehicleIdParamSchema,
  driverIdParamSchema,
  updateVehicleSchema,
  verifyVehicleSchema,
  updateLocationSchema,
  updateAvailabilitySchema,
  addMaintenanceSchema,
  getAvailableVehiclesQuerySchema,
  updateMyTruckSchema,
  rejectVehicleSchema,
  verifyExternalVehicleSchema
} from '../validators/vehicle.validator.js';

const router = express.Router();

// Staff/internal callers need an explicit permission on shared driver/staff routes.
// Drivers are narrowed to their own/assigned vehicles by the controller instead.
const vehicleRead = requirePermission('vehicle', 'read');
const vehicleUpdate = requirePermission('vehicle', 'update');
const requirePermissionForStaff = (permission) => (req, res, next) =>
  req.user.role === 'driver' ? next() : permission(req, res, next);

// Get vehicles belonging to a driver
router.get('/driver/:driverId', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'read'), validate(driverIdParamSchema), vehicleController.getVehiclesByDriver);

// Driver & Supplier self-service: Get personal fleet
router.get('/my-trucks', verifyJWT, checkRole('driver', 'supplier'), vehicleController.getMyTrucks);

// Driver & Supplier self-service: Get single truck detail (with PAN + TDS)
router.get('/my-trucks/:vehicleId', verifyJWT, checkRole('driver', 'supplier'), vehicleController.getMyTruckDetail);

// Driver & Supplier self-service: Update single truck
router.patch('/my-trucks/:vehicleId', verifyJWT, checkRole('driver', 'supplier'), validate(updateMyTruckSchema), vehicleController.updateMyTruck);

// Staff/Admin routes - list and search
router.get('/available', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'read'), validate(getAvailableVehiclesQuerySchema), vehicleController.getAvailableVehicles);
router.get('/stats/all', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'read'), vehicleController.getAllVehicleStats);
router.get('/', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'read'), validate(getVehiclesQuerySchema), vehicleController.getAllVehicles);

// Staff/Admin routes - CRUD
router.post('/', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'create'), validate(createVehicleSchema), vehicleController.createVehicle);
router.get('/:id', verifyJWT, checkRole('driver', 'staff', 'internal', 'super-admin'), requirePermissionForStaff(vehicleRead), validate(vehicleIdParamSchema), vehicleController.getVehicleById);
router.get('/:id/stats', verifyJWT, checkRole('driver', 'staff', 'internal', 'super-admin'), requirePermissionForStaff(vehicleRead), validate(vehicleIdParamSchema), vehicleController.getVehicleStats);
router.patch('/:id', verifyJWT, checkRole('driver', 'staff', 'internal', 'super-admin'), requirePermissionForStaff(vehicleUpdate), validate(updateVehicleSchema), vehicleController.updateVehicle);

// Staff/Admin routes - verification
router.post('/:id/verify', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'verify'), validate(verifyVehicleSchema), vehicleController.verifyVehicle);
router.post('/:id/reject', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'verify'), validate(rejectVehicleSchema), vehicleController.rejectVehicle);
// Paid per-hit lookup (DH BOSS RC + FASTag); cached for 24h unless body.force is true
router.post('/:id/verify-external', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'verify'), validate(verifyExternalVehicleSchema), vehicleController.verifyExternalVehicle);

// Staff/Admin routes - operations
router.post('/:id/location', verifyJWT, checkRole('staff', 'driver', 'internal', 'super-admin'), requirePermissionForStaff(vehicleUpdate), validate(updateLocationSchema), vehicleController.updateLocation);
router.patch('/:id/availability', verifyJWT, checkRole('driver', 'staff', 'internal', 'super-admin'), requirePermissionForStaff(vehicleUpdate), validate(updateAvailabilitySchema), vehicleController.updateAvailability);
router.post('/:id/maintenance', verifyJWT, checkRole('driver', 'staff', 'internal', 'super-admin'), requirePermissionForStaff(vehicleUpdate), validate(addMaintenanceSchema), vehicleController.addMaintenance);

// Notes / comments
router.post('/:id/notes', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'create'), vehicleController.addVehicleNote);
router.get('/:id/notes', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('vehicle', 'read'), vehicleController.getVehicleNotes);

// Admin only - delete (staff role requires approval from internal/super-admin)
router.delete('/:id', verifyJWT, checkRole('super-admin', 'internal', 'staff'), requirePermission('vehicle', 'delete'), validate(vehicleIdParamSchema), requireDeleteApproval('vehicle', 'Vehicle'), vehicleController.deleteVehicle);

export default router;
