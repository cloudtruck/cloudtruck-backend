import express from 'express';
import * as vehicleRateController from '../controllers/vehicleRate.controller.js';
import { verifyJWT, checkRole } from '../middlewares/auth.middleware.js';
import { validate } from '../middlewares/validation.middleware.js';
import { upsertVehicleRateSchema } from '../validators/vehicleRate.validator.js';

const router = express.Router();

// The rate card is pricing input, not reference data: super-admin only, not the
// broader 'internal' group some older routes accept.
router.use(verifyJWT, checkRole('super-admin'));

router.get('/', vehicleRateController.listVehicleRates);
router.put('/:truckType', validate(upsertVehicleRateSchema), vehicleRateController.upsertVehicleRate);

export default router;
