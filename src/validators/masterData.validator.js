import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid master data ID');

export const masterDataIdParamSchema = z.object({
  params: z.object({
    id: objectId
  })
});

export const getMasterDataQuerySchema = z.object({
  query: z.object({
    category: z.string().trim().optional(),
    isActive: z.enum(['true', 'false']).optional()
  })
});

export const getMasterDataByCategorySchema = z.object({
  params: z.object({
    category: z.string().trim().min(1, 'Category is required')
  }),
  query: z.object({
    includeInactive: z.enum(['true', 'false']).optional()
  })
});

export const createMasterDataSchema = z.object({
  body: z.object({
    category: z.string().trim().min(1, 'Category is required'),
    key: z.string().trim().min(1, 'Key is required'),
    displayName: z.string().trim().min(1, 'Display name is required'),
    description: z.string().trim().optional(),
    metadata: z.union([z.string(), z.record(z.any())]).optional(),
    displayOrder: z.union([z.number(), z.string()]).optional(),
    isActive: z.union([z.boolean(), z.enum(['true', 'false'])]).optional()
  }).passthrough()
});

export const updateMasterDataSchema = z.object({
  params: z.object({
    id: objectId
  }),
  body: z.object({
    key: z.string().trim().min(1).optional(),
    displayName: z.string().trim().min(1).optional(),
    description: z.string().trim().optional(),
    metadata: z.union([z.string(), z.record(z.any())]).optional(),
    displayOrder: z.union([z.number(), z.string()]).optional(),
    isActive: z.union([z.boolean(), z.enum(['true', 'false'])]).optional()
  }).passthrough()
});

export const reorderMasterDataSchema = z.object({
  body: z.object({
    items: z.array(
      z.object({
        id: objectId,
        displayOrder: z.number().int().min(0)
      })
    ).min(1, 'Items array is required')
  })
});
