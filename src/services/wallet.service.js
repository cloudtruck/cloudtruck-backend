import mongoose from 'mongoose';
import { DriverWallet, WalletTransaction } from '../models/wallet.model.js';
import Driver from '../models/driver.model.js';
import ApiError from '../utils/ApiError.js';
import NotificationService from './notification.service.js';

export class WalletService {

  // ── Internal helpers ────────────────────────────────────────────────────────

  /**
   * Get or lazily create a wallet for a driver (atomic; safe under concurrency).
   */
  static async _getOrCreate(driverId, session = null) {
    const options = { upsert: true, new: true, setDefaultsOnInsert: true };
    if (session) options.session = session;

    try {
      return await DriverWallet.findOneAndUpdate(
        { driver: driverId },
        { $setOnInsert: { driver: driverId } },
        options
      );
    } catch (err) {
      // Concurrent insert on the unique `driver` index — the wallet now exists.
      if (err?.code === 11000) {
        const query = DriverWallet.findOne({ driver: driverId });
        if (session) query.session(session);
        const existing = await query;
        if (existing) return existing;
      }
      throw err;
    }
  }

  /**
   * Resolve driverId from a userId (driver self-service calls).
   */
  static async _driverIdFromUserId(userId, session = null) {
    const query = Driver.findOne({ user: userId, isDeleted: false }).select('_id bankDetails name');
    if (session) query.session(session);
    const driver = await query;
    if (!driver) throw new ApiError(404, 'Driver profile not found');
    return driver;
  }

  // ── Admin: credit a driver's wallet ─────────────────────────────────────────

  /**
   * Credit a driver wallet (advance, balance payment, or manual adjustment).
   *
   * @param {string} driverId
   * @param {object} opts
   * @param {number}  opts.amount
   * @param {'advance'|'balance'|'adjustment'} opts.type
   * @param {string}  [opts.booking]     - Booking ObjectId (for advance/balance)
   * @param {string}  [opts.bookingRef]  - Human label e.g. "#4777181 Jalna - Pune"
   * @param {string}  [opts.note]
   * @param {string}  [opts.createdBy]   - Staff user ID
   */
  static async credit(driverId, { amount, type, booking, bookingRef, note, createdBy }, session = null) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      throw new ApiError(400, 'Amount must be positive');
    }

    // Reuse an ambient transaction when called inside one; otherwise run atomically here.
    if (session) {
      return this._creditWithSession(driverId, { amount, type, booking, bookingRef, note, createdBy }, session);
    }

    const ownSession = await mongoose.startSession();
    let result;
    try {
      await ownSession.withTransaction(async () => {
        result = await this._creditWithSession(driverId, { amount, type, booking, bookingRef, note, createdBy }, ownSession);
      });
    } finally {
      await ownSession.endSession();
    }
    return result;
  }

  /**
   * Credit wallet + insert transaction row inside an existing transaction session.
   */
  static async _creditWithSession(driverId, { amount, type, booking, bookingRef, note, createdBy }, session) {
    const wallet = await this._getOrCreate(driverId, session);
    void wallet; // wallet exists; balance updated atomically below

    const TITLES = { advance: 'Advance', balance: 'Balance', adjustment: 'Adjustment' };

    const updatedWallet = await DriverWallet.findOneAndUpdate(
      { driver: driverId },
      {
        $inc: { balance: amount, totalCredits: amount },
        $set: { lastTransactionAt: new Date() }
      },
      { new: true, session }
    );

    if (!updatedWallet) throw new ApiError(500, 'Wallet update failed');

    const [tx] = await WalletTransaction.create([{
      driver: driverId,
      type,
      direction: 'credit',
      amount,
      runningBalance: updatedWallet.balance,
      title: TITLES[type] || type,
      subtitle: bookingRef || '',
      booking: booking || undefined,
      status: 'completed',
      note,
      createdBy,
    }], { session });

    return tx;
  }

  // ── Driver: request payout ───────────────────────────────────────────────────

  /**
   * Driver requests a bank withdrawal. Balance is reserved immediately.
   *
   * @param {string} userId - Authenticated driver user
   * @param {number} amount
   * @param {string} [note]
   */
  static async requestPayout(userId, amount, note) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      throw new ApiError(400, 'Amount must be positive');
    }

    const session = await mongoose.startSession();
    let tx;
    let driver;
    try {
      await session.withTransaction(async () => {
        driver = await this._driverIdFromUserId(userId, session);
        const wallet = await this._getOrCreate(driver._id, session);

        if (!driver.bankDetails?.accountNumber) {
          throw new ApiError(400, 'Bank account details not set. Please update your profile.');
        }

        // Atomic conditional reservation: only succeeds when balance covers the payout.
        const updatedWallet = await DriverWallet.findOneAndUpdate(
          { _id: wallet._id, balance: { $gte: amount } },
          {
            $inc: { balance: -amount },
            $set: { lastTransactionAt: new Date() }
          },
          { new: true, session }
        );

        if (!updatedWallet) {
          throw new ApiError(400, `Insufficient balance. Available: ₹${wallet.balance}`);
        }

        [tx] = await WalletTransaction.create([{
          driver: driver._id,
          type: 'payout',
          direction: 'debit',
          amount,
          runningBalance: updatedWallet.balance,
          title: 'Paid To Bank',
          subtitle: `A/C No: ${driver.bankDetails.accountNumber?.slice(-4).padStart(driver.bankDetails.accountNumber.length, '*')}`,
          status: 'pending',
          bankDetails: { ...driver.bankDetails },
          note,
        }], { session });
      });
    } finally {
      await session.endSession();
    }

    // Notify admin/staff (fire-and-forget)
    NotificationService.notifyPayoutRequested(driver, amount, tx._id).catch(() => {});

    return tx;
  }

  // ── Admin: approve a pending payout ─────────────────────────────────────────

  /**
   * Mark payout as approved (money sent to bank).
   *
   * @param {string} transactionId
   * @param {string} [utrNumber] - Bank UTR/reference number
   * @param {string} processedBy - Staff user ID
   */
  static async approvePayout(transactionId, utrNumber, processedBy) {
    const session = await mongoose.startSession();
    let claimed;
    try {
      await session.withTransaction(async () => {
        const $set = {
          status: 'approved',
          processedBy,
          processedAt: new Date(),
        };
        if (utrNumber) {
          $set['bankDetails.utrNumber'] = utrNumber;
          $set.subtitle = `Ref No: ${utrNumber}`;
        }

        // Atomically claim the pending payout; only one caller can win.
        claimed = await WalletTransaction.findOneAndUpdate(
          { _id: transactionId, type: 'payout', status: 'pending' },
          { $set },
          { new: true, session }
        );

        if (!claimed) {
          const existing = await WalletTransaction.findById(transactionId).session(session);
          if (!existing || existing.type !== 'payout') throw new ApiError(404, 'Payout transaction not found');
          throw new ApiError(400, `Payout is already ${existing.status}`);
        }

        // totalDebits only incremented on approval (confirmed payout)
        await DriverWallet.findOneAndUpdate(
          { driver: claimed.driver },
          { $inc: { totalDebits: claimed.amount }, $set: { lastTransactionAt: new Date() } },
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    // Notify driver (fire-and-forget)
    const driver = await Driver.findById(claimed.driver).select('user').lean();
    if (driver?.user) {
      NotificationService.notifyPayoutProcessed(driver.user, 'approved', claimed.amount, utrNumber).catch(() => {});
    }

    return claimed;
  }

  // ── Admin: reject a pending payout ──────────────────────────────────────────

  /**
   * Reject a pending payout and refund the reserved balance.
   *
   * @param {string} transactionId
   * @param {string} reason
   * @param {string} processedBy - Staff user ID
   */
  static async rejectPayout(transactionId, reason, processedBy) {
    const session = await mongoose.startSession();
    let claimed;
    try {
      await session.withTransaction(async () => {
        // Atomically claim the pending payout; refund happens at most once.
        claimed = await WalletTransaction.findOneAndUpdate(
          { _id: transactionId, type: 'payout', status: 'pending' },
          {
            $set: {
              status: 'rejected',
              payoutNote: reason,
              processedBy,
              processedAt: new Date(),
            }
          },
          { new: true, session }
        );

        if (!claimed) {
          const existing = await WalletTransaction.findById(transactionId).session(session);
          if (!existing || existing.type !== 'payout') throw new ApiError(404, 'Payout transaction not found');
          throw new ApiError(400, `Payout is already ${existing.status}`);
        }

        await this._getOrCreate(claimed.driver, session);
        const wallet = await DriverWallet.findOneAndUpdate(
          { driver: claimed.driver },
          { $inc: { balance: claimed.amount }, $set: { lastTransactionAt: new Date() } },
          { new: true, session }
        );

        // Restore statement `runningBalance` with the post-refund balance.
        await WalletTransaction.findOneAndUpdate(
          { _id: claimed._id },
          { $set: { runningBalance: wallet?.balance ?? claimed.amount } },
          { session }
        );
        if (wallet?.balance != null) claimed.runningBalance = wallet.balance;
      });
    } finally {
      await session.endSession();
    }

    // Notify driver (fire-and-forget)
    const driver = await Driver.findById(claimed.driver).select('user').lean();
    if (driver?.user) {
      NotificationService.notifyPayoutProcessed(driver.user, 'rejected', claimed.amount, null, reason).catch(() => {});
    }

    return claimed;
  }

  // ── Driver: get own wallet ───────────────────────────────────────────────────

  /**
   * Return balance + paginated transaction history for the calling driver.
   */
  static async getMyWallet(userId, page = 1, limit = 20) {
    const driver = await this._driverIdFromUserId(userId);
    const wallet = await this._getOrCreate(driver._id);

    const result = await WalletTransaction.paginate(
      { driver: driver._id },
      {
        page,
        limit,
        sort: { createdAt: -1 },
        lean: true,
      }
    );

    return {
      balance: wallet.balance,
      totalCredits: wallet.totalCredits,
      totalDebits: wallet.totalDebits,
      transactions: result.data.map(tx => ({
        _id: tx._id,
        type: tx.type,
        direction: tx.direction,
        amount: tx.direction === 'debit' ? -tx.amount : tx.amount,
        runningBalance: tx.runningBalance,
        title: tx.title,
        subtitle: tx.subtitle,
        status: tx.status,
        date: tx.createdAt,
        booking: tx.booking,
      })),
      pagination: result.pagination,
    };
  }

  // ── Admin: get any driver wallet ─────────────────────────────────────────────

  static async getDriverWallet(driverId, page = 1, limit = 20) {
    const wallet = await this._getOrCreate(driverId);

    const result = await WalletTransaction.paginate(
      { driver: driverId },
      { page, limit, sort: { createdAt: -1 }, lean: true }
    );

    return {
      balance: wallet.balance,
      totalCredits: wallet.totalCredits,
      totalDebits: wallet.totalDebits,
      transactions: result.data,
      pagination: result.pagination,
    };
  }

  // ── Admin: list pending payouts ──────────────────────────────────────────────

  static async getPendingPayouts(page = 1, limit = 20) {
    const result = await WalletTransaction.paginate(
      { type: 'payout', status: 'pending' },
      {
        page,
        limit,
        sort: { createdAt: 1 }, // oldest first
        populate: { path: 'driver', select: 'name phone' },
        lean: true,
      }
    );

    return { payouts: result.data, pagination: result.pagination };
  }

  static async getAllPayouts(page = 1, limit = 20, status) {
    const filter = { type: 'payout' };
    if (status) filter.status = status;

    const result = await WalletTransaction.paginate(filter, {
      page,
      limit,
      sort: { createdAt: -1 },
      populate: [
        { path: 'driver', select: 'name phone' },
        { path: 'booking', select: 'bookingId' },
      ],
      lean: true,
    });

    return { payouts: result.data, pagination: result.pagination };
  }
}
