import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid permission ID');

export const permissionIdParamSchema = z.object({
  params: z.object({
    id: objectId
  })
});

export const getPermissionsQuerySchema = z.object({
  query: z.object({
    resource: z.string().trim().optional(),
    action: z.string().trim().optional(),
    isActive: z.enum(['true', 'false']).optional()
  })
});

export const createPermissionSchema = z.object({
  body: z.object({
    key: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).optional(),
    description: z.string().trim().optional(),
    resource: z.string().trim().min(1, 'Resource is required'),
    action: z.string().trim().min(1, 'Action is required'),
    isActive: z.boolean().optional()
  }).passthrough()
});

export const updatePermissionSchema = z.object({
  params: z.object({
    id: objectId
  }),
  body: z.object({
    key: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).optional(),
    description: z.string().trim().optional(),
    resource: z.string().trim().min(1).optional(),
    action: z.string().trim().min(1).optional(),
    isActive: z.boolean().optional()
  }).passthrough()
});
