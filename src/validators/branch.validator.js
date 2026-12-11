import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid ID');

export const branchIdParamSchema = z.object({
  params: z.object({
    id: objectId
  })
});

export const branchStaffParamSchema = z.object({
  params: z.object({
    id: objectId,
    staffId: objectId
  })
});

export const getBranchesQuerySchema = z.object({
  query: z.object({
    region: z.string().trim().optional(),
    isActive: z.enum(['true', 'false']).optional()
  })
});

export const createBranchSchema = z.object({
  body: z.object({
    branchCode: z.string().trim().min(1, 'Branch code is required'),
    branchName: z.string().trim().min(1, 'Branch name is required'),
    assignedCities: z.array(z.string().trim()).optional(),
    region: z.string().trim().optional(),
    branchManager: objectId.optional().nullable(),
    address: z.record(z.any()).optional(),
    contactDetails: z.record(z.any()).optional()
  })
});

export const updateBranchSchema = z.object({
  params: z.object({
    id: objectId
  }),
  body: z.object({
    branchCode: z.string().trim().min(1).optional(),
    branchName: z.string().trim().min(1).optional(),
    assignedCities: z.array(z.string().trim()).optional(),
    region: z.string().trim().optional(),
    branchManager: objectId.optional().nullable(),
    address: z.record(z.any()).optional(),
    contactDetails: z.record(z.any()).optional(),
    isActive: z.boolean().optional()
  })
});
