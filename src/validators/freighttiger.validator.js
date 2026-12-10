import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid ObjectId');
const nonEmptyString = z.string().trim().min(1);

const coordinate = z.coerce.number().finite();

export const ftTripCreatedSchema = z.object({
  body: z.object({
    feed_unique_id: objectId.optional(),
    trip_id: nonEmptyString.optional(),
    share_url: z.string().url().optional()
  }).refine((data) => data.feed_unique_id || data.trip_id, {
    message: 'feed_unique_id or trip_id is required'
  })
});

export const ftLocationUpdatedSchema = z.object({
  body: z.object({
    feed_unique_id: objectId.optional(),
    trip_id: nonEmptyString.optional(),
    lat: coordinate.optional(),
    latitude: coordinate.optional(),
    lng: coordinate.optional(),
    longitude: coordinate.optional(),
    timestamp: z.union([z.string(), z.number(), z.date()]).optional()
  }).superRefine((data, ctx) => {
    if (!data.feed_unique_id && !data.trip_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'feed_unique_id or trip_id is required',
        path: ['feed_unique_id']
      });
    }

    const hasLat = data.lat !== undefined || data.latitude !== undefined;
    const hasLng = data.lng !== undefined || data.longitude !== undefined;
    if (!hasLat || !hasLng) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'lat/lng is required',
        path: ['lat']
      });
    }
  })
});
