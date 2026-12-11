import express from 'express';
import * as cityController from '../controllers/city.controller.js';
import { validate } from '../middlewares/validation.middleware.js';
import { searchCitiesQuerySchema, cityPrefixParamSchema } from '../validators/city.validator.js';

const router = express.Router();

// Public routes - no authentication required
router.get('/search', validate(searchCitiesQuerySchema), cityController.searchCities);
router.get('/', cityController.getAllCities);
router.get('/prefix/:prefix', validate(cityPrefixParamSchema), cityController.getCitiesByPrefix);

export default router;
