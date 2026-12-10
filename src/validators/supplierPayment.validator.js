import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid ID');

export const supplierPaymentIdParamSchema = z.object({
  params: z.object({
    id: objectId
  })
});

export const supplierLedgerSchema = z.object({
  params: z.object({
    supplierId: objectId
  }),
  query: z.object({
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional()
  })
});

export const getSupplierPaymentsQuerySchema = z.object({
  query: z.object({
    supplierId: objectId.optional(),
    bookingId: objectId.optional(),
    status: z.string().trim().optional(),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
    sort: z.string().trim().optional()
  })
});

export const createSupplierPaymentSchema = z.object({
  body: z.object({
    supplier: objectId.optional(),
    supplierId: objectId.optional(),
    booking: objectId.optional(),
    bookingId: objectId.optional(),
    amount: z.number().positive('Amount must be positive'),
    paymentMethod: z.string().trim().optional(),
    remarks: z.string().trim().max(500).optional()
  }).passthrough().refine((data) => Boolean(data.supplier || data.supplierId), {
    message: 'Supplier ID is required'
  })
});

export const markSupplierPaymentPaidSchema = z.object({
  params: z.object({
    id: objectId
  }),
  body: z.object({
    utrNumber: z.string().trim().optional(),
    referenceNumber: z.string().trim().optional(),
    paymentMethod: z.string().trim().optional(),
    paidAt: z.string().optional(),
    remarks: z.string().trim().max(500).optional()
  }).passthrough()
});

export const rejectSupplierPaymentSchema = z.object({
  params: z.object({
    id: objectId
  }),
  body: z.object({
    reason: z.string().trim().min(1, 'Rejection reason is required').max(500)
  })
});
