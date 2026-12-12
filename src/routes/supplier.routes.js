import { Router } from 'express';
import { verifyJWT } from '../middlewares/auth.middleware.js';
import { checkRole } from '../middlewares/roleCheck.middleware.js';
import { validate } from '../middlewares/validation.middleware.js';
import { upload } from '../middlewares/upload.middleware.js';
import { uploadLimiter } from '../middlewares/rateLimiter.middleware.js';
import { requireDeleteApproval } from '../middlewares/requireDeleteApproval.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import {
  createSupplierSchema,
  updateSupplierSchema,
  getSuppliersQuerySchema,
  addDriverToFleetSchema,
  addVehicleToFleetSchema,
  createFleetVehicleSchema,
  rejectSupplierSchema,
  blacklistSupplierSchema,
  updateMyFleetDriverSchema,
  assignFleetDriverSchema,
} from '../validators/supplier.validator.js';
import {
  createSupplier,
  getAllSuppliers,
  getSupplierById,
  updateSupplier,
  deleteSupplier,
  verifySupplier,
  rejectSupplier,
  blacklistSupplier,
  removeFromBlacklist,
  addDriverToFleet,
  removeDriverFromFleet,
  addVehicleToFleet,
  removeVehicleFromFleet,
  getFleetDrivers,
  getFleetVehicles,
  getSupplierBookings,
  getSupplierDashboard,
  getMyProfile,
  updateMyProfile,
  uploadSupplierDocument,
  addBankAccount,
  updateBankAccount,
  removeBankAccount,
  getAvailableDrivers,
  addMyFleetDriver,
  addMyFleetVehicle,
  updateMyFleetDriver,
  removeMyFleetDriver,
  assignMyFleetVehicleDriver,
} from '../controllers/supplier.controller.js';

const router = Router();

const isStaff = checkRole('staff', 'internal', 'super-admin');
const isSupplier = checkRole('supplier');
const isSupplierOrStaff = checkRole('supplier', 'staff', 'internal', 'super-admin');

router.use(verifyJWT);

// ── Self-service routes (company owner) — MUST be before /:id ──────────────
router.get('/my-profile',         isSupplier,        getMyProfile);
router.patch('/my-profile',       isSupplier,        validate(updateSupplierSchema), updateMyProfile);
router.get('/my-bookings',        isSupplier,        getSupplierBookings);
router.get('/my-dashboard',       isSupplier,        getSupplierDashboard);
router.get('/my-fleet/drivers',                        isSupplier, getFleetDrivers);
router.post('/my-fleet/drivers',                       isSupplier, validate(addDriverToFleetSchema), addMyFleetDriver);
router.patch('/my-fleet/drivers/:driverId',            isSupplier, validate(updateMyFleetDriverSchema), updateMyFleetDriver);
router.delete('/my-fleet/drivers/:driverId',           isSupplier, removeMyFleetDriver);
router.get('/my-fleet/vehicles',                       isSupplier, getFleetVehicles);
router.post('/my-fleet/vehicles',                      isSupplier, validate(createFleetVehicleSchema), addMyFleetVehicle);
router.patch('/my-fleet/vehicles/:vehicleId/assign-driver', isSupplier, validate(assignFleetDriverSchema), assignMyFleetVehicleDriver);

// ── Admin CRUD ──────────────────────────────────────────────────────────────
router.get('/',   isStaff, requirePermission('supplier', 'read'), validate(getSuppliersQuerySchema), getAllSuppliers);
router.post('/',  isStaff, requirePermission('supplier', 'create'), validate(createSupplierSchema),    createSupplier);

// ── Document upload (must be before /:id to avoid path collision) ───────────
router.post('/:id/documents/:docType', isStaff, requirePermission('supplier', 'update'), uploadLimiter, upload.single('file'), uploadSupplierDocument);

// ── Parameterised routes ────────────────────────────────────────────────────
router.get('/:id',    isSupplierOrStaff, requirePermission('supplier', 'read'), getSupplierById);
router.patch('/:id',  isStaff, requirePermission('supplier', 'update'), validate(updateSupplierSchema), updateSupplier);
router.delete('/:id', checkRole('super-admin', 'internal', 'staff'), requirePermission('supplier', 'delete'), requireDeleteApproval('supplier', 'Supplier'), deleteSupplier);

// Verification actions
router.post('/:id/verify',          isStaff, requirePermission('supplier', 'approve'),          verifySupplier);
router.post('/:id/reject',          isStaff, requirePermission('supplier', 'reject'), validate(rejectSupplierSchema),     rejectSupplier);
router.post('/:id/blacklist',       isStaff, requirePermission('supplier', 'block'), validate(blacklistSupplierSchema),  blacklistSupplier);
router.post('/:id/remove-blacklist',isStaff, requirePermission('supplier', 'block'), removeFromBlacklist);

// Fleet management
router.get('/:id/fleet/drivers',                isSupplierOrStaff, requirePermission('supplier', 'read'), getFleetDrivers);
router.post('/:id/fleet/drivers',               isStaff, requirePermission('supplier', 'update'),           validate(addDriverToFleetSchema), addDriverToFleet);
router.delete('/:id/fleet/drivers/:driverId',   isStaff, requirePermission('supplier', 'update'),           removeDriverFromFleet);
router.get('/:id/fleet/vehicles',               isSupplierOrStaff, requirePermission('supplier', 'read'), getFleetVehicles);
router.post('/:id/fleet/vehicles',              isStaff, requirePermission('supplier', 'update'),           validate(addVehicleToFleetSchema), addVehicleToFleet);
router.delete('/:id/fleet/vehicles/:vehicleId', isStaff, requirePermission('supplier', 'update'),           removeVehicleFromFleet);
router.get('/:id/bookings',                   isSupplierOrStaff, requirePermission('supplier', 'read'), getSupplierBookings);
router.get('/:id/dashboard',                  isSupplierOrStaff, requirePermission('supplier', 'read'), getSupplierDashboard);
router.get('/:id/available-drivers',          isSupplierOrStaff, requirePermission('supplier', 'read'), getAvailableDrivers);

// Bank account CRUD
router.post('/:id/bank-accounts',                        isStaff, requirePermission('supplier', 'create'), addBankAccount);
router.patch('/:id/bank-accounts/:accountId',            isStaff, requirePermission('supplier', 'update'), updateBankAccount);
router.delete('/:id/bank-accounts/:accountId',           isStaff, requirePermission('supplier', 'delete'), removeBankAccount);

export default router;
