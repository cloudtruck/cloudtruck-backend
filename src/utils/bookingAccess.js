import Customer from '../models/customer.model.js';
import Driver from '../models/driver.model.js';
import Supplier from '../models/supplier.model.js';
import Vehicle from '../models/vehicle.model.js';
import ApiError from './ApiError.js';
import { staffHasPermission } from './staffPermissions.js';

const STAFF_ROLES = ['staff', 'internal'];

// Compare a booking reference (populated object or raw ObjectId) with a profile id.
const sameRef = (bookingRef, profileId) => {
  if (!bookingRef || !profileId) return false;
  return String(bookingRef._id ?? bookingRef) === String(profileId);
};

const refIdOf = (ref) => ref?._id ?? ref ?? null;

const ownDriver = (user) =>
  Driver.findOne({ user: user._id, isDeleted: false }).select('_id supplierOwner').lean();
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
  // Company owner: trips booked to the company, trips of its drivers (supplierOwner on the
  // driver), and trips using its trucks (supplierOwner on the vehicle).
  supplier: async (user, booking) => {
    const supplier = await ownSupplier(user);
    if (!supplier) return false;
    if (sameRef(booking.supplierEntity, supplier._id)) return true;

    const driverId = refIdOf(booking.driver);
    if (driverId) {
      const employee = await Driver.findOne({ _id: driverId, supplierOwner: supplier._id, isDeleted: false })
        .select('_id')
        .lean();
      if (employee) return true;
    }

    const vehicleId = refIdOf(booking.vehicle);
    if (vehicleId) {
      const truck = await Vehicle.findOne({ _id: vehicleId, supplierOwner: supplier._id }).select('_id').lean();
      if (truck) return true;
    }
    return false;
  },
};

/**
 * Whether the requester is a trip participant: the owning customer, the assigned driver,
 * or the supplier (company owner or individual) the trip belongs to. Ownership only;
 * staff are not participants (callers gate them by permission).
 *
 * @param {{ _id: any, role: string }} user
 * @param {{ customer?: any, driver?: any, supplierEntity?: any, vehicle?: any }} booking
 * @returns {Promise<boolean>}
 */
export const isBookingParticipant = async (user, booking) => {
  const check = PARTICIPATION_CHECKS[user?.role];
  return check ? check(user, booking) : false;
};

/**
 * Throws 403 unless the requester is a trip participant (see isBookingParticipant).
 *
 * @param {{ _id: any, role: string }} user - Authenticated requester (req.user)
 * @param {{ customer: any, driver?: any, supplierEntity?: any, vehicle?: any }} booking
 * @returns {Promise<void>}
 */
export const assertBookingAccess = async (user, booking) => {
  if (!(await isBookingParticipant(user, booking))) {
    throw new ApiError(403, 'Access denied');
  }
};

/**
 * Whether the requester is the driver currently assigned to the booking.
 * @param {{ _id: any, role: string }} user
 * @param {{ driver?: any }} booking
 * @returns {Promise<boolean>}
 */
export const isAssignedDriver = async (user, booking) => {
  if (user?.role !== 'driver') return false;
  const driver = await ownDriver(user);
  return !!driver && sameRef(booking.driver, driver._id);
};

/**
 * Whether the requester is the supplier the booking is booked to (supplierEntity). Narrower than
 * participation: a supplier whose truck or driver serves another company's trip does not count.
 * @param {{ _id: any, role: string }} user
 * @param {{ supplierEntity?: any }} booking
 * @returns {Promise<boolean>}
 */
export const isBookedSupplier = async (user, booking) => {
  if (user?.role !== 'supplier') return false;
  const supplier = await ownSupplier(user);
  return !!supplier && sameRef(booking.supplierEntity, supplier._id);
};

/**
 * Whether the requester may view tracking for the booking: super-admin; staff/internal with
 * tracking.read; or a trip participant.
 * @param {{ _id: any, role: string }} user
 * @param {Object} booking
 * @returns {Promise<boolean>}
 */
export const canViewTracking = async (user, booking) => {
  if (user?.role === 'super-admin') return true;
  if (STAFF_ROLES.includes(user?.role)) return staffHasPermission(user._id, 'tracking', 'read');
  return isBookingParticipant(user, booking);
};

/**
 * Whether a driver or supplier sees the booking as an open indent: no driver assigned and
 * either no company awarded (supplierEntity null) or the awarded company is the requester's own
 * (a supplier, or a driver whose company or individual supplier record it is).
 * Single definition for list scope, detail reads, and document reads.
 * @param {{ _id: any, role: string }} user
 * @param {{ driver?: any, supplierEntity?: any }} booking
 * @returns {Promise<boolean>}
 */
export const isOpenIndentFor = async (user, booking) => {
  if (refIdOf(booking.driver)) return false;
  const awardedTo = refIdOf(booking.supplierEntity);
  if (!awardedTo) return ['driver', 'supplier'].includes(user?.role);
  if (user?.role === 'supplier') {
    const supplier = await ownSupplier(user);
    return !!supplier && sameRef(booking.supplierEntity, supplier._id);
  }
  if (user?.role === 'driver') {
    const driver = await ownDriver(user);
    if (!driver) return false;
    if (driver.supplierOwner && sameRef(booking.supplierEntity, driver.supplierOwner)) return true;
    const individual = await Supplier.findOne({ driver: driver._id }).select('_id').lean();
    return !!individual && sameRef(booking.supplierEntity, individual._id);
  }
  return false;
};

/**
 * Detail read access for a booking.
 * - super-admin: always.
 * - staff and internal: need booking.read.
 * - driver and supplier: open indents (no driver assigned) and trip participants.
 * - customer: own bookings.
 *
 * @param {{ _id: any, role: string }} user
 * @param {{ customer: any, driver?: any, supplierEntity?: any, vehicle?: any }} booking
 * @returns {Promise<void>}
 */
export const assertBookingReadable = async (user, booking) => {
  if (user?.role === 'super-admin') return;
  if (STAFF_ROLES.includes(user?.role)) {
    if (await staffHasPermission(user._id, 'booking', 'read')) return;
    throw new ApiError(403, 'Access denied - Missing permission: read on booking');
  }
  if (['driver', 'supplier'].includes(user?.role) && (await isOpenIndentFor(user, booking))) return;
  await assertBookingAccess(user, booking);
};

export default assertBookingAccess;
