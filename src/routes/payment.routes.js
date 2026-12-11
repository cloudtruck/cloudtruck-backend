import express from 'express';
import * as paymentController from '../controllers/payment.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import { paymentLimiter } from '../middlewares/rateLimiter.middleware.js';
import {
  createPaymentSchema,
  initiatePaymentSchema,
  verifyPaymentParamsSchema,
  manualPaymentSchema,
  refundPaymentSchema,
  getPaymentsQuerySchema,
  paymentIdParamSchema
} from '../validators/payment.validator.js';
import logger from '../utils/logger.js';

const router = express.Router();

logger.info('Payment routes initialized');

// PhonePe callback (no auth required)
router.post('/phonepe/callback', paymentController.phonePeCallback);

// All other routes require authentication
router.use(verifyJWT);

// Customer routes
router.post('/', checkRole('customer'), paymentLimiter, validate(createPaymentSchema), paymentController.createPaymentOrder);
router.post('/initiate', checkRole('customer'), paymentLimiter, validate(initiatePaymentSchema), paymentController.initiatePhonePePayment);
router.get('/my-payments', checkRole('customer'), paymentController.getMyPayments);
// Must be before /:id to avoid path collision
router.get('/booking/:bookingId', checkRole('customer'), paymentController.getBookingPaymentSummary);
router.get('/booking/:bookingId/invoice', checkRole('customer'), paymentController.downloadBookingInvoice);

// Verify payment status
router.get(
  '/verify/:merchantTransactionId',
  checkRole('customer', 'staff', 'internal', 'super-admin'),
  requirePermission('payment', 'read'),
  validate(verifyPaymentParamsSchema),
  paymentController.verifyPayment
);

// Staff/Admin routes
router.post(
  '/manual',
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('payment', 'mark-received'),
  paymentLimiter,
  validate(manualPaymentSchema),
  paymentController.recordManualPayment
);

router.post(
  '/:paymentId/refund',
  checkRole('internal', 'super-admin'),
  requirePermission('payment', 'refund'),
  paymentLimiter,
  validate(refundPaymentSchema),
  paymentController.initiateRefund
);

router.get(
  '/',
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('payment', 'read'),
  validate(getPaymentsQuerySchema),
  paymentController.getAllPayments
);

router.get('/:id/invoice', paymentController.downloadInvoice);

router.get('/:id', checkRole('customer', 'staff', 'internal', 'super-admin'), requirePermission('payment', 'read'), validate(paymentIdParamSchema), paymentController.getPaymentById);

export default router;
