import asyncHandler from '../utils/asyncHandler.js';
import ApiResponse from '../utils/ApiResponse.js';
import RateEstimateService from '../services/rateEstimate.service.js';

// @desc    Truck types that have an active rate (public picker source)
// @route   GET /api/v1/rate-estimates/truck-types
// @access  Public
export const getQuotableTruckTypes = asyncHandler(async (req, res) => {
  const data = await RateEstimateService.quotableTruckTypes();
  res.json(new ApiResponse(200, data, 'Quotable truck types fetched successfully'));
});

// @desc    Distance and per-truck-type fare estimate for a city pair
// @route   GET /api/v1/rate-estimates?fromCity=&toCity=&truckType=
// @access  Public
export const getRateEstimate = asyncHandler(async (req, res) => {
  const data = await RateEstimateService.estimate(req.query);
  res.json(new ApiResponse(200, data, 'Estimate calculated'));
});
