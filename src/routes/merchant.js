import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { merchantTopUp } from '../services/wallet.js';
import { createPaymentRequest } from '../services/payment.js';
import {
  upsertMerchantProfile,
  getMerchantProfile,
  getMerchantBalance,
  getMerchantTransactions,
} from '../services/merchant.js';
import {
  issueMerchantApiKey,
  listMerchantApiKeys,
  rotateMerchantApiKey,
  revokeMerchantApiKey,
  extractMerchantApiCredentials,
  createCheckoutSession,
} from '../services/checkout.js';
import { getMerchantPayoutHistory } from '../services/payout.js';

const router = Router();

/**
 * POST /api/merchant/checkout-sessions
 * Server-to-server Hosted Checkout session creation authenticated by Merchant API Key + Secret (Task 28).
 * Mounted BEFORE JWT `requireAuth` so external merchant storefronts authenticate via X-Api-Key / X-Api-Secret.
 */
router.post('/checkout-sessions', async (req, res) => {
  try {
    const { apiKey, apiSecret } = extractMerchantApiCredentials(req);
    const body = req.body || {};
    const result = await createCheckoutSession({
      apiKey,
      apiSecret,
      ...body,
      body,
    });
    return res.status(201).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error creating hosted checkout session:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Protect all portal merchant routes: must be authenticated via JWT and have role 'merchant'
router.use(requireAuth);
router.use(requireRole('merchant'));

function merchantRouteHandler(fn, label, successStatus = 200) {
  return async (req, res) => {
    try {
      const result = await fn(req);
      return res.status(successStatus).json(result);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error in merchant route (' + label + '):', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  };
}

/**
 * GET /api/merchant/profile
 * Retrieve merchant onboarding profile, verification badge, B2B subscription status, and payable balance (Task 12 / Task 27)
 */
router.get(
  '/profile',
  merchantRouteHandler((req) => getMerchantProfile({ merchantUserId: req.user.id }), 'get profile')
);

/**
 * PUT /api/merchant/profile
 * Create or update merchant external website, category, CCP payout details, and initialize Stream 1 subscription (Task 12 / Task 27)
 */
router.put(
  '/profile',
  merchantRouteHandler(
    (req) =>
      upsertMerchantProfile({
        merchantUserId: req.user.id,
        ...(req.body || {}),
      }),
    'upsert profile'
  )
);

/**
 * GET /api/merchant/balance
 * Retrieve merchant payable balance, verification status, and B2B subscription renewal banner cues (Task 12 / Task 27)
 */
router.get(
  '/balance',
  merchantRouteHandler((req) => getMerchantBalance({ merchantUserId: req.user.id }), 'get balance')
);

/**
 * GET /api/merchant/transactions
 * Retrieve isolated merchant transaction history (sales with gross/fee/net breakdown & CCP payouts) (Task 12 / Task 27)
 */
router.get(
  '/transactions',
  merchantRouteHandler(
    (req) => getMerchantTransactions({ merchantUserId: req.user.id }),
    'get transactions'
  )
);

/**
 * POST /api/merchant/api-keys
 * Issue a revocable merchant API key + hashed secret (secret returned ONCE) (Task 28)
 */
router.post(
  '/api-keys',
  merchantRouteHandler(
    (req) => issueMerchantApiKey({ merchantUserId: req.user.id, label: (req.body || {}).label }),
    'issue api key',
    201
  )
);

/**
 * GET /api/merchant/api-keys
 * List merchant API keys metadata (never exposes secretHash or plaintext secret) (Task 28)
 */
router.get(
  '/api-keys',
  merchantRouteHandler((req) => listMerchantApiKeys({ merchantUserId: req.user.id }), 'list api keys')
);

/**
 * POST /api/merchant/api-keys/:keyId/rotate
 * Rotate an active API key (revokes old key and returns replacement secret ONCE) (Task 28)
 */
router.post(
  '/api-keys/:keyId/rotate',
  merchantRouteHandler(
    (req) =>
      rotateMerchantApiKey({
        merchantUserId: req.user.id,
        keyId: req.params.keyId,
        label: (req.body || {}).label,
      }),
    'rotate api key'
  )
);

/**
 * POST /api/merchant/api-keys/:keyId/revoke
 * Revoke a merchant API key (Task 28)
 */
router.post(
  '/api-keys/:keyId/revoke',
  merchantRouteHandler(
    (req) => revokeMerchantApiKey({ merchantUserId: req.user.id, keyId: req.params.keyId }),
    'revoke api key'
  )
);

/**
 * DELETE /api/merchant/api-keys/:keyId
 * Revoke a merchant API key (Task 28)
 */
router.delete(
  '/api-keys/:keyId',
  merchantRouteHandler(
    (req) => revokeMerchantApiKey({ merchantUserId: req.user.id, keyId: req.params.keyId }),
    'delete api key'
  )
);

/**
 * GET /api/merchant/payouts
 * Retrieve isolated Merchant CCP Payout History & current unpaid payable balance (Task 30, R13)
 */
router.get(
  '/payouts',
  merchantRouteHandler(
    (req) => getMerchantPayoutHistory({ merchantUserId: req.user.id }),
    'get merchant payouts'
  )
);

/**
 * POST /api/merchant/payment-requests
 * Generate a single-use payment code
 */
router.post('/payment-requests', async (req, res) => {
  try {
    const result = await createPaymentRequest({
      merchantId: req.user.id,
      body: req.body,
    });

    return res.status(201).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error generating payment request:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/merchant/top-up
 * Top up a customer's wallet from merchant shop balance
 */
router.post('/top-up', async (req, res) => {
  try {
    const { _testFailureAfterBalanceUpdate, ...body } = req.body || {};

    const result = await merchantTopUp({
      merchantUserId: req.user.id,
      body,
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
    console.error('Error during merchant top-up:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
