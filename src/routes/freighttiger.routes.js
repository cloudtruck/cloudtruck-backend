import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import { handleTripCreated, handleLocationUpdated } from '../controllers/freighttiger.controller.js';
import { verifyFreightTigerWebhook } from '../middlewares/webhookAuth.middleware.js';
import { validate } from '../middlewares/validation.middleware.js';
import { ftTripCreatedSchema, ftLocationUpdatedSchema } from '../validators/freighttiger.validator.js';

const router = express.Router();

// Webhook: FreightTiger notifies us when a trip is created on their side
router.post(
  '/trip-created',
  verifyFreightTigerWebhook,
  validate(ftTripCreatedSchema),
  asyncHandler(handleTripCreated)
);

// Webhook: FreightTiger pushes a GPS location update for an active trip
router.post(
  '/location-updated',
  verifyFreightTigerWebhook,
  validate(ftLocationUpdatedSchema),
  asyncHandler(handleLocationUpdated)
);

export default router;
