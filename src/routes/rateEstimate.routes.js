import express from 'express';
import * as rateEstimateController from '../controllers/rateEstimate.controller.js';
import { validate } from '../middlewares/validation.middleware.js';
import { estimateLimiter } from '../middlewares/rateLimiter.middleware.js';
import { getRateEstimateQuerySchema } from '../validators/rateEstimate.validator.js';

const router = express.Router();

// Public: the marketing rate-check is public. The limiter bounds Directions spend.
router.get('/truck-types', rateEstimateController.getQuotableTruckTypes);
router.get('/', estimateLimiter, validate(getRateEstimateQuerySchema), rateEstimateController.getRateEstimate);

export default router;
