import crypto from 'crypto';
import axios from 'axios';
import mongoose from 'mongoose';
import Payment from '../models/payment.model.js';
import Booking from '../models/booking.model.js';
import Customer from '../models/customer.model.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';
import { staffHasPermission } from '../utils/staffPermissions.js';
import NotificationService from './notification.service.js';

const PHONEPE_CONFIG = {
  merchantId: process.env.PHONEPE_MERCHANT_ID,
  saltKey: process.env.PHONEPE_SALT_KEY,
  saltIndex: process.env.PHONEPE_SALT_INDEX,
  apiUrl: process.env.PHONEPE_API_URL || 'https://api.phonepe.com/apis/hermes'
};

/** Sum refunds that still count against the refundable cap (everything except failed). */
const sumNonFailedRefunds = (refunds = []) =>
  (Array.isArray(refunds) ? refunds : [])
    .filter((r) => r?.status !== 'failed')
    .reduce((sum, r) => sum + (Number(r?.amount) || 0), 0);

/** Origins a payment return URL may point at, built from ALLOWED_ORIGINS. */
const allowedReturnOrigins = () =>
  (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      try {
        return new URL(origin).origin;
      } catch {
        return null;
      }
    })
    .filter(Boolean);

/** Validate a user-supplied payment return URL against the origin allowlist. */
const validateReturnUrl = (returnUrl) => {
  let parsed;
  try {
    parsed = new URL(returnUrl);
  } catch {
    throw new ApiError(400, 'Invalid return URL');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new ApiError(400, 'Invalid return URL');
  }

  if (!allowedReturnOrigins().includes(parsed.origin)) {
    throw new ApiError(400, 'Return URL origin is not allowed');
  }

  return returnUrl;
};

class PaymentService {
  /**
   * Generate PhonePe checksum
   * @param {String} payload - Base64 encoded payload
   * @param {String} [endpoint='/pg/v1/pay'] - PhonePe API endpoint path
   * @returns {String}
   */
  static generateChecksum(payload, endpoint = '/pg/v1/pay') {
    const string = payload + endpoint + PHONEPE_CONFIG.saltKey;
    const sha256 = crypto.createHash('sha256').update(string).digest('hex');
    return `${sha256}###${PHONEPE_CONFIG.saltIndex}`;
  }

  /**
   * Verify PhonePe checksum
   * @param {String} checksum - Checksum to verify
   * @param {String} payload - Base64 encoded payload
   * @returns {Boolean}
   */
  static verifyChecksum(checksum, payload) {
    // PhonePe S2S callback checksum: SHA256(base64Response + saltKey) + '###' + saltIndex
    const sha256 = crypto.createHash('sha256').update(payload + PHONEPE_CONFIG.saltKey).digest('hex');
    const expectedChecksum = `${sha256}###${PHONEPE_CONFIG.saltIndex}`;
    return checksum === expectedChecksum;
  }

  /**
   * Create payment order
   * @param {String} bookingId - Booking ID
   * @param {Number} amount - Payment amount
   * @param {String} customerId - Customer ID
   * @returns {Promise<Payment>}
   */
  static async createPaymentOrder(bookingId, amount, customerId) {
    const booking = await Booking.findById(bookingId);
    if (!booking) throw new ApiError(404, 'Booking not found');

    // `customerId` here is the authenticated User id (see auth middleware).
    // Resolve the Customer profile from the user.
    const customer = await Customer.findOne({ user: customerId, isDeleted: false });
    if (!customer) throw new ApiError(404, 'Customer not found');

    // The booking must belong to this customer.
    if (!booking.customer?.equals(customer._id)) {
      throw new ApiError(403, 'You can only create payments for your own bookings');
    }

    // Generate transaction ID
    const merchantTransactionId = `TXN${Date.now()}${Math.random().toString(36).substring(7)}`;

    // Create payment record
    const payment = await Payment.create({
      booking: bookingId,
      customer: customer._id,
      merchantTransactionId,
      amount,
      paymentMethod: 'online',
      gateway: 'phonepe',
      status: 'pending'
    });

    logger.info('Payment order created:', { paymentId: payment._id, bookingId, amount });
    return payment;
  }

  /**
   * Initiate PhonePe payment
   * @param {String} paymentId - Payment ID
   * @param {String} returnUrl - Frontend return URL
   * @param {String} userId - Authenticated user id; must own the payment's customer profile
   * @returns {Promise<Object>}
   */
  static async initiatePhonePePayment(paymentId, returnUrl, userId) {
    const payment = await Payment.findById(paymentId);
    if (!payment) throw new ApiError(404, 'Payment not found');

    if (payment.status !== 'pending') {
      throw new ApiError(400, 'Payment already processed');
    }

    const customer = await Customer.findById(payment.customer).populate('user', 'phone');
    if (!customer) throw new ApiError(404, 'Customer not found');

    // The payment's customer profile must belong to the requesting user.
    const customerUserId = customer.user?._id ?? customer.user;
    const ownsPayment =
      customerUserId?.equals?.(userId) || String(customerUserId ?? '') === String(userId ?? '');
    if (!ownsPayment) {
      throw new ApiError(403, 'You can only pay for your own payments');
    }

    // Only return URLs whose origin is on the ALLOWED_ORIGINS allowlist.
    const validatedReturnUrl = validateReturnUrl(returnUrl);

    const phone = customer.user.phone.replace('+91', ''); // Remove country code

    // Prepare payload
    const payload = {
      merchantId: PHONEPE_CONFIG.merchantId,
      merchantTransactionId: payment.merchantTransactionId,
      merchantUserId: customer._id.toString(),
      amount: payment.amount * 100, // Convert to paise
      redirectUrl: validatedReturnUrl,
      callbackUrl: `${process.env.BACKEND_URL}/api/v1/payments/phonepe/callback`,
      mobileNumber: phone,
      paymentInstrument: {
        type: 'PAY_PAGE'
      }
    };

    const base64Payload = Buffer.from(JSON.stringify(payload)).toString('base64');
    const checksum = this.generateChecksum(base64Payload);

    try {
      const response = await axios.post(
        `${PHONEPE_CONFIG.apiUrl}/pg/v1/pay`,
        {
          request: base64Payload
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'X-VERIFY': checksum
          }
        }
      );

      // Update payment with gateway response
      await Payment.findOneAndUpdate(
        { _id: payment._id, status: 'pending' },
        {
          $set: {
            gatewayOrderId: response.data.data.merchantTransactionId,
            gatewayResponse: response.data,
          }
        }
      );

      logger.info('PhonePe payment initiated:', { paymentId, merchantTransactionId: payment.merchantTransactionId });

      return {
        paymentUrl: response.data.data.instrumentResponse.redirectInfo.url,
        merchantTransactionId: payment.merchantTransactionId
      };
    } catch (error) {
      // Do not clobber a payment that a concurrent callback already settled.
      if (error instanceof ApiError) throw error;

      logger.error('PhonePe initiation failed:', error);
      await Payment.findOneAndUpdate(
        { _id: payment._id, status: 'pending' },
        {
          $set: {
            status: 'failed',
            failureReason: error.response?.data?.message || error.message,
          }
        }
      );
      throw new ApiError(500, 'Failed to initiate payment');
    }
  }

  /**
   * Compute correct booking paymentStatus by aggregating all successful payments.
   * Must be called AFTER the triggering payment is already persisted with status='success'.
   * @param {ObjectId} bookingId
   * @param {Object} booking - Booking document (for freight amount)
   * @param {import('mongoose').ClientSession} [session] - Transaction session
   * @returns {Promise<'paid'|'partial'|'unpaid'>}
   */
  static async computePaymentStatus(bookingId, booking, session = null) {
    const freight = booking.finalAmount || booking.expectedAmount || 0;
    if (freight === 0) return 'unpaid';
    let aggQuery = Payment.aggregate([
      { $match: { booking: bookingId, status: 'success' } },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]);
    if (session) aggQuery = aggQuery.session(session);
    const agg = await aggQuery;
    const totalPaid = agg[0]?.total || 0;
    if (totalPaid >= freight) return 'paid';
    if (totalPaid > 0) return 'partial';
    return 'unpaid';
  }

  /**
   * Apply booking + customer side effects for a payment that just transitioned to success.
   * Single atomic updates; safe inside `session.withTransaction(...)`.
   */
  static async _applySuccessfulPaymentSideEffects(payment, session) {
    // Add the payment reference once; replayed callbacks cannot duplicate it.
    await Booking.findOneAndUpdate(
      { _id: payment.booking },
      { $addToSet: { payments: payment._id } },
      { session }
    );

    const booking = await Booking.findById(payment.booking).session(session);
    if (booking) {
      // Compute correct status: 'partial' if balance remains, 'paid' if fully settled
      const paymentStatus = await PaymentService.computePaymentStatus(booking._id, booking, session);
      await Booking.findOneAndUpdate(
        { _id: booking._id },
        { $set: { paymentStatus } },
        { session }
      );
      booking.paymentStatus = paymentStatus;
    }

    await Customer.findOneAndUpdate(
      { _id: payment.customer },
      { $inc: { outstandingAmount: -payment.amount } },
      { session }
    );

    return booking;
  }

  /**
   * Handle PhonePe callback
   * @param {Object} data - Callback data
   * @returns {Promise<Payment>}
   */
  static async handlePhonePeCallback(data) {
    const { response, checksum } = data;

    // Verify checksum
    if (!this.verifyChecksum(checksum, response)) {
      throw new ApiError(400, 'Invalid checksum');
    }

    let decodedResponse;
    try {
      decodedResponse = JSON.parse(Buffer.from(response, 'base64').toString());
    } catch {
      throw new ApiError(400, 'Invalid callback payload');
    }

    const { merchantTransactionId, transactionId, code } = decodedResponse;
    if (!merchantTransactionId) throw new ApiError(400, 'Missing merchantTransactionId');

    const session = await mongoose.startSession();
    let payment;
    let paymentSuccess = false;
    let bookingForNotify = null;
    try {
      await session.withTransaction(async () => {
        if (code === 'PAYMENT_SUCCESS') {
          // Atomic replay-safe status transition; only the first caller applies side effects.
          payment = await Payment.findOneAndUpdate(
            { merchantTransactionId, status: { $ne: 'success' } },
            {
              $set: {
                status: 'success',
                transactionId,
                paidAt: new Date(),
                gatewayResponse: decodedResponse,
              }
            },
            { new: true, session }
          );

          if (!payment) {
            // Replayed / already-processed callback: return stored payment unchanged.
            payment = await Payment.findOne({ merchantTransactionId }).session(session);
            if (!payment) throw new ApiError(404, 'Payment not found');
            return;
          }

          paymentSuccess = true;
          bookingForNotify = await PaymentService._applySuccessfulPaymentSideEffects(payment, session);
          logger.info('Payment successful:', { paymentId: payment._id, transactionId });
        } else {
          payment = await Payment.findOneAndUpdate(
            { merchantTransactionId, status: { $ne: 'success' } },
            {
              $set: {
                status: 'failed',
                failureReason: decodedResponse.message,
                gatewayResponse: decodedResponse,
              }
            },
            { new: true, session }
          );

          if (!payment) {
            payment = await Payment.findOne({ merchantTransactionId }).session(session);
            if (!payment) throw new ApiError(404, 'Payment not found');
            return;
          }

          logger.warn('Payment failed:', { paymentId: payment._id, reason: decodedResponse.message });
        }
      });
    } finally {
      await session.endSession();
    }

    if (paymentSuccess && bookingForNotify) {
      // Notify staff (fire-and-forget; side effects already committed)
      await NotificationService.notifyPaymentSuccess(bookingForNotify, payment);
    }

    return payment;
  }

  /**
   * Verify payment status
   * @param {String} merchantTransactionId - Merchant transaction ID
   * @returns {Promise<Payment>}
   */
  static async verifyPaymentStatus(merchantTransactionId, requester = null) {
    const paymentSnapshot = await Payment.findOne({ merchantTransactionId });
    if (!paymentSnapshot) throw new ApiError(404, 'Payment not found');

    if (requester) {
      await PaymentService.assertCanAccessPayment(
        paymentSnapshot,
        requester,
        'You can only verify your own payments'
      );
    }

    // Replayed verification on an already-successful payment returns stored state unchanged.
    if (paymentSnapshot.status === 'success') return paymentSnapshot;

    const string = `/pg/v1/status/${PHONEPE_CONFIG.merchantId}/${merchantTransactionId}${PHONEPE_CONFIG.saltKey}`;
    const checksum = crypto.createHash('sha256').update(string).digest('hex') + `###${PHONEPE_CONFIG.saltIndex}`;

    try {
      const response = await axios.get(
        `${PHONEPE_CONFIG.apiUrl}/pg/v1/status/${PHONEPE_CONFIG.merchantId}/${merchantTransactionId}`,
        {
          headers: {
            'Content-Type': 'application/json',
            'X-VERIFY': checksum,
            'X-MERCHANT-ID': PHONEPE_CONFIG.merchantId
          }
        }
      );

      const { code, data } = response.data;

      const session = await mongoose.startSession();
      let payment;
      try {
        await session.withTransaction(async () => {
          if (code === 'PAYMENT_SUCCESS') {
            payment = await Payment.findOneAndUpdate(
              { merchantTransactionId, status: { $ne: 'success' } },
              {
                $set: {
                  status: 'success',
                  transactionId: data.transactionId,
                  paidAt: new Date(),
                }
              },
              { new: true, session }
            );

            if (!payment) {
              payment = await Payment.findOne({ merchantTransactionId }).session(session);
              if (!payment) throw new ApiError(404, 'Payment not found');
              return;
            }

            await PaymentService._applySuccessfulPaymentSideEffects(payment, session);
          } else {
            payment = await Payment.findOneAndUpdate(
              { merchantTransactionId, status: { $ne: 'success' } },
              {
                $set: {
                  status: 'failed',
                  failureReason: response.data.message,
                }
              },
              { new: true, session }
            );

            if (!payment) {
              payment = await Payment.findOne({ merchantTransactionId }).session(session);
              if (!payment) throw new ApiError(404, 'Payment not found');
              return;
            }
          }
        });
      } finally {
        await session.endSession();
      }

      return payment;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      logger.error('Payment verification failed:', error);
      throw new ApiError(500, 'Failed to verify payment status');
    }
  }

  /**
   * Record manual payment (NEFT/RTGS/Cheque)
   * @param {Object} data - Payment data
   * @param {String} recordedBy - User recording payment
   * @returns {Promise<Payment>}
   */
  static async recordManualPayment(data, recordedBy) {
    const bookingId = data.bookingId || data.booking;
    const {
      customerId,
      amount,
      paymentMethod,
      referenceNumber,
      bankName,
      chequeNumber,
      chequeDate,
      transactionDate,
      remarks,
      notes
    } = data;

    const effectiveTransactionDate = transactionDate || chequeDate || new Date().toISOString();
    const effectiveRemarks = remarks || notes || [bankName, chequeNumber].filter(Boolean).join(' ').trim();

    const session = await mongoose.startSession();
    let payment;
    try {
      await session.withTransaction(async () => {
        const booking = await Booking.findById(bookingId).session(session);
        if (!booking) throw new ApiError(404, 'Booking not found');

        // The payment must be recorded against this booking's own customer.
        if (!booking.customer.equals(customerId)) {
          throw new ApiError(403, 'Customer does not match booking');
        }

        [payment] = await Payment.create([{
          booking: bookingId,
          customer: customerId,
          amount,
          paymentMethod,
          gateway: 'manual',
          referenceNumber,
          transactionDate: new Date(effectiveTransactionDate),
          remarks: effectiveRemarks,
          status: 'success',
          paidAt: new Date(),
          recordedBy
        }], { session });

        // Update booking — compute correct status in case this is a partial payment
        await Booking.findOneAndUpdate(
          { _id: booking._id },
          { $addToSet: { payments: payment._id } },
          { session }
        );

        const paymentStatus = await PaymentService.computePaymentStatus(booking._id, booking, session);
        await Booking.findOneAndUpdate(
          { _id: booking._id },
          { $set: { paymentStatus } },
          { session }
        );

        // Update customer outstanding atomically
        await Customer.findOneAndUpdate(
          { _id: customerId, isDeleted: false },
          { $inc: { outstandingAmount: -amount } },
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    logger.info('Manual payment recorded:', { paymentId: payment._id, method: paymentMethod });
    return payment;
  }

  /**
   * Initiate refund
   * @param {String} paymentId - Payment ID
   * @param {Number} refundAmount - Amount to refund
   * @param {String} reason - Refund reason
   * @param {String} initiatedBy - User initiating refund
   * @returns {Promise<Payment>}
   */
  static async initiateRefund(paymentId, refundAmount, reason, initiatedBy) {
    const session = await mongoose.startSession();
    let paymentResult;
    try {
      await session.withTransaction(async () => {
        const payment = await Payment.findById(paymentId).session(session);
        if (!payment) throw new ApiError(404, 'Payment not found');

        if (payment.status !== 'success') {
          throw new ApiError(400, 'Only successful payments can be refunded');
        }

        const effectiveRefundAmount = refundAmount ?? payment.amount;

        if (typeof effectiveRefundAmount !== 'number' || !Number.isFinite(effectiveRefundAmount) || effectiveRefundAmount <= 0) {
          throw new ApiError(400, 'Refund amount must be positive');
        }

        const alreadyRefunded = sumNonFailedRefunds(payment.refunds);
        if (alreadyRefunded + effectiveRefundAmount > payment.amount) {
          throw new ApiError(400, 'Refund amount cannot exceed payment amount');
        }

        // Non-failed refunds counted against the cap (pending + success, not failed).
        const nonFailedRefunds = {
          $filter: {
            input: { $ifNull: ['$refunds', []] },
            as: 'refund',
            cond: { $ne: ['$$refund.status', 'failed'] }
          }
        };
        const refundedSoFar = {
          $sum: {
            $map: {
              input: nonFailedRefunds,
              as: 'refund',
              in: { $ifNull: ['$$refund.amount', 0] }
            }
          }
        };
        const capCondition = {
          $lte: [
            { $add: [refundedSoFar, effectiveRefundAmount] },
            '$amount'
          ]
        };

        const refundEntry = {
          amount: effectiveRefundAmount,
          reason,
          status: payment.gateway === 'phonepe' ? 'pending' : 'success',
          initiatedBy,
          initiatedAt: new Date(),
        };

        // For PhonePe payments, carry a refund transaction id through to the gateway.
        let phonepeMerchantTransactionId = null;
        if (payment.gateway === 'phonepe') {
          phonepeMerchantTransactionId = `REFUND${Date.now()}${Math.random().toString(36).substring(7)}`;
          refundEntry.merchantTransactionId = phonepeMerchantTransactionId;
        } else {
          // Manual refunds settle immediately.
          refundEntry.processedAt = new Date();
        }

        // Atomically reserve refundable capacity: alreadyRefunded + amount <= payment.amount.
        const pushedPayment = await Payment.findOneAndUpdate(
          {
            _id: payment._id,
            status: 'success',
            $expr: capCondition
          },
          { $push: { refunds: refundEntry } },
          { new: true, session }
        );

        if (!pushedPayment) {
          throw new ApiError(400, 'Refund amount cannot exceed payment amount');
        }

        if (payment.gateway === 'phonepe') {
          const payload = {
            merchantId: PHONEPE_CONFIG.merchantId,
            merchantTransactionId: phonepeMerchantTransactionId,
            originalTransactionId: payment.transactionId,
            amount: effectiveRefundAmount * 100,
            callbackUrl: `${process.env.BACKEND_URL}/api/v1/payments/phonepe/refund-callback`
          };

          const base64Payload = Buffer.from(JSON.stringify(payload)).toString('base64');
          const checksum = this.generateChecksum(base64Payload, '/pg/v1/refund');

          try {
            await axios.post(
              `${PHONEPE_CONFIG.apiUrl}/pg/v1/refund`,
              { request: base64Payload },
              {
                headers: {
                  'Content-Type': 'application/json',
                  'X-VERIFY': checksum
                }
              }
            );
          } catch (error) {
            logger.error('Refund initiation failed:', error);
            throw new ApiError(500, 'Failed to initiate refund');
          }
        }

        const totalRefunded = sumNonFailedRefunds(pushedPayment.refunds);
        const fullyRefunded = totalRefunded >= pushedPayment.amount;
        const paymentStatus = fullyRefunded ? 'refunded' : 'success';

        paymentResult = await Payment.findOneAndUpdate(
          { _id: payment._id, status: 'success' },
          { $set: { status: paymentStatus } },
          { new: true, session }
        );

        const booking = await Booking.findById(payment.booking).session(session);
        const freight = booking?.finalAmount || booking?.expectedAmount || 0;
        const bookingPayments = await Payment.find({
          booking: payment.booking,
          status: 'success'
        })
          .select('amount refunds')
          .session(session)
          .lean();
        const netPaid = bookingPayments.reduce(
          (sum, p) => sum + Math.max(0, (Number(p.amount) || 0) - sumNonFailedRefunds(p.refunds)),
          0
        );
        const bookingPaymentStatus = netPaid <= 0
          ? 'refunded'
          : (freight > 0 && netPaid >= freight ? 'paid' : 'partial');

        await Booking.findOneAndUpdate(
          { _id: payment.booking },
          { $set: { paymentStatus: bookingPaymentStatus } },
          { session }
        );

        await Customer.findOneAndUpdate(
          { _id: payment.customer },
          { $inc: { outstandingAmount: effectiveRefundAmount } },
          { session }
        );

        if (payment.gateway === 'phonepe') {
          logger.info('Refund initiated:', { paymentId, refundAmount: effectiveRefundAmount, merchantTransactionId: phonepeMerchantTransactionId });
        } else {
          logger.info('Refund initiated:', { paymentId, refundAmount: effectiveRefundAmount });
        }
      });
    } finally {
      await session.endSession();
    }

    return paymentResult;
  }

  /**
   * Get payments with filters
   * @param {Object} filters - Filter options
   * @param {Number} page
   * @param {Number} limit
   * @returns {Promise<Object>}
   */
  static async getPayments(filters = {}, page = 1, limit = 20) {
    const query = {};

    if (filters.status) query.status = filters.status;
    if (filters.paymentMethod) query.paymentMethod = filters.paymentMethod;
    if (filters.gateway) query.gateway = filters.gateway;
    if (filters.customerId) query.customer = filters.customerId;
    if (filters.bookingId) query.booking = filters.bookingId;

    if (filters.fromDate || filters.toDate) {
      query.createdAt = {};
      if (filters.fromDate) query.createdAt.$gte = new Date(filters.fromDate);
      if (filters.toDate) query.createdAt.$lte = new Date(filters.toDate);
    }

    const skip = (page - 1) * limit;
    const payments = await Payment.find(query)
      .populate('customer', 'companyName')
      .populate({
        path: 'booking',
        select: 'bookingId pickup drop customer',
        populate: {
          path: 'customer',
          select: 'companyName contactPerson'
        }
      })
      .populate('recordedBy', 'name email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const total = await Payment.countDocuments(query);

    return {
      payments,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Get booking-level payment summary for customer app.
   * Works for all states: no payment, partial, fully paid.
   * @param {String} bookingId - Booking _id or readable bookingId
   * @param {String} userId - Authenticated customer user _id
   * @returns {Promise<Object>}
   */
  static async getBookingPaymentSummary(bookingId, userId, checkCustomer = true) {
    let bookingQuery = {
      $or: [
        ...(bookingId.match(/^[0-9a-fA-F]{24}$/) ? [{ _id: bookingId }] : []),
        { bookingId }
      ],
      isDeleted: false
    };

    if (checkCustomer) {
      const customer = await Customer.findOne({ user: userId, isDeleted: false });
      if (!customer) throw new ApiError(404, 'Customer not found');
      bookingQuery.customer = customer._id;
    }

    const booking = await Booking.findOne(bookingQuery).select('bookingId finalAmount expectedAmount advanceRequired paymentStatus payments');

    if (!booking) throw new ApiError(404, 'Booking not found');

    const freight = booking.finalAmount || booking.expectedAmount || 0;

    // Fetch all successful payments — returns empty array when none exist
    const payments = await Payment.find({ booking: booking._id, status: 'success' })
      .select('amount paymentMethod gateway referenceNumber transactionId paidAt remarks createdAt')
      .sort({ paidAt: 1, createdAt: 1 })
      .lean();

    const totalPaid = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
    const balance = Math.max(0, freight - totalPaid);

    return {
      bookingId: booking.bookingId,
      payable: freight,
      freight,
      totalPaid,
      balance,
      paymentStatus: booking.paymentStatus,
      payments: payments.map(p => ({
        _id: p._id,
        amount: p.amount,
        paymentMethod: p.paymentMethod,
        gateway: p.gateway,
        referenceNumber: p.referenceNumber,
        transactionId: p.transactionId,
        paidAt: p.paidAt,
        remarks: p.remarks,
        createdAt: p.createdAt
      }))
    };
  }

  /**
   * Get payment by ID
   * @param {String} paymentId - Payment ID
   * @returns {Promise<Payment>}
   */
  static async getPaymentById(paymentId) {
    const payment = await Payment.findById(paymentId)
      .populate('customer', 'companyName gst contactPerson billingAddress address pan')
      .populate({
        path: 'booking',
        select: 'bookingId pickup drop materialType truckTypeNeeded expectedAmount advanceRequired customer',
        populate: {
          path: 'customer',
          select: 'companyName contactPerson'
        }
      })
      .populate('recordedBy', 'name email')
      .lean();

    if (!payment) throw new ApiError(404, 'Payment not found');
    return payment;
  }

  /**
   * Payment access check: the owning customer, super-admin, or staff/internal
   * holding payment.read. Every other role is denied.
   * @param {Object} payment - Payment (customer may be populated)
   * @param {{ _id: string, role: string }} requester
   * @param {string} [customerDeniedMessage]
   */
  static async assertCanAccessPayment(
    payment,
    requester,
    customerDeniedMessage = 'You can only access your own payments'
  ) {
    if (requester.role === 'super-admin') return;

    if (requester.role === 'customer') {
      const ownCustomer = await Customer.findOne({ user: requester._id }).select('_id').lean();
      const paymentCustomerId = payment.customer?._id ?? payment.customer;
      if (ownCustomer && paymentCustomerId && String(ownCustomer._id) === String(paymentCustomerId)) {
        return;
      }
      throw new ApiError(403, customerDeniedMessage);
    }

    if (requester.role === 'staff' || requester.role === 'internal') {
      if (await staffHasPermission(requester._id, 'payment', 'read')) return;
      throw new ApiError(403, 'Missing permission to access payment');
    }

    throw new ApiError(403, 'Access denied');
  }

  /**
   * Invoice download access: the owning customer, super-admin, or staff holding
   * payment.read. Every other role (driver, supplier, other customers) is denied.
   * @param {Object} payment - Payment (customer may be populated)
   * @param {{ _id: string, role: string }} requester
   */
  static async assertCanDownloadInvoice(payment, requester) {
    return PaymentService.assertCanAccessPayment(
      payment,
      requester,
      'You can only download invoices for your own payments'
    );
  }
}

export default PaymentService;
