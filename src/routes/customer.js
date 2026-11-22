import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { getCustomerBalance, getCustomerTransactions } from '../services/wallet.js';
import { inspectPaymentRequest, confirmPaymentRequest } from '../services/payment.js';
import { getCustomerKycSummary, submitPassportMrzPrecheck } from '../services/kyc.js';
import { getCustomerProfile, SUSPENSION_NOTICE } from '../services/account-status.js';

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
    const balance = await getCustomerBalance(req.user.id);
    // here we check if the user is suspended and if so, we return a read-only balance response with additional suspension information
    if (req.user.status === 'suspended') {
      return res.status(200).json({
        // ...balance is the same as the normal balance response, but we add additional fields to indicate that the account is suspended and read-only
        ...balance,
        spendableBalanceDinars: balance.balanceDinars,
        spendableBalanceCentimes: balance.balanceCentimes,
        pendingTopUpsDinars: 0,
        pendingTopUpsCentimes: 0,
        lockedRefundBalanceDinars: 0,
        lockedRefundBalanceCentimes: 0,
        status: 'suspended',
        // why do we have the readonly here if the get request only displays fetched data ,  that must already execute a read only ?
        readOnly: true,
        suspendedAt: req.user.suspendedAt ?? null,
        suspendedReason: req.user.suspendedReason ?? null,
        suspensionNotice: SUSPENSION_NOTICE,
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

export default router;
