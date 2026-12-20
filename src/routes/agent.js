import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  assertCustomerTopUpKycEligible,
  getAgentCustomerKycDetails,
  listPendingAgentKycCustomers,
  reviewCustomerPassportKyc,
} from '../services/kyc.js';
import { getAgentOwnProfile } from '../services/agent.js';
import {
  getTopUpConfig,
  getAgentTopUps,
  recordAgentCashTopUp,
} from '../services/topup.js';
import { submitAgentHandIn, listAgentHandIns } from '../services/handin.js';
import {
  inspectRefundForAgent,
  listAgentRefunds,
  disburseCashRefund,
} from '../services/refund.js';

const router = Router();

// Protect all agent routes: must be authenticated and have role 'agent' or 'admin'
router.use(requireAuth);
router.use(requireRole('agent', 'admin'));

/**
 * GET /api/agent/profile
 * Authenticated Agent self-profile, assigned office, and Cash Exposure Limit (not a prepaid float)
 */
router.get('/profile', async (req, res) => {
  try {
    const result = await getAgentOwnProfile(req.user.id);
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching agent profile:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/kyc/pending
 * Lists customers waiting in prechecked_pending_agent (masked passport summary only)
 */
router.get('/kyc/pending', async (_req, res) => {
  try {
    const result = await listPendingAgentKycCustomers();
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error listing pending KYC customers:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/kyc/customers/:userId
 * Side-by-side masked KYC summary for Step 2 Agent physical passport double-check
 */
router.get('/kyc/customers/:userId', async (req, res) => {
  try {
    const result = await getAgentCustomerKycDetails(req.params.userId);
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching customer KYC details:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/agent/kyc/customers/:userId/decision
 * Step 2 Agent physical check Approve / Reject (zero manual passport entry)
 */
router.post('/kyc/customers/:userId/decision', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await reviewCustomerPassportKyc({
      actorUserId: req.user.id,
      actorRole: req.user.role,
      targetUserId: req.params.userId,
      decision: body.decision,
      rejectionReason: body.rejectionReason,
      mode: 'agent',
      body,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error recording agent KYC decision:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/agent/top-ups/check-eligibility
 * Stage 3 top-up passport & email eligibility gate
 */
router.post('/top-ups/check-eligibility', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await assertCustomerTopUpKycEligible({
      customerId: body.customerId,
      customerEmail: body.customerEmail,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      if (error.payload) {
        return res.status(error.statusCode).json(error.payload);
      }
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error checking customer top-up eligibility:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/top-ups/presets
 * Returns active fixed cash top-up presets (O-04)
 */
router.get('/top-ups/presets', async (_req, res) => {
  try {
    const result = await getTopUpConfig();
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error fetching top-up presets:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/top-ups
 * Returns agent's recorded top-ups and current cash exposure summary
 */
router.get('/top-ups', async (req, res) => {
  try {
    const result = await getAgentTopUps(req.user.id);
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error listing agent top-ups:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/agent/top-ups
 * Option B: Record a fixed-preset customer cash top-up as Pending (Not Yet Spendable)
 */
router.post('/top-ups', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await recordAgentCashTopUp({
      agentUserId: req.user.id,
      customerId: body.customerId,
      customerEmail: body.customerEmail,
      amountDinars: body.amountDinars,
      amount: body.amount,
      notes: body.notes,
      body,
    });
    return res.status(201).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error recording agent cash top-up:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/hand-ins
 * List agent's submitted cash hand-in batches (Task 25)
 */
router.get('/hand-ins', async (req, res) => {
  try {
    const result = await listAgentHandIns(req.user.id);
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error listing agent hand-ins:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/agent/hand-ins
 * Submit pending_hand_in top-ups as a cash hand-in batch for Admin confirmation (Task 25)
 */
router.post('/hand-ins', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await submitAgentHandIn({
      agentUserId: req.user.id,
      topUpIds: body.topUpIds,
      notes: body.notes,
    });
    return res.status(201).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error submitting agent hand-in:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/refunds
 * List open cash refund requests for the Agent's Fixed Office
 */
router.get('/refunds', async (req, res) => {
  try {
    const result = await listAgentRefunds({
      actorUserId: req.user.id,
      actorRole: req.user.role,
      status: req.query.status,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error listing agent refunds:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/agent/refunds/:identifier
 * Inspect active refund request (by id or RF-XXXXXX code) + customer masked passport summary side-by-side (Task 32)
 */
router.get('/refunds/:identifier', async (req, res) => {
  try {
    const result = await inspectRefundForAgent({
      actorUserId: req.user.id,
      actorRole: req.user.role,
      identifier: req.params.identifier,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Error inspecting refund for agent:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/agent/refunds/:refundId/pay
 * Verify customer passport + active (< 72h) refund and disburse physical DZD cash (status: paid) (Task 32, O-09, O-10)
 */
router.post('/refunds/:refundId/pay', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await disburseCashRefund({
      actorUserId: req.user.id,
      actorRole: req.user.role,
      refundId: req.params.refundId,
      pickupCode: body.pickupCode,
      notes: body.notes,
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
    console.error('Error disbursing cash refund:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
