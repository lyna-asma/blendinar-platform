import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getLatestOtp, isOtpExposed, OTP_PURPOSES } from '../services/otp.js';
import {
  registerUser,
  verifyRegistrationOtp,
  loginUser,
  sendPhoneVerificationOtp,
  verifyPhoneOtp,
  requestPasswordRecovery,
  recoverPassword,
} from '../services/auth.js';

const router = Router();

/**
 * POST /api/auth/register
 * Register a customer or merchant with email (phone optional)
 */
router.post('/register', async (req, res) => {
  try {
    const result = await registerUser(req.body || {});
    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Registration error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/auth/otp/:target
 * Dev/test helper endpoint to retrieve the latest simulated OTP code (Rule R7-B)
 */
router.get('/otp/:target', async (req, res) => {
  // Disabled in production unless DEMO_MODE=true (demo app with fake money)
  if (!isOtpExposed()) {
    return res.status(404).json({ error: 'Not found' });
  }
  try {
    const rawPurpose = req.query.purpose;
    let purpose = null;
    if (rawPurpose !== undefined) {
      if (typeof rawPurpose !== 'string' || !OTP_PURPOSES.includes(rawPurpose)) {
        return res.status(400).json({ error: 'Invalid OTP purpose' });
      }
      purpose = rawPurpose;
    }

    const latest = await getLatestOtp(req.params.target, purpose);
    if (!latest) {
      return res.status(404).json({ error: 'No OTP found for this target' });
    }

    return res.status(200).json({
      target: latest.target ?? latest.email ?? latest.phone,
      email: latest.email,
      phone: latest.phone,
      purpose: latest.purpose,
      code: latest.code,
      expiresAt: latest.expiresAt,
      used: latest.used,
    });
  } catch (error) {
    console.error('OTP query error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/verify-otp
 * Verify registration OTP code, mark email verified, and initialize 0-centime wallet
 */
router.post('/verify-otp', async (req, res) => {
  try {
    const result = await verifyRegistrationOtp(req.body || {});
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Verify OTP error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/login
 * Authenticate verified user by email (or legacy phone when email is omitted) and password
 */
router.post('/login', async (req, res) => {
  try {
    const result = await loginUser(req.body || {});
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Login error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/phone/send-otp
 * Send simulated OTP to verify an optional backup phone number (O-01 Confirmed)
 */
router.post('/phone/send-otp', requireAuth, async (req, res) => {
  try {
    const result = await sendPhoneVerificationOtp({
      userId: req.user.id,
      phone: req.body?.phone,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Phone send-otp error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/verify-phone
 * Verify optional backup phone number using simulated OTP (O-01 Confirmed)
 */
router.post('/verify-phone', requireAuth, async (req, res) => {
  try {
    const result = await verifyPhoneOtp({
      userId: req.user.id,
      phone: req.body?.phone,
      code: req.body?.code,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Verify phone error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/recover-password/request
 * Request a 6-digit simulated recovery OTP to a verified backup phone (O-01 Confirmed)
 */
router.post('/recover-password/request', async (req, res) => {
  try {
    const result = await requestPasswordRecovery({
      phone: req.body?.phone,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Recover password request error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/auth/recover-password
 * Reset password using a verified backup phone recovery OTP (O-01 Confirmed)
 */
router.post('/recover-password', async (req, res) => {
  try {
    const result = await recoverPassword({
      phone: req.body?.phone,
      code: req.body?.code,
      newPassword: req.body?.newPassword,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('Recover password error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
