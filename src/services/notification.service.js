import admin from '../config/firebase.js';
import logger from '../utils/logger.js';
import User from '../models/user.model.js';
import Driver from '../models/driver.model.js';
import Customer from '../models/customer.model.js';
import Staff from '../models/staff.model.js';
import Notification from '../models/notification.model.js';

let _io = null;

/**
 * Derive notification category from event type and status data
 * Maps to mobile app tabs: truck, loading, delivery, pod, payment, general
 */
const deriveCategory = (eventType, data = {}) => {
  // Truck assignment
  if (['driver_assigned', 'vehicle_assigned', 'booking_assigned', 'booking_truck-assigned'].includes(eventType)) {
    return 'truck';
  }

  // Loading
  if (eventType === 'booking_loaded') {
    return 'loading';
  }

  // Delivery
  if (['booking_in-transit', 'booking_delivered', 'booking_reached-destination',
       'booking_unloading', 'booking_driver-en-route', 'booking_reached-pickup',
       'booking_delayed', 'delay_notification',
       'driver_available_for_return', 'next_booking_active'].includes(eventType)) {
    return 'delivery';
  }

  // POD
  if (['booking_pod-received', 'pod_uploaded'].includes(eventType)) {
    return 'pod';
  }

  // Payment
  if (['payment_success', 'payment_received', 'payment_failed', 'booking_quoted'].includes(eventType)) {
    return 'payment';
  }

  // Legacy status_update events (from notifyStatusUpdate)
  if (eventType === 'status_update') {
    const status = data.status;
    if (status === 'loaded') return 'loading';
    if (status === 'pod-received') return 'pod';
    if (['in-transit', 'delivered', 'reached-destination', 'unloading', 'driver-en-route', 'reached-pickup'].includes(status)) return 'delivery';
  }

  return 'general';
};

class NotificationService {
  /**
   * Set the Socket.io instance for real-time emission
   * Called once from server.js after creating namespaces
   */
  static setIO(io) {
    _io = io;
  }
  /**
   * Send push notification via Firebase
   * @param {String} fcmToken - Firebase Cloud Messaging token
   * @param {Object} notification - Notification data
   * @returns {Promise<void>}
   */
  static async sendPushNotification(fcmToken, notification) {
    const { title, body, data = {}, imageUrl } = notification;

    const message = {
      token: fcmToken,
      notification: {
        title,
        body,
        ...(imageUrl && { imageUrl })
      },
      data: {
        ...data,
        clickAction: 'FLUTTER_NOTIFICATION_CLICK',
        timestamp: new Date().toISOString()
      },
      android: {
        priority: 'high',
        notification: {
          sound: 'default',
          channelId: 'cloudtruck_notifications'
        }
      },
      apns: {
        payload: {
          aps: {
            sound: 'default',
            badge: 1
          }
        }
      }
    };

    try {
      const response = await admin.messaging().send(message);
      logger.info('Push notification sent:', { fcmToken: fcmToken.substring(0, 10) + '...', response });
    } catch (error) {
      logger.error('Failed to send push notification:', error);
      // Don't throw error - notification failure shouldn't break the flow
    }
  }

  /**
   * Send notification to user
   * @param {String} userId - User ID
   * @param {Object} notification - Notification data
   * @returns {Promise<void>}
   */
  static async sendToUser(userId, notification) {
    const user = await User.findById(userId).select('fcmToken');
    if (!user || !user.fcmToken) {
      logger.warn('User not found or no FCM token:', { userId });
      return;
    }

    await this.sendPushNotification(user.fcmToken, notification);
  }

  /**
   * Send notification to multiple users
   * @param {Array} userIds - Array of user IDs
   * @param {Object} notification - Notification data
   * @returns {Promise<void>}
   */
  static async sendToMultipleUsers(userIds, notification) {
    const users = await User.find({ _id: { $in: userIds }, fcmToken: { $exists: true, $ne: null } }).select('fcmToken');

    const tokens = users.map((u) => u.fcmToken);
    if (tokens.length === 0) return;

    const { title, body, data = {}, imageUrl } = notification;

    const message = {
      notification: { title, body, ...(imageUrl && { imageUrl }) },
      data: {
        ...data,
        clickAction: 'FLUTTER_NOTIFICATION_CLICK',
        timestamp: new Date().toISOString()
      },
      android: { priority: 'high' },
      tokens
    };

    try {
      const response = await admin.messaging().sendEachForMulticast(message);
      logger.info(`Multicast notification sent to ${tokens.length} users:`, { successCount: response.successCount, failureCount: response.failureCount });
    } catch (error) {
      logger.error('Failed to send multicast notification:', error);
    }
  }

  /**
   * Notify new booking created
   * @param {Object} booking - Booking object
   * @returns {Promise<void>}
   */
  static async notifyNewBooking(booking) {
    // Get all active staff
    const staff = await Staff.find({ isActive: true }).populate('user', 'fcmToken');
    const staffUserIds = staff.map((s) => s.user._id);

    await this.sendToMultipleUsers(staffUserIds, {
      title: 'New Booking Created',
      body: `Booking ${booking.bookingId} from ${booking.pickupCity} to ${booking.dropCity}`,
      data: {
        type: 'new_booking',
        bookingId: booking._id.toString(),
        action: 'view_booking'
      }
    });
  }

  /**
   * Notify admin/staff that a driver has requested a payout
   * @param {Object} driver - Driver doc with name, _id
   * @param {number} amount
   * @param {string} txId - WalletTransaction _id
   */
  static async notifyPayoutRequested(driver, amount, txId) {
    try {
      const staff = await Staff.find({ isActive: true }).populate('user', '_id fcmToken');
      const staffUserIds = staff.map((s) => s.user._id);
      await this.sendToMultipleUsers(staffUserIds, {
        title: 'Payout Request',
        body: `${driver.name} requested ₹${amount.toLocaleString('en-IN')} payout`,
        data: {
          type: 'payout_requested',
          transactionId: txId.toString(),
          driverId: driver._id.toString(),
          action: 'view_payouts',
        },
      });
    } catch (err) {
      logger.error('notifyPayoutRequested failed:', err);
    }
  }

  /**
   * Notify driver that their payout was approved or rejected
   * @param {string} driverUserId - User._id of the driver
   * @param {'approved'|'rejected'} status
   * @param {number} amount
   * @param {string} [utrNumber]
   * @param {string} [reason]
   */
  static async notifyPayoutProcessed(driverUserId, status, amount, utrNumber, reason) {
    try {
      const isApproved = status === 'approved';
      await this.sendToUser(driverUserId, {
        title: isApproved ? 'Payout Approved' : 'Payout Rejected',
        body: isApproved
          ? `₹${amount.toLocaleString('en-IN')} has been transferred to your bank${utrNumber ? ` (UTR: ${utrNumber})` : ''}`
          : `Your payout of ₹${amount.toLocaleString('en-IN')} was rejected${reason ? `: ${reason}` : ''}`,
        data: {
          type: isApproved ? 'payout_approved' : 'payout_rejected',
          action: 'view_wallet',
        },
      });
    } catch (err) {
      logger.error('notifyPayoutProcessed failed:', err);
    }
  }

  /**
   * Notify driver assigned
   * @param {Object} booking - Booking object
   * @param {String} driverId - Driver ID
   * @returns {Promise<void>}
   */
  static async notifyDriverAssigned(booking, driverId) {
    const driver = await Driver.findById(driverId).populate('user', '_id');

    await this.sendToUser(driver.user._id, {
      title: 'New Trip Assigned',
      body: `You have been assigned to booking ${booking.bookingId}`,
      data: {
        type: 'driver_assigned',
        bookingId: booking._id.toString(),
        action: 'view_trip'
      }
    });

    // Notify customer
    const customer = await Customer.findById(booking.customer).populate('user', '_id');
    if (customer) {
      await this.sendToUser(customer.user._id, {
        title: 'Driver Assigned',
        body: `Driver has been assigned to your booking ${booking.bookingId}`,
        data: {
          type: 'driver_assigned',
          bookingId: booking._id.toString(),
          action: 'track_shipment'
        }
      });
    }
  }

  /**
   * Notify status update
   * @param {Object} booking - Booking object
   * @param {String} oldStatus - Previous status
   * @param {String} newStatus - New status
   * @returns {Promise<void>}
   */
  static async notifyStatusUpdate(booking, oldStatus, newStatus) {
    const statusMessages = {
      'under-review': 'Your booking is under review',
      'driver-en-route': 'Driver is on the way to pickup',
      'reached-pickup': 'Driver has reached pickup location',
      loaded: 'Shipment has been loaded',
      'in-transit': 'Shipment is in transit',
      'reached-destination': 'Driver has reached destination',
      unloading: 'Shipment is being unloaded',
      delivered: 'Shipment delivered successfully',
      'pod-received': 'POD has been uploaded',
      closed: 'Booking closed'
    };

    // Notify customer
    const customer = await Customer.findById(booking.customer).populate('user', '_id');
    if (customer) {
      await this.sendToUser(customer.user._id, {
        title: `Booking ${booking.bookingId} Updated`,
        body: statusMessages[newStatus] || `Status updated to ${newStatus}`,
        data: {
          type: 'status_update',
          bookingId: booking._id.toString(),
          status: newStatus,
          action: 'track_shipment'
        }
      });
    }

    // Notify driver
    if (booking.driver) {
      const driver = await Driver.findById(booking.driver).populate('user', '_id');
      if (driver) {
        await this.sendToUser(driver.user._id, {
          title: `Booking ${booking.bookingId} Updated`,
          body: statusMessages[newStatus] || `Status updated to ${newStatus}`,
          data: {
            type: 'status_update',
            bookingId: booking._id.toString(),
            status: newStatus,
            action: 'view_trip'
          }
        });
      }
    }
  }

  /**
   * Notify payment success
   * @param {Object} booking - Booking object
   * @param {Object} payment - Payment object
   * @returns {Promise<void>}
   */
  static async notifyPaymentSuccess(booking, payment) {
    // Notify customer
    const customer = await Customer.findById(booking.customer).populate('user', '_id');
    if (customer) {
      await this.sendToUser(customer.user._id, {
        title: 'Payment Successful',
        body: `Payment of ₹${payment.amount} for booking ${booking.bookingId} completed`,
        data: {
          type: 'payment_success',
          bookingId: booking._id.toString(),
          paymentId: payment._id.toString(),
          action: 'view_booking'
        }
      });
    }

    // Notify staff
    if (booking.assignedStaff) {
      const staff = await Staff.findById(booking.assignedStaff).populate('user', '_id');
      if (staff) {
        await this.sendToUser(staff.user._id, {
          title: 'Payment Received',
          body: `Payment of ₹${payment.amount} received for booking ${booking.bookingId}`,
          data: {
            type: 'payment_received',
            bookingId: booking._id.toString(),
            paymentId: payment._id.toString(),
            action: 'view_booking'
          }
        });
      }
    }
  }

  /**
   * Notify delay added
   * @param {Object} booking - Booking object
   * @param {Object} delay - Delay object
   * @returns {Promise<void>}
   */
  static async notifyDelay(booking, delay) {
    // Notify customer
    const customer = await Customer.findById(booking.customer).populate('user', '_id');
    if (customer) {
      await this.sendToUser(customer.user._id, {
        title: `Delay in Booking ${booking.bookingId}`,
        body: `Delay of ${delay.duration} minutes: ${delay.reason}`,
        data: {
          type: 'delay_notification',
          bookingId: booking._id.toString(),
          action: 'track_shipment'
        }
      });
    }
  }

  /**
   * Notify booking cancelled
   * @param {Object} booking - Booking object
   * @param {String} reason - Cancellation reason
   * @returns {Promise<void>}
   */
  static async notifyBookingCancelled(booking, reason) {
    const notifications = [];

    // Notify customer
    const customer = await Customer.findById(booking.customer).populate('user', '_id');
    if (customer) {
      notifications.push(
        this.sendToUser(customer.user._id, {
          title: `Booking ${booking.bookingId} Cancelled`,
          body: `Reason: ${reason}`,
          data: {
            type: 'booking_cancelled',
            bookingId: booking._id.toString(),
            action: 'view_booking'
          }
        })
      );
    }

    // Notify driver if assigned
    if (booking.driver) {
      const driver = await Driver.findById(booking.driver).populate('user', '_id');
      if (driver) {
        notifications.push(
          this.sendToUser(driver.user._id, {
            title: `Booking ${booking.bookingId} Cancelled`,
            body: `Reason: ${reason}`,
            data: {
              type: 'booking_cancelled',
              bookingId: booking._id.toString(),
              action: 'view_trips'
            }
          })
        );
      }
    }

    // Notify assigned staff
    if (booking.assignedStaff) {
      const staff = await Staff.findById(booking.assignedStaff).populate('user', '_id');
      if (staff) {
        notifications.push(
          this.sendToUser(staff.user._id, {
            title: `Booking ${booking.bookingId} Cancelled`,
            body: `Reason: ${reason}`,
            data: {
              type: 'booking_cancelled',
              bookingId: booking._id.toString(),
              action: 'view_booking'
            }
          })
        );
      }
    }

    await Promise.all(notifications);
  }

  /**
   * Send custom notification
   * @param {String} userId - User ID
   * @param {String} title - Notification title
   * @param {String} message - Notification message
   * @param {Object} data - Additional data
   * @returns {Promise<void>}
   */
  static async sendCustomNotification(userId, title, message, data = {}) {
    await this.sendToUser(userId, {
      title,
      body: message,
      data: {
        type: 'custom',
        ...data
      }
    });
  }

  /**
   * Generic send notification wrapper for existing call sites
   * Accepts an object: { recipient, recipients, type, title, message, entityType, entityId, channels, data }
   */
  static async sendNotification({ recipient, recipients, type, title, message, entityType, entityId, channels = ['push'], data = {} }) {
    // Normalize recipients
    const resolveId = (r) => (r && r._id ? r._id.toString() : (r ? r.toString() : null));

    // Build notification payload
    const payload = {
      title,
      body: message,
      data: {
        event: type,
        entityType,
        entityId: entityId ? entityId.toString() : undefined,
        ...data
      }
    };

    try {
      // If explicit recipients array provided
      const userIds = Array.isArray(recipients) ? recipients.map(resolveId) : (Array.isArray(recipient) ? recipient.map(resolveId) : null);

      const category = deriveCategory(type, data);

      if (userIds && userIds.length > 0) {
        // Create notification records
        const notifications = userIds.map((uid) => ({
          user: uid,
          type: channels.includes('sms') ? 'sms' : channels.includes('in-app') ? 'in-app' : 'push',
          channel: channels.includes('sms') ? 'twilio' : 'firebase',
          title: payload.title,
          body: payload.body,
          data: payload.data,
          category,
          entity: { type: entityType || 'system', id: entityId },
          sentAt: new Date()
        }));

        const insertedDocs = await Notification.insertMany(notifications);

        // Emit real-time socket notifications
        if (_io) {
          const notifNs = _io.of('/notifications');
          for (let i = 0; i < userIds.length; i++) {
            const uid = userIds[i];
            const doc = insertedDocs[i];
            notifNs.to(`user:${uid}`).emit('notification:new', doc);
            const unreadCount = await Notification.getUnreadCount(uid);
            notifNs.to(`user:${uid}`).emit('notifications:count:updated', { count: unreadCount });
          }
        }

        // Send push to multiple users if needed
        if (channels.includes('push') || channels.includes('in-app')) {
          await this.sendToMultipleUsers(userIds, payload);
        }

        // SMS handling: not implemented here, log for now
        if (channels.includes('sms')) {
          logger.warn('SMS channel requested but no SMS service is configured', { userIds });
        }

        return;
      }

      // Single recipient
      const userId = resolveId(recipient);
      if (!userId) {
        logger.warn('sendNotification called without valid recipient', { recipient });
        return;
      }

      // Create a notification record
      const createdNotification = await Notification.create({
        user: userId,
        type: channels.includes('sms') ? 'sms' : channels.includes('in-app') ? 'in-app' : 'push',
        channel: channels.includes('sms') ? 'twilio' : 'firebase',
        title: payload.title,
        body: payload.body,
        data: payload.data,
        category,
        entity: { type: entityType || 'system', id: entityId },
        sentAt: new Date()
      });

      // Emit real-time socket notification
      if (_io) {
        const notifNs = _io.of('/notifications');
        notifNs.to(`user:${userId}`).emit('notification:new', createdNotification);
        const unreadCount = await Notification.getUnreadCount(userId);
        notifNs.to(`user:${userId}`).emit('notifications:count:updated', { count: unreadCount });
      }

      // Send push/in-app as appropriate
      if (channels.includes('push') || channels.includes('in-app')) {
        await this.sendToUser(userId, payload);
      }

      if (channels.includes('sms')) {
        logger.warn('SMS channel requested but no SMS service is configured for user', { userId });
      }
    } catch (err) {
      logger.error('Error in sendNotification wrapper', err);
    }
  }
}

export default NotificationService;