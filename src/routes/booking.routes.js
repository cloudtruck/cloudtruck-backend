import express from 'express';
import * as bookingController from '../controllers/booking.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import { upload } from '../middlewares/upload.middleware.js';
import { uploadLimiter, quoteAcceptLimiter } from '../middlewares/rateLimiter.middleware.js';
import {
  createBookingSchema,
  getBookingsQuerySchema,
  updateStatusSchema,
  updateBookingSchema,
  assignDriverSchema,
  assignBidderSchema,
  cancelBookingSchema,
  addDelaySchema,
  getStatsQuerySchema,
  getAvailableLoadsQuerySchema,
  getUnloadingTrucksQuerySchema,
  bookingIdParamSchema,
  getPaymentRequestsQuerySchema,
  dashboardQuerySchema,
  requestBookingPaymentSchema,
  processPaymentRequestSchema,
  addBookingNoteSchema,
  setQuoteSchema,
  acceptQuoteSchema
} from '../validators/booking.validator.js';

const router = express.Router();

// Truck types for booking form (any authenticated user)
router.get('/truck-types', verifyJWT, bookingController.getTruckTypes);

// Common creation route (Customer/Staff/Admin)
router.post('/', verifyJWT, checkRole('customer', 'staff', 'internal', 'super-admin'), uploadLimiter, upload.array('cargoImages', 10), validate(createBookingSchema), bookingController.createBooking);

// Driver routes
router.get('/driver-bookings', verifyJWT, checkRole('driver'), bookingController.getDriverBookings);

// Admin: list all payment requests — must be before /:id
router.get('/payment-requests', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(getPaymentRequestsQuerySchema), bookingController.getAllPaymentRequests);

// Staff/Admin routes
router.get('/stats', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(getStatsQuerySchema), bookingController.getStatistics);

// Dashboard endpoints
router.get('/dashboard/activities', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(dashboardQuerySchema), bookingController.getActivities);
router.get('/dashboard/trends', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(dashboardQuerySchema), bookingController.getTrends);
router.get('/dashboard/status', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'update-status'), bookingController.getStatusBreakdown);
router.get('/dashboard/branch-kpi', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), bookingController.getBranchKpi);
router.get('/dashboard/driver-stats', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), bookingController.getDriverStats);
router.get('/dashboard/ring-counts', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), bookingController.getRingCounts);

// Common protected routes
router.get('/', verifyJWT, requirePermission('booking', 'read'), validate(getBookingsQuerySchema), bookingController.getAllBookings);

// Available loads for drivers (Fix 6) — must be BEFORE /:id to avoid path collision
router.get('/available-loads', verifyJWT, checkRole('driver', 'supplier', 'staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(getAvailableLoadsQuerySchema), bookingController.getAvailableLoads);

// Unloading trucks — trucks at destination whose drop city matches indent pickup city
router.get('/unloading-trucks', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(getUnloadingTrucksQuerySchema), bookingController.getUnloadingTrucks);

router.get('/:id', verifyJWT, validate(bookingIdParamSchema), bookingController.getBookingById);

// Driver invoice — after /:id so it matches /:id/driver-invoice correctly
router.get('/:id/driver-invoice', verifyJWT, checkRole('driver', 'staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(bookingIdParamSchema), bookingController.getDriverInvoice);

// LR (Loading Memo) PDF — generate (cached), download stream
router.get('/:id/generate-lr', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(bookingIdParamSchema), bookingController.generateLR);
router.get('/:id/download-lr', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(bookingIdParamSchema), bookingController.downloadLR);

// Invoice PDF — download as stream for staff/admin
router.get('/:id/download-invoice', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(bookingIdParamSchema), bookingController.downloadBookingInvoicePdf);
router.get('/:id/generate-invoice', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(bookingIdParamSchema), bookingController.generateCustomerInvoice);


// Staff only - booking updates
router.patch(
  '/:id',
  verifyJWT,
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('booking', 'update'),
  validate(updateBookingSchema),
  bookingController.updateBooking
);

router.patch('/:id/quote/accept', verifyJWT, checkRole('customer'), quoteAcceptLimiter, validate(acceptQuoteSchema), bookingController.acceptQuote);
router.patch('/:id/quote', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'update'), validate(setQuoteSchema), bookingController.setQuote);

// Routes that are primarily driver/supplier actions: those roles are narrowed to
// their own records in the service and do not hold the permission implicitly, so
// the permission guard applies only to staff/internal (Issue 1.8).
const requireForBackOffice = (resource, action) => (req, res, next) => {
  const role = req.user?.role;
  if (role === 'staff' || role === 'internal') {
    return requirePermission(resource, action)(req, res, next);
  }
  return next();
};

// Staff, and the trip's driver or supplier (ownership checked in the service)
router.patch(
  '/:id/status',
  verifyJWT,
  checkRole('staff', 'driver', 'supplier', 'internal', 'super-admin'),
  requireForBackOffice('booking', 'update'),
  validate(updateStatusSchema),
  bookingController.updateStatus
);

// Staff only - driver assignment
router.post(
  '/:id/assign-driver',
  verifyJWT,
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('booking', 'assign'),
  validate(assignDriverSchema),
  bookingController.assignDriver
);

// Staff only - assign to a bidder (driver/supplier) without driver/vehicle details
router.post(
  '/:id/assign-bidder',
  verifyJWT,
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('booking', 'assign'),
  validate(assignBidderSchema),
  bookingController.assignBidder
);

// Customer or Staff - cancel booking
router.post(
  '/:id/cancel',
  verifyJWT,
  checkRole('customer', 'staff', 'internal', 'super-admin'),
  validate(cancelBookingSchema),
  bookingController.cancelBooking
);

// Driver or Staff - add delay
router.post(
  '/:id/delay',
  verifyJWT,
  checkRole('driver', 'staff', 'internal', 'super-admin'),
  requirePermission('booking', 'update'),
  validate(addDelaySchema),
  bookingController.addDelay
);

// Driver - express interest in available load (Fix 7)
router.post(
  '/:id/express-interest',
  verifyJWT,
  checkRole('driver', 'supplier', 'staff', 'internal', 'super-admin'),
  requireForBackOffice('booking', 'manage'),
  validate(bookingIdParamSchema),
  bookingController.expressInterest
);

// Driver - request payment for a completed trip
router.post('/:id/request-payment', verifyJWT, checkRole('driver'), validate(requestBookingPaymentSchema), bookingController.requestPayment);

// Admin - approve/reject a payment request
router.patch('/:id/payment-requests/:requestId/pay',    verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'update'), validate(processPaymentRequestSchema), bookingController.processPaymentRequest);
router.patch('/:id/payment-requests/:requestId/reject', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'update'), validate(processPaymentRequestSchema), bookingController.processPaymentRequest);

// Staff/Admin - trip comments/notes
router.post('/:id/notes', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'update'), validate(addBookingNoteSchema), bookingController.addBookingNote);

// Staff/Admin - booking audit log history
router.get('/:id/audit-logs', verifyJWT, checkRole('staff', 'internal', 'super-admin'), requirePermission('booking', 'read'), validate(bookingIdParamSchema), bookingController.getBookingAuditLogs);

export default router;
