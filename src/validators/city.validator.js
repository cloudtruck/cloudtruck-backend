import { z } from 'zod';

export const searchCitiesQuerySchema = z.object({
  query: z.object({
    q: z.string().trim().optional()
  })
});

export const cityPrefixParamSchema = z.object({
  params: z.object({
    prefix: z.string().trim().min(1, 'City prefix is required').max(50)
  })
});
