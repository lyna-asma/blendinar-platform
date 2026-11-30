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
import {
  listAdminMerchants,
  verifyMerchantByAdmin,
  updateMerchantSubscriptionByAdmin,
  listMerchantAudits,
} from '../services/merchant.js';
import {
  getPlatformLimitsConfig,
  updatePlatformLimitsConfig,
  listConfigAudits,
} from '../services/config.js';
import {
  prepareDailyPayoutBatch,
  listAdminPayoutBatches,
  getAdminPayoutBatchDetail,
  settlePayoutBatch,
  settleMerchantPayout,
  transitionMerchantPayoutStatus,
  listPayoutAudits,
} from '../services/payout.js';
import {
  fundOfficeRefundPettyFloat,
  fundScheduledRefundPickup,
  listAdminRefunds,
  sweepAndRemindRefunds,
  escalateRefundDispute,
} from '../services/refund.js';
import {
  computePlatformConservationAudit,
  searchAdminLedger,
  getAdminOperationalQueues,
} from '../services/admin-audit.js';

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

/** GET /api/admin/merchants (Task 12 / Task 27) */
router.get(
  '/merchants',
  agentRouteHandler(
    (req) =>
      listAdminMerchants({
        verificationStatus: req.query.verificationStatus,
        subscriptionStatus: req.query.subscriptionStatus,
      }),
    'list merchants'
  )
);

/** POST /api/admin/merchants/:merchantId/verify (Task 12 / Task 27, O-07 Confirmed) */
router.post(
  '/merchants/:merchantId/verify',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return verifyMerchantByAdmin({
        adminUserId: req.user.id,
        merchantId: req.params.merchantId,
        verified: body.verified,
        verificationStatus: body.verificationStatus,
        notes: body.notes,
      });
    },
    'verify merchant'
  )
);

/** POST /api/admin/merchants/:merchantId/subscription (Task 12 / Task 27, O-06b & O-07 Confirmed) */
router.post(
  '/merchants/:merchantId/subscription',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return updateMerchantSubscriptionByAdmin({
        adminUserId: req.user.id,
        merchantId: req.params.merchantId,
        status: body.status,
        monthlyFeeDinars: body.monthlyFeeDinars,
        notes: body.notes,
      });
    },
    'update merchant subscription'
  )
);

/** GET /api/admin/merchants/:merchantId/audits (Task 12 / Task 27) */
router.get(
  '/merchants/:merchantId/audits',
  agentRouteHandler(
    (req) => listMerchantAudits({ merchantId: req.params.merchantId }),
    'list merchant audits'
  )
);

/** GET /api/admin/config/limits (Task 8, R5-B, O-04, O-06, O-07, O-08) */
router.get(
  '/config/limits',
  agentRouteHandler(() => getPlatformLimitsConfig(), 'get centralized limits config')
);

/** PUT /api/admin/config/limits (Task 8, R5-B, O-04, O-06, O-07, O-08) */
router.put(
  '/config/limits',
  agentRouteHandler(
    (req) => {
      const { reason, ...updates } = req.body || {};
      return updatePlatformLimitsConfig({
        adminUserId: req.user.id,
        updates,
        reason,
      });
    },
    'update centralized limits config'
  )
);

/** GET /api/admin/config/audits (Task 8) */
router.get(
  '/config/audits',
  agentRouteHandler(() => listConfigAudits(), 'list config audits')
);

/** POST /api/admin/payout-batches/prepare (Task 30, R13, O-08 Confirmed) */
router.post('/payout-batches/prepare', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await prepareDailyPayoutBatch({
      adminUserId: req.user.id,
      cutoffKey: body.cutoffKey,
      cutoffDate: body.cutoffDate,
      mode: body.mode,
      isWeeklySweep: Boolean(body.isWeeklySweep),
    });
    return res.status(result.alreadyPrepared ? 200 : 201).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error preparing daily CCP payout batch:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/** GET /api/admin/payout-batches (Task 30) */
router.get(
  '/payout-batches',
  agentRouteHandler(() => listAdminPayoutBatches(), 'list payout batches')
);

/** GET /api/admin/payout-batches/:batchId (Task 30) */
router.get(
  '/payout-batches/:batchId',
  agentRouteHandler(
    (req) => getAdminPayoutBatchDetail({ batchId: req.params.batchId }),
    'get payout batch detail'
  )
);

/** POST /api/admin/payout-batches/:batchId/settle (Task 30) */
router.post(
  '/payout-batches/:batchId/settle',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return settlePayoutBatch({
        adminUserId: req.user.id,
        batchId: req.params.batchId,
        reason: body.reason,
        _testFailureAfterBalanceUpdate:
          process.env.NODE_ENV !== 'production'
            ? Boolean(body._testFailureAfterBalanceUpdate)
            : false,
      });
    },
    'settle payout batch'
  )
);

/** POST /api/admin/payouts/:payoutId/settle (Task 30) */
router.post(
  '/payouts/:payoutId/settle',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return settleMerchantPayout({
        adminUserId: req.user.id,
        payoutId: req.params.payoutId,
        reason: body.reason,
        _testFailureAfterBalanceUpdate:
          process.env.NODE_ENV !== 'production'
            ? Boolean(body._testFailureAfterBalanceUpdate)
            : false,
      });
    },
    'settle merchant payout'
  )
);

/** POST /api/admin/payouts/:payoutId/status (Task 30 Exception States: delayed, failed, disputed, reversed) */
router.post(
  '/payouts/:payoutId/status',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return transitionMerchantPayoutStatus({
        adminUserId: req.user.id,
        payoutId: req.params.payoutId,
        status: body.status,
        reason: body.reason,
        _testFailureAfterBalanceUpdate:
          process.env.NODE_ENV !== 'production'
            ? Boolean(body._testFailureAfterBalanceUpdate)
            : false,
      });
    },
    'transition merchant payout status'
  )
);

/** GET /api/admin/payouts/:payoutId/audits (Task 30) */
router.get(
  '/payouts/:payoutId/audits',
  agentRouteHandler(
    (req) => listPayoutAudits({ payoutId: req.params.payoutId }),
    'list payout audits'
  )
);

/** POST /api/admin/offices/:officeId/refund-float (Task 32, O-09 Confirmed Petty Float Replenishment) */
router.post(
  '/offices/:officeId/refund-float',
  agentRouteHandler(
    (req) => {
      const body = req.body || {};
      return fundOfficeRefundPettyFloat({
        adminUserId: req.user.id,
        officeId: req.params.officeId,
        amountDinars: body.amountDinars,
        amount: body.amount,
        notes: body.notes,
        body,
      });
    },
    'fund office refund petty float'
  )
);

/** GET /api/admin/refunds (Task 32) */
router.get(
  '/refunds',
  agentRouteHandler((req) => listAdminRefunds({ status: req.query.status }), 'list admin refunds')
);

/** POST /api/admin/refunds/sweep-expired (Task 31, O-10 Confirmed 72h Expiry & Pre-72h Reminder Sweep) */
router.post(
  '/refunds/sweep-expired',
  agentRouteHandler(
    (req) => sweepAndRemindRefunds({ referenceNow: (req.body || {}).referenceNow }),
    'sweep expired refunds'
  )
);

/** POST /api/admin/refunds/:refundId/fund (Task 32, O-09 Scheduled Next-Day Pickup -> ready_for_pickup) */
router.post(
  '/refunds/:refundId/fund',
  agentRouteHandler(
    (req) =>
      fundScheduledRefundPickup({
        adminUserId: req.user.id,
        refundId: req.params.refundId,
        notes: (req.body || {}).notes,
      }),
    'fund scheduled refund pickup'
  )
);

/** POST /api/admin/refunds/:refundId/dispute (Task 32, O-10 Dispute Escalation) */
router.post(
  '/refunds/:refundId/dispute',
  agentRouteHandler(
    (req) =>
      escalateRefundDispute({
        actorUserId: req.user.id,
        actorRole: req.user.role,
        refundId: req.params.refundId,
        reason: (req.body || {}).reason,
      }),
    'dispute refund'
  )
);

/** GET /api/admin/conservation (Task 33, Section 5.6 Live Two-Part Conservation Audit) */
router.get(
  '/conservation',
  agentRouteHandler(
    () => computePlatformConservationAudit(),
    'compute platform conservation audit'
  )
);

/** GET /api/admin/transactions (Task 33 Filterable Append-Only Platform Ledger Search) */
router.get(
  '/transactions',
  agentRouteHandler(
    (req) =>
      searchAdminLedger({
        type: req.query.type,
        userId: req.query.userId,
        walletId: req.query.walletId,
        minAmountDinars: req.query.minAmountDinars,
        maxAmountDinars: req.query.maxAmountDinars,
        limit: req.query.limit,
      }),
    'search admin ledger'
  )
);

/** GET /api/admin/risk-queue (Task 33 Unified Admin Operational & Informational Risk Queue) */
router.get(
  '/risk-queue',
  agentRouteHandler(() => getAdminOperationalQueues(), 'get admin operational queues')
);

export default router;
