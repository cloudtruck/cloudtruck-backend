import asyncHandler from '../utils/asyncHandler.js';
import ApiResponse from '../utils/ApiResponse.js';
import VehicleRateService from '../services/vehicleRate.service.js';

// @desc    List every truck type with its configured rate
// @route   GET /api/v1/vehicle-rates
// @access  Super admin
export const listVehicleRates = asyncHandler(async (req, res) => {
  const data = await VehicleRateService.list();
  res.json(new ApiResponse(200, data, 'Vehicle rates fetched successfully'));
});

// @desc    Create or update the per-km rate for a truck type
// @route   PUT /api/v1/vehicle-rates/:truckType
// @access  Super admin
export const upsertVehicleRate = asyncHandler(async (req, res) => {
  const data = await VehicleRateService.upsert(req.params.truckType, req.body, req.user._id);
  res.json(new ApiResponse(200, data, 'Vehicle rate saved'));
});
