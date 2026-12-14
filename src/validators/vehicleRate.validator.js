import { z } from 'zod';

/** MasterData keys are lowercase alphanumeric with dashes ('32ft-mxl', 'tata-ace'). */
const truckTypeParam = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .regex(/^[a-z0-9-]+$/, 'Invalid truck type key');

export const upsertVehicleRateSchema = z.object({
  params: z.object({
    truckType: truckTypeParam
  }),
  body: z.object({
    ratePerKm: z.number().min(1).max(500),
    // Same typo-guard idea as ratePerKm: an extra zero is the only way a floor is wrong.
    minimumFare: z.number().min(0).max(100000).optional(),
    isActive: z.boolean().optional()
  })
});

export default { upsertVehicleRateSchema };
