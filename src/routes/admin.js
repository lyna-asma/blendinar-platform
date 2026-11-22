import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { adminLoadShopBalance } from '../services/wallet.js';
import { suspendUser, reactivateUser, listStatusAudits } from '../services/account-status.js';
import { listAdminKycReviews, reviewCustomerPassportKyc } from '../services/kyc.js';

const router = Router();

// Protect all admin routes: must be authenticated and have role 'admin'
router.use(requireAuth);
router.use(requireRole('admin'));

/**
 * POST /api/admin/shops/:merchantId/load
 * Load money into a merchant's shop balance
 */
router.post('/shops/:merchantId/load', async (req, res) => {
  try {
    const { merchantId } = req.params;
    const { amountDinars, description, _testFailureAfterBalanceUpdate } = req.body || {};

    const result = await adminLoadShopBalance({
      merchantId,
      amountDinars,
      description,
      _testFailureAfterBalanceUpdate:
        process.env.NODE_ENV !== 'production' ? Boolean(_testFailureAfterBalanceUpdate) : false,
    });

    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error loading shop balance:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/admin/kyc/reviews
 * List passport KYC verification records filtered by status (default: pending_admin_review)
 */
router.get('/kyc/reviews', async (req, res) => {
  try {
    const result = await listAdminKycReviews({
      status: req.query.status,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error listing admin KYC reviews:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/admin/kyc/customers/:userId/review
 * Admin review (Approve / Reject) for pending_admin_review, prechecked_pending_agent, or passport_rejected
 */
router.post('/kyc/customers/:userId/review', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await reviewCustomerPassportKyc({
      actorUserId: req.user.id,
      actorRole: req.user.role,
      targetUserId: req.params.userId,
      decision: body.decision,
      rejectionReason: body.rejectionReason,
      mode: 'admin',
      body,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error processing admin KYC review:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

function statusHandler(fn, label) {
  return async (req, res) => {
    try {
      const result = await fn(req);
      return res.status(200).json(result);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error in admin status route (' + label + '):', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  };
}

/** POST /api/admin/users/:userId/suspend (Task 21, O-03) */
router.post(
  '/users/:userId/suspend',
  statusHandler(
    (req) =>
      suspendUser({
        adminUserId: req.user.id,
        targetUserId: req.params.userId,
        reason: (req.body || {}).reason,
      }),
    'suspend user'
  )
);

/** POST /api/admin/users/:userId/reactivate (Task 21, O-03) */
router.post(
  '/users/:userId/reactivate',
  statusHandler(
    (req) =>
      reactivateUser({
        adminUserId: req.user.id,
        targetUserId: req.params.userId,
        reason: (req.body || {}).reason,
      }),
    'reactivate user'
  )
);

/** GET /api/admin/users/:userId/status-audits (Task 21) */
router.get(
  '/users/:userId/status-audits',
  statusHandler((req) => listStatusAudits({ targetUserId: req.params.userId }), 'status audits')
);

export default router;
