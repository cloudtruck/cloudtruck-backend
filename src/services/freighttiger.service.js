import axios from 'axios';
import ApiError from '../utils/ApiError.js';

// Sandbox: https://integration.freighttiger.com  (uses ?token= query param)
// Production: https://www.freighttiger.com        (same /saas paths)
// Read at call time so the environment is picked up however it was loaded
const ftBaseUrl = () => process.env.FREIGHTTIGER_BASE_URL || 'https://integration.freighttiger.com';
const ftToken = () => process.env.FREIGHTTIGER_API_TOKEN || '';

function ftHeaders() {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${ftToken()}` };
}

// Append token as query param for sandbox compatibility
function withToken(path) {
  return `${ftBaseUrl()}${path}?token=${ftToken()}`;
}

// FT error messages may be a string, an array, or objects
function ftMessage(message) {
  return [message].flat()
    .map((m) => (typeof m === 'string' ? m : JSON.stringify(m)))
    .join('; ');
}

function toStop({ location, address, city }, uniqueId) {
  return {
    lat: location.coordinates[1],
    lng: location.coordinates[0],
    address: address || city,
    area: city || address,
    uniqueId
  };
}

/**
 * Register a trip on FreightTiger when a booking is dispatched.
 * @param {Object} booking - Populated Booking document (driver, vehicle populated)
 * @returns {Promise<{ tripId: number, feedUniqueId: string, shareUrl: string }>}
 */
export async function addTrip(booking) {
  if (!ftToken()) {
    throw new ApiError(500, 'FreightTiger API token not configured');
  }

  const feedUniqueId = booking._id.toString();
  // FT accepts 10 digit numbers only; stored phones may carry +91, spaces or dashes
  const phone = String(booking.driver?.user?.phone ?? '').replace(/\D/g, '').slice(-10);
  const lrNumber = booking.lrDetails?.lrNumber;

  const payload = {
    vehicleNumber: booking.vehicle?.vehicleNumber?.replace(/[^a-z0-9]/gi, '').toUpperCase(),
    locationSource: 'sim',
    driverName: booking.driver?.name,
    driverNumbers: phone ? [phone] : [],
    ...(lrNumber && { lrnumber: lrNumber }),
    feedUniqueId,
    loading: toStop(booking.pickup, `LOAD-${feedUniqueId}`),
    unloading: toStop(booking.drop, `UNLOAD-${feedUniqueId}`),
    ...(booking.ewayBillNo && { customValues: { ewayBillNo: booking.ewayBillNo } })
  };

  try {
    const { data } = await axios.post(withToken('/saas/trip/add'), payload, { headers: ftHeaders(), timeout: 10000 });

    if (!data.status) {
      throw new ApiError(422, `FreightTiger AddTrip failed: ${ftMessage(data.message)}`);
    }

    return {
      tripId: data.result.id,
      feedUniqueId: data.result.feed_unique_id,
      shareUrl: data.result.shareUrl
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // A retry of an already registered booking comes back as 422 "Duplicate Trip" with the existing trip
    const body = err.response?.data;
    const existing = err.response?.status === 422 && Array.isArray(body?.data)
      ? body.data.find((trip) => trip.feed_unique_id === feedUniqueId)
      : undefined;
    if (existing) {
      return { tripId: existing.trip_id ?? existing.id, feedUniqueId, shareUrl: existing.shareUrl };
    }
    throw new ApiError(502, `FreightTiger API error: ${ftMessage(body?.message || err.message)}`);
  }
}

/**
 * Pull trip details for one or more bookings from FreightTiger.
 * @param {Object} params
 * @param {string[]} [params.feedUniqueIds]
 * @param {string[]} [params.vehicleNumbers]
 * @param {number[]} [params.tripIds]
 * @param {'OPEN'|'CLOSED'} [params.status]
 * @returns {Promise<Array>}
 */
export async function getTrips({ feedUniqueIds = [], vehicleNumbers = [], tripIds = [], status = 'OPEN' } = {}) {
  if (!ftToken()) {
    throw new ApiError(500, 'FreightTiger API token not configured');
  }

  try {
    const { data } = await axios.get(withToken('/saas/trips'), {
      headers: ftHeaders(),
      params: {
        feedunique_id: feedUniqueIds.length ? feedUniqueIds.join(',') : undefined,
        vehicle_no: vehicleNumbers.length ? vehicleNumbers.join(',') : undefined,
        trip_id: tripIds.length ? tripIds.join(',') : undefined,
        status,
        size: 100
      },
      timeout: 10000
    });

    if (!data.success) {
      throw new ApiError(422, 'FreightTiger GetTrips failed');
    }

    return data.data.trips;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const message = ftMessage(err.response?.data?.message || err.message);
    // FT answers 422 when no trip matches, and also for other rejections
    if (err.response?.status === 422 && /not found/i.test(message)) return [];
    throw new ApiError(502, `FreightTiger API error: ${message}`);
  }
}

async function postTripAction(path, body) {
  if (!ftToken()) {
    throw new ApiError(500, 'FreightTiger API token not configured');
  }

  try {
    const { data } = await axios.post(withToken(path), body, { headers: ftHeaders(), timeout: 10000 });

    // The success shape is undocumented, so only an explicit failure flag counts
    // A 200 that is not a JSON object (login page, empty body) is not an acceptance
    const isObject = data !== null && typeof data === 'object' && !Array.isArray(data);
    if (!isObject || data.status === false || data.success === false) {
      throw new ApiError(422, `FreightTiger request failed: ${ftMessage(data?.message || 'unexpected response')}`);
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(502, `FreightTiger API error: ${ftMessage(err.response?.data?.message || err.message)}`);
  }
}

/**
 * Close a delivered trip, which stops FT tracking the vehicle for it.
 * @param {string} feedUniqueId
 * @param {Date} closedOn - Actual delivery time
 */
export async function closeTrip(feedUniqueId, closedOn) {
  await postTripAction('/saas/trip/close', {
    feed_unique_id: feedUniqueId,
    // shortcut: FT's zone for this field is undocumented and assumed UTC, confirm with FT
    close_date_time: new Date(closedOn).toISOString().replace('T', ' ').slice(0, 19),
    comment: 'Delivered'
  });
}

/**
 * Cancel the FT trip of a cancelled booking.
 * @param {string} feedUniqueId
 */
export async function cancelTrip(feedUniqueId) {
  await postTripAction(`/saas/trip/feedUniqueId/${encodeURIComponent(feedUniqueId)}/cancel`, {
    comment: 'Booking cancelled'
  });
}
