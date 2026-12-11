import express from 'express';
import { verifyJWT } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
import { validate } from '../middlewares/validation.middleware.js';
import {
  creditWalletSchema,
  approvePayoutSchema,
  rejectPayoutSchema,
  walletQuerySchema,
  driverWalletParamSchema
} from '../validators/wallet.validator.js';
import {
  getDriverWallet,
  creditDriverWallet,
  getPendingPayouts,
  getAllPayouts,
  approvePayout,
  rejectPayout,
} from '../controllers/wallet.controller.js';

const router = express.Router();

const canApprovePayouts = requirePermission('payout', 'approve');
const canCreditWallets = requirePermission('wallet', 'credit');

// ── Admin: pending payout queue ───────────────────────────────────────────────
// Must come before /:driverId to avoid path collision
router.get('/payouts/pending', verifyJWT, canApprovePayouts, validate(walletQuerySchema), getPendingPayouts);
router.get('/payouts/all',     verifyJWT, canApprovePayouts, validate(walletQuerySchema), getAllPayouts);

// ── Admin: approve / reject a payout ─────────────────────────────────────────
router.patch('/payouts/:transactionId/approve', verifyJWT, canApprovePayouts, validate(approvePayoutSchema), approvePayout);
router.patch('/payouts/:transactionId/reject',  verifyJWT, canApprovePayouts, validate(rejectPayoutSchema), rejectPayout);

// ── Admin: view / credit a driver wallet ─────────────────────────────────────
router.get( '/drivers/:driverId',        verifyJWT, canCreditWallets, validate(driverWalletParamSchema), getDriverWallet);
router.post('/drivers/:driverId/credit', verifyJWT, canCreditWallets, validate(creditWalletSchema), creditDriverWallet);

export default router;
