import { z } from 'zod';

const permissionIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, 'Invalid permission ID');

const categorySchema = z.enum([
  'operations',
  'finance',
  'support',
  'management',
  'admin',
  'custom'
]);

/**
 * Create Role Template Validator
 * POST /api/v1/role-templates
 */
export const createRoleTemplateSchema = z.object({
  body: z.object({
    templateName: z.string().trim().min(1, 'Template name is required'),
    description: z.string().trim().min(1, 'Description is required'),
    permissions: z.array(permissionIdSchema).optional(),
    category: categorySchema.optional(),
    isActive: z.boolean().optional()
  })
});

/**
 * Update Role Template Validator
 * PATCH /api/v1/role-templates/:id
 */
export const updateRoleTemplateSchema = z.object({
  params: z.object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid role template ID')
  }),
  body: z.object({
    templateName: z.string().trim().min(1, 'Template name is required').optional(),
    description: z.string().trim().min(1, 'Description is required').optional(),
    permissions: z.array(permissionIdSchema).optional(),
    category: categorySchema.optional(),
    isActive: z.boolean().optional()
  })
});

/**
 * Role Template ID Param Validator
 */
export const roleTemplateIdParamSchema = z.object({
  params: z.object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid role template ID')
  })
});
