import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid delete request ID');

export const listDeleteRequestsQuerySchema = z.object({
  query: z.object({
    status: z.enum(['pending', 'approved', 'rejected']).optional(),
    resource: z.string().trim().optional(),
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional()
  })
});

export const approveDeleteRequestSchema = z.object({
  params: z.object({
    id: objectId
  })
});

export const rejectDeleteRequestSchema = z.object({
  params: z.object({
    id: objectId
  }),
  body: z.object({
    rejectionReason: z.string().trim().min(1, 'Rejection reason is required').max(500).optional()
  })
});
