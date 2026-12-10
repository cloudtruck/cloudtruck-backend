import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid address ID');

export const updateSettingsSchema = z.object({
  body: z.record(z.any())
});

export const updateCompanyInfoSchema = z.object({
  body: z.object({
    companyName: z.string().trim().min(1).optional(),
    gstNumber: z.string().trim().optional(),
    panNumber: z.string().trim().optional(),
    cinNumber: z.string().trim().optional(),
    companyAddress: z.union([z.string(), z.record(z.any())]).optional(),
    contactDetails: z.record(z.any()).optional()
  })
});

export const updateBankDetailsSchema = z.object({
  body: z.object({
    accountName: z.string().trim().optional(),
    accountNo: z.string().trim().optional(),
    name: z.string().trim().optional(),
    ifsc: z.string().trim().optional(),
    branch: z.string().trim().optional()
  })
});

export const updateBookingConfigSchema = z.object({
  body: z.object({
    bookingSeriesPrefix: z.string().trim().min(1).optional(),
    bookingSeriesStartNumber: z.number().int().min(1).optional(),
    podMandatory: z.boolean().optional(),
    autoAssignDriver: z.boolean().optional()
  })
});

export const updateOperationalSettingsSchema = z.object({
  body: z.object({
    advancePaymentPercentage: z.number().min(0).max(100).optional(),
    allowPartialPayment: z.boolean().optional(),
    podMandatory: z.boolean().optional()
  })
});

export const updateNotificationSettingsSchema = z.object({
  body: z.object({
    emailEnabled: z.boolean().optional(),
    smsEnabled: z.boolean().optional(),
    whatsappEnabled: z.boolean().optional()
  })
});

export const updateTaxSettingsSchema = z.object({
  body: z.object({
    gstEnabled: z.boolean().optional(),
    cgstRate: z.number().min(0).max(100).optional(),
    sgstRate: z.number().min(0).max(100).optional(),
    igstRate: z.number().min(0).max(100).optional()
  })
});

export const updateDeletionPolicySchema = z.object({
  body: z.object({
    requireApprovalFor: z.array(z.string().trim().min(1))
  })
});

export const addressIdParamSchema = z.object({
  params: z.object({
    addressId: objectId
  })
});

export const addAddressSchema = z.object({
  body: z.object({
    name: z.string().trim().min(1).optional(),
    address: z.string().trim().min(1, 'Address is required'),
    city: z.string().trim().optional(),
    state: z.string().trim().optional(),
    pincode: z.string().trim().optional(),
    isPrimary: z.boolean().optional()
  }).passthrough()
});

export const updateAddressSchema = z.object({
  params: z.object({
    addressId: objectId
  }),
  body: z.object({
    name: z.string().trim().min(1).optional(),
    address: z.string().trim().min(1).optional(),
    city: z.string().trim().optional(),
    state: z.string().trim().optional(),
    pincode: z.string().trim().optional(),
    isPrimary: z.boolean().optional()
  }).passthrough()
});
