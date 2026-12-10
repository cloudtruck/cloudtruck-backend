import { z } from 'zod';

export const exportQuerySchema = z.object({
  query: z.object({
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
    format: z.enum(['csv', 'xlsx', 'json']).optional(),
    status: z.string().trim().optional()
  })
});
