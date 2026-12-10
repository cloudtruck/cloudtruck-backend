import mongoose from 'mongoose';
import throttle from 'lodash/throttle.js';
import TrackingService from '../services/tracking.service.js';
import Booking from '../models/booking.model.js';
import Driver from '../models/driver.model.js';
import logger from '../utils/logger.js';
import { canViewTracking, isAssignedDriver } from '../utils/bookingAccess.js';
import { authenticateSocket } from '../utils/socketAuth.js';

const isValidObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || ''));

const isStaffRole = (role) => ['staff', 'internal', 'super-admin'].includes(role);

const canControlDriverRoom = async (socketUser, bookingId, driverId) => {
  if (!isValidObjectId(bookingId) || !isValidObjectId(driverId)) {
    return { ok: false, message: 'Invalid bookingId or driverId' };
  }

  const booking = await Booking.findById(bookingId).select('driver').lean();
  if (!booking) {
    return { ok: false, message: 'Booking not found' };
  }

  if (String(booking.driver) !== String(driverId)) {
    return { ok: false, message: 'Driver is not assigned to this booking' };
  }

  if (isStaffRole(socketUser?.role)) {
    return { ok: true, booking };
  }

  if (await isAssignedDriver(socketUser, booking)) {
    return { ok: true, booking };
  }

  return { ok: false, message: 'Unauthorized: not allowed to control this driver room' };
};

/**
 * Tracking WebSocket Handler
 * Namespace: /tracking
 */
export default function trackingSocketHandler(io) {
  // Authentication middleware for Socket.io
  io.use(authenticateSocket);

  io.on('connection', (socket) => {
    logger.info('Client connected to tracking namespace:', {
      socketId: socket.id,
      userId: socket.user.id,
      role: socket.user.role
    });

    // Throttled update handler per socket to prevent spamming (max 1 per 10s)
    const handleLocationUpdate = async (data = {}) => {
      try {
        const { bookingId, latitude, longitude, accuracy, speed, heading, battery, networkType } = data || {};

        if (!isValidObjectId(bookingId)) {
          return socket.emit('location:error', { success: false, message: 'Invalid bookingId' });
        }

        // Resolve the booking and its driver record
        const booking = await Booking.findById(bookingId).populate('driver');
        if (!booking) {
          return socket.emit('location:error', { success: false, message: 'Booking not found' });
        }

        // Only the driver assigned to this booking may send location updates
        if (!(await isAssignedDriver(socket.user, booking))) {
          return socket.emit('location:error', {
            success: false,
            message: 'Unauthorized: Driver not assigned to this booking'
          });
        }

        const driverId = booking.driver._id.toString();

        // Save to database
        const tracking = await TrackingService.recordLocation(
          bookingId,
          driverId,
          { latitude, longitude, accuracy, speed, heading, battery, networkType }
        );

        // Broadcast to all watchers in booking room
        io.to(`booking:${bookingId}`).emit('location:updated', {
          bookingId,
          location: {
            latitude,
            longitude,
            accuracy
          },
          speed,
          heading,
          battery,
          timestamp: tracking.ts || tracking.timestamp
        });

        logger.debug('Location updated:', { bookingId, driverId, latitude, longitude });

        // Acknowledge to sender
        socket.emit('location:acknowledged', {
          success: true,
          timestamp: tracking.ts || tracking.timestamp
        });
      } catch (error) {
        logger.error('Location update error:', error);
        socket.emit('location:error', {
          success: false,
          message: error.message
        });
      }
    };

    const throttledUpdate = process.env.NODE_ENV === 'test'
      ? handleLocationUpdate
      : throttle(handleLocationUpdate, 10000, { leading: true, trailing: false });

    /**
     * Driver joins booking room
     * Event: driver:join
     * Payload: { driverId, bookingId }
     */
    socket.on('driver:join', async (payload = {}) => {
      try {
        const { driverId, bookingId } = payload || {};
        const access = await canControlDriverRoom(socket.user, bookingId, driverId);
        if (!access.ok) {
          return socket.emit('location:error', { message: access.message });
        }

        socket.join(`booking:${bookingId}`);
        socket.join(`driver:${driverId}`);

        // Mark driver online
        await Driver.findByIdAndUpdate(driverId, {
          isOnline: true,
          lastSeenAt: new Date()
        });

        // Broadcast status to all watchers in the booking room
        io.to(`booking:${bookingId}`).emit('driver:status', {
          driverId,
          bookingId,
          isOnline: true,
          timestamp: new Date()
        });

        logger.info('Driver joined booking room:', { driverId, bookingId, socketId: socket.id });

        socket.emit('driver:joined', {
          bookingId,
          message: 'Successfully joined booking tracking'
        });

        // Send last known location to the reconnecting driver (Reconnection Logic)
        const lastLocation = await TrackingService.getLastKnownLocation(bookingId);
        if (lastLocation?.lastLocation) {
          socket.emit('location:response', { success: true, data: lastLocation });
        }
      } catch (error) {
        logger.error('driver:join error:', error);
        socket.emit('location:error', { message: 'Failed to join booking tracking' });
      }
    });

    /**
     * Customer/Staff joins booking room to watch
     * Event: watcher:join
     * Payload: { userId, bookingId, role }
     */
    socket.on('watcher:join', async (payload = {}) => {
      try {
        const { userId, bookingId, role } = payload || {};
        if (!isValidObjectId(bookingId)) {
          return socket.emit('location:error', { message: 'Invalid bookingId' });
        }

        // Bug 2 fix: verify the requesting user has access to this booking
        const booking = await Booking.findById(bookingId)
          .select('customer driver supplierEntity vehicle')
          .lean();
        if (!booking) {
          return socket.emit('location:error', { message: 'Booking not found' });
        }

        if (!(await canViewTracking(socket.user, booking))) {
          logger.warn('Unauthorized watcher:join attempt:', {
            requesterId: socket.user.id,
            bookingId,
            role: socket.user.role,
            socketId: socket.id
          });
          return socket.emit('location:error', {
            message: 'Unauthorized: You do not have access to this booking'
          });
        }

        socket.join(`booking:${bookingId}`);
        logger.info('Watcher joined booking room:', { userId, bookingId, role, socketId: socket.id });
        socket.emit('watcher:joined', {
          bookingId,
          message: 'Successfully joined booking tracking'
        });

        // Automatically push last known location to newly joined watcher (Reconnection Logic)
        const lastLocation = await TrackingService.getLastKnownLocation(bookingId);
        if (lastLocation?.lastLocation) {
          socket.emit('location:response', { success: true, data: lastLocation });
        }
      } catch (error) {
        logger.error('watcher:join error:', error);
        socket.emit('location:error', { message: 'Failed to join booking tracking' });
      }
    });

    /**
     * Location update from driver
     * Event: location:update
     * Payload: { bookingId, driverId, latitude, longitude, accuracy, speed, heading, battery, networkType }
     */
    socket.on('location:update', (payload = {}) => {
      try {
        const data = payload || {};
        // Bug 3 fix: accuracy check runs on EVERY ping, before the throttle gate.
        // This ensures low-accuracy pings are always acknowledged (not silently dropped by throttle).
        const MAX_ACCURACY_METERS = 100;
        if (data.accuracy !== undefined && data.accuracy > MAX_ACCURACY_METERS) {
          return socket.emit('location:acknowledged', {
            success: true,
            filtered: true,
            reason: `GPS accuracy too low (${data.accuracy}m > ${MAX_ACCURACY_METERS}m). Update discarded.`
          });
        }

        throttledUpdate(data);
      } catch (error) {
        logger.error('location:update handler error:', error);
        socket.emit('location:error', { success: false, message: 'Failed to process location update' });
      }
    });

    /**
     * Driver leaves booking room
     * Event: driver:leave
     * Payload: { driverId, bookingId }
     */
    socket.on('driver:leave', async (payload = {}) => {
      try {
        const { driverId, bookingId } = payload || {};
        const access = await canControlDriverRoom(socket.user, bookingId, driverId);
        if (!access.ok) {
          return socket.emit('location:error', { message: access.message });
        }

        socket.leave(`booking:${bookingId}`);
        socket.leave(`driver:${driverId}`);

        await Driver.findByIdAndUpdate(driverId, {
          isOnline: false,
          lastSeenAt: new Date()
        });

        io.to(`booking:${bookingId}`).emit('driver:status', {
          driverId,
          bookingId,
          isOnline: false,
          timestamp: new Date()
        });
      } catch (error) {
        logger.error('Error updating driver status on leave:', error);
        socket.emit('location:error', { message: 'Failed to leave booking tracking' });
      }
    });

    /**
     * Watcher leaves booking room
     * Event: watcher:leave
     * Payload: { userId, bookingId }
     */
    socket.on('watcher:leave', (payload = {}) => {
      try {
        const { userId, bookingId } = payload || {};
        if (!isValidObjectId(bookingId)) return;
        socket.leave(`booking:${bookingId}`);
        logger.info('Watcher left booking room:', { userId, bookingId, socketId: socket.id });
      } catch (error) {
        logger.error('watcher:leave error:', error);
      }
    });

    /**
     * Request last known location
     * Event: location:request
     * Payload: { bookingId }
     */
    socket.on('location:request', async (payload = {}) => {
      try {
        const { bookingId } = payload || {};
        if (!isValidObjectId(bookingId)) {
          return socket.emit('location:response', { success: false, message: 'Invalid bookingId' });
        }

        const booking = await Booking.findById(bookingId)
          .select('customer driver supplierEntity vehicle')
          .lean();
        if (!booking) {
          return socket.emit('location:response', { success: false, message: 'Booking not found' });
        }

        if (!(await canViewTracking(socket.user, booking))) {
          logger.warn('Unauthorized location:request attempt:', {
            requesterId: socket.user.id,
            bookingId,
            role: socket.user.role,
            socketId: socket.id
          });
          return socket.emit('location:response', {
            success: false,
            message: 'Unauthorized: You do not have access to this booking'
          });
        }

        const locationData = await TrackingService.getLastKnownLocation(bookingId);

        socket.emit('location:response', {
          success: true,
          data: locationData
        });
      } catch (error) {
        logger.error('Location request error:', error);
        socket.emit('location:response', {
          success: false,
          message: error.message
        });
      }
    });

    /**
     * Disconnect handler
     */
    socket.on('disconnect', (reason) => {
      logger.info('Client disconnected from tracking namespace:', {
        socketId: socket.id,
        reason
      });
    });

    /**
     * Error handler
     */
    socket.on('error', (error) => {
      logger.error('Socket error:', { socketId: socket.id, error });
    });
  });

  logger.info('Tracking WebSocket handler initialized');
}
