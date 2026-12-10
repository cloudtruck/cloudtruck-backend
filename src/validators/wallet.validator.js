import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid ID');

export const creditWalletSchema = z.object({
  params: z.object({
    driverId: objectId
  }),
  body: z.object({
    amount: z.number().positive('Amount must be positive'),
    type: z.enum(['advance', 'balance', 'adjustment']),
    booking: objectId.optional(),
    bookingRef: z.string().max(100).optional(),
    note: z.string().max(500).optional()
  })
});

export const requestPayoutSchema = z.object({
  body: z.object({
    amount: z.number().positive('Amount must be positive'),
    note: z.string().max(500).optional()
  })
});

export const approvePayoutSchema = z.object({
  params: z.object({
    transactionId: objectId
  }),
  body: z.object({
    utrNumber: z.string().max(50).optional()
  })
});

export const rejectPayoutSchema = z.object({
  params: z.object({
    transactionId: objectId
  }),
  body: z.object({
    reason: z.string().trim().min(1, 'Rejection reason is required').max(500)
  })
});

export const walletQuerySchema = z.object({
  query: z.object({
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
    status: z.string().trim().optional()
  })
});

export const driverWalletParamSchema = z.object({
  params: z.object({
    driverId: objectId
  }),
  query: z.object({
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional()
  })
});
