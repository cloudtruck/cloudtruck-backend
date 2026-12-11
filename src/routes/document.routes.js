import express from 'express';
import * as documentController from '../controllers/document.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import { upload } from '../middlewares/upload.middleware.js';
import { uploadLimiter } from '../middlewares/rateLimiter.middleware.js';
import { requireDeleteApproval } from '../middlewares/requireDeleteApproval.js';
import {
  uploadDocumentSchema,
  getDocumentsByEntitySchema,
  documentIdParamSchema,
  bookingIdParamSchema,
  uploadLRSchema,
  getSignedUrlSchema
} from '../validators/document.validator.js';

const router = express.Router();

// All routes require authentication
router.use(verifyJWT);

// Upload document
router.post(
  '/',
  checkRole('customer', 'driver', 'staff', 'internal', 'super-admin'),
  uploadLimiter,
  upload.single('file'),
  validate(uploadDocumentSchema),
  documentController.uploadDocument
);

// Get documents by entity
router.get(
  '/:entityType/:entityId',
  checkRole('customer', 'driver', 'supplier', 'staff', 'internal', 'super-admin'),
  validate(getDocumentsByEntitySchema),
  documentController.getDocumentsByEntity
);

// Get document by ID
router.get('/:id', validate(documentIdParamSchema), documentController.getDocumentById);

// Delete document (staff role requires approval)
router.delete(
  '/:id',
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('document', 'delete'),
  validate(documentIdParamSchema),
  requireDeleteApproval('document', 'Document'),
  documentController.deleteDocument
);

// Upload POD documents for booking (POD file, LR copy, weight slip, other documents)
router.post(
  '/booking/:bookingId/pod',
  checkRole('driver', 'supplier', 'staff', 'internal', 'super-admin'),
  uploadLimiter,
  upload.fields([
    { name: 'pod', maxCount: 5 },
    { name: 'lrCopy', maxCount: 5 },
    { name: 'weightSlip', maxCount: 5 },
    { name: 'otherDocuments', maxCount: 5 }
  ]),
  validate(bookingIdParamSchema),
  documentController.uploadPOD
);

// Upload LR for booking (supports multiple images, Fix 5)
router.post(
  '/booking/:bookingId/lr',
  checkRole('driver', 'supplier', 'staff', 'internal', 'super-admin'),
  uploadLimiter,
  upload.array('files', 5),
  validate(uploadLRSchema),
  documentController.uploadLR
);

// Delete entire LR for booking
router.delete(
  '/booking/:bookingId/lr',
  checkRole('staff', 'internal', 'super-admin'),
  requirePermission('document', 'delete'),
  validate(bookingIdParamSchema),
  documentController.deleteLR
);

// Upload loading images for booking
router.post(
  '/booking/:bookingId/loading-images',
  checkRole('driver', 'supplier', 'staff', 'internal', 'super-admin'),
  uploadLimiter,
  upload.array('files', 10),
  validate(bookingIdParamSchema),
  documentController.uploadLoadingImages
);

// Upload other documents for booking
router.post(
  '/booking/:bookingId/other-documents',
  checkRole('driver', 'staff', 'internal', 'super-admin'),
  uploadLimiter,
  upload.array('files', 6),
  validate(bookingIdParamSchema),
  documentController.uploadOtherDocuments
);

// Get all documents for booking
router.get(
  '/booking/:bookingId',
  checkRole('customer', 'driver', 'supplier', 'staff', 'internal', 'super-admin'),
  validate(bookingIdParamSchema),
  documentController.getBookingDocuments
);

// Get POD for booking (customer, driver, staff)
router.get(
  '/booking/:bookingId/pod',
  checkRole('customer', 'driver', 'supplier', 'staff', 'internal', 'super-admin'),
  validate(bookingIdParamSchema),
  documentController.getBookingPOD
);

// Get LR for booking (customer, driver, staff)
router.get(
  '/booking/:bookingId/lr',
  checkRole('customer', 'driver', 'supplier', 'staff', 'internal', 'super-admin'),
  validate(bookingIdParamSchema),
  documentController.getBookingLR
);

// Download Loading Memo PDF for booking (customer)
router.get(
  '/booking/:bookingId/loading-memo',
  checkRole('customer', 'driver', 'supplier', 'staff', 'internal', 'super-admin'),
  validate(bookingIdParamSchema),
  documentController.downloadLoadingMemo
);

// Get Auto E-LR (eway bill) for booking (customer)
router.get(
  '/booking/:bookingId/eway-bill',
  checkRole('customer', 'driver', 'supplier', 'staff', 'internal', 'super-admin'),
  validate(bookingIdParamSchema),
  documentController.getBookingEwayBill
);

// Get signed download URL
router.get(
  '/signed-url/:cloudinaryId',
  checkRole('customer', 'driver', 'supplier', 'staff', 'internal', 'super-admin'),
  validate(getSignedUrlSchema),
  documentController.getSignedUrl
);

export default router;
