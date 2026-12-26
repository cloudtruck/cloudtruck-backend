import cron from 'node-cron';
import Booking from '../models/booking.model.js';
import Tracking from '../models/tracking.model.js';
import { closeTrip, cancelTrip, getTrips } from '../services/freighttiger.service.js';
import logger from '../utils/logger.js';

const DONE_STATUSES = ['delivered', 'pod-received', 'closed'];
const BATCH_SIZE = 100; // FT's maximum page size
const APP_FRESH_MS = 10 * 60 * 1000;

// pod-upload time (podDetails.deliveredAt) can be much later than the delivery itself
const deliveryTime = (booking) =>
  booking.statusHistory?.find((h) => h.status === 'delivered')?.timestamp
  || booking.podDetails?.deliveredAt
  || new Date();

// FT sends "YYYY-MM-DD HH:mm:ss" in UTC with no zone
const parseEta = (value) => {
  const date = new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};

const toNumber = (value) => (typeof value === 'string' && value.trim() ? Number(value) : value);

const parsePosition = (point) => {
  const latitude = toNumber(point?.latitude);
  const longitude = toNumber(point?.longitude);
  const valid = Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  return valid ? [longitude, latitude] : null;
};

/**
 * Freight Tiger Sync Job
 * Closes or cancels finished FT trips and polls location and ETA for the rest.
 * Works from booking state, so a failed call is retried on the next run.
 */
class FreightTigerSyncJob {
  static isRunning = false;

  static start(namespace) {
    const schedule = '*/5 * * * *';

    cron.schedule(schedule, async () => {
      try {
        await this.sync(namespace);
      } catch (error) {
        logger.error('Error in FreightTiger sync job:', error);
      }
    });

    logger.info(`FreightTiger sync job scheduled: ${schedule}`);
  }

  static async sync(namespace) {
    if (!process.env.FREIGHTTIGER_API_TOKEN) return;
    if (this.isRunning) {
      logger.info('FreightTiger sync job is already running; skipping overlapping run');
      return;
    }
    this.isRunning = true;
    try {
      await this.#process(namespace);
    } finally {
      this.isRunning = false;
    }
  }

  static async #process(namespace) {
    const bookings = await Booking.find({
      'ftIntegration.tripId': { $ne: null },
      'ftIntegration.closedAt': null
    })
      .select('status statusHistory podDetails.deliveredAt driver ftIntegration lastLocationUpdate')
      .lean();

    const isDone = (b) => b.status === 'cancelled' || DONE_STATUSES.includes(b.status);
    const active = bookings.filter((b) => !isDone(b));

    // Poll first, so slow or failing close calls cannot hold up tracking
    for (let i = 0; i < active.length; i += BATCH_SIZE) {
      await this.#poll(active.slice(i, i + BATCH_SIZE), namespace);
    }

    for (const booking of bookings.filter(isDone)) {
      try {
        await this.#finish(booking);
      } catch (error) {
        // shortcut: a call FT always rejects (e.g. trip closed by hand) retries every run, add an attempt cap if it gets noisy
        logger.error(`FreightTiger close/cancel failed for booking ${booking._id}: ${error.message}`);
      }
    }
  }

  static async #finish(booking) {
    const feedUniqueId = booking.ftIntegration.feedUniqueId || booking._id.toString();

    if (booking.status === 'cancelled') await cancelTrip(feedUniqueId);
    else await closeTrip(feedUniqueId, deliveryTime(booking));

    await Booking.updateOne({ _id: booking._id }, { $set: { 'ftIntegration.closedAt': new Date() } });
  }

  static async #poll(batch, namespace) {
    let trips;
    try {
      trips = await getTrips({ tripIds: batch.map((b) => b.ftIntegration.tripId) });
    } catch (error) {
      logger.error(`FreightTiger poll failed: ${error.message}`);
      return;
    }
    if (!Array.isArray(trips)) {
      logger.error('FreightTiger poll failed: trips is not a list');
      return;
    }

    const byTripId = new Map(batch.map((b) => [b.ftIntegration.tripId, b]));
    for (const trip of trips) {
      const booking = byTripId.get(Number(trip?.trip_id));
      if (!booking) continue;
      try {
        await this.#apply(booking, trip, namespace);
      } catch (error) {
        logger.error(`FreightTiger update failed for booking ${booking._id}: ${error.message}`);
      }
    }
  }

  // shortcut: single-instance lock only, several server instances could store a position twice
  static async #apply(booking, trip, namespace) {
    const eta = trip.destinations?.at(-1)?.eta;
    if (eta && parseEta(eta)) {
      // updateOne skips the save hooks, which would drop cached PDFs
      await Booking.updateOne({ _id: booking._id }, { $set: { 'ftIntegration.eta': parseEta(eta) } });
    }

    const position = parsePosition(trip.last_known_location?.point);
    const previous = booking.ftIntegration.lastPosition;
    // Only a changed FT point counts, so a stale one never overwrites a newer driver-app position
    if (!position || (previous?.[0] === position[0] && previous?.[1] === position[1])) return;

    const now = new Date();
    const appIsFresh = await Tracking.exists({
      booking: booking._id,
      source: 'app',
      ts: { $gte: new Date(now.getTime() - APP_FRESH_MS) }
    });
    if (appIsFresh) {
      // Remember the point, so it is not applied as new once the app goes quiet
      await Booking.updateOne({ _id: booking._id }, { $set: { 'ftIntegration.lastPosition': position } });
      return;
    }

    const location = { type: 'Point', coordinates: position };
    const { matchedCount } = await Booking.updateOne(
      // no match means someone else wrote a position since this run read the booking
      { _id: booking._id, lastLocationUpdate: booking.lastLocationUpdate ?? null },
      { $set: { lastKnownLocation: location, lastLocationUpdate: now, 'ftIntegration.lastPosition': position } }
    );
    if (!matchedCount) return;

    if (booking.driver) {
      await Tracking.create({ driver: booking.driver, booking: booking._id, location, source: 'device', ts: now });
    }
    const bookingId = booking._id.toString();
    namespace?.to(`booking:${bookingId}`).emit('location:updated', {
      bookingId,
      location: { latitude: position[1], longitude: position[0] },
      timestamp: now
    });
  }
}

export default FreightTigerSyncJob;
