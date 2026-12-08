import express from 'express';
import { verifyJWT } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/requirePermission.js';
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
router.get('/payouts/pending', verifyJWT, canApprovePayouts, getPendingPayouts);
router.get('/payouts/all',     verifyJWT, canApprovePayouts, getAllPayouts);

// ── Admin: approve / reject a payout ─────────────────────────────────────────
router.patch('/payouts/:transactionId/approve', verifyJWT, canApprovePayouts, approvePayout);
router.patch('/payouts/:transactionId/reject',  verifyJWT, canApprovePayouts, rejectPayout);

// ── Admin: view / credit a driver wallet ─────────────────────────────────────
router.get( '/drivers/:driverId',        verifyJWT, canCreditWallets, getDriverWallet);
router.post('/drivers/:driverId/credit', verifyJWT, canCreditWallets, creditDriverWallet);

export default router;
