import crypto from 'node:crypto';
import { db } from '../db/index.js';
import { otpCodes } from '../db/schema.js';
import { and, desc, eq, or } from 'drizzle-orm';

export const OTP_PURPOSES = ['register', 'verify_phone', 'recovery'];

export function normalizeOtpTarget(identifier) {
  if (typeof identifier !== 'string') {
    return '';
  }
  const trimmed = identifier.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.includes('@') ? trimmed.toLowerCase() : trimmed;
}

/**
 * The simulated OTP is logged and readable via GET /api/auth/otp/:target
 * outside production, or in production when DEMO_MODE=true (demo, fake money).
 */
export const isOtpExposed = () =>
  process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === 'true';

/**
 * Pluggable OTP sending function (Rule R7-B)
 * Keep one-time code sending behind a single replaceable function
 * that logs/exposes codes for local review and automated tests without sending real email or SMS.
 */
export const sendOtp = async ({
  email = null,
  phone = null,
  target = null,
  purpose = 'register',
  code,
}) => {
  if (isOtpExposed()) {
    const resolvedTarget = target ?? email ?? phone ?? '';
    const channel =
      email && !phone
        ? 'email'
        : phone && !email
          ? 'phone'
          : String(resolvedTarget).includes('@')
            ? 'email'
            : 'phone';
    console.log(
      `[OTP SIMULATOR] Channel: ${channel}, Purpose: ${purpose}, Target: ${resolvedTarget}, Code: ${code}`
    );
  }
  // Pluggable: integrate email / SMS provider here when required
  return true;
};

/**
 * Generate a random 6-digit numeric OTP code
 */
export const generateOtpCode = () => {
  return crypto.randomInt(100000, 1000000).toString();
};

/**
 * Create a new OTP code in database and dispatch it via sendOtp
 */
export const createOtp = async (input, dbClient = db) => {
  let userId = null;
  let email = null;
  let phone = null;
  let target = null;
  let purpose = 'register';

  if (typeof input === 'string') {
    const normalized = normalizeOtpTarget(input);
    if (normalized.includes('@')) {
      email = normalized;
    } else {
      phone = normalized || null;
    }
    target = normalized || null;
  } else if (input && typeof input === 'object') {
    userId = input.userId ?? null;
    email =
      typeof input.email === 'string' && input.email.trim() !== ''
        ? input.email.trim().toLowerCase()
        : null;
    phone =
      typeof input.phone === 'string' && input.phone.trim() !== ''
        ? input.phone.trim()
        : null;
    const rawTarget =
      input.target !== undefined && input.target !== null
        ? String(input.target)
        : (email ?? phone ?? '');
    const normalizedTarget = normalizeOtpTarget(rawTarget);
    target = normalizedTarget || null;
    purpose = input.purpose ?? 'register';
  } else {
    throw new Error('Invalid OTP target');
  }

  if (!OTP_PURPOSES.includes(purpose)) {
    throw new Error(`Invalid OTP purpose: ${purpose}`);
  }

  if (!target) {
    throw new Error('OTP target is required');
  }

  const code = generateOtpCode();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes expiry

  await dbClient.insert(otpCodes).values({
    userId,
    email,
    phone,
    target,
    purpose,
    code,
    expiresAt,
    used: false,
  });

  await sendOtp({ email, phone, target, purpose, code });

  return { code, expiresAt, target, purpose };
};

/**
 * Retrieve the latest OTP record for a target (email or phone) and optional purpose
 */
export const getLatestOtp = async (identifier, purpose = null, dbClient = db) => {
  const normalized = normalizeOtpTarget(identifier);
  if (!normalized) {
    return null;
  }

  const targetMatch = or(
    eq(otpCodes.target, normalized),
    eq(otpCodes.email, normalized),
    eq(otpCodes.phone, normalized)
  );

  const whereCondition =
    purpose !== null && purpose !== undefined
      ? and(targetMatch, eq(otpCodes.purpose, purpose))
      : targetMatch;

  const results = await dbClient
    .select()
    .from(otpCodes)
    .where(whereCondition)
    .orderBy(desc(otpCodes.createdAt), desc(otpCodes.id))
    .limit(1);

  return results[0] || null;
};
