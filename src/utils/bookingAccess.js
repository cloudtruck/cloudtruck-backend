import Customer from '../models/customer.model.js';
import Driver from '../models/driver.model.js';
import Supplier from '../models/supplier.model.js';
import ApiError from './ApiError.js';

// Roles that see every booking (route-level permissions gate them).
const UNSCOPED_ROLES = ['staff', 'internal', 'super-admin'];

// Compare a booking reference (populated object or raw ObjectId) with a profile id.
const sameRef = (bookingRef, profileId) => {
  if (!bookingRef || !profileId) return false;
  return String(bookingRef._id ?? bookingRef) === String(profileId);
};

const driverRefOf = (booking) => booking.driver?._id ?? booking.driver;

const ownDriver = (user) => Driver.findOne({ user: user._id, isDeleted: false }).select('_id').lean();
const ownSupplier = (user) => Supplier.findOne({ user: user._id }).select('_id').lean();

// Trip participation per role. Roles not listed (staff, internal, super-admin) have no
// participation path: callers gate them by permission before calling.
const PARTICIPATION_CHECKS = {
  customer: async (user, booking) => {
    const profile = await Customer.findOne({ user: user._id, isDeleted: false }).select('_id').lean();
    return sameRef(booking.customer, profile?._id);
  },
  // Employee driver: their own trips. Individual supplier (a driver with a Supplier record):
  // also trips booked to that supplier record.
  driver: async (user, booking) => {
    const driver = await ownDriver(user);
    if (!driver) return false;
    if (sameRef(booking.driver, driver._id)) return true;
    const individual = await Supplier.findOne({ driver: driver._id }).select('_id').lean();
    return !!individual && sameRef(booking.supplierEntity, individual._id);
  },
  // Company owner: trips booked to the company, and trips of drivers whose supplierOwner is the company.
  supplier: async (user, booking) => {
    const supplier = await ownSupplier(user);
    if (!supplier) return false;
    if (sameRef(booking.supplierEntity, supplier._id)) return true;
    const driverId = driverRefOf(booking);
    if (!driverId) return false;
    const employee = await Driver.findOne({ _id: driverId, supplierOwner: supplier._id, isDeleted: false })
      .select('_id')
      .lean();
    return !!employee;
  },
};

/**
 * Throws 403 unless the requester participates in the booking: the owning customer,
 * the assigned driver, or the supplier (company owner or individual) that the trip belongs to.
 * Ownership only: callers decide whether staff roles bypass this check.
 *
 * @param {{ _id: any, role: string }} user - Authenticated requester (req.user)
 * @param {{ customer: any, driver?: any, supplierEntity?: any }} booking - Booking (refs may be populated or raw)
 * @returns {Promise<void>}
 */
export const assertBookingAccess = async (user, booking) => {
  const check = PARTICIPATION_CHECKS[user?.role];
  const allowed = check ? await check(user, booking) : false;
  if (!allowed) {
    throw new ApiError(403, 'Access denied');
  }
};

/**
 * Detail read access. Same as assertBookingAccess, plus open indents (no driver assigned)
 * are readable by every driver and supplier so they can review and express interest.
 *
 * @param {{ _id: any, role: string }} user
 * @param {{ customer: any, driver?: any, supplierEntity?: any }} booking
 * @returns {Promise<void>}
 */
export const assertBookingReadable = async (user, booking) => {
  if (UNSCOPED_ROLES.includes(user?.role)) return;
  const isOpenIndent = !driverRefOf(booking);
  if (['driver', 'supplier'].includes(user?.role) && isOpenIndent) return;
  await assertBookingAccess(user, booking);
};

export default assertBookingAccess;
