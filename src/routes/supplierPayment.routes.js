import { Router } from 'express';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission, requireAnyPermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  supplierPaymentIdParamSchema,
  supplierLedgerSchema,
  getSupplierPaymentsQuerySchema,
  createSupplierPaymentSchema,
  markSupplierPaymentPaidSchema,
  rejectSupplierPaymentSchema
} from '../validators/supplierPayment.validator.js';
import {
  createPayment,
  approvePayment,
  markPaid,
  rejectPayment,
  getPayments,
  getPaymentById,
  getSupplierLedger,
} from '../controllers/supplierPayment.controller.js';

const router = Router();

const isStaff           = checkRole('staff', 'internal', 'super-admin');
const isStaffOrSupplier = checkRole('supplier', 'staff', 'internal', 'super-admin');

// create/list/read routes require the supplier.read permission
const canReadSupplierResource = requirePermission('supplier', 'read');
// approve/mark-paid/reject require payment.manage or supplier.manage
const canManageSupplierPayments = requireAnyPermission([
  { resource: 'payment', action: 'manage' },
  { resource: 'supplier', action: 'manage' },
]);

router.use(verifyJWT);

router.post('/',  isStaff, canReadSupplierResource, validate(createSupplierPaymentSchema), createPayment);
router.get('/',   isStaffOrSupplier, canReadSupplierResource, validate(getSupplierPaymentsQuerySchema), getPayments);

// IMPORTANT: /supplier/:supplierId/ledger MUST be before /:id to avoid Express
// matching 'supplier' as the :id param.
router.get('/supplier/:supplierId/ledger', isStaff, canReadSupplierResource, validate(supplierLedgerSchema), getSupplierLedger);

router.get('/:id',          isStaff,    canReadSupplierResource, validate(supplierPaymentIdParamSchema), getPaymentById);
router.post('/:id/approve', isStaff, canManageSupplierPayments, validate(supplierPaymentIdParamSchema), approvePayment);
router.post('/:id/mark-paid', isStaff, canManageSupplierPayments, validate(markSupplierPaymentPaidSchema), markPaid);
router.post('/:id/reject', isStaff, canManageSupplierPayments, validate(rejectSupplierPaymentSchema), rejectPayment);

export default router;
