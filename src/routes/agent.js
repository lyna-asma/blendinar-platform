import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  assertCustomerTopUpKycEligible,
  getAgentCustomerKycDetails,
  reviewCustomerPassportKyc,
} from '../services/kyc.js';

const router = Router();

// Protect all agent routes: must be authenticated and have role 'agent' or 'admin'
router.use(requireAuth);
router.use(requireRole('agent', 'admin'));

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

export default router;
