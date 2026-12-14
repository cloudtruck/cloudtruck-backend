import { z } from 'zod';

export const getRateEstimateQuerySchema = z.object({
  query: z.object({
    fromCity: z.string().trim().min(1).max(100),
    toCity: z.string().trim().min(1).max(100),
    // Optional: without it every quotable truck type is returned for the pair.
    truckType: z
      .string()
      .trim()
      .min(1)
      .max(50)
      .regex(/^[A-Za-z0-9-]+$/, 'Invalid truck type key')
      .transform((value) => value.toLowerCase())
      .optional()
  })
});

export default { getRateEstimateQuerySchema };
