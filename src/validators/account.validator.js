import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid ID');

export const accountIdParamSchema = z.object({
  params: z.object({
    id: objectId
  })
});

export const getAccountsQuerySchema = z.object({
  query: z.object({
    isActive: z.enum(['true', 'false']).optional()
  })
});

export const createAccountSchema = z.object({
  body: z.object({
    accountNumber: z.string().trim().min(1, 'Account number is required'),
    ifscCode: z.string().trim().min(1, 'IFSC code is required'),
    accountHolderName: z.string().trim().min(1, 'Account holder name is required'),
    bankName: z.string().trim().min(1, 'Bank name is required'),
    branchName: z.string().trim().optional(),
    accountType: z.string().trim().optional(),
    isPrimary: z.boolean().optional(),
    upiId: z.string().trim().optional(),
    swiftCode: z.string().trim().optional()
  })
});

export const updateAccountSchema = z.object({
  params: z.object({
    id: objectId
  }),
  body: z.object({
    accountNumber: z.string().trim().min(1).optional(),
    ifscCode: z.string().trim().min(1).optional(),
    accountHolderName: z.string().trim().min(1).optional(),
    bankName: z.string().trim().min(1).optional(),
    branchName: z.string().trim().optional(),
    accountType: z.string().trim().optional(),
    isPrimary: z.boolean().optional(),
    isActive: z.boolean().optional(),
    upiId: z.string().trim().optional(),
    swiftCode: z.string().trim().optional()
  })
});
