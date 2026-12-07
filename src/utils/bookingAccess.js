import Customer from '../models/customer.model.js';
import ApiError from './ApiError.js';

/**
 * Throws 403 unless the user is the customer who owns the booking.
 * Callers decide which roles bypass this check; this helper only checks ownership.
 *
 * @param {{ customer: any }} booking - Booking (customer may be populated or a raw ObjectId)
 * @param {string} userId - Authenticated user's _id
 * @returns {Promise<void>}
 */
export const assertBookingAccess = async (booking, userId) => {
  const customerDoc = await Customer.findOne({ user: userId, isDeleted: false }).select('_id');
  // booking.customer may be a populated object or a raw ObjectId
  const bookingCustomerId = booking.customer?._id ?? booking.customer;
  if (!customerDoc || bookingCustomerId.toString() !== customerDoc._id.toString()) {
    throw new ApiError(403, 'Access denied');
  }
};

export default assertBookingAccess;
