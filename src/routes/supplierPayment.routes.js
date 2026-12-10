import { Router } from 'express';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission, requireAnyPermission } from '../middlewares/requirePermission.js';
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

router.post('/',  isStaff, canReadSupplierResource, createPayment);
router.get('/',   isStaffOrSupplier, canReadSupplierResource, getPayments);

// IMPORTANT: /supplier/:supplierId/ledger MUST be before /:id to avoid Express
// matching 'supplier' as the :id param.
router.get('/supplier/:supplierId/ledger', isStaff, canReadSupplierResource, getSupplierLedger);

router.get('/:id',          isStaff,    canReadSupplierResource, getPaymentById);
router.post('/:id/approve', isStaff, canManageSupplierPayments, approvePayment);
router.post('/:id/mark-paid', isStaff, canManageSupplierPayments, markPaid);
router.post('/:id/reject', isStaff, canManageSupplierPayments, rejectPayment);

export default router;
