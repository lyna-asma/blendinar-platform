import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { adminLoadShopBalance } from '../services/wallet.js';
import { suspendUser, reactivateUser, listStatusAudits } from '../services/account-status.js';
import { listAdminKycReviews, reviewCustomerPassportKyc } from '../services/kyc.js';
import {
  createOffice,
  listOffices,
  updateOffice,
  createAgentAccount,
  listAgents,
  updateAgentAccount,
} from '../services/agent.js';
import { getTopUpConfig, updateTopUpPresets } from '../services/topup.js';
import {
  listAdminHandIns,
  confirmAdminHandIn,
  reconcileShortageHandIn,
  listShortageAudits,
  listAdminRiskFlags,
  acknowledgeRiskFlag,
} from '../services/handin.js';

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

function agentRouteHandler(fn, label, successStatus = 200) {
  return async (req, res) => {
    try {
      const result = await fn(req);
      return res.status(successStatus).json(result);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error in admin agent/office route (' + label + '):', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  };
}

/** POST /api/admin/offices (Task 22, O-04) */
router.post('/offices', agentRouteHandler((req) => createOffice(req.body || {}), 'create office', 201));

/** GET /api/admin/offices (Task 22) */
router.get('/offices', agentRouteHandler(() => listOffices(), 'list offices'));

/** PATCH /api/admin/offices/:officeId (Task 22) */
router.patch(
  '/offices/:officeId',
  agentRouteHandler(
    (req) => updateOffice(req.params.officeId, req.body || {}),
    'update office'
  )
);

/** POST /api/admin/agents (Task 22, O-04) */
router.post(
  '/agents',
  agentRouteHandler((req) => createAgentAccount(req.body || {}), 'create agent', 201)
);

/** GET /api/admin/agents (Task 22) */
router.get('/agents', agentRouteHandler(() => listAgents(), 'list agents'));

/** PATCH /api/admin/agents/:agentId (Task 22) */
router.patch(
  '/agents/:agentId',
  agentRouteHandler(
    (req) => updateAgentAccount(req.params.agentId, req.body || {}),
    'update agent'
  )
);

/** GET /api/admin/config/top-up-presets (Task 24, O-04) */
router.get(
  '/config/top-up-presets',
  agentRouteHandler(() => getTopUpConfig(), 'get top-up presets')
);

/** PUT /api/admin/config/top-up-presets (Task 24, O-04) */
router.put(
  '/config/top-up-presets',
  agentRouteHandler(
    (req) => updateTopUpPresets({ presetsDinars: (req.body || {}).presetsDinars }),
    'update top-up presets'
  )
);

/** GET /api/admin/hand-ins (Task 25) */
router.get(
  '/hand-ins',
  agentRouteHandler((req) => listAdminHandIns({ status: req.query.status }), 'list hand-ins')
);

/** POST /api/admin/hand-ins/:handInId/confirm (Task 25, Option B Release) */
router.post(
  '/hand-ins/:handInId/confirm',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return confirmAdminHandIn({
        adminUserId: req.user.id,
        handInId: req.params.handInId,
        receivedAmountDinars: body.receivedAmountDinars,
        notes: body.notes,
        _testFailureAfterBalanceUpdate:
          process.env.NODE_ENV !== 'production' ? Boolean(body._testFailureAfterBalanceUpdate) : false,
      });
    },
    'confirm hand-in'
  )
);

/** POST /api/admin/hand-ins/:handInId/reconcile-shortage (Task 26, O-05) */
router.post(
  '/hand-ins/:handInId/reconcile-shortage',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return reconcileShortageHandIn({
        adminUserId: req.user.id,
        handInId: req.params.handInId,
        confirmedTopUpIds: body.confirmedTopUpIds,
        notes: body.notes,
      });
    },
    'reconcile shortage hand-in'
  )
);

/** GET /api/admin/shortage-audits (Task 26) */
router.get(
  '/shortage-audits',
  agentRouteHandler(
    (req) => listShortageAudits({ handInId: req.query.handInId }),
    'list shortage audits'
  )
);

/** GET /api/admin/risk-flags (Task 26) */
router.get(
  '/risk-flags',
  agentRouteHandler(
    (req) =>
      listAdminRiskFlags({
        flagType: req.query.flagType,
        acknowledged: req.query.acknowledged,
      }),
    'list risk flags'
  )
);

/** POST /api/admin/risk-flags/:flagId/acknowledge (Task 26) */
router.post(
  '/risk-flags/:flagId/acknowledge',
  agentRouteHandler(
    (req) =>
      acknowledgeRiskFlag({
        adminUserId: req.user.id,
        flagId: req.params.flagId,
      }),
    'acknowledge risk flag'
  )
);

export default router;
