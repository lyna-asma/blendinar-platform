import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  getCustomerBalance,
  getCustomerLockedRefundBalance,
  getCustomerTransactions,
} from '../services/wallet.js';
import { inspectPaymentRequest, confirmPaymentRequest } from '../services/payment.js';
import { getCustomerKycSummary, submitPassportMrzPrecheck } from '../services/kyc.js';
import { getCustomerProfile, SUSPENSION_NOTICE } from '../services/account-status.js';
import { getCustomerAgentDirectory, verifyAgentInApp } from '../services/agent.js';
import { getCustomerPendingTopUpsSummary, getCustomerTopUps } from '../services/topup.js';
import { inspectCheckoutSession, confirmCheckoutSession } from '../services/checkout.js';
import {
  createRefundRequest,
  cancelRefundRequest,
  getCustomerRefunds,
  getCustomerNotifications,
  escalateRefundDispute,
  sweepAndRemindRefunds,
  PRE_DEPARTURE_REFUND_BANNER,
} from '../services/refund.js';

const router = Router();

// Protect all customer routes: must be authenticated and have role 'customer'
router.use(requireAuth);
router.use(requireRole('customer'));

/**
 * GET /api/customer/balance
 * Returns { balanceDinars, balanceCentimes }
 */
router.get('/balance', async (req, res) => {
  try {
    // here we check if the user is suspended and if so, we return a read-only balance response with additional suspension information
    if (req.user.status === 'suspended') {
      const balance = await getCustomerBalance(req.user.id);
      const lockedSummary = await getCustomerLockedRefundBalance(req.user.id);
      const pendingSummary = await getCustomerPendingTopUpsSummary(req.user.id);
      return res.status(200).json({
        // ...balance is the same as the normal balance response, but we add additional fields to indicate that the account is suspended and read-only
        ...balance,
        spendableBalanceDinars: balance.balanceDinars,
        spendableBalanceCentimes: balance.balanceCentimes,
        pendingTopUpsDinars: pendingSummary.pendingTopUpsDinars,
        pendingTopUpsCentimes: pendingSummary.pendingTopUpsCentimes,
        pendingTopUps: pendingSummary.pendingTopUps,
        lockedRefundBalanceDinars: lockedSummary.lockedRefundBalanceDinars,
        lockedRefundBalanceCentimes: lockedSummary.lockedRefundBalanceCentimes,
        status: 'suspended',
        // why do we have the readonly here if the get request only displays fetched data ,  that must already execute a read only ?
        readOnly: true,
        suspendedAt: req.user.suspendedAt ?? null,
        suspendedReason: req.user.suspendedReason ?? null,
        suspensionNotice: SUSPENSION_NOTICE,
      });
    }

    let lockedSummary = await getCustomerLockedRefundBalance(req.user.id);
    if (lockedSummary.lockedRefundBalanceCentimes > 0) {
      await sweepAndRemindRefunds({ customerId: req.user.id });
      lockedSummary = await getCustomerLockedRefundBalance(req.user.id);
    }

    const balance = await getCustomerBalance(req.user.id);
    const pendingSummary = await getCustomerPendingTopUpsSummary(req.user.id);

    if (
      pendingSummary.pendingTopUpsCentimes > 0 ||
      lockedSummary.lockedRefundBalanceCentimes > 0 ||
      req.query.detailed === 'true'
    ) {
      return res.status(200).json({
        ...balance,
        spendableBalanceDinars: balance.balanceDinars,
        spendableBalanceCentimes: balance.balanceCentimes,
        pendingTopUpsDinars: pendingSummary.pendingTopUpsDinars,
        pendingTopUpsCentimes: pendingSummary.pendingTopUpsCentimes,
        pendingTopUps: pendingSummary.pendingTopUps,
        lockedRefundBalanceDinars: lockedSummary.lockedRefundBalanceDinars,
        lockedRefundBalanceCentimes: lockedSummary.lockedRefundBalanceCentimes,
        preDepartureRefundBanner: PRE_DEPARTURE_REFUND_BANNER,
      });
    }
    return res.status(200).json(balance);
  } catch (error) {
    console.error('Error fetching customer balance:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/transactions
 * Returns array of transactions for the customer
 */
router.get('/transactions', async (req, res) => {
  try {
    const transactionsList = await getCustomerTransactions(req.user.id);
    if (req.user.status === 'suspended') {
      res.set('X-Account-Status', 'suspended');
      res.set('X-Account-Read-Only', 'true');
      const safeReason = String(req.user.suspendedReason ?? '')
        .replace(/[^\x20-\x7E]+/g, ' ')
        .trim();
      res.set('X-Suspension-Reason', safeReason);
    }
    return res.status(200).json(transactionsList);
  } catch (error) {
    console.error('Error fetching customer transactions:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/profile
 * Safe profile + status + separated balances (allowed in Read-Only Mode)
 */
router.get('/profile', async (req, res) => {
  try {
    const profile = await getCustomerProfile(req.user.id);
    return res.status(200).json(profile);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching customer profile:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/payment-requests/:code
 * Inspect a payment request
 */
router.get('/payment-requests/:code', async (req, res) => {
  try {
    const { code } = req.params;
    const result = await inspectPaymentRequest(code);
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error inspecting payment request:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/customer/payment-requests/:code/confirm
 * Confirm a payment request using customer password
 */
router.post('/payment-requests/:code/confirm', async (req, res) => {
  try {
    // what does this block do 
    /*While your React frontend is one client you control, a payment platform's backend is often also called by mobile apps, Postman, or third-party integrations. Some older tools default to X-Idempotency-Key, while others put requestId in the JSON body. */
    const { code } = req.params;
    const { password, _testFailureAfterBalanceUpdate } = req.body || {};
    const idempotencyKey =
      (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key'].trim() !== ''
        ? req.headers['idempotency-key']
        : null) ??
      (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim() !== ''
        ? req.headers['x-idempotency-key']
        : null) ??
      req.body?.idempotencyKey ??
      req.body?.requestId ??
      null;

    const result = await confirmPaymentRequest({
      code,
      customerUserId: req.user.id,
      password,
      idempotencyKey,
      endpoint: 'POST /api/customer/payment-requests/:code/confirm',
      _testFailureAfterBalanceUpdate:
        process.env.NODE_ENV !== 'production'
          ? Boolean(_testFailureAfterBalanceUpdate)
          : false,
    });

    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error confirming payment request:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/kyc/passport
 * Return customer's passport KYC summary (never exposing hash, raw MRZ, passport number, or photos)
 */
router.get('/kyc/passport', async (req, res) => {
  try {
    const summary = await getCustomerKycSummary(req.user.id);
    return res.status(200).json(summary);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching passport KYC summary:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/customer/kyc/passport/precheck
 * Step 1 of Two-Step Hybrid Passport KYC: ICAO TD3 MRZ pre-scan
 */
router.post('/kyc/passport/precheck', async (req, res) => {
  try {
    const result = await submitPassportMrzPrecheck({
      userId: req.user.id,
      actorStatus: req.user?.status ?? null,
      body: req.body || {},
    });
    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error processing passport MRZ precheck:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/agents/directory
 * Customer-facing active Agent & Fixed-Location Office directory (Task 23)
 */
router.get('/agents/directory', async (_req, res) => {
  try {
    const result = await getCustomerAgentDirectory();
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching agent directory:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/agents/verify/:identifier
 * Authenticated in-app Agent Identity Verification by verificationCode or agent userId (Task 23)
 */
router.get('/agents/verify/:identifier', async (req, res) => {
  try {
    const result = await verifyAgentInApp(req.params.identifier);
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error verifying agent identity:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/top-ups
 * Returns customer's Option B cash top-ups (Pending vs Confirmed) with agent identity (Task 24)
 */
router.get('/top-ups', async (req, res) => {
  try {
    const result = await getCustomerTopUps(req.user.id);
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching customer top-ups:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/checkout/:sessionId
 * Inspect a Hosted Checkout session: merchant name, domain, verification badge, gross DZD, 0 DZD customer fee (Task 28)
 */
router.get('/checkout/:sessionId', async (req, res) => {
  try {
    const result = await inspectCheckoutSession({ sessionId: req.params.sessionId });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error inspecting hosted checkout session:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/customer/checkout/:sessionId/confirm
 * Confirm a Hosted Checkout payment with customer password, 2% Stream 2 merchant fee, 0 customer fee,
 * centralized limits, and scoped (user_id, endpoint, key) idempotency (Task 29 & Task 8)
 */
router.post('/checkout/:sessionId/confirm', async (req, res) => {
  try {
    const { password, _testFailureAfterBalanceUpdate } = req.body || {};
    const idempotencyKey =
      (typeof req.headers['idempotency-key'] === 'string' &&
      req.headers['idempotency-key'].trim() !== ''
        ? req.headers['idempotency-key']
        : null) ??
      (typeof req.headers['x-idempotency-key'] === 'string' &&
      req.headers['x-idempotency-key'].trim() !== ''
        ? req.headers['x-idempotency-key']
        : null) ??
      req.body?.idempotencyKey ??
      req.body?.requestId ??
      null;

    const result = await confirmCheckoutSession({
      sessionId: req.params.sessionId,
      customerUserId: req.user.id,
      password,
      idempotencyKey,
      endpoint: 'POST /api/customer/checkout/:sessionId/confirm',
      _testFailureAfterBalanceUpdate:
        process.env.NODE_ENV !== 'production'
          ? Boolean(_testFailureAfterBalanceUpdate)
          : false,
    });

    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error confirming hosted checkout session:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/refunds
 * List customer's pre-departure cash refund requests + persistent Pre-Departure Planning Banner (Task 31, O-09, O-10)
 */
router.get('/refunds', async (req, res) => {
  try {
    const result = await getCustomerRefunds({ customerUserId: req.user.id });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error listing customer refunds:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/customer/refunds
 * Request a pre-departure cash refund (0 DZD fee): immediately locks Spendable -> Locked Refund Balance (Task 31, O-09, O-10)
 */
router.post('/refunds', async (req, res) => {
  try {
    const { _testFailureAfterBalanceUpdate, ...body } = req.body || {};
    const idempotencyKey =
      (typeof req.headers['idempotency-key'] === 'string' &&
      req.headers['idempotency-key'].trim() !== ''
        ? req.headers['idempotency-key']
        : null) ??
      (typeof req.headers['x-idempotency-key'] === 'string' &&
      req.headers['x-idempotency-key'].trim() !== ''
        ? req.headers['x-idempotency-key']
        : null) ??
      body?.idempotencyKey ??
      body?.requestId ??
      null;

    const result = await createRefundRequest({
      customerUserId: req.user.id,
      officeId: body.officeId,
      amountDinars: body.amountDinars,
      amount: body.amount,
      body,
      idempotencyKey,
      endpoint: 'POST /api/customer/refunds',
      _testFailureAfterBalanceUpdate:
        process.env.NODE_ENV !== 'production'
          ? Boolean(_testFailureAfterBalanceUpdate)
          : false,
    });

    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error creating customer refund request:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/customer/refunds/:refundId/cancel
 * Self-cancel an uncollected refund (< 72h) and unlock funds back to Spendable Balance (Task 31, O-10)
 */
router.post('/refunds/:refundId/cancel', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await cancelRefundRequest({
      customerUserId: req.user.id,
      refundId: req.params.refundId,
      _testFailureAfterBalanceUpdate:
        process.env.NODE_ENV !== 'production'
          ? Boolean(body._testFailureAfterBalanceUpdate)
          : false,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error cancelling customer refund request:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/customer/refunds/:refundId/dispute
 * Escalate a disputed cash-handover claim to Admin review without auto-banning or deleting ledger history (Task 32, O-10)
 */
router.post('/refunds/:refundId/dispute', async (req, res) => {
  try {
    const result = await escalateRefundDispute({
      actorUserId: req.user.id,
      actorRole: req.user.role,
      refundId: req.params.refundId,
      reason: (req.body || {}).reason,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error disputing customer refund request:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/customer/notifications
 * Retrieve customer in-app bell/feed notifications (ready_for_pickup, pre-72h expiry reminder, etc. — Section 6.10)
 */
router.get('/notifications', async (req, res) => {
  try {
    const result = await getCustomerNotifications({ customerUserId: req.user.id });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching customer notifications:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
