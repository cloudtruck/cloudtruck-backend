import Booking from '../models/booking.model.js';
import mongoose from 'mongoose';
import Customer from '../models/customer.model.js';
import Driver from '../models/driver.model.js';
import Supplier from '../models/supplier.model.js';
import { assertBookingAccess, assertBookingReadable, isBookedSupplier, isOpenIndentFor } from '../utils/bookingAccess.js';
import { ACTIVE_BOOKING_STATUSES } from '../config/constants.js';
import { staffHasPermission } from '../utils/staffPermissions.js';
import { escapeRegex } from '../utils/escapeRegex.js';
import Vehicle from '../models/vehicle.model.js';
import Staff from '../models/staff.model.js';
import User from '../models/user.model.js';
import AuditLog from '../models/auditLog.model.js';
import NotificationService from './notification.service.js';
import DocumentService from './document.service.js';
import LocationService from './location.service.js';
import EwayBillService from './ewayBill.service.js';
import EwayBill from '../models/ewayBill.model.js';
import MasterData from '../models/masterData.model.js';
import OrganizationSettings from '../models/organizationSettings.model.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';
import { getRedisClient } from '../config/redis.js';
import { addTrip as ftAddTrip } from './freighttiger.service.js';

// Notifications address Users; Booking.customer is a Customer doc/id.
const customerUserId = async (customerRef) => {
  if (customerRef?.user) return customerRef.user;
  if (!customerRef) return null;
  const c = await Customer.findById(customerRef._id || customerRef).select('user').lean();
  return c?.user || null;
};

const bookingStatusNotifications = {
  assigned: ['Truck Assigned', 'A truck has been assigned to your booking'],
  'driver-en-route': ['Driver En Route', 'Your driver is on the way to the pickup location'],
  'reached-pickup': ['Reached Pickup', 'Your driver has reached the pickup location'],
  loaded: ['Cargo Loaded', 'Your cargo has been loaded and shipment started'],
  'in-transit': ['In Transit', 'Your shipment is now in transit'],
  'reached-destination': ['Reached Destination', 'Your shipment has reached its destination'],
  unloading: ['Unloading', 'Your cargo is being unloaded'],
  delivered: ['Delivered', 'Your shipment has been delivered'],
  'pod-received': ['POD Received', 'Proof of delivery has been uploaded'],
  closed: ['Booking Closed', 'Your booking has been closed'],
  cancelled: ['Booking Cancelled', 'Your booking has been cancelled'],
};

// Notifications are best-effort: a failure here must never undo or fail a committed status change.
// `label` only feeds the warning log line.
async function notifyBestEffort(booking, label, send) {
  try {
    await send();
  } catch (err) {
    logger.warn(`Booking ${booking.bookingId} ${label} failed: ${err.message}`);
  }
}

async function sendBookingStatusNotification(booking, status) {
  const notification = bookingStatusNotifications[status];
  if (!notification) return;
  await notifyBestEffort(booking, `${status} customer notification`, async () => {
    await NotificationService.sendNotification({
      recipient: await customerUserId(booking.customer),
      type: `booking_${status}`,
      title: notification[0],
      message: notification[1],
      entityType: 'booking',
      entityId: booking._id,
      channels: ['push', 'in-app'],
    });
  });
}

async function sendBookingQuoteNotification(booking) {
  await notifyBestEffort(booking, 'quote customer notification', async () => {
    await NotificationService.sendNotification({
      recipient: await customerUserId(booking.customer),
      type: 'booking_quoted',
      title: 'Your quote is ready',
      message: `${booking.pickup?.city || 'Pickup'} to ${booking.drop?.city || 'destination'}: ₹${booking.customerPrice.toLocaleString('en-IN')}`,
      entityType: 'booking',
      entityId: booking._id,
      channels: ['push', 'in-app'],
    });
  });
}

async function sendQuoteAcceptedNotification(booking) {
  await notifyBestEffort(booking, 'quote-accepted staff notification', async () => {
    if (!booking.quote?.quotedBy) return;
    await NotificationService.sendNotification({
      recipient: booking.quote.quotedBy,
      type: 'booking_quote_accepted',
      title: 'Customer accepted the quote',
      message: `Booking ${booking.bookingId}: ₹${booking.customerPrice.toLocaleString('en-IN')} accepted`,
      entityType: 'booking',
      entityId: booking._id,
      channels: ['push', 'in-app'],
    });
  });
}

async function sendDriverBookingNotification(booking, driverOrQuery, status) {
  if (!['assigned', 'cancelled'].includes(status)) return;
  await notifyBestEffort(booking, `${status} driver notification`, async () => {
    const driver = await driverOrQuery;
    if (!driver?.user) return;
    await NotificationService.sendNotification({
      recipient: driver.user,
      type: `booking_${status}`,
      title: status === 'assigned' ? 'New Booking Assigned' : 'Booking Cancelled',
      message: status === 'assigned'
        ? `You have been assigned booking ${booking.bookingId}`
        : `Booking ${booking.bookingId} has been cancelled`,
      entityType: 'booking',
      entityId: booking._id,
      channels: ['in-app'],
    });
  });
}

// Live booking by Mongo _id or public bookingId; 404 when missing or soft-deleted.
async function findLiveBookingOr404(bookingId) {
  const booking = await Booking.findOne({
    $or: [...(mongoose.isValidObjectId(bookingId) ? [{ _id: bookingId }] : []), { bookingId }],
    isDeleted: false,
  });
  if (!booking) throw new ApiError(404, 'Booking not found');
  return booking;
}

const STAFF_ROLES = ['staff', 'internal', 'super-admin'];
const QUOTABLE_STATUSES = ['created', 'under-review'];

const DASHBOARD_CACHE_TTL = 60; // seconds
const DASHBOARD_CACHE_KEYS = [
  'dashboard:statusBreakdown',
  'dashboard:branchKpi',
  'dashboard:driverStats',
  'dashboard:ringCounts',
];

async function cacheGet(key) {
  try {
    const val = await getRedisClient().get(key);
    return val ? JSON.parse(val) : null;
  } catch {
    return null;
  }
}

async function cacheSet(key, value, ttl = DASHBOARD_CACHE_TTL) {
  try {
    await getRedisClient().set(key, JSON.stringify(value), { EX: ttl });
  } catch {
    // Redis unavailable — degrade gracefully, do not throw
  }
}

async function cacheDel(...keys) {
  try {
    if (keys.length > 0) await getRedisClient().del(keys);
  } catch {
    // ignore
  }
}

/**
 * Booking Service
 * Handles all booking lifecycle operations
 */
class BookingService {
  /**
   * Create new booking
   * @param {Object} data - Booking data
   * @param {string} userId - User ID of the person creating the booking
   * @param {Array} files - Uploaded files
   * @returns {Promise<Object>} Created booking
   */
  static async createBooking(data, userId, files = []) {
    const {
      pickupCity,
      pickupState,
      pickupPincode,
      pickupLat,
      pickupLng,
      pickupAddress,
      pickupContactName,
      pickupContactPhone,
      pickupContactGst,
      dropCity,
      dropState,
      dropPincode,
      dropLat,
      dropLng,
      dropAddress,
      dropContactName,
      dropContactPhone,
      dropContactGst,
      materialType,
      weight,
      weightUnit,
      truckType,
      bodyType,
      loadDate,
      expectedDeliveryDate,
      advanceRequired,
      additionalInstructions,
      expectedAmount,
      isHazardous,
      isFragile,
      requiresTemperatureControl,
      priority,
      customerId, // Optional customer profile ID for admin creation
      // Digitify / indent fields
      laneCode,
      sourceCode,
      destinationCode,
      supplierEntity,
      loadType,
      exim,
      trafficController,
      supplierPrice,
      customerPrice,
      ratePerTon,
      expiryTime,
      postToSupplier,
      remarks,
      numberOfTrucks,
      // Direct Load / Direct Invoice fields
      vehicleId,
      driverId: driverIdFromData,
      customerAdvancePct,
      supplierAdvancePct,
      customerOnDelivery,
      customerPaysSupplier,
      supplierPaysSupplier,
      customerPodBalance,
      supplierPodBalance,
      invoiceTo,
      invoiceParty,
      payTo,
      accountNo,
      podType,
      tripKm,
      bookingType,
      invoiceNo,
      ewayBillNo,
    } = data;

    // Verify customer exists
    let customer;
    if (customerId && mongoose.isValidObjectId(customerId)) {
      customer = await Customer.findOne({ _id: customerId, isDeleted: false });
    } else {
      customer = await Customer.findOne({ user: userId, isDeleted: false });
    }

    if (!customer) {
      throw new ApiError(404, 'Customer profile not found');
    }

    // Check credit limit if applicable
    if (customer.creditLimit > 0 && customer.outstandingAmount >= customer.creditLimit) {
      throw new ApiError(400, 'Credit limit exceeded. Please clear dues.');
    }

    // Validate truckType against master data
    const validTruckType = await MasterData.findOne({
      category: 'truck-type',
      key: truckType,
      isActive: true,
      isDeleted: false
    });
    if (!validTruckType) {
      throw new ApiError(400, `Invalid truck type: '${truckType}'. Use a valid truck type from master data.`);
    }

    // Geocode Pickup
    let finalPickupLat = pickupLat;
    let finalPickupLng = pickupLng;
    let finalPickupAddress = pickupAddress;
    let finalPickupState = pickupState;
    let pickupPlaceId = null;

    if (!pickupLat || !pickupLng) {
      const geocoded = await LocationService.geocodeAddress(`${pickupAddress}, ${pickupCity}`);
      if (geocoded) {
        finalPickupLat = geocoded.latitude;
        finalPickupLng = geocoded.longitude;
        finalPickupAddress = geocoded.formattedAddress;
        pickupPlaceId = geocoded.placeId;
        if (!finalPickupState && geocoded.state) finalPickupState = geocoded.state;
      }
      // If geocoding unavailable, continue without coordinates
    } else {
      const reversed = await LocationService.reverseGeocode(pickupLat, pickupLng);
      if (reversed) {
        pickupPlaceId = reversed.placeId;
        if (!pickupAddress) finalPickupAddress = reversed.formattedAddress;
        if (!finalPickupState && reversed.state) finalPickupState = reversed.state;
      }
    }

    if (!finalPickupState && finalPickupAddress) {
      const parts = finalPickupAddress.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length > 1) {
        finalPickupState = parts[parts.length - 1].replace(/\b\d{6}\b/, '').replace(/India/i, '').trim();
      }
    }

    // Geocode Drop
    let finalDropLat = dropLat;
    let finalDropLng = dropLng;
    let finalDropAddress = dropAddress;
    let finalDropState = dropState;
    let dropPlaceId = null;

    if (!dropLat || !dropLng) {
      const geocoded = await LocationService.geocodeAddress(`${dropAddress}, ${dropCity}`);
      if (geocoded) {
        finalDropLat = geocoded.latitude;
        finalDropLng = geocoded.longitude;
        finalDropAddress = geocoded.formattedAddress;
        dropPlaceId = geocoded.placeId;
        if (!finalDropState && geocoded.state) finalDropState = geocoded.state;
      }
      // If geocoding unavailable, continue without coordinates
    } else {
      const reversed = await LocationService.reverseGeocode(dropLat, dropLng);
      if (reversed) {
        dropPlaceId = reversed.placeId;
        if (!dropAddress) finalDropAddress = reversed.formattedAddress;
        if (!finalDropState && reversed.state) finalDropState = reversed.state;
      }
    }

    if (!finalDropState && finalDropAddress) {
      const parts = finalDropAddress.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length > 1) {
        finalDropState = parts[parts.length - 1].replace(/\b\d{6}\b/, '').replace(/India/i, '').trim();
      }
    }

    const loadDateObj = loadDate ? new Date(loadDate) : null;

    // Generate LR number from the org's branch series (e.g. "CTPL/07/01") ahead of the
    // transaction — it's backed by its own atomic counter, independent of the booking transaction.
    let lrNumber = null;
    try {
      const orgSettings = await OrganizationSettings.getInstance();
      lrNumber = await orgSettings.getNextLrNumber();
    } catch (err) {
      logger.warn(`Failed to generate LR number from org series: ${err.message}`);
    }

    // Create booking + update customer metrics in a transaction
    const session = await mongoose.startSession();
    let booking;
    try {
      await session.withTransaction(async () => {
        // bookingId is generated atomically by the model's pre-save hook
        const [created] = await Booking.create([{
          customer: customer._id,
          ...(lrNumber && { lrDetails: { lrNumber, lrDate: new Date() } }),
          pickup: {
            city: pickupCity,
            state: finalPickupState,
            address: finalPickupAddress,
            pincode: pickupPincode || undefined,
            location: {
              type: 'Point',
              coordinates: [finalPickupLng, finalPickupLat]
            },
            placeId: pickupPlaceId,
            contactPerson: {
              name: pickupContactName,
              phone: pickupContactPhone,
              gstNumber: pickupContactGst
            }
          },
          drop: {
            city: dropCity,
            state: finalDropState,
            address: finalDropAddress,
            pincode: dropPincode || undefined,
            location: {
              type: 'Point',
              coordinates: [finalDropLng, finalDropLat]
            },
            placeId: dropPlaceId,
            contactPerson: {
              name: dropContactName,
              phone: dropContactPhone,
              gstNumber: dropContactGst
            }
          },
          materialType,
          weight: {
            value: (weight && typeof weight === 'object') ? weight.value : weight,
            unit: (weight && typeof weight === 'object' && weight.unit) ? weight.unit : (weightUnit || 'tons')
          },
          truckTypeNeeded: truckType,
          bodyType: bodyType || 'open',
          ...(loadDateObj && {
            loadDate: loadDateObj,
            loadTime: loadDateObj.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' }),
          }),
          ...(expectedDeliveryDate && { expectedDeliveryDate: new Date(expectedDeliveryDate) }),
          advanceRequired,
          additionalInstructions,
          expectedAmount,
          isHazardous: isHazardous || false,
          isFragile: isFragile || false,
          requiresTemperatureControl: requiresTemperatureControl || false,
          priority: priority || 'medium',
          numberOfTrucks: numberOfTrucks || 1,
          // Digitify / indent fields
          laneCode: laneCode || undefined,
          sourceCode: sourceCode || undefined,
          destinationCode: destinationCode || undefined,
          supplierEntity: supplierEntity || undefined,
          loadType: loadType || null,
          exim: exim || 'domestic',
          trafficController: trafficController || undefined,
          supplierPrice: supplierPrice || 0,
          customerPrice: customerPrice || expectedAmount || 0,
          ratePerTon: ratePerTon || false,
          expiryTime: expiryTime ? new Date(expiryTime) : undefined,
          postToSupplier: postToSupplier !== false,
          remarks: remarks || undefined,
          createdByStaff: userId,
          // Direct Load / Direct Invoice fields
          customerAdvancePct: customerAdvancePct || 0,
          supplierAdvancePct: supplierAdvancePct || 0,
          customerOnDelivery: customerOnDelivery || 0,
          customerPaysSupplier: customerPaysSupplier || 0,
          supplierPaysSupplier: supplierPaysSupplier || 0,
          customerPodBalance: customerPodBalance || 0,
          supplierPodBalance: supplierPodBalance || 0,
          invoiceTo: invoiceTo || undefined,
          invoiceParty: invoiceParty || 'consignor',
          payTo: payTo || undefined,
          accountNo: accountNo || undefined,
          podType: podType || undefined,
          tripKm: tripKm || undefined,
          bookingType: bookingType || 'indent',
          invoiceNo: invoiceNo || undefined,
          ewayBillNo: ewayBillNo || undefined,
          status: 'created',
          statusHistory: [
            {
              status: 'created',
              updatedBy: userId,
              timestamp: new Date()
            }
          ]
        }], { session });

        booking = created;
        await booking.calculateDistance();

        // Update customer metrics atomically
        customer.businessMetrics.totalBookings += 1;
        await customer.save({ session });
        await booking.save({ session });
      });
    } finally {
      await session.endSession();
    }

    // Auto-assign vehicle and driver if provided (Direct Load / Direct Invoice)
    if (vehicleId && mongoose.isValidObjectId(vehicleId)) {
      try {
        const vehicle = await Vehicle.findById(vehicleId);
        if (vehicle) {
          booking.vehicle = vehicle._id;
          // If driverId not provided, try to find driver from vehicle's owner
          let resolvedDriverId = driverIdFromData;
          if (!resolvedDriverId && vehicle.currentDriver) resolvedDriverId = vehicle.currentDriver;
          if (!resolvedDriverId && vehicle.owner) resolvedDriverId = vehicle.owner;
          if (resolvedDriverId && mongoose.isValidObjectId(resolvedDriverId)) {
            const driver = await Driver.findById(resolvedDriverId);
            if (driver) {
              booking.driver = driver._id;
              booking.status = 'assigned';
              booking.statusHistory.push({ status: 'assigned', updatedBy: userId, timestamp: new Date() });
              // Update driver availability
              driver.currentBooking = booking._id;
              driver.availability = 'on-trip';
              await driver.save();
              // Update vehicle
              vehicle.availability = 'on-trip';
              await vehicle.save();
              await sendBookingStatusNotification(booking, 'assigned');
              await sendDriverBookingNotification(booking, driver, 'assigned');
            }
          }
          await booking.save();
        }
      } catch (assignErr) {
        // Non-fatal: booking created, assignment just failed silently
        logger.error('Direct load auto-assign failed:', assignErr);
      }
    }

    // Attach uploaded cargo images (if any) — outside transaction, non-critical
    if (Array.isArray(files) && files.length > 0) {
      const cargoFiles = files.filter(f => f.fieldname === 'cargoImages');
      if (cargoFiles.length > 0) {
        const uploadedDocs = [];
        for (const file of cargoFiles) {
          try {
            const doc = await DocumentService.createDocument({
              entityType: 'booking',
              entityId: booking._id,
              documentType: 'cargo-image',
              file
            }, customer._id);
            uploadedDocs.push(doc);
            booking.cargoDocuments = booking.cargoDocuments || [];
            booking.cargoDocuments.push(doc._id);
          } catch (err) {
            logger.error('Failed to upload cargo image during booking creation:', err);
          }
        }
        if (uploadedDocs.length) {
          await booking.save();
        }
      }
    }

    // Send notifications — fire-and-forget, don't block API response
    const bookingId = booking.bookingId;

    customerUserId(customer)
      .then(uid => NotificationService.sendNotification({
        recipient: uid,
        type: 'booking_created',
        title: 'Booking Created',
        message: `Your booking ${bookingId} has been created successfully`,
        entityType: 'booking',
        entityId: booking._id,
        channels: ['push', 'in-app']
      }))
      .catch(err => logger.error('Failed to send booking created notification:', err));

    // Notify staff in parallel
    Staff.find({ isActive: true, department: 'operations' }).then(staffUsers => {
      Promise.allSettled(
        staffUsers.map(staff =>
          NotificationService.sendNotification({
            recipient: staff.user,
            type: 'new_booking_request',
            title: 'New Booking Request',
            message: `New booking ${bookingId} from ${pickupCity} to ${dropCity}`,
            entityType: 'booking',
            entityId: booking._id,
            channels: ['in-app']
          })
        )
      ).catch(err => logger.error('Failed to send staff notifications:', err));
    }).catch(err => logger.error('Failed to fetch staff for notifications:', err));

    // Audit log — fire-and-forget
    AuditLog.create({
      user: userId,
      action: 'CREATE_BOOKING',
      entityType: 'booking',
      entityId: booking._id,
      changes: {
        before: null,
        after: booking.toObject()
      }
    }).catch(err => logger.error('Failed to create audit log for booking:', err));

    cacheDel(...DASHBOARD_CACHE_KEYS);
    return booking;
  }

  /**
   * List bookings on behalf of a requester (A1). Customer, driver, and supplier are scoped
   * to their own records, and client-supplied customerId/driverId/supplier filters cannot
   * widen that scope. Staff and super-admin keep the unscoped list.
   * @param {{ _id: any, role: string }} user - Authenticated requester (req.user)
   * @param {Object} filters - Query filters from the request
   * @param {Object} pagination - Pagination options
   * @returns {Promise<Object>} Paginated result from getBookings
   */
  static async getBookingsForRequester(user, filters = {}, pagination = {}) {
    const scoped = await BookingService.#scopeFiltersFor(user, filters);
    return BookingService.getBookings(scoped, pagination, {});
  }

  static #UNSCOPED_ROLES = new Set(['staff', 'internal', 'super-admin']);

  static async #scopeFiltersFor(user, filters) {
    if (BookingService.#UNSCOPED_ROLES.has(user.role)) return filters;

    switch (user.role) {
      case 'customer': {
        const profile = await Customer.findOne({ user: user._id, isDeleted: false }).select('_id').lean();
        if (!profile) throw new ApiError(404, 'Customer profile not found');
        return { ...filters, customerId: profile._id };
      }
      case 'driver': {
        const profile = await Driver.findOne({ user: user._id, isDeleted: false }).select('_id supplierOwner').lean();
        if (!profile) throw new ApiError(404, 'Driver profile not found');
        // Open indents: unawarded, or awarded to the driver's own company
        const visible = [{ driver: null, supplierEntity: null }, { driver: profile._id }];
        if (profile.supplierOwner) visible.push({ driver: null, supplierEntity: profile.supplierOwner });
        const individual = await Supplier.findOne({ driver: profile._id }).select('_id').lean();
        if (individual) visible.push({ supplierEntity: individual._id });
        return { ...filters, extraConditions: [{ $or: visible }] };
      }
      case 'supplier': {
        const profile = await Supplier.findOne({ user: user._id }).select('_id').lean();
        if (!profile) throw new ApiError(404, 'Supplier profile not found');
        const employees = await Driver.find({ supplierOwner: profile._id, isDeleted: false }).select('_id').lean();
        const visible = [
          { driver: null, supplierEntity: null },
          { supplierEntity: profile._id },
          { driver: { $in: employees.map((d) => d._id) } },
        ];
        return { ...filters, extraConditions: [{ $or: visible }] };
      }
      default:
        throw new ApiError(403, 'Access denied');
    }
  }

  /**
   * Get bookings with filters and pagination (no access check; use getBookingsForRequester for requests)
   * @param {Object} filters - Query filters
   * @param {Object} pagination - Pagination options
   * @param {Object} [options] - { maskCustomer }
   * @returns {Promise<Object>} Bookings with pagination
   */
  static async getBookings(filters = {}, pagination = {}, options = {}) {
    const {
      customerId,
      driverId,
      extraConditions,
      driverUnassigned,
      status,
      paymentStatus,
      startDate,
      endDate,
      truckType,
      podPending,
      lrPending,
      city,
      search,
      bookingType,
      awaitingQuote,
      quoteAccepted
    } = filters;

    const { maskCustomer = false } = options;

    const query = { isDeleted: false };
    if (extraConditions?.length) query.$and = [...extraConditions];

    if (bookingType) {
      const types = bookingType.split(',').map(t => t.trim()).filter(Boolean);
      query.bookingType = types.length === 1 ? types[0] : { $in: types };
    }

    if (awaitingQuote === true) {
      query.customerPrice = { $in: [0, null] };
      // Same statuses setQuote accepts, so every queued booking can actually be quoted.
      query.$and = [...(query.$and || []), { status: { $in: QUOTABLE_STATUSES } }];
    }

    if (quoteAccepted === true) {
      query['quote.acceptedAt'] = { $type: 'date' };
      query.$and = [...(query.$and || []), { status: { $in: QUOTABLE_STATUSES } }];
    }

    if (customerId) query.customer = customerId;
    if (driverId) query.driver = driverId;
    if (driverUnassigned === true) query.driver = null;
    if (status) {
      if (Array.isArray(status)) {
        query.status = { $in: status };
      } else {
        query.status = status;
      }
    }
    if (paymentStatus) query.paymentStatus = paymentStatus;
    if (truckType) {
      const normalize = t => (t && typeof t === 'object' ? t.key : t);
      const typeArray = Array.isArray(truckType) ? truckType.map(normalize) : [normalize(truckType)];
      query.truckTypeNeeded = { $in: typeArray };
    }
    if (podPending === true) {
      query.status = query.status || { $in: ['delivered'] };
      query.$or = [
        { podDocuments: { $exists: false } },
        { podDocuments: { $size: 0 } }
      ];
    } else if (podPending === false) {
      query.podDocuments = { $exists: true, $not: { $size: 0 } };
    }
    if (lrPending === true) {
      if (!query.status) {
        query.status = { $in: ACTIVE_BOOKING_STATUSES };
      }
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { 'lrDetails.uploadedAt': { $exists: false } },
          { 'lrDetails.uploadedAt': null },
        ]
      });
    }
    if (startDate || endDate) {
      query.loadDate = {};
      if (startDate) query.loadDate.$gte = new Date(startDate);
      if (endDate) query.loadDate.$lte = new Date(endDate);
    }
    if (city) {
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { 'pickup.city': new RegExp(escapeRegex(city), 'i') },
          { 'drop.city': new RegExp(escapeRegex(city), 'i') }
        ]
      });
    }

    if (search) {
      const searchRegex = new RegExp(escapeRegex(search), 'i');

      // Pre-lookup: customers matching search term
      const matchingCustomers = await Customer.find({
        companyName: searchRegex
      }).select('_id');
      const customerIds = matchingCustomers.map((c) => c._id);

      // Pre-lookup: staff (trafficController / createdByStaff) matching search term
      const matchingStaff = await Staff.find({
        name: searchRegex,
        isDeleted: false
      }).select('_id user');
      const staffIds = matchingStaff.map((s) => s._id);
      const staffUserIds = matchingStaff.map((s) => s.user).filter(Boolean);

      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          // ID & reference numbers
          { bookingId: searchRegex },
          { invoiceNo: searchRegex },
          { shipmentNo: searchRegex },
          { laneCode: searchRegex },
          { sourceCode: searchRegex },
          { destinationCode: searchRegex },
          { 'lrDetails.lrNumber': searchRegex },

          // Cargo & logistics
          { materialType: searchRegex },
          { truckTypeNeeded: searchRegex },
          { remarks: searchRegex },

          // Locations (pickup/drop city)
          { 'pickup.city': searchRegex },
          { 'drop.city': searchRegex },

          // Related entities
          { customer: { $in: customerIds } },
          { trafficController: { $in: staffIds } },
          { createdByStaff: { $in: staffUserIds } },
        ]
      });
    }

    const customerSelect = maskCustomer ? 'companyName' : 'companyName phone email';

    const result = await Booking.paginate(query, {
      page: pagination.page || 1,
      limit: pagination.limit || 20,
      sort: pagination.sort || { createdAt: -1 },
      populate: [
        { path: 'customer', select: customerSelect },
        { path: 'quote.quotedBy', select: 'name email' },
        { path: 'driver', select: 'name user', populate: { path: 'user', select: 'phone' } },
        { path: 'vehicle', select: 'vehicleNumber truckType availability verificationStatus' },
        { path: 'supplierEntity', select: 'displayName companyName phone city supplierType' },
        {
          path: 'assignedBy',
          select: 'name department',
          populate: { path: 'user', select: 'phone' }
        },
        { path: 'supervisor', select: 'name department', populate: { path: 'user', select: 'phone' } },
        { path: 'trafficController', select: 'name department', populate: { path: 'user', select: 'phone' } },
      ]
    });

    // Enrich populated fields for frontend consumption
    const docs = result.data || [];
    if (docs.length) {
      const userIds = new Set();
      for (const b of docs) {
        if (b.createdByStaff) userIds.add(b.createdByStaff.toString());
      }
      const staffByUser = {};
      if (userIds.size) {
        const ids = [...userIds];
        const staffList = await Staff.find({ user: { $in: ids }, isDeleted: false }).select('user name').lean();
        for (const s of staffList) staffByUser[s.user.toString()] = s.name;
        // For user IDs with no Staff record (super-admin/internal), fall back to User email
        const missingIds = ids.filter(id => !staffByUser[id.toString()]);
        if (missingIds.length) {
          const userList = await User.find({ _id: { $in: missingIds } }).select('_id email').lean();
          for (const u of userList) staffByUser[u._id.toString()] = u.email || null;
        }
      }
      result.data = docs.map(b => {
        const plain = b.toObject ? b.toObject() : { ...b };
        // Flatten createdByStaff (User ref) → { _id, name }
        if (plain.createdByStaff) {
          const uid = plain.createdByStaff.toString();
          plain.createdByStaff = { _id: plain.createdByStaff, name: staffByUser[uid] || null };
        }
        // Flatten driver.phone from nested user populate
        if (plain.driver && plain.driver.user) {
          plain.driver = {
            ...plain.driver,
            phone: plain.driver.user?.phone || null,
          };
        }
        return plain;
      });
    }

    return result;
  }

  /**
   * Get booking by ID
   * @param {string} bookingId - Booking ID
   * @param {string} userId - User ID (for authorization)
   * @param {string} userRole - User role
   * @returns {Promise<Object>} Booking details
   */
  static async getBookingById(bookingId, userId, userRole) {
    let query = Booking.findOne({
      $or: [{ _id: bookingId }, { bookingId }],
      isDeleted: false
    });

    // A missing customer or driver profile is a 404
    if (userRole === 'customer' && !(await Customer.exists({ user: userId, isDeleted: false }))) {
      throw new ApiError(404, 'Customer profile not found');
    }
    if (userRole === 'driver' && !(await Driver.exists({ user: userId, isDeleted: false }))) {
      throw new ApiError(404, 'Driver profile not found');
    }

    // Privacy: Drivers should not see customer contact details
    const customerFields = userRole === 'driver' 
      ? 'companyName' 
      : 'companyName phone email gstNumber';

    query = query
      .populate('customer', customerFields)
      .populate({ path: 'quote.quotedBy', select: 'name email' })
      .populate('driver', 'name phone licenseNumber')
      .populate('vehicle', 'vehicleNumber truckType capacity availability verificationStatus currentBooking expiryDates')
      .populate({
        path: 'assignedBy',
        select: 'name department',
        populate: { path: 'user', select: 'phone' }
      })
      .populate('payments')
      .populate({ path: 'supervisor', select: 'name department', populate: { path: 'user', select: 'phone' } })
      .populate({ path: 'trafficController', select: 'name department', populate: { path: 'user', select: 'phone' } })
      .populate({ path: 'lrDetails.documents', select: 'url format resourceType type uploadedAt meta' })
      .populate({ path: 'lrDetails.uploadedBy', select: 'name' })
      .populate({ path: 'podDetails.receiverSignatureDocument', select: 'url format resourceType' })
      .populate({ path: 'podDocuments', select: 'url format resourceType type uploadedAt meta' })
      .populate({ path: 'lrCopyDocuments', select: 'url format resourceType type uploadedAt meta' })
      .populate({ path: 'weightSlipDocuments', select: 'url format resourceType type uploadedAt meta' })
      .populate({ path: 'loadingDocuments', select: 'url format resourceType type uploadedAt meta' })
      .populate({ path: 'otherDocuments', select: 'url format resourceType type uploadedAt meta' });

    // Bidding tab in CRM needs bidder names/phones; other roles keep IDs only
    // (drivers and customers must not see other bidders' contact details)
    if (STAFF_ROLES.includes(userRole)) {
      query = query
        .populate({ path: 'interestedDrivers.driver', select: 'name user', populate: { path: 'user', select: 'phone' } })
        .populate({ path: 'interestedDrivers.supplier', select: 'displayName phone' });
    }

    const booking = await query;

    if (!booking) {
      throw new ApiError(404, 'Booking not found');
    }

    // Authorization: participants and, for drivers and suppliers, open indents
    await assertBookingReadable({ _id: userId, role: userRole }, booking);

    return booking;
  }

  /**
   * Update booking status
   * @param {string} bookingId - Booking ID
   * @param {string} newStatus - New status
   * @param {{ _id: any, role: string }} user - Authenticated requester (req.user)
   * @param {Object} metadata - Additional metadata
   * @returns {Promise<Object>} Updated booking
   */
  static async updateStatus(bookingId, newStatus, user, metadata = {}) {
    const booking = await Booking.findOne({
      $or: [{ _id: bookingId }, { bookingId }],
      isDeleted: false
    });

    if (!booking) {
      throw new ApiError(404, 'Booking not found');
    }

    // Drivers move their own trips; suppliers only trips booked to them. Staff are gated by permission at the route.
    if (user.role === 'driver') {
      await assertBookingAccess(user, booking);
    } else if (user.role === 'supplier' && !(await isBookedSupplier(user, booking))) {
      throw new ApiError(403, 'Access denied');
    }

    // Cancelling has its own rule (POST /:id/cancel): drivers and suppliers may not cancel.
    if (newStatus === 'cancelled' && ['driver', 'supplier'].includes(user.role)) {
      throw new ApiError(403, 'Access denied - Drivers and suppliers cannot cancel a booking');
    }

    // Validate status transition
    const validTransitions = {
      created: ['under-review', 'cancelled'],
      'under-review': ['cancelled'],
      assigned: ['driver-en-route', 'cancelled'],
      'driver-en-route': ['reached-pickup', 'cancelled'],
      'reached-pickup': ['loaded', 'cancelled'],
      loaded: ['in-transit', 'cancelled'],
      'in-transit': ['reached-destination', 'cancelled'],
      'reached-destination': ['unloading', 'cancelled'],
      unloading: ['delivered', 'cancelled'],
      delivered: ['pod-received'],
      'pod-received': ['closed']
    };

    if (!validTransitions[booking.status]?.includes(newStatus)) {
      throw new ApiError(400, `Invalid status transition from ${booking.status} to ${newStatus}`);
    }

    if (newStatus === 'assigned' && (!booking.driver || !booking.vehicle)) {
      throw new ApiError(400, 'Cannot set status to assigned: driver and vehicle must be assigned first');
    }

    // Store old status for audit
    const oldStatus = booking.status;

    // Update status
    booking.status = newStatus;
    booking.statusHistory.push({
      status: newStatus,
      updatedBy: user._id,
      timestamp: new Date(),
      notes: metadata.note
    });

    if (newStatus === 'loaded') {
      booking.actualLoadTime = new Date();
    } else if (newStatus === 'delivered') {
      booking.actualDeliveryTime = new Date();

      // Update metrics for driver, vehicle and customer
      if (booking.driver) {
        await Driver.findByIdAndUpdate(booking.driver, {
          $inc: { 
            totalTrips: 1, 
            'performance.completedTrips': 1 
          }
        });
      }
      if (booking.vehicle) {
        await Vehicle.findByIdAndUpdate(booking.vehicle, {
          $inc: { 
            'stats.totalTrips': 1, 
            'stats.completedTrips': 1 
          }
        });
      }
      if (booking.customer) {
        await Customer.findByIdAndUpdate(booking.customer, {
          $inc: { 'businessMetrics.completedBookings': 1 }
        });
      }
    } else if (newStatus === 'cancelled') {
      if (booking.customer) {
        await Customer.findByIdAndUpdate(booking.customer, {
          $inc: { 'businessMetrics.cancelledBookings': 1 }
        });
      }
    }

    // Register trip on FreightTiger when driver departs (first active GPS status)
    if (newStatus === 'driver-en-route' && !booking.ftIntegration?.tripId) {
      try {
        const populatedBooking = await Booking.findById(booking._id)
          .populate({ path: 'driver', select: 'name user', populate: { path: 'user', select: 'phone' } })
          .populate('vehicle', 'vehicleNumber')
          .lean();
        const ftResult = await ftAddTrip(populatedBooking);
        booking.ftIntegration = {
          tripId:       ftResult.tripId,
          feedUniqueId: ftResult.feedUniqueId,
          shareUrl:     ftResult.shareUrl,
          syncedAt:     new Date()
        };
      } catch (ftErr) {
        // FT failure must not block the booking status update
        logger.error('FreightTiger addTrip failed', { bookingId: booking._id, error: ftErr.message });
      }
    }

    // Update driver and vehicle availability based on status
    const onTripStatuses = ['driver-en-route', 'reached-pickup', 'loaded', 'in-transit'];
    const availableStatuses = ['reached-destination', 'unloading', 'delivered', 'pod-received'];

    if (onTripStatuses.includes(newStatus)) {
      if (booking.driver) {
        await Driver.findByIdAndUpdate(booking.driver, { availability: 'on-trip' });
      }
      if (booking.vehicle) {
        await Vehicle.findByIdAndUpdate(booking.vehicle, { availability: 'on-trip' });
      }
    } else if (availableStatuses.includes(newStatus)) {
      if (booking.driver) {
        const driver = await Driver.findById(booking.driver);
        if (driver) {
          // Reset availability — booking has reached a terminal/available state.
          // Don't guard on currentBooking match; seeded/legacy drivers may not have it set.
          if (!driver.nextBooking) {
            driver.availability = 'available';
            driver.currentBooking = null;
          }

          // Update last known location to destination on reached-destination
          if (newStatus === 'reached-destination' && booking.drop && booking.drop.location) {
            driver.lastKnownLocation = booking.drop.location;
            driver.lastLocationAt = new Date();
          }
          await driver.save();

          if (newStatus === 'reached-destination') {
            // Send notification to driver about availability
            await NotificationService.sendNotification({
              recipient: driver.user,
              type: 'driver_available_for_return',
              title: 'You are now available',
              message: `You have reached destination for ${booking.bookingId} and are available for new bookings from this location.`,
              entityType: 'driver',
              entityId: driver._id,
              channels: ['push', 'in-app']
            });
          }
        }
      }
      if (booking.vehicle) {
        await Vehicle.findByIdAndUpdate(booking.vehicle, { availability: 'available' });
      }
    } else if (newStatus === 'closed') {
      // Final release or promotion of next booking
      if (booking.driver) {
        const driver = await Driver.findById(booking.driver);
        if (driver) {
          // Only promote/clear if the booking being closed IS the current one
          if (driver.currentBooking?.toString() === booking._id.toString()) {
            if (driver.nextBooking) {
              driver.currentBooking = driver.nextBooking;
              driver.nextBooking = null;
              driver.availability = 'on-trip';
              
              // Notify driver that next booking is now active
              try {
                await NotificationService.sendNotification({
                  recipient: driver.user,
                  type: 'next_booking_active',
                  title: 'Next Trip Active',
                  message: 'Your next assigned trip is now active.',
                  entityType: 'booking',
                  entityId: driver.currentBooking,
                  channels: ['push', 'in-app']
                });
              } catch (notifyError) {
                console.error('Failed to send notification to driver:', notifyError);
              }
            } else {
              driver.currentBooking = null;
              driver.availability = 'available';
            }
          } else if (driver.nextBooking?.toString() === booking._id.toString()) {
            // If we closed the next booking instead (e.g. cancelled/closed by mistake), just clear it
            driver.nextBooking = null;
          }
          await driver.save();
        }
      }
      if (booking.vehicle) {
        const vehicle = await Vehicle.findById(booking.vehicle);
        if (vehicle) {
          if (vehicle.currentBooking?.toString() === booking._id.toString()) {
            if (vehicle.nextBooking) {
              vehicle.currentBooking = vehicle.nextBooking;
              vehicle.nextBooking = null;
              vehicle.availability = 'on-trip';
            } else {
              vehicle.currentBooking = null;
              vehicle.availability = 'available';
            }
          } else if (vehicle.nextBooking?.toString() === booking._id.toString()) {
            vehicle.nextBooking = null;
          }
          await vehicle.save();
        }
      }
    }

    await booking.save();

    // Send notifications
    await sendBookingStatusNotification(booking, newStatus);
    if (newStatus === 'cancelled') {
      await sendDriverBookingNotification(booking, await Driver.findById(booking.driver).select('user'), newStatus);
    }

    // Audit log
    await AuditLog.create({
      user: user._id,
      action: 'UPDATE_BOOKING_STATUS',
      entityType: 'booking',
      entityId: booking._id,
      changes: {
        before: { status: oldStatus },
        after: { status: newStatus }
      },
      metadata: { note: metadata.note }
    });

    cacheDel(...DASHBOARD_CACHE_KEYS);
    return booking;
  }

  /**
   * Update booking details (limited fields)
   * @param {string} bookingId - Booking ID
   * @param {Object} updateData - Fields to update
   * @param {string} userId - User ID performing update
   * @returns {Promise<Object>} Updated booking
   */
  static async updateBooking(bookingId, updateData, userId) {
    const booking = await Booking.findOne({
      $or: [{ _id: bookingId }, { bookingId }],
      isDeleted: false
    });

    if (!booking) {
      throw new ApiError(404, 'Booking not found');
    }

    // POD-received fields are allowed to be updated even after pod-received status
    const podReceivedFields = new Set([
      'podCourier', 'podDocketNo', 'podAckNo',
      'customerDetentionCharge', 'supplierDetentionCharge',
      'actualKm',
    ]);
    const isOnlyPodFields = Object.keys(updateData).every(k => podReceivedFields.has(k));

    // Only allow updates for non-terminal statuses (unless only POD-received fields are being updated)
    if (['delivered', 'pod-received', 'cancelled', 'closed'].includes(booking.status) && !isOnlyPodFields) {
      throw new ApiError(400, 'Cannot update booking in its current status');
    }

    // Store old values for audit
    const oldValues = {};

    // Define allowed fields for update
    const allowedFields = [
      'pickupCity', 'pickupState', 'pickupPincode', 'pickupLat', 'pickupLng', 'pickupAddress',
      'pickupContactName', 'pickupContactPhone', 'pickupContactGst',
      'dropCity', 'dropState', 'dropPincode', 'dropLat', 'dropLng', 'dropAddress',
      'dropContactName', 'dropContactPhone', 'dropContactGst',
      'materialType', 'weight', 'truckType', 'bodyType', 'expectedDeliveryDate',
      'additionalInstructions', 'isHazardous', 'isFragile', 'requiresTemperatureControl',
      // Indent-specific fields
      'trafficController', 'numberOfTrucks', 'customerPrice', 'supplierPrice',
      'bookingType',
      'truckTypeNeeded', 'expiryTime', 'postToSupplier', 'supervisor',
      'laneCode', 'loadType', 'remarks', 'supplierEntity',
      // Post-creation operational fields
      'boeNumber', 'jobNo', 'hireChallan', 'invoiceNo', 'invoiceDate', 'invoiceDueDate', 'invoiceParty', 'ewayBillNo', 'shipmentNo', 'containerNo', 'poNumber', 'actualKm',
      // Supplier financial
      'supplierTds',
      // Detention charges
      'customerDetentionCharge', 'supplierDetentionCharge',
      // POD received fields (nested under podDetails)
      'podCourier', 'podDocketNo', 'podAckNo',
    ];

    // Update only allowed fields
    allowedFields.forEach(field => {
      if (updateData[field] !== undefined) {
        oldValues[field] = booking[field];
        
        // Handle mapped fields for contactPerson
        if (field === 'pickupContactName') {
          booking.pickup = booking.pickup || {};
          booking.pickup.contactPerson = booking.pickup.contactPerson || {};
          booking.pickup.contactPerson.name = updateData[field];
        } else if (field === 'pickupContactPhone') {
          booking.pickup = booking.pickup || {};
          booking.pickup.contactPerson = booking.pickup.contactPerson || {};
          booking.pickup.contactPerson.phone = updateData[field];
        } else if (field === 'pickupContactGst') {
          booking.pickup = booking.pickup || {};
          booking.pickup.contactPerson = booking.pickup.contactPerson || {};
          booking.pickup.contactPerson.gstNumber = updateData[field];
        } else if (field === 'dropContactName') {
          booking.drop = booking.drop || {};
          booking.drop.contactPerson = booking.drop.contactPerson || {};
          booking.drop.contactPerson.name = updateData[field];
        } else if (field === 'dropContactPhone') {
          booking.drop = booking.drop || {};
          booking.drop.contactPerson = booking.drop.contactPerson || {};
          booking.drop.contactPerson.phone = updateData[field];
        } else if (field === 'dropContactGst') {
          booking.drop = booking.drop || {};
          booking.drop.contactPerson = booking.drop.contactPerson || {};
          booking.drop.contactPerson.gstNumber = updateData[field];
        } else if (field === 'pickupCity') {
          booking.pickup = booking.pickup || {};
          booking.pickup.city = updateData[field];
        } else if (field === 'pickupState') {
          booking.pickup = booking.pickup || {};
          booking.pickup.state = updateData[field];
        } else if (field === 'pickupPincode') {
          booking.pickup = booking.pickup || {};
          booking.pickup.pincode = updateData[field];
        } else if (field === 'pickupAddress') {
          booking.pickup = booking.pickup || {};
          booking.pickup.address = updateData[field];
        } else if (field === 'dropCity') {
          booking.drop = booking.drop || {};
          booking.drop.city = updateData[field];
        } else if (field === 'dropState') {
          booking.drop = booking.drop || {};
          booking.drop.state = updateData[field];
        } else if (field === 'dropPincode') {
          booking.drop = booking.drop || {};
          booking.drop.pincode = updateData[field];
        } else if (field === 'dropAddress') {
          booking.drop = booking.drop || {};
          booking.drop.address = updateData[field];
        } else if (field === 'pickupLat' || field === 'pickupLng') {
          const lng = field === 'pickupLng' ? updateData[field] : (updateData.pickupLng ?? booking.pickup.location?.coordinates?.[0]);
          const lat = field === 'pickupLat' ? updateData[field] : (updateData.pickupLat ?? booking.pickup.location?.coordinates?.[1]);
          booking.pickup.location = { type: 'Point', coordinates: [lng, lat] };
        } else if (field === 'dropLat' || field === 'dropLng') {
          const lng = field === 'dropLng' ? updateData[field] : (updateData.dropLng ?? booking.drop.location?.coordinates?.[0]);
          const lat = field === 'dropLat' ? updateData[field] : (updateData.dropLat ?? booking.drop.location?.coordinates?.[1]);
          booking.drop.location = { type: 'Point', coordinates: [lng, lat] };
        } else if (field === 'podCourier') {
          if (!booking.podDetails) booking.podDetails = {};
          booking.podDetails.courier = updateData[field];
        } else if (field === 'podDocketNo') {
          if (!booking.podDetails) booking.podDetails = {};
          booking.podDetails.docketNo = updateData[field];
        } else if (field === 'podAckNo') {
          if (!booking.podDetails) booking.podDetails = {};
          booking.podDetails.ackNo = updateData[field];
        } else if (field === 'weight') {
          // weight may arrive as a number or object — preserve unit
          const incoming = updateData[field];
          if (typeof incoming === 'number') {
            booking.weight = { value: incoming, unit: updateData.weightUnit || booking.weight?.unit || 'tons' };
          } else if (incoming && typeof incoming === 'object') {
            booking.weight = {
              value: incoming.value,
              unit: incoming.unit || updateData.weightUnit || booking.weight?.unit || 'tons'
            };
          }
        } else {
          booking[field] = updateData[field];
        }
      }
    });

    // Recalculate distance if coordinates changed
    if (updateData.pickupLat || updateData.pickupLng || updateData.dropLat || updateData.dropLng) {
      await booking.calculateDistance();
    }

    booking.updatedBy = userId;
    await booking.save();

    // Audit log
    await AuditLog.create({
      user: userId,
      action: 'UPDATE_BOOKING_DETAILS',
      entityType: 'booking',
      entityId: booking._id,
      changes: {
        before: oldValues,
        after: updateData
      }
    });

    return booking;
  }

  static async setQuote(bookingId, { price, note }, user) {
    const booking = await findLiveBookingOr404(bookingId);
    if (!QUOTABLE_STATUSES.includes(booking.status)) {
      throw new ApiError(409, 'Cannot quote booking in its current status');
    }

    const before = { customerPrice: booking.customerPrice, quote: booking.quote?.toObject?.() || booking.quote };
    booking.customerPrice = price;
    booking.quote = { quotedAt: new Date(), quotedBy: user._id, note };
    booking.updatedBy = user._id;
    await booking.save();
    await AuditLog.create({
      user: user._id,
      action: 'UPDATE_BOOKING_DETAILS',
      entityType: 'booking',
      entityId: booking._id,
      changes: { before, after: { customerPrice: price, quote: booking.quote.toObject?.() || booking.quote } },
    });
    await sendBookingQuoteNotification(booking);
    return booking;
  }

  /** The booking's own customer accepts the quote currently on it. */
  static async acceptQuote(bookingId, user) {
    let booking = await findLiveBookingOr404(bookingId);
    await assertBookingAccess(user, booking);
    if (!QUOTABLE_STATUSES.includes(booking.status) || !booking.quote?.quotedAt || !(booking.customerPrice > 0)) {
      throw new ApiError(409, 'There is no open quote to accept on this booking');
    }
    if (booking.quote.acceptedAt) throw new ApiError(409, 'Quote already accepted');

    // Atomic: matches only the exact quote that was loaded and not yet accepted, so a staff revision
    // (or a second accept) landing in between can never get this acceptance attached to it.
    const accepted = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        status: { $in: QUOTABLE_STATUSES },
        customerPrice: booking.customerPrice,
        'quote.quotedAt': booking.quote.quotedAt,
        'quote.acceptedAt': { $exists: false },
      },
      { $set: { 'quote.acceptedAt': new Date() } },
      { new: true }
    );
    if (!accepted) throw new ApiError(409, 'This quote changed or was already accepted. Please review it again.');
    booking = accepted;
    await AuditLog.create({
      user: user._id,
      action: 'UPDATE_BOOKING_DETAILS',
      entityType: 'booking',
      entityId: booking._id,
      changes: { after: { quoteAcceptedAt: booking.quote.acceptedAt, customerPrice: booking.customerPrice } },
    });
    await sendQuoteAcceptedNotification(booking);
    return booking;
  }

  /**
   * Assign driver and vehicle to booking
   * @param {string} bookingId - Booking ID
   * @param {string} driverId - Driver ID
   * @param {string} vehicleId - Vehicle ID
   * @param {string} userId - User ID (Staff member)
   * @returns {Promise<Object>} Updated booking
   */
  static async assignDriver(bookingId, driverId, vehicleId, userId) {
    const session = await mongoose.startSession();
    let result;
    try {
      await session.withTransaction(async () => {
        result = await BookingService._assignDriverInTransaction(bookingId, driverId, vehicleId, userId, session);
      });
    } finally {
      await session.endSession();
    }
    return result;
  }

  /** Staff profile (or ad-hoc object for super-admin) allowed to assign; throws 403 otherwise. */
  static async _resolveAssigningStaff(userId, session) {
    let staff = await Staff.findOne({ user: userId }).session(session);
    if (!staff) {
      const user = await User.findById(userId).session(session);
      if (user && user.role === 'super-admin') {
        staff = { user: userId, name: user.name || 'Admin' };
      }
    }
    if (!staff) {
      throw new ApiError(403, 'Only staff members can assign drivers');
    }
    return staff;
  }

  /**
   * Assign an indent to one of its bidders (driver or supplier) without driver/vehicle
   * details; the office confirms those with the bidder by phone. No driver/vehicle slot
   * is claimed. Exactly one of driverId / supplierId must be given.
   */
  static async assignBidder(bookingId, { driverId, supplierId }, userId) {
    const staff = await BookingService._resolveAssigningStaff(userId);
    const bidderMatch = driverId ? { driver: driverId } : { supplier: supplierId };

    const booking = await Booking.findOneAndUpdate(
      {
        $or: [{ _id: bookingId }, { bookingId }],
        isDeleted: false,
        status: { $in: ['created', 'under-review'] },
        interestedDrivers: { $elemMatch: bidderMatch },
      },
      {
        $set: {
          ...(driverId ? { driver: driverId } : { supplierEntity: supplierId }),
          assignedBy: staff._id || userId,
          assignedAt: new Date(),
          status: 'assigned',
        },
        $push: {
          statusHistory: {
            status: 'assigned',
            updatedBy: userId,
            timestamp: new Date(),
            notes: `Assigned to bidding ${driverId ? 'driver' : 'supplier'}; driver/vehicle to be confirmed by phone`,
          },
        },
      },
      { new: true }
    );

    if (!booking) {
      // Distinguish the failure for the caller
      const exists = await Booking.exists({ $or: [{ _id: bookingId }, { bookingId }], isDeleted: false });
      throw exists
        ? new ApiError(400, 'Booking is already assigned or the bidder has not bid on it')
        : new ApiError(404, 'Booking not found');
    }

    await sendBookingStatusNotification(booking, 'assigned');
    if (driverId) {
      await sendDriverBookingNotification(booking, await Driver.findById(driverId).select('user'), 'assigned');
    }

    await AuditLog.create({
      user: userId,
      action: 'ASSIGN_DRIVER',
      entityType: 'booking',
      entityId: booking._id,
      changes: { before: { status: 'created' }, after: { driver: driverId, supplier: supplierId } },
    });

    return booking;
  }

  static async _assignDriverInTransaction(bookingId, driverId, vehicleId, userId, session) {
    const bookingFilter = {
      $or: [{ _id: bookingId }, { bookingId }],
      isDeleted: false
    };

    const bookingSnapshot = await Booking.findOne(bookingFilter).session(session);

    if (!bookingSnapshot) {
      throw new ApiError(404, 'Booking not found');
    }

    let booking;

    if (!['created', 'under-review'].includes(bookingSnapshot.status)) {
      throw new ApiError(400, 'Cannot assign driver. Booking already assigned or in progress');
    }

    const staff = await BookingService._resolveAssigningStaff(userId, session);

    // Verify driver exists and is available
    const driver = await Driver.findById(driverId).session(session);
    if (!driver || driver.isDeleted) {
      throw new ApiError(404, 'Driver not found');
    }
    
    if (driver.availability === 'offline') {
      throw new ApiError(400, 'Driver is offline');
    }
    
    // Allow assignment if they have at least one slot empty (current or next)
    if (driver.currentBooking && driver.nextBooking) {
      throw new ApiError(400, 'Driver is already fully booked with current and next assignments');
    }

    if (driver.isBlacklisted) {
      throw new ApiError(400, 'Driver is blacklisted');
    }

    // Verify vehicle exists and is available
    const vehicle = await Vehicle.findById(vehicleId).session(session);
    if (!vehicle || vehicle.isDeleted) {
      throw new ApiError(404, 'Vehicle not found');
    }
    
    if (vehicle.availability === 'offline') {
      throw new ApiError(400, 'Vehicle is offline');
    }
    
    if (vehicle.currentBooking && vehicle.nextBooking) {
      throw new ApiError(400, 'Vehicle already has both current and next bookings assigned');
    }

    if (vehicle.verificationStatus !== 'verified') {
      throw new ApiError(400, 'Vehicle is not verified');
    }

    // Verify vehicle matches booking requirements
    if (vehicle.truckType !== bookingSnapshot.truckTypeNeeded) {
      throw new ApiError(400, 'Vehicle type does not match booking requirements');
    }

    try {
      const $set = {
        driver: driver._id,
        vehicle: vehicle._id,
        assignedBy: staff._id || userId,
        assignedAt: new Date(),
        status: 'assigned',
      };
      // Auto-set supplierEntity from the driver's supplier if not already set
      if (!bookingSnapshot.supplierEntity && driver.supplierOwner) {
        $set.supplierEntity = driver.supplierOwner._id || driver.supplierOwner;
      }

      // Atomically claim the still-unassigned booking.
      booking = await Booking.findOneAndUpdate(
        { ...bookingFilter, status: { $in: ['created', 'under-review'] } },
        {
          $set,
          $push: {
            statusHistory: {
              status: 'assigned',
              updatedBy: userId,
              timestamp: new Date(),
              notes: `Assigned driver ${driver.name} with vehicle ${vehicle.vehicleNumber}`
            }
          }
        },
        { new: true, session }
      );

      if (!booking) {
        throw new ApiError(400, 'Cannot assign driver. Booking already assigned or in progress');
      }

      // Atomically claim a driver slot; concurrent assignments cannot double-book.
      const driverBaseFilter = {
        _id: driver._id,
        isDeleted: false,
        isBlacklisted: false,
        availability: { $ne: 'offline' },
      };
      let claimedDriver = await Driver.findOneAndUpdate(
        {
          ...driverBaseFilter,
          $or: [{ currentBooking: null }, { currentBooking: { $exists: false } }],
        },
        { $set: { currentBooking: booking._id, availability: 'on-trip' } },
        { session }
      );

      if (!claimedDriver) {
        claimedDriver = await Driver.findOneAndUpdate(
          {
            ...driverBaseFilter,
            currentBooking: { $ne: null },
            $or: [{ nextBooking: null }, { nextBooking: { $exists: false } }],
          },
          { $set: { nextBooking: booking._id } },
          { session }
        );
      }

      if (!claimedDriver) {
        throw new ApiError(400, 'Driver is already fully booked with current and next assignments');
      }

      // Atomically claim a vehicle slot; concurrent assignments cannot double-book.
      const vehicleBaseFilter = {
        _id: vehicle._id,
        isDeleted: false,
        availability: { $ne: 'offline' },
        verificationStatus: 'verified',
        truckType: bookingSnapshot.truckTypeNeeded,
      };
      let claimedVehicle = await Vehicle.findOneAndUpdate(
        {
          ...vehicleBaseFilter,
          $or: [{ currentBooking: null }, { currentBooking: { $exists: false } }],
        },
        { $set: { currentBooking: booking._id, availability: 'on-trip' } },
        { session }
      );

      if (!claimedVehicle) {
        claimedVehicle = await Vehicle.findOneAndUpdate(
          {
            ...vehicleBaseFilter,
            currentBooking: { $ne: null },
            $or: [{ nextBooking: null }, { nextBooking: { $exists: false } }],
          },
          { $set: { nextBooking: booking._id } },
          { session }
        );
      }

      if (!claimedVehicle) {
        throw new ApiError(400, 'Vehicle already has both current and next bookings assigned');
      }

      // Update staff metrics only if staff profile exists (not an ad-hoc admin user)
      if (staff && staff._id) {
        if (!staff.performance) {
          staff.performance = { 
            bookingsAssigned: 0, 
            bookingsCompleted: 0, 
            avgResolutionTime: 0, 
            customerSatisfaction: 0 
          };
        }
        staff.performance.bookingsAssigned += 1;
        
        if (!staff.assignedBookings) {
          staff.assignedBookings = [];
        }
        staff.assignedBookings.push(booking._id);
        await staff.save({ session });
      }

      // Check if booking has linked E-way bill and auto-sync Part-B
      try {
        const linkedEwayBill = await EwayBill.findOne({
          bookingId: booking._id,
          isDeleted: false,
          status: { $in: ['draft', 'active'] }
        }).session(session);

        if (linkedEwayBill) {
          logger.info(`Auto-syncing Part-B for E-way bill ${linkedEwayBill.ewayBillNumber} with vehicle ${vehicle.vehicleNumber}`);
          
          // Get transporter ID if staff has it in metadata
          const transporterId = (staff && staff.metadata) ? staff.metadata.transporterId : null;
          
          await EwayBillService.autoSyncPartB(
            linkedEwayBill._id,
            vehicle.vehicleNumber,
            transporterId
          );
          
          logger.info(`Part-B auto-synced successfully for E-way bill ${linkedEwayBill.ewayBillNumber}`);
        }
      } catch (ewayBillError) {
        // Log error but don't fail the assignment
        logger.error(`Error auto-syncing E-way bill Part-B for booking ${booking.bookingId}:`, ewayBillError.message);
        // Continue with the assignment even if E-way bill sync fails
      }

      // Audit log
      await AuditLog.create([{
        user: userId,
        action: 'ASSIGN_DRIVER',
        entityType: 'booking',
        entityId: booking._id,
        changes: {
          before: { driver: null, vehicle: null, status: 'assigned' },
          after: { driver: driverId, vehicle: vehicleId }
        }
      }], { session });

    } catch (err) {
      // session.withTransaction rolls back every document changed in this assignment.
      throw err;
    }

    // Send notifications (outside of critical section)
    await NotificationService.sendNotification({
      recipient: driver.user,
      type: 'booking_assigned',
      title: 'New Booking Assigned',
      message: `You have been assigned booking ${booking.bookingId}`,
      entityType: 'booking',
      entityId: booking._id,
      channels: ['push', 'in-app']
    });

    await NotificationService.sendNotification({
      recipient: await customerUserId(booking.customer),
      type: 'driver_assigned',
      title: 'Driver Assigned',
      message: `Driver ${driver.name} has been assigned to your booking`,
      entityType: 'booking',
      entityId: booking._id,
      channels: ['push', 'sms', 'in-app']
    });

    return booking.populate([
      { path: 'driver', select: 'name phone' },
      { path: 'vehicle', select: 'vehicleNumber truckType' },
      { path: 'supplierEntity', select: 'displayName companyName phone city supplierType' },
    ]);
  }

  /**
   * Return recent booking related activities based on AuditLog
   * @param {Object} opts - { limit }
   */
  static async getDashboardActivities(opts = {}) {
    const { limit = 20 } = opts;
    const cacheKey = `dashboard:activities:${limit}`;
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;

    // Relevant actions mapping
    const ACTIONS = [
      'CREATE_BOOKING',
      'ASSIGN_DRIVER',
      'UPDATE_BOOKING_STATUS',
      'UPLOAD_DOCUMENT',
      'MARK_PAYMENT_RECEIVED',
      'CREATE_PAYMENT',
      'UPDATE_PAYMENT'
    ];

    const logs = await AuditLog.find({ entityType: 'booking', action: { $in: ACTIONS } })
      .select('+changes.before +changes.after') // select:false in schema; needed for status/driver messages below
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean();

    // Resolve human labels (BK id, route, driver/vehicle) for this page of logs.
    // Audit writers never set context.description, so messages are built here from
    // the stored changes — this also fixes historic logs without a backfill.
    const bookingById = new Map();
    const entityIds = [...new Set(logs.map((l) => String(l.entityId)))];
    if (entityIds.length) {
      const bookings = await Booking.find({ _id: { $in: entityIds } })
        .select('bookingId pickup.city drop.city')
        .lean();
      bookings.forEach((b) => bookingById.set(String(b._id), b));
    }
    const assignedIds = (key) => [...new Set(logs.map((l) => l.changes?.after?.[key]).filter(Boolean).map(String))];
    const [driverDocs, vehicleDocs] = await Promise.all([
      assignedIds('driver').length ? Driver.find({ _id: { $in: assignedIds('driver') } }).select('name').lean() : [],
      assignedIds('vehicle').length ? Vehicle.find({ _id: { $in: assignedIds('vehicle') } }).select('vehicleNumber').lean() : []
    ]);
    const driverById = new Map(driverDocs.map((d) => [String(d._id), d]));
    const vehicleById = new Map(vehicleDocs.map((v) => [String(v._id), v]));

    const labelStatus = (s) => (s ? String(s).replace(/-/g, ' ') : '');
    const buildMessage = (l, booking, ref) => {
      if (l.context?.description) return l.context.description;
      const route = [booking?.pickup?.city || l.changes?.after?.pickup?.city, booking?.drop?.city || l.changes?.after?.drop?.city].filter(Boolean).join(' → ');
      const forRef = ref ? ` ${ref}` : '';
      const onRef = ref ? ` for ${ref}` : '';
      switch (l.action) {
        case 'CREATE_BOOKING':
          return `Booking${forRef} created${route ? ` · ${route}` : ''}`;
        case 'ASSIGN_DRIVER': {
          const driver = driverById.get(String(l.changes?.after?.driver || ''));
          const vehicle = vehicleById.get(String(l.changes?.after?.vehicle || ''));
          return `${driver?.name || 'Driver'} assigned${vehicle?.vehicleNumber ? ` (${vehicle.vehicleNumber})` : ''}${onRef}`;
        }
        case 'UPDATE_BOOKING_STATUS': {
          const from = labelStatus(l.changes?.before?.status);
          const to = labelStatus(l.changes?.after?.status);
          if (from && to) return `Booking${forRef}: ${from} → ${to}`;
          return to ? `Booking${forRef} status updated to ${to}` : `Booking${forRef} status updated`;
        }
        case 'UPLOAD_DOCUMENT':
          return `Document uploaded${onRef}`;
        case 'MARK_PAYMENT_RECEIVED':
          return `Payment received${onRef}`;
        case 'CREATE_PAYMENT':
        case 'UPDATE_PAYMENT':
          return `Payment recorded${onRef}`;
        default:
          return `Booking${forRef} updated`;
      }
    };

    // Map audit log to activity shape expected by frontend
    const activities = logs.map((l) => {
      let type = 'status_update';
      if (l.action === 'CREATE_BOOKING') type = 'booking_created';
      else if (l.action === 'ASSIGN_DRIVER') type = 'driver_assigned';
      else if (l.action === 'UPLOAD_DOCUMENT' && l.context && /pod/i.test(l.context.description || '')) type = 'pod_uploaded';
      else if (l.action === 'MARK_PAYMENT_RECEIVED' || l.action === 'CREATE_PAYMENT') type = 'payment_received';

      const booking = bookingById.get(String(l.entityId));
      const bookingId = booking?.bookingId || l.changes?.after?.bookingId || undefined;

      return {
        _id: l._id,
        type,
        message: buildMessage(l, booking, bookingId),
        bookingId, // human BK… id shown in the UI badge
        entityId: l.entityId, // Mongo id, kept for linking — not displayed
        timestamp: l.timestamp,
        metadata: l.context || {}
      };
    });

    await cacheSet(cacheKey, activities, 30);
    return activities;
  }

  /**
   * Booking trends over last N days
   * @param {Object} opts - { days }
   */
  static async getBookingTrends(opts = {}) {
    const { days = 7 } = opts;
    const cacheKey = `dashboard:trends:${days}`;
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;

    const end = new Date();
    const start = new Date();
    start.setDate(start.getDate() - (days - 1));
    start.setHours(0, 0, 0, 0);

    // Bookings created per day
    const created = await Booking.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end }, isDeleted: false } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          bookings: { $sum: 1 }
        }
      }
    ]);

    // Bookings delivered per day (use podDetails.deliveredAt when available)
    const delivered = await Booking.aggregate([
      { $match: { 'podDetails.deliveredAt': { $exists: true, $ne: null }, isDeleted: false } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$podDetails.deliveredAt' } },
          delivered: { $sum: 1 }
        }
      }
    ]);

    // Build day map
    const dayMap = {};
    for (let i = 0; i < days; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const key = d.toISOString().slice(0, 10);
      dayMap[key] = { date: d.toDateString().slice(0, 3), bookings: 0, delivered: 0 };
    }

    created.forEach((c) => {
      if (dayMap[c._id]) dayMap[c._id].bookings = c.bookings;
    });

    delivered.forEach((d) => {
      if (dayMap[d._id]) dayMap[d._id].delivered = d.delivered;
    });

    const result = Object.values(dayMap);
    await cacheSet(cacheKey, result);
    return result;
  }

  /**
   * Status breakdown counts
   */
  static async getStatusBreakdown() {
    const cacheKey = 'dashboard:statusBreakdown';
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;

    const agg = await Booking.aggregate([
      { $match: { isDeleted: false } },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);

    const result = {};
    agg.forEach((r) => {
      result[r._id] = r.count;
    });

    await cacheSet(cacheKey, result);
    return result;
  }

  /**
   * Cancellation (Q8): super-admin; the owning customer; or staff/internal with booking.cancel.
   * @param {{ _id: any, role: string }} user - Requester
   * @param {Object} booking - Booking document
   */
  static async #assertCanCancel(user, booking) {
    if (user.role === 'super-admin') return;
    if (user.role === 'customer') {
      await assertBookingAccess(user, booking);
      return;
    }
    if (['staff', 'internal'].includes(user.role) && await staffHasPermission(user._id, 'booking', 'cancel')) return;
    throw new ApiError(403, 'Access denied - Missing permission: cancel on booking');
  }

  /**
   * Cancel booking
   * @param {string} bookingId - Booking ID
   * @param {{ _id: any, role: string }} user - Requester (req.user)
   * @param {string} reason - Cancellation reason
   * @returns {Promise<Object>} Updated booking
   */
  static async cancelBooking(bookingId, user, reason) {
    const booking = await Booking.findOne({
      $or: [{ _id: bookingId }, { bookingId }],
      isDeleted: false
    });

    if (!booking) {
      throw new ApiError(404, 'Booking not found');
    }

    await BookingService.#assertCanCancel(user, booking);

    // Check if cancellation is allowed
    if (['delivered', 'pod-received', 'closed', 'cancelled'].includes(booking.status)) {
      throw new ApiError(400, 'Cannot cancel booking in current status');
    }

    // Quote declines reuse this route; a customer may only decline a quote that is still open.
    const isOpenQuote = QUOTABLE_STATUSES.includes(booking.status) && booking.quote?.quotedAt && booking.customerPrice > 0 && !booking.quote.acceptedAt;
    if (user.role === 'customer' && reason?.startsWith('Quote declined:') && !isOpenQuote) {
      throw new ApiError(409, 'There is no open quote to decline on this booking');
    }

    const oldStatus = booking.status;

    // Update booking
    booking.status = 'cancelled';
    booking.statusHistory.push({
      status: 'cancelled',
      updatedBy: user._id,
      timestamp: new Date(),
      notes: reason
    });

    await booking.save();

    // Release driver if assigned
    if (booking.driver) {
      const driver = await Driver.findById(booking.driver);
      if (driver) {
        let wasModified = false;
        
        if (driver.currentBooking?.toString() === booking._id.toString()) {
          if (driver.nextBooking) {
            driver.currentBooking = driver.nextBooking;
            driver.nextBooking = null;
          } else {
            driver.currentBooking = null;
          }
          wasModified = true;
        } else if (driver.nextBooking?.toString() === booking._id.toString()) {
          driver.nextBooking = null;
          wasModified = true;
        }

        // Only update availability if we actually changed their booking status
        // and they don't have an active trip remaining.
        if (wasModified) {
          if (!driver.currentBooking) {
            driver.availability = 'available';
          } else {
            // They still have a booking. If they were on-trip, they stay on-trip.
            // If they were at destination, they are available.
            // For safety, if they have a current booking, check its status?
            // Actually, keep current availability unless it's null.
            if (driver.availability === null) {
              driver.availability = 'available';
            }
          }
          await driver.save();
        }
      }
    }

    // Release vehicle if assigned
    if (booking.vehicle) {
      const vehicle = await Vehicle.findById(booking.vehicle);
      if (vehicle) {
        if (vehicle.currentBooking?.toString() === booking._id.toString()) {
          if (vehicle.nextBooking) {
            vehicle.currentBooking = vehicle.nextBooking;
            vehicle.nextBooking = null;
          } else {
            vehicle.currentBooking = null;
          }
        } else if (vehicle.nextBooking?.toString() === booking._id.toString()) {
          vehicle.nextBooking = null;
        }
        vehicle.availability = 'available';
        await vehicle.save();
      }
    }

    // Notify relevant parties
    await NotificationService.sendNotification({
      recipient: await customerUserId(booking.customer),
      type: 'booking_cancelled',
      title: 'Booking Cancelled',
      message: `Booking ${booking.bookingId} has been cancelled. Reason: ${reason}`,
      entityType: 'booking',
      entityId: booking._id,
      channels: ['push', 'sms', 'in-app']
    });
    if (booking.driver) {
      await sendDriverBookingNotification(booking, Driver.findById(booking.driver).select('user'), 'cancelled');
    }

    // Audit log
    await AuditLog.create({
      user: user._id,
      action: 'CANCEL_BOOKING',
      entityType: 'booking',
      entityId: booking._id,
      changes: {
        before: { status: oldStatus },
        after: { status: 'cancelled' }
      },
      metadata: { reason }
    });

    cacheDel(...DASHBOARD_CACHE_KEYS);
    return booking;
  }

  /**
   * Add delay to booking
   * @param {string} bookingId - Booking ID
   * @param {Object} delayData - Delay information
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Updated booking
   */
  static async addDelay(bookingId, delayData, userId) {
    const { reason, delayTime, estimatedDelay } = delayData;
    const effectiveDelayTime = delayTime ?? estimatedDelay;

    const booking = await Booking.findOne({
      $or: [{ _id: bookingId }, { bookingId }],
      isDeleted: false
    });

    if (!booking) {
      throw new ApiError(404, 'Booking not found');
    }

    // Add delay
    booking.delays.push({
      reason,
      delayTime: effectiveDelayTime,
      reportedBy: userId,
      reportedAt: new Date()
    });

    await booking.save();

    // Notify customer
    await NotificationService.sendNotification({
      recipient: await customerUserId(booking.customer),
      type: 'booking_delayed',
      title: 'Booking Delayed',
      message: `Booking ${booking.bookingId} is delayed. Reason: ${reason}`,
      entityType: 'booking',
      entityId: booking._id,
      channels: ['push', 'sms', 'in-app']
    });

    return booking;
  }

  /**
   * Get booking statistics
   * @param {Object} filters - Filter options
   * @returns {Promise<Object>} Statistics
   */
  static async getStatistics(filters = {}) {
    const { startDate, endDate, customerId } = filters;

    const matchStage = { isDeleted: false };
    if (customerId) {
      matchStage.customer = new mongoose.Types.ObjectId(customerId);
    }
    if (startDate || endDate) {
      matchStage.createdAt = {};
      if (startDate) matchStage.createdAt.$gte = new Date(startDate);
      if (endDate) matchStage.createdAt.$lte = new Date(endDate);
    }

    const stats = await Booking.aggregate([
      { $match: matchStage },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                totalBookings: { $sum: 1 },
                totalRevenue: { $sum: { $ifNull: ['$finalAmount', '$expectedAmount', 0] } }
              }
            }
          ],
          statusBreakdown: [
            {
              $group: {
                _id: '$status',
                count: { $sum: 1 }
              }
            }
          ]
        }
      }
    ]);

    const totals = stats[0].totals[0] || { totalBookings: 0, totalRevenue: 0 };
    const statusBreakdownArray = stats[0].statusBreakdown || [];
    
    const statusBreakdown = statusBreakdownArray.reduce((acc, curr) => {
      acc[curr._id] = curr.count;
      return acc;
    }, {});

    // Also compute period-over-period percent changes (compare to previous period of same length)
    // Determine current period start/end
    const currentStart = startDate ? new Date(startDate) : (function(){ const d = new Date(); d.setDate(d.getDate() - 6); d.setHours(0,0,0,0); return d; })();
    const currentEnd = endDate ? new Date(endDate) : (function(){ const d = new Date(); d.setHours(23,59,59,999); return d; })();

    const periodMs = currentEnd.getTime() - currentStart.getTime() + 1;
    const prevEnd = new Date(currentStart.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - (periodMs - 1));

    const prevMatchStage = { isDeleted: false };
    if (customerId) prevMatchStage.customer = new mongoose.Types.ObjectId(customerId);
    prevMatchStage.createdAt = { $gte: prevStart, $lte: prevEnd };

    const prevStatsAgg = await Booking.aggregate([
      { $match: prevMatchStage },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                totalBookings: { $sum: 1 }
              }
            }
          ],
          statusBreakdown: [
            {
              $group: {
                _id: '$status',
                count: { $sum: 1 }
              }
            }
          ]
        }
      }
    ]);

    const prevTotals = (prevStatsAgg[0] && prevStatsAgg[0].totals[0]) || { totalBookings: 0 };
    const prevStatusArray = (prevStatsAgg[0] && prevStatsAgg[0].statusBreakdown) || [];
    const prevStatusBreakdown = prevStatusArray.reduce((acc, curr) => { acc[curr._id] = curr.count; return acc; }, {});

    const computeChange = (curr, prev) => {
      if (!prev && !curr) return { value: 0, isPositive: false };
      if (!prev && curr) return { value: 100, isPositive: true };
      const diff = curr - prev;
      const pct = Math.round((diff / prev) * 100);
      return { value: pct, isPositive: pct >= 0 };
    };

    const currentNewRequests = (statusBreakdown['created'] || 0) + (statusBreakdown['under-review'] || 0);
    const prevNewRequests = (prevStatusBreakdown['created'] || 0) + (prevStatusBreakdown['under-review'] || 0);

    const result = {
      total: totals.totalBookings,
      totalRevenue: totals.totalRevenue,
      newRequests: currentNewRequests,
      assigned: statusBreakdown['assigned'] || 0,
      inTransit: statusBreakdown['in-transit'] || 0,
      delivered: statusBreakdown['delivered'] || 0,
      podPending: statusBreakdown['pod-received'] || 0,
      cancelled: statusBreakdown['cancelled'] || 0,
      statusBreakdown,

      // Changes
      newRequestsChange: computeChange(currentNewRequests, prevNewRequests),
      assignedChange: computeChange(statusBreakdown['assigned'] || 0, prevStatusBreakdown['assigned'] || 0),
      inTransitChange: computeChange(statusBreakdown['in-transit'] || 0, prevStatusBreakdown['in-transit'] || 0),
      deliveredChange: computeChange(statusBreakdown['delivered'] || 0, prevStatusBreakdown['delivered'] || 0),
      podPendingChange: computeChange(statusBreakdown['pod-received'] || 0, prevStatusBreakdown['pod-received'] || 0)
    };

    return result;
  }

  /**
   * Get available (unassigned) loads for drivers (Fix 6)
   * @param {Object} filters - city, truckType, page, limit
   * @param {string} driverId - (Optional) Current driver profile ID for pre-filtering compatible loads
   * @returns {Promise<Object>} Paginated result
   */
  static async getAvailableLoads({ city, pickupCity, dropCity, truckType, latitude, longitude, radius, loadDate, driverId, page = 1, limit = 20 }) {
    const query = {
      isDeleted: false,
      status: { $in: ['created', 'under-review'] },
      driver: null
    };

    if (city) {
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { 'pickup.city': new RegExp(escapeRegex(city), 'i') },
          { 'drop.city': new RegExp(escapeRegex(city), 'i') }
        ]
      });
    }

    if (pickupCity) {
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { 'pickup.city': new RegExp(escapeRegex(pickupCity), 'i') },
          { 'pickup.address': new RegExp(escapeRegex(pickupCity), 'i') }
        ]
      });
    }

    if (dropCity) {
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { 'drop.city': new RegExp(escapeRegex(dropCity), 'i') },
          { 'drop.address': new RegExp(escapeRegex(dropCity), 'i') }
        ]
      });
    }

    if (truckType) {
      const normalize = t => (t && typeof t === 'object' ? t.key : t);
      const typeArray = Array.isArray(truckType) ? truckType.map(normalize) : [normalize(truckType)];
      query.truckTypeNeeded = { $in: typeArray };
    }

    if (loadDate) {
      const startOfDay = new Date(loadDate);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(loadDate);
      endOfDay.setHours(23, 59, 59, 999);
      query.loadDate = { $gte: startOfDay, $lte: endOfDay };
    }

    // Location-based search (within radius of pickup)
    // Use $geoWithin/$centerSphere instead of $near — compatible with sort + pagination
    if (latitude && longitude) {
      const rad = parseFloat(radius) || 50; // default 50km
      const earthRadiusKm = 6371;
      query['pickup.location'] = {
        $geoWithin: {
          $centerSphere: [
            [parseFloat(longitude), parseFloat(latitude)],
            rad / earthRadiusKm
          ]
        }
      };
    }

    // If driverId provided and no explicit truckType filter, match driver's fleet if available
    if (driverId && !truckType) {
      const vehicles = await Vehicle.find({
        $or: [
          { owner: driverId },
          { 'ownerRef.item': driverId }
        ],
        isDeleted: false
      }).select('truckType verificationStatus').lean();

      if (vehicles.length > 0) {
        const myTruckTypes = [...new Set(vehicles.map(v => v.truckType).filter(Boolean))];
        if (myTruckTypes.length > 0) {
          // Support flexible regex matching (e.g. 'tata-ace' vs 'Tata Ace')
          const regexList = myTruckTypes.map(t => new RegExp(escapeRegex(t).replace(/-/g, '[-\\s]?'), 'i'));
          query.truckTypeNeeded = { $in: regexList };
        }
      }
    }

    const result = await Booking.paginate(query, {
      page: parseInt(page) || 1,
      limit: parseInt(limit) || 20,
      sort: { createdAt: -1 },
      populate: [
        { path: 'customer', select: 'companyName' },
        { path: 'driver', select: 'name phone' },
        { path: 'vehicle', select: 'vehicleNumber truckType' },
        { path: 'supplierEntity', select: 'displayName companyName phone city supplierType' },
      ]
    });

    return result;
  }

  /**
   * Express interest in an available load as an individual driver or fleet owner (Fix 7).
   * KYC and vehicle details are NOT required to express interest; CloudTruck staff
   * collect and verify them later, at assignment.
   * @param {string} bookingId - Booking ID
   * @param {string} actorId - Driver or Supplier profile ID
   * @param {'driver'|'supplier'} [actorType='driver']
   * @param {number|null} [offeredPrice=null]
   * @returns {Promise<Object>} Updated booking
   */
  static async expressInterest(bookingId, actorId, actorType = 'driver', offeredPrice = null) {
    const normalizedOfferedPrice = offeredPrice != null ? Number(offeredPrice) : null;
    const interest = {
      driver: actorType === 'driver' ? actorId : null,
      supplier: actorType === 'supplier' ? actorId : null,
      offeredPrice: normalizedOfferedPrice,
      submittedAt: new Date(),
    };

    if (actorType === 'driver') {
      const driver = await Driver.findOne({ _id: actorId, isDeleted: false });
      if (!driver) throw new ApiError(404, 'Driver profile not found');
    } else if (actorType === 'supplier') {
      const Supplier = (await import('../models/supplier.model.js')).default;
      const supplier = await Supplier.findOne({ _id: actorId, isDeleted: false });
      if (!supplier) throw new ApiError(403, 'Supplier profile not found');
    } else {
      throw new ApiError(400, 'Invalid actorType — must be driver or supplier');
    }

    const actorField = actorType === 'driver' ? 'interestedDrivers.driver' : 'interestedDrivers.supplier';

    // Atomic conditional update; only one concurrent claim per actor per load wins.
    const booking = await Booking.findOneAndUpdate(
      {
        _id: bookingId,
        isDeleted: false,
        status: { $in: ['created', 'under-review'] },
        [actorField]: { $ne: actorId },
      },
      { $push: { interestedDrivers: interest } },
      { new: true }
    );

    if (!booking) {
      const existing = await Booking.findOne({ _id: bookingId, isDeleted: false });
      if (!existing) throw new ApiError(404, 'Booking not found');

      if (!['created', 'under-review'].includes(existing.status)) {
        throw new ApiError(400, 'This load is no longer available');
      }

      if (actorType === 'driver' && existing.interestedDrivers.some(e => e.driver && e.driver.equals(actorId))) {
        throw new ApiError(409, 'You have already expressed interest in this load');
      }
      if (actorType === 'supplier' && existing.interestedDrivers.some(e => e.supplier && e.supplier.equals(actorId))) {
        throw new ApiError(409, 'Your company has already expressed interest in this load');
      }

      throw new ApiError(400, 'This load is no longer available');
    }

    logger.info('Interest expressed:', { bookingId, actorId, actorType });
    return booking;
  }

  // ── Payment Requests ─────────────────────────────────────────────────────────

  static async requestPayment(bookingId, userId, { amount, note }) {
    const booking = await Booking.findOne({ _id: bookingId, isDeleted: false })
      .populate('driver', 'name user _id');
    if (!booking) throw new ApiError(404, 'Booking not found');

    const driver = await Driver.findOne({ user: userId, isDeleted: false });
    if (!driver || !booking.driver || booking.driver._id.toString() !== driver._id.toString()) {
      throw new ApiError(403, 'Access denied: not your booking');
    }

    if (!['delivered', 'pod-received', 'closed'].includes(booking.status)) {
      throw new ApiError(400, 'Payment can only be requested for completed trips');
    }

    const hasPending = booking.paymentRequests?.some(r => r.status === 'pending');
    if (hasPending) throw new ApiError(409, 'A payment request is already pending for this trip');

    booking.paymentRequests.push({ amount, note, requestedBy: userId });
    await booking.save();

    NotificationService.notifyPayoutRequested(
      { name: booking.driver.name, _id: driver._id },
      amount,
      booking._id
    ).catch(() => {});

    return booking.paymentRequests[booking.paymentRequests.length - 1];
  }

  static async processPaymentRequest(bookingId, requestId, userId, { action, rejectionReason, utrNumber }) {
    const session = await mongoose.startSession();
    let request;
    let notify = null;
    try {
      await session.withTransaction(async () => {
        const targetStatus = action === 'pay' ? 'paid' : 'rejected';
        const $set = {
          'paymentRequests.$.status': targetStatus,
          'paymentRequests.$.processedAt': new Date(),
          'paymentRequests.$.processedBy': userId,
        };
        if (action !== 'pay') $set['paymentRequests.$.rejectionReason'] = rejectionReason;

        // Atomically claim the still-pending payment request.
        const booking = await Booking.findOneAndUpdate(
          {
            _id: bookingId,
            isDeleted: false,
            'paymentRequests._id': requestId,
            'paymentRequests.status': 'pending',
          },
          { $set },
          { new: true, session }
        );

        if (!booking) {
          const existing = await Booking.findOne({ _id: bookingId, isDeleted: false }).session(session);
          if (!existing) throw new ApiError(404, 'Booking not found');

          const existingRequest = existing.paymentRequests.id(requestId);
          if (!existingRequest) throw new ApiError(404, 'Payment request not found');
          if (existingRequest.status !== 'pending') throw new ApiError(400, `Request is already ${existingRequest.status}`);

          throw new ApiError(400, 'Payment request is no longer pending');
        }

        request = booking.paymentRequests.id(requestId);

        const driver = await Driver.findById(booking.driver).session(session);
        if (!driver && action === 'pay') throw new ApiError(404, 'Driver not found');

        if (action === 'pay') {
          const { WalletService } = await import('./wallet.service.js');
          // Credit only after the pending claim succeeds; share this transaction.
          await WalletService.credit(driver._id, {
            amount: request.amount,
            type: 'balance',
            bookingRef: booking.bookingId,
            note: utrNumber ? `UTR: ${utrNumber}` : 'Payment settled by admin',
            createdBy: userId,
          }, session);

          notify = { driverUser: driver.user, type: 'approved', amount: request.amount, ref: utrNumber, reason: undefined };
        } else {
          notify = { driverUser: driver?.user, type: 'rejected', amount: request.amount, ref: null, reason: rejectionReason };
        }
      });
    } finally {
      await session.endSession();
    }

    if (notify?.driverUser) {
      const n = notify;
      NotificationService.notifyPayoutProcessed(n.driverUser, n.type, n.amount, n.ref, n.reason).catch(() => {});
    }

    return request;
  }

  static async getAllPaymentRequests(page = 1, limit = 20, status) {
    const match = { isDeleted: false, 'paymentRequests.0': { $exists: true } };

    const bookings = await Booking.find(match)
      .populate('driver', 'name phone')
      .select('bookingId driver paymentRequests pickup drop')
      .sort({ updatedAt: -1 })
      .lean();

    let requests = bookings.flatMap(b =>
      b.paymentRequests
        .filter(r => !status || r.status === status)
        .map(r => ({
          ...r,
          bookingId: b.bookingId,
          bookingObjectId: b._id,
          driver: b.driver,
          pickup: b.pickup?.city,
          drop: b.drop?.city,
        }))
    );

    requests.sort((a, b) => new Date(b.requestedAt) - new Date(a.requestedAt));

    const total = requests.length;
    requests = requests.slice((page - 1) * limit, page * limit);

    return {
      requests,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  }

  /**
   * Dashboard: branch KPI aggregation — grouped by pickup city.
   * Returns live rows (by branch) and history rows (by date).
   */
  static async getBranchKpi() {
    const cacheKey = 'dashboard:branchKpi';
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;

    const DISPATCHED_STATUSES = ACTIVE_BOOKING_STATUSES;

    const agg = await Booking.aggregate([
      { $match: { isDeleted: false } },
      {
        $addFields: {
          isClosed: { $in: ['$status', ['delivered', 'pod-received', 'closed']] },
          isCancelled: { $eq: ['$status', 'cancelled'] },
          isOnTime: {
            $cond: {
              if: { $and: [{ $ifNull: ['$expectedDeliveryDate', false] }] },
              then: {
                $let: {
                  vars: {
                    deliveredEntry: {
                      $first: {
                        $filter: {
                          input: { $ifNull: ['$statusHistory', []] },
                          as: 'h',
                          cond: { $in: ['$$h.status', ['delivered', 'pod-received', 'closed']] },
                        },
                      },
                    },
                  },
                  in: {
                    $cond: {
                      if: { $ifNull: ['$$deliveredEntry.timestamp', false] },
                      then: { $lte: ['$$deliveredEntry.timestamp', '$expectedDeliveryDate'] },
                      else: false,
                    },
                  },
                },
              },
              else: false,
            },
          },
          isFailed: {
            $cond: {
              if: { $eq: ['$status', 'cancelled'] },
              then: {
                $gt: [
                  {
                    $size: {
                      $filter: {
                        input: { $ifNull: ['$statusHistory', []] },
                        as: 'h',
                        cond: { $in: ['$$h.status', DISPATCHED_STATUSES] },
                      },
                    },
                  },
                  0,
                ],
              },
              else: false,
            },
          },
          dateKey: {
            $dateToString: { format: '%Y-%m-%d', date: { $ifNull: ['$createdAt', new Date()] } },
          },
          branchKey: { $ifNull: ['$pickup.city', 'Unknown'] },
        },
      },
      {
        $facet: {
          byBranch: [
            {
              $group: {
                _id: '$branchKey',
                total: { $sum: 1 },
                closed: { $sum: { $cond: ['$isClosed', 1, 0] } },
                ontime: { $sum: { $cond: [{ $and: ['$isClosed', '$isOnTime'] }, 1, 0] } },
                failed: { $sum: { $cond: ['$isFailed', 1, 0] } },
                cancelled: { $sum: { $cond: ['$isCancelled', 1, 0] } },
              },
            },
            { $sort: { total: -1 } },
          ],
          byDate: [
            {
              $group: {
                _id: '$dateKey',
                total: { $sum: 1 },
                closed: { $sum: { $cond: ['$isClosed', 1, 0] } },
                ontime: { $sum: { $cond: [{ $and: ['$isClosed', '$isOnTime'] }, 1, 0] } },
                failed: { $sum: { $cond: ['$isFailed', 1, 0] } },
                cancelled: { $sum: { $cond: ['$isCancelled', 1, 0] } },
              },
            },
            { $sort: { _id: -1 } },
          ],
        },
      },
    ]);

    const calcPcts = (r) => ({
      total: r.total,
      closed: r.closed,
      closedPct: r.total > 0 ? Math.round((r.closed / r.total) * 100) : 0,
      ontime: r.ontime,
      ontimePct: r.closed > 0 ? Math.round((r.ontime / r.closed) * 100) : 0,
      failed: r.failed,
      failedPct: r.total > 0 ? Math.round((r.failed / r.total) * 100) : 0,
      cancelled: r.cancelled,
      cancelledPct: r.total > 0 ? Math.round((r.cancelled / r.total) * 100) : 0,
    });

    const live = (agg[0]?.byBranch || []).map((r) => ({ branch: r._id, ...calcPcts(r) }));
    const history = (agg[0]?.byDate || []).map((r) => ({ date: r._id, ...calcPcts(r) }));

    const kpi = { live, history };
    await cacheSet(cacheKey, kpi);
    return kpi;
  }

  /**
   * Dashboard: per-driver stats aggregated from bookings.
   * Returns array of driver rows with trip counts, S/D checkpoint rates, and POD counts.
   */
  static async getDriverStats() {
    const cacheKey = 'dashboard:driverStats';
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;

    const agg = await Booking.aggregate([
      { $match: { isDeleted: false, driver: { $exists: true, $ne: null } } },
      {
        $addFields: {
          hasSIn: {
            $gt: [
              { $size: { $filter: { input: { $ifNull: ['$statusHistory', []] }, as: 'h', cond: { $eq: ['$$h.status', 'reached-pickup'] } } } },
              0,
            ],
          },
          hasSOut: {
            $gt: [
              { $size: { $filter: { input: { $ifNull: ['$statusHistory', []] }, as: 'h', cond: { $in: ['$$h.status', ['loaded', 'in-transit']] } } } },
              0,
            ],
          },
          hasDIn: {
            $gt: [
              { $size: { $filter: { input: { $ifNull: ['$statusHistory', []] }, as: 'h', cond: { $eq: ['$$h.status', 'reached-destination'] } } } },
              0,
            ],
          },
          hasDOut: {
            $gt: [
              { $size: { $filter: { input: { $ifNull: ['$statusHistory', []] }, as: 'h', cond: { $in: ['$$h.status', ['delivered', 'pod-received', 'closed']] } } } },
              0,
            ],
          },
          isPodPending: { $eq: ['$status', 'delivered'] },
          isPodReceived: { $in: ['$status', ['pod-received', 'closed']] },
        },
      },
      {
        $group: {
          _id: '$driver',
          trips: { $sum: 1 },
          sIn: { $sum: { $cond: ['$hasSIn', 1, 0] } },
          sOut: { $sum: { $cond: ['$hasSOut', 1, 0] } },
          dIn: { $sum: { $cond: ['$hasDIn', 1, 0] } },
          dOut: { $sum: { $cond: ['$hasDOut', 1, 0] } },
          podPending: { $sum: { $cond: ['$isPodPending', 1, 0] } },
          podReceived: { $sum: { $cond: ['$isPodReceived', 1, 0] } },
        },
      },
      {
        $lookup: {
          from: 'drivers',
          localField: '_id',
          foreignField: '_id',
          as: 'driverDoc',
        },
      },
      { $unwind: { path: '$driverDoc', preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: 'vehicles',
          localField: 'driverDoc.vehicles',
          foreignField: '_id',
          as: 'vehicles',
          pipeline: [{ $project: { vehicleNumber: 1, truckType: 1 } }],
        },
      },
      {
        $project: {
          _id: '$driverDoc._id',
          name: '$driverDoc.name',
          phone: '$driverDoc.phone',
          status: '$driverDoc.status',
          lastActive: '$driverDoc.lastActive',
          preferredTruckTypes: '$driverDoc.preferredTruckTypes',
          vehicles: 1,
          trips: 1,
          sIn: 1,
          sOut: 1,
          dIn: 1,
          dOut: 1,
          podPending: 1,
          podReceived: 1,
        },
      },
    ]);

    const p = (n, total) => (total > 0 ? Math.round((n / total) * 100) : 0);

    const rows = agg.map((r) => ({
      _id: r._id,
      name: r.name,
      phone: r.phone || '—',
      vehicleNumber: r.vehicles?.[0]?.vehicleNumber,
      truckType: r.vehicles?.[0]?.truckType || r.preferredTruckTypes?.[0],
      appInstalled: !!r.lastActive,
      availability: r.status,
      trips: r.trips,
      podPending: r.podPending,
      podReceived: r.podReceived,
      sIn: r.sIn,
      sInPct: p(r.sIn, r.trips),
      sOut: r.sOut,
      sOutPct: p(r.sOut, r.trips),
      dIn: r.dIn,
      dInPct: p(r.dIn, r.trips),
      dOut: r.dOut,
      dOutPct: p(r.dOut, r.trips),
    }));

    await cacheSet(cacheKey, rows);
    return rows;
  }

  /**
   * Dashboard: single aggregation returning count per status (replaces N per-status getAll calls).
   */
  static async getRingCounts() {
    const cacheKey = 'dashboard:ringCounts';
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;

    const agg = await Booking.aggregate([
      { $match: { isDeleted: false } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    const result = {};
    agg.forEach((r) => { result[r._id] = r.count; });
    await cacheSet(cacheKey, result);
    return result;
  }
}

export default BookingService;
