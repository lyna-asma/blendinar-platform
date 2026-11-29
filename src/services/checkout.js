import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  users,
  wallets,
  transactions,
  idempotencyKeys,
  platformConfig,
  merchantProfiles,
  merchantSubscriptions,
  merchantApiKeys,
  checkoutSessions,
} from '../db/schema.js';
import { extractRawAmountInput, parseWholeDinars } from './validation.js';
import { ensureWalletInTx } from './wallet.js';
import { computeMerchantFeeSplit } from '../config/limits.js';
import {
  ensurePlatformConfigInTx,
  getCustomerDailyOutgoingSpendCentimesInTx,
} from './config.js';

export const CHECKOUT_SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const SIMULATED_MONEY_CHECKOUT_NOTICE =
  'SIMULATED DIGITAL DINARS (DZD) — 100% FAKE PROTOTYPE MONEY (0 REAL BANK/CCP TRANSFERS)';

function createCheckoutError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parsePositiveId(rawId, label = 'Invalid ID') {
  const str = String(rawId ?? '');
  if (!/^[1-9]\d*$/.test(str)) {
    throw createCheckoutError(label, 400);
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed)) {
    throw createCheckoutError(label, 400);
  }
  return parsed;
}

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export function hashApiSecret(rawSecret) {
  return crypto.createHash('sha256').update(String(rawSecret)).digest('hex');
}

function timingSafeHexEqual(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || hexA.length !== hexB.length) {
    return false;
  }
  try {
    const bufA = Buffer.from(hexA, 'hex');
    const bufB = Buffer.from(hexB, 'hex');
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function serializeApiKeyMetadata(row) {
  return {
    id: row.id,
    merchantId: row.merchantId,
    label: row.label,
    apiKey: row.apiKey,
    secretPrefix: row.secretPrefix,
    status: row.status,
    lastUsedAt: toIsoOrNull(row.lastUsedAt),
    revokedAt: toIsoOrNull(row.revokedAt),
    createdAt: toIsoOrNull(row.createdAt),
  };
}

/**
 * Validate return_url / cancel_url against XSS schemes and open-redirect domain mismatch (R9-B)
 */
export function validateCheckoutCallbackUrl(rawUrl, expectedWebsiteDomain, { required = true, fieldName = 'returnUrl' } = {}) {
  if (rawUrl === undefined || rawUrl === null || (typeof rawUrl === 'string' && rawUrl.trim() === '')) {
    if (required) {
      throw createCheckoutError(`${fieldName} is required`, 400);
    }
    return null;
  }

  if (typeof rawUrl !== 'string') {
    throw createCheckoutError(`${fieldName} must be a valid URL string`, 400);
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    throw createCheckoutError(`${fieldName} is too long`, 400);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createCheckoutError(`Invalid ${fieldName}: must be a valid http:// or https:// URL`, 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createCheckoutError(
      `Invalid ${fieldName} scheme: only http:// and https:// URLs are allowed`,
      400
    );
  }

  if (parsed.username || parsed.password) {
    throw createCheckoutError(`${fieldName} must not contain embedded credentials`, 400);
  }

  const callbackHost = parsed.hostname.toLowerCase();
  const normalizedMerchantDomain = String(expectedWebsiteDomain || '').toLowerCase();

  const matchesOriginDomain =
    callbackHost === normalizedMerchantDomain ||
    (normalizedMerchantDomain !== '' && callbackHost.endsWith(`.${normalizedMerchantDomain}`));

  if (!matchesOriginDomain) {
    throw createCheckoutError(
      `${fieldName} domain (${callbackHost}) must match merchant's registered website domain (${normalizedMerchantDomain})`,
      400
    );
  }

  return parsed.toString();
}

/**
 * Issue a new API key + hashed secret for an onboarded merchant (`POST /api/merchant/api-keys`).
 * Plaintext `apiSecret` is returned ONCE at creation and never stored in PostgreSQL.
 */
export async function issueMerchantApiKey({ merchantUserId, label }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantUserId, 'Invalid merchant ID');

  const normalizedLabel =
    typeof label === 'string' && label.trim() !== ''
      ? label.trim().slice(0, 120)
      : 'Default Storefront Key';

  return await dbClient.transaction(async (tx) => {
    const [merchantUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!merchantUser || merchantUser.role !== 'merchant') {
      throw createCheckoutError('Merchant not found', 404);
    }

    if (merchantUser.status === 'suspended') {
      throw createCheckoutError('Account suspended', 403);
    }

    const [profile] = await tx
      .select()
      .from(merchantProfiles)
      .where(eq(merchantProfiles.userId, parsedMerchantId))
      .limit(1);

    if (!profile) {
      throw createCheckoutError(
        'Merchant must complete website and CCP onboarding before issuing API keys',
        400
      );
    }

    const apiKey = `bld_live_${crypto.randomBytes(16).toString('hex')}`;
    const apiSecret = `bld_sec_${crypto.randomBytes(32).toString('hex')}`;
    const secretHash = hashApiSecret(apiSecret);
    const secretPrefix = apiSecret.slice(0, 12);

    const [created] = await tx
      .insert(merchantApiKeys)
      .values({
        merchantId: parsedMerchantId,
        label: normalizedLabel,
        apiKey,
        secretHash,
        secretPrefix,
        status: 'active',
      })
      .returning();

    return {
      message: 'Merchant API credentials issued. Store apiSecret securely — it will not be shown again.',
      apiSecretShownOnce: true,
      credentials: {
        ...serializeApiKeyMetadata(created),
        apiSecret,
      },
    };
  });
}

/**
 * List merchant API keys metadata without ever exposing secretHash or plaintext secret
 * (`GET /api/merchant/api-keys`)
 */
export async function listMerchantApiKeys({ merchantUserId }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantUserId, 'Invalid merchant ID');

  const rows = await dbClient
    .select()
    .from(merchantApiKeys)
    .where(eq(merchantApiKeys.merchantId, parsedMerchantId))
    .orderBy(desc(merchantApiKeys.createdAt), desc(merchantApiKeys.id));

  return {
    apiKeys: rows.map(serializeApiKeyMetadata),
  };
}

/**
 * Rotate an existing active merchant API key: revokes old key and issues a replacement key + secret
 * (`POST /api/merchant/api-keys/:keyId/rotate`)
 */
export async function rotateMerchantApiKey({ merchantUserId, keyId, label }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantUserId, 'Invalid merchant ID');
  const parsedKeyId = parsePositiveId(keyId, 'Invalid API key ID');

  return await dbClient.transaction(async (tx) => {
    const [merchantUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!merchantUser || merchantUser.role !== 'merchant') {
      throw createCheckoutError('Merchant not found', 404);
    }

    if (merchantUser.status === 'suspended') {
      throw createCheckoutError('Account suspended', 403);
    }

    const [existingKey] = await tx
      .select()
      .from(merchantApiKeys)
      .where(eq(merchantApiKeys.id, parsedKeyId))
      .for('update')
      .limit(1);

    if (!existingKey) {
      throw createCheckoutError('API key not found', 404);
    }

    if (existingKey.merchantId !== parsedMerchantId) {
      throw createCheckoutError('Access denied: API key belongs to another merchant', 403);
    }

    if (existingKey.status === 'revoked') {
      throw createCheckoutError('Cannot rotate an already revoked API key', 400);
    }

    const now = new Date();
    const [revokedOld] = await tx
      .update(merchantApiKeys)
      .set({
        status: 'revoked',
        revokedAt: now,
      })
      .where(eq(merchantApiKeys.id, existingKey.id))
      .returning();

    const nextLabel =
      typeof label === 'string' && label.trim() !== ''
        ? label.trim().slice(0, 120)
        : existingKey.label;

    const apiKey = `bld_live_${crypto.randomBytes(16).toString('hex')}`;
    const apiSecret = `bld_sec_${crypto.randomBytes(32).toString('hex')}`;
    const secretHash = hashApiSecret(apiSecret);
    const secretPrefix = apiSecret.slice(0, 12);

    const [created] = await tx
      .insert(merchantApiKeys)
      .values({
        merchantId: parsedMerchantId,
        label: nextLabel,
        apiKey,
        secretHash,
        secretPrefix,
        status: 'active',
      })
      .returning();

    return {
      message: 'Merchant API key rotated. Store the new apiSecret securely — it will not be shown again.',
      apiSecretShownOnce: true,
      revokedKey: serializeApiKeyMetadata(revokedOld),
      credentials: {
        ...serializeApiKeyMetadata(created),
        apiSecret,
      },
    };
  });
}

/**
 * Revoke a merchant API key (`POST /api/merchant/api-keys/:keyId/revoke` or `DELETE /api/merchant/api-keys/:keyId`)
 */
export async function revokeMerchantApiKey({ merchantUserId, keyId }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantUserId, 'Invalid merchant ID');
  const parsedKeyId = parsePositiveId(keyId, 'Invalid API key ID');

  return await dbClient.transaction(async (tx) => {
    const [existingKey] = await tx
      .select()
      .from(merchantApiKeys)
      .where(eq(merchantApiKeys.id, parsedKeyId))
      .for('update')
      .limit(1);

    if (!existingKey) {
      throw createCheckoutError('API key not found', 404);
    }

    if (existingKey.merchantId !== parsedMerchantId) {
      throw createCheckoutError('Access denied: API key belongs to another merchant', 403);
    }

    if (existingKey.status === 'revoked') {
      return {
        message: 'API key is already revoked',
        apiKey: serializeApiKeyMetadata(existingKey),
      };
    }

    const [revoked] = await tx
      .update(merchantApiKeys)
      .set({
        status: 'revoked',
        revokedAt: new Date(),
      })
      .where(eq(merchantApiKeys.id, existingKey.id))
      .returning();

    return {
      message: 'Merchant API key revoked',
      apiKey: serializeApiKeyMetadata(revoked),
    };
  });
}

/**
 * Extract (apiKey, apiSecret) from X-Api-Key / X-Api-Secret headers, HTTP Basic auth, or body
 */
export function extractMerchantApiCredentials(req) {
  const headerKey = req.headers?.['x-api-key'];
  const headerSecret = req.headers?.['x-api-secret'];

  if (typeof headerKey === 'string' || typeof headerSecret === 'string') {
    return {
      apiKey: typeof headerKey === 'string' ? headerKey.trim() : '',
      apiSecret: typeof headerSecret === 'string' ? headerSecret.trim() : '',
    };
  }

  const authHeader = req.headers?.authorization || req.headers?.Authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Basic ')) {
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
      const sepIndex = decoded.indexOf(':');
      if (sepIndex > 0) {
        return {
          apiKey: decoded.slice(0, sepIndex).trim(),
          apiSecret: decoded.slice(sepIndex + 1).trim(),
        };
      }
    } catch {
      // Fall through to 401
    }
  }

  const body = req.body || {};
  return {
    apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim() : '',
    apiSecret: typeof body.apiSecret === 'string' ? body.apiSecret.trim() : '',
  };
}

/**
 * Authenticate server-to-server merchant API credentials (constant-time hash check)
 */
export async function authenticateMerchantApiCredentials({ apiKey, apiSecret }, dbClient = db) {
  if (!apiKey || !apiSecret) {
    throw createCheckoutError('Merchant API key and secret are required', 401);
  }

  const [keyRecord] = await dbClient
    .select()
    .from(merchantApiKeys)
    .where(eq(merchantApiKeys.apiKey, apiKey))
    .limit(1);

  if (!keyRecord || keyRecord.status !== 'active') {
    throw createCheckoutError('Invalid or revoked merchant API credentials', 401);
  }

  const candidateHash = hashApiSecret(apiSecret);
  if (!timingSafeHexEqual(candidateHash, keyRecord.secretHash)) {
    throw createCheckoutError('Invalid or revoked merchant API credentials', 401);
  }

  const [merchantUser] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, keyRecord.merchantId))
    .limit(1);

  if (!merchantUser || merchantUser.role !== 'merchant') {
    throw createCheckoutError('Invalid merchant account', 401);
  }

  if (merchantUser.status === 'suspended') {
    throw createCheckoutError('Account suspended', 403);
  }

  return { merchantUser, keyRecord };
}

/**
 * Create a 5-minute Hosted Checkout session via Merchant API Key + Secret (`POST /api/merchant/checkout-sessions`)
 * Enforces:
 * - Valid active API key + secret (`401`)
 * - Active non-suspended merchant (`403 Account suspended`)
 * - Stream 1 B2B subscription `status === 'active'` (`403 Merchant subscription required` when `past_due` or `canceled`, O-06b)
 * - Manual Admin verification `verification_status === 'verified'` (`403` 0 DZD live-payment block when `unverified`, O-07 Confirmed)
 * - Integer DZD bounds (`> 0`, `<= MAX_SAFE_DINARS`) and safe origin `returnUrl` / `cancelUrl`
 */
export async function createCheckoutSession(
  {
    apiKey,
    apiSecret,
    amountDinars,
    amount,
    orderRef,
    orderReference,
    description,
    returnUrl,
    cancelUrl,
    return_url,
    cancel_url,
    body,
  },
  dbClient = db
) {
  const { merchantUser, keyRecord } = await authenticateMerchantApiCredentials(
    { apiKey, apiSecret },
    dbClient
  );

  const { hasValue, rawAmount } = extractRawAmountInput({
    amountDinars,
    amount,
    body,
  });
  const validatedAmountDinars = parseWholeDinars(rawAmount, {
    hasValue,
    fieldLabel: 'amountDinars',
  });
  const amountCentimes = validatedAmountDinars * 100;

  return await dbClient.transaction(async (tx) => {
    const [liveMerchant] = await tx
      .select()
      .from(users)
      .where(eq(users.id, merchantUser.id))
      .for('share')
      .limit(1);

    if (!liveMerchant || liveMerchant.status === 'suspended') {
      throw createCheckoutError('Account suspended', 403);
    }

    const [liveKey] = await tx
      .select()
      .from(merchantApiKeys)
      .where(eq(merchantApiKeys.id, keyRecord.id))
      .for('update')
      .limit(1);

    if (!liveKey || liveKey.status !== 'active') {
      throw createCheckoutError('Invalid or revoked merchant API credentials', 401);
    }

    const [profile] = await tx
      .select()
      .from(merchantProfiles)
      .where(eq(merchantProfiles.userId, merchantUser.id))
      .limit(1);

    if (!profile) {
      throw createCheckoutError('Merchant onboarding profile required', 403);
    }

    let [subscription] = await tx
      .select()
      .from(merchantSubscriptions)
      .where(eq(merchantSubscriptions.merchantId, merchantUser.id))
      .for('update')
      .limit(1);

    const now = new Date();
    if (
      subscription &&
      subscription.status === 'active' &&
      subscription.currentPeriodEnd &&
      now.getTime() > new Date(subscription.currentPeriodEnd).getTime()
    ) {
      [subscription] = await tx
        .update(merchantSubscriptions)
        .set({ status: 'past_due', updatedAt: now })
        .where(eq(merchantSubscriptions.id, subscription.id))
        .returning();
    }

    // O-06b: Block new Hosted Checkout session creation when subscription is past_due or canceled
    if (
      !subscription ||
      subscription.status === 'past_due' ||
      subscription.status === 'canceled'
    ) {
      throw createCheckoutError('Merchant subscription required', 403);
    }

    const cfg = await ensurePlatformConfigInTx(tx, { forUpdate: false });

    // O-07 Confirmed: Unverified merchants have a 0 DZD live-payment limit by default
    if (profile.verificationStatus !== 'verified') {
      const unverifiedLimitCentimes = Number(cfg.unverifiedMerchantTxLimitCentimes);
      if (unverifiedLimitCentimes === 0) {
        throw createCheckoutError(
          'Unverified merchant cannot accept live customer payments (0 DZD limit until Admin verification)',
          403
        );
      }
      if (amountCentimes > unverifiedLimitCentimes) {
        throw createCheckoutError(
          `Amount exceeds unverified merchant transaction limit of ${Math.trunc(unverifiedLimitCentimes / 100)} DZD`,
          400
        );
      }
    } else {
      const verifiedMerchantLimitCentimes = Number(cfg.verifiedMerchantTxLimitCentimes);
      if (amountCentimes > verifiedMerchantLimitCentimes) {
        throw createCheckoutError(
          `Amount exceeds verified merchant transaction limit of ${Math.trunc(verifiedMerchantLimitCentimes / 100)} DZD`,
          400
        );
      }
    }

    const customerTxLimitCentimes = Number(cfg.customerTxLimitCentimes);
    if (amountCentimes > customerTxLimitCentimes) {
      throw createCheckoutError(
        `Amount exceeds per-transaction limit of ${Math.trunc(customerTxLimitCentimes / 100)} DZD`,
        400
      );
    }

    if (subscription.status !== 'active') {
      throw createCheckoutError('Merchant subscription required', 403);
    }

    const rawReturnUrl = returnUrl ?? return_url ?? body?.returnUrl ?? body?.return_url;
    const rawCancelUrl = cancelUrl ?? cancel_url ?? body?.cancelUrl ?? body?.cancel_url;

    const validatedReturnUrl = validateCheckoutCallbackUrl(
      rawReturnUrl,
      profile.websiteDomain,
      { required: true, fieldName: 'returnUrl' }
    );
    const validatedCancelUrl = validateCheckoutCallbackUrl(
      rawCancelUrl,
      profile.websiteDomain,
      { required: false, fieldName: 'cancelUrl' }
    );

    const rawOrderRef = orderRef ?? orderReference ?? body?.orderRef ?? body?.orderReference;
    let normalizedOrderRef = null;
    if (rawOrderRef !== undefined && rawOrderRef !== null) {
      if (typeof rawOrderRef !== 'string') {
        throw createCheckoutError('orderRef must be a string', 400);
      }
      const trimmedRef = rawOrderRef.trim();
      if (trimmedRef.length > 128) {
        throw createCheckoutError('orderRef is too long', 400);
      }
      normalizedOrderRef = trimmedRef || null;
    }

    const rawDesc = description ?? body?.description;
    let normalizedDesc = null;
    if (rawDesc !== undefined && rawDesc !== null) {
      if (typeof rawDesc !== 'string') {
        throw createCheckoutError('description must be a string', 400);
      }
      normalizedDesc = rawDesc.trim().slice(0, 500) || null;
    }

    const sessionToken = `cs_${crypto.randomBytes(16).toString('hex')}`;
    const expiresAt = new Date(now.getTime() + CHECKOUT_SESSION_TTL_MS);

    await tx
      .update(merchantApiKeys)
      .set({ lastUsedAt: now })
      .where(eq(merchantApiKeys.id, liveKey.id));

    const [session] = await tx
      .insert(checkoutSessions)
      .values({
        sessionToken,
        merchantId: merchantUser.id,
        apiKeyId: liveKey.id,
        amountCentimes,
        feeAmountCentimes: 0,
        netAmountCentimes: 0,
        orderReference: normalizedOrderRef,
        description: normalizedDesc,
        returnUrl: validatedReturnUrl,
        cancelUrl: validatedCancelUrl,
        status: 'pending',
        expiresAt,
      })
      .returning();

    return {
      sessionId: session.sessionToken,
      checkoutUrl: `/checkout/${session.sessionToken}`,
      merchantId: merchantUser.id,
      businessName: profile.businessName,
      websiteDomain: profile.websiteDomain,
      verificationStatus: profile.verificationStatus,
      verificationBadge: 'Verified Merchant',
      amountDinars: validatedAmountDinars,
      amountCentimes,
      customerFeeDinars: 0,
      customerFeeCentimes: 0,
      orderReference: session.orderReference,
      description: session.description,
      returnUrl: session.returnUrl,
      cancelUrl: session.cancelUrl,
      status: session.status,
      expiresAt: toIsoOrNull(session.expiresAt),
      simulatedMoneyNotice: SIMULATED_MONEY_CHECKOUT_NOTICE,
    };
  });
}

/**
 * Inspect a Hosted Checkout session for an authenticated customer (`GET /api/customer/checkout/:sessionId`)
 * Lazily expires stale sessions (> 5 minutes) and returns merchant identity, domain, verification badge,
 * gross DZD price, 0 DZD customer fee, and simulated-money flag (Task 28, Check 23).
 */
export async function inspectCheckoutSession({ sessionId }, dbClient = db) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw createCheckoutError('Checkout session not found', 404);
  }
  const trimmedToken = sessionId.trim();

  const [record] = await dbClient
    .select({
      id: checkoutSessions.id,
      sessionToken: checkoutSessions.sessionToken,
      merchantId: checkoutSessions.merchantId,
      amountCentimes: checkoutSessions.amountCentimes,
      orderReference: checkoutSessions.orderReference,
      description: checkoutSessions.description,
      returnUrl: checkoutSessions.returnUrl,
      cancelUrl: checkoutSessions.cancelUrl,
      status: checkoutSessions.status,
      expiresAt: checkoutSessions.expiresAt,
      createdAt: checkoutSessions.createdAt,
      merchantStatus: users.status,
      merchantName: users.name,
      businessName: merchantProfiles.businessName,
      websiteUrl: merchantProfiles.websiteUrl,
      websiteDomain: merchantProfiles.websiteDomain,
      verificationStatus: merchantProfiles.verificationStatus,
    })
    .from(checkoutSessions)
    .innerJoin(users, eq(checkoutSessions.merchantId, users.id))
    .leftJoin(merchantProfiles, eq(merchantProfiles.userId, users.id))
    .where(eq(checkoutSessions.sessionToken, trimmedToken))
    .limit(1);

  if (!record) {
    throw createCheckoutError('Checkout session not found', 404);
  }

  if (record.status === 'completed') {
    throw createCheckoutError('Checkout session has already been paid', 400);
  }

  if (record.status === 'canceled') {
    throw createCheckoutError('Checkout session has been canceled', 400);
  }

  const isExpired =
    record.status === 'expired' || new Date() > new Date(record.expiresAt);

  if (isExpired) {
    if (record.status === 'pending') {
      await dbClient
        .update(checkoutSessions)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(eq(checkoutSessions.id, record.id));
    }
    throw createCheckoutError('Checkout session has expired', 400);
  }

  if (record.merchantStatus === 'suspended') {
    throw createCheckoutError('Merchant account is suspended', 403);
  }

  const amountCentimes = Number(record.amountCentimes);
  const amountDinars = Math.floor(amountCentimes / 100);
  const verificationStatus = record.verificationStatus || 'unverified';
  const isVerified = verificationStatus === 'verified';

  return {
    sessionId: record.sessionToken,
    merchantId: record.merchantId,
    businessName: record.businessName || record.merchantName,
    websiteUrl: record.websiteUrl || null,
    websiteDomain: record.websiteDomain || null,
    verificationStatus,
    verificationBadge: isVerified
      ? 'Verified Merchant'
      : 'Unverified Merchant — Live Payments Blocked (0 DZD Limit)',
    amountDinars,
    amountCentimes,
    customerFeeDinars: 0,
    customerFeeCentimes: 0,
    totalCustomerChargeDinars: amountDinars,
    totalCustomerChargeCentimes: amountCentimes,
    orderReference: record.orderReference ?? null,
    description: record.description ?? null,
    returnUrl: record.returnUrl,
    cancelUrl: record.cancelUrl ?? null,
    status: 'pending',
    expiresAt: toIsoOrNull(record.expiresAt),
    simulatedMoney: true,
    simulatedMoneyNotice: SIMULATED_MONEY_CHECKOUT_NOTICE,
  };
}

/**
 * Confirm a Hosted Checkout payment with customer password, Stream 2 configurable 2% merchant fee split,
 * centralized limits enforcement, deterministic wallet row locking, and scoped idempotency
 * (`POST /api/customer/checkout/:sessionId/confirm` — Task 29 & Task 8, R6-B, R12-B, O-06, O-06b, O-07).
 */
export async function confirmCheckoutSession(
  {
    sessionId,
    customerUserId,
    password,
    idempotencyKey = null,
    endpoint = 'POST /api/customer/checkout/:sessionId/confirm',
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  // 1. Validate password input before any DB replay
  if (
    password === undefined ||
    password === null ||
    typeof password !== 'string' ||
    password.trim() === ''
  ) {
    throw createCheckoutError('Password is required', 400);
  }

  const parsedCustomerId = parsePositiveId(customerUserId, 'Invalid customer ID');

  // 2. Fetch customer user & enforce live suspension BEFORE password check & idempotency replay (R12-B, O-03)
  const [customerUser] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, parsedCustomerId))
    .limit(1);

  if (!customerUser) {
    throw createCheckoutError('Customer not found', 404);
  }

  if (customerUser.status === 'suspended') {
    throw createCheckoutError('Account suspended', 403);
  }

  // 3. Verify password strictly BEFORE idempotency lookup/replay (R12-B, Check 26)
  const isPasswordValid = await bcrypt.compare(password, customerUser.passwordHash);
  if (!isPasswordValid) {
    throw createCheckoutError('Invalid password', 401);
  }

  // 4. Validate sessionId
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw createCheckoutError('Checkout session not found', 404);
  }
  const trimmedSessionId = sessionId.trim();

  // 5. Normalize scoped idempotency key
  let trimmedKey = null;
  if (idempotencyKey !== null && idempotencyKey !== undefined) {
    if (typeof idempotencyKey !== 'string') {
      throw createCheckoutError('Invalid idempotency key', 400);
    }
    const candidateKey = idempotencyKey.trim();
    if (candidateKey.length > 255) {
      throw createCheckoutError('Invalid idempotency key', 400);
    }
    if (candidateKey !== '') {
      trimmedKey = candidateKey;
    }
  }

  const normalizedEndpoint =
    typeof endpoint === 'string' && endpoint.trim() !== ''
      ? endpoint.trim()
      : 'POST /api/customer/checkout/:sessionId/confirm';

  const requestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ sessionId: trimmedSessionId }))
    .digest('hex');

  let expiredSessionRowId = null;

  try {
    return await dbClient.transaction(async (tx) => {
      // Re-verify live customer status inside transaction before replay or debit
      const [liveCustomer] = await tx
        .select({ status: users.status })
        .from(users)
        .where(eq(users.id, parsedCustomerId))
        .for('share')
        .limit(1);

      if (liveCustomer?.status === 'suspended') {
        throw createCheckoutError('Account suspended', 403);
      }

      // Scoped (userId, endpoint, key) idempotency check protected by transaction-scoped advisory lock
      if (trimmedKey) {
        const lockScope = `${normalizedEndpoint}:${trimmedKey}`;
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(CAST(${parsedCustomerId} AS integer), hashtext(CAST(${lockScope} AS text)))`
        );

        const [existingKey] = await tx
          .select()
          .from(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.userId, parsedCustomerId),
              eq(idempotencyKeys.endpoint, normalizedEndpoint),
              eq(idempotencyKeys.key, trimmedKey)
            )
          )
          .limit(1);

        if (existingKey) {
          if (existingKey.requestHash !== requestHash) {
            throw createCheckoutError(
              'Idempotency key has already been used with different request parameters',
              409
            );
          }
          return JSON.parse(existingKey.responseBody);
        }
      }

      // Lock checkout session FOR UPDATE to prevent double-confirmation races (Check 25)
      const [session] = await tx
        .select()
        .from(checkoutSessions)
        .where(eq(checkoutSessions.sessionToken, trimmedSessionId))
        .for('update')
        .limit(1);

      if (!session) {
        throw createCheckoutError('Checkout session not found', 404);
      }

      if (session.status === 'completed') {
        throw createCheckoutError('Checkout session has already been paid', 400);
      }

      if (session.status === 'canceled') {
        throw createCheckoutError('Checkout session has been canceled', 400);
      }

      const now = new Date();
      if (session.status === 'expired' || now > new Date(session.expiresAt)) {
        if (session.status === 'pending') {
          expiredSessionRowId = session.id;
        }
        throw createCheckoutError('Checkout session has expired', 400);
      }

      if (session.merchantId === parsedCustomerId) {
        throw createCheckoutError('Cannot pay your own merchant checkout session', 400);
      }

      const [merchantUser] = await tx
        .select()
        .from(users)
        .where(eq(users.id, session.merchantId))
        .for('share')
        .limit(1);

      if (!merchantUser || merchantUser.role !== 'merchant') {
        throw createCheckoutError('Merchant not found', 404);
      }

      if (merchantUser.status === 'suspended') {
        throw createCheckoutError('Merchant account is suspended', 403);
      }

      const [merchantProfile] = await tx
        .select()
        .from(merchantProfiles)
        .where(eq(merchantProfiles.userId, session.merchantId))
        .limit(1);

      // Lock centralized platform_config FOR UPDATE (both to read active limits/feeBps and increment accumulatedFeesCentimes)
      const cfg = await ensurePlatformConfigInTx(tx, { forUpdate: true });

      const grossAmountCentimes = Number(session.amountCentimes);
      const grossAmountDinars = Math.floor(grossAmountCentimes / 100);

      // Enforce O-07 unverified vs verified merchant limits at confirmation time
      if (!merchantProfile || merchantProfile.verificationStatus !== 'verified') {
        const unverifiedLimit = Number(cfg.unverifiedMerchantTxLimitCentimes);
        if (unverifiedLimit === 0) {
          throw createCheckoutError(
            'Unverified merchant cannot accept live customer payments (0 DZD limit until Admin verification)',
            403
          );
        }
        if (grossAmountCentimes > unverifiedLimit) {
          throw createCheckoutError(
            `Amount exceeds unverified merchant transaction limit of ${Math.trunc(unverifiedLimit / 100)} DZD`,
            400
          );
        }
      } else {
        const verifiedLimit = Number(cfg.verifiedMerchantTxLimitCentimes);
        if (grossAmountCentimes > verifiedLimit) {
          throw createCheckoutError(
            `Amount exceeds verified merchant transaction limit of ${Math.trunc(verifiedLimit / 100)} DZD`,
            400
          );
        }
      }

      // Enforce customer per-transaction limit (O-04 / Task 8)
      const customerTxLimitCentimes = Number(cfg.customerTxLimitCentimes);
      if (grossAmountCentimes > customerTxLimitCentimes) {
        throw createCheckoutError(
          `Payment exceeds per-transaction limit of ${Math.trunc(customerTxLimitCentimes / 100)} DZD`,
          400
        );
      }

      // Compute Stream 2 merchant transaction fee split in integer centimes (O-06 Confirmed, 0 customer fee)
      const feeSplit = computeMerchantFeeSplit({
        grossAmountCentimes,
        feeBps: Number(cfg.merchantFeeBps),
      });

      // Ensure customer and merchant wallets exist, then lock BOTH in deterministic ascending wallet.id order
      const custWalletInit = await ensureWalletInTx(tx, parsedCustomerId);
      const merchWalletInit = await ensureWalletInTx(tx, session.merchantId);

      const sortedWalletIds = [custWalletInit.id, merchWalletInit.id].sort((a, b) => a - b);
      const lockedWallets = await tx
        .select()
        .from(wallets)
        .where(inArray(wallets.id, sortedWalletIds))
        .orderBy(asc(wallets.id))
        .for('update');

      const lockedCustomerWallet = lockedWallets.find((w) => w.id === custWalletInit.id);
      const lockedMerchantWallet = lockedWallets.find((w) => w.id === merchWalletInit.id);

      // Spendable Balance check ONLY (Pending Top-Ups in `top_ups` are NOT in `wallets.balance`!)
      if (Number(lockedCustomerWallet.balance) < grossAmountCentimes) {
        throw createCheckoutError('Insufficient spendable balance', 400);
      }

      // Daily outgoing spend limit check INSIDE customer wallet FOR UPDATE lock (prevents concurrent daily-limit race!)
      const customerDailyLimitCentimes = Number(cfg.customerDailyLimitCentimes);
      const spentTodayCentimes = await getCustomerDailyOutgoingSpendCentimesInTx(
        tx,
        lockedCustomerWallet.id,
        now
      );
      if (spentTodayCentimes + grossAmountCentimes > customerDailyLimitCentimes) {
        throw createCheckoutError(
          `Payment exceeds daily spending limit of ${Math.trunc(customerDailyLimitCentimes / 100)} DZD`,
          400
        );
      }

      // Atomic balance updates:
      // 1. Customer Spendable Balance -= grossAmountCentimes (0 customer fee)
      const [updatedCustomerWallet] = await tx
        .update(wallets)
        .set({
          balance: sql`${wallets.balance} - ${grossAmountCentimes}`,
        })
        .where(eq(wallets.id, lockedCustomerWallet.id))
        .returning();

      // 2. Merchant Payable Balance += netMerchantCentimes (gross - 2% fee)
      const [updatedMerchantWallet] = await tx
        .update(wallets)
        .set({
          balance: sql`${wallets.balance} + ${feeSplit.netMerchantCentimes}`,
        })
        .where(eq(wallets.id, lockedMerchantWallet.id))
        .returning();

      // 3. Blendinar Accumulated Transaction Fees (F_acc) += feeAmountCentimes (strictly isolated from B2B subscriptions!)
      if (feeSplit.feeAmountCentimes > 0) {
        await tx
          .update(platformConfig)
          .set({
            accumulatedFeesCentimes: sql`${platformConfig.accumulatedFeesCentimes} + ${feeSplit.feeAmountCentimes}`,
            updatedAt: now,
          })
          .where(eq(platformConfig.id, cfg.id));
      }

      // Fault injection hook to verify full atomic rollback (disabled in production)
      if (process.env.NODE_ENV !== 'production' && _testFailureAfterBalanceUpdate) {
        throw new Error('Simulated failure after balance update');
      }

      const businessName = merchantProfile?.businessName || merchantUser.name;
      const txDescription = session.orderReference
        ? `Hosted Checkout payment to ${businessName} (Order ${session.orderReference})`
        : `Hosted Checkout payment to ${businessName}`;

      // 4. Append-only ledger row (amount = gross, feeAmount = Stream 2 fee)
      const [createdTx] = await tx
        .insert(transactions)
        .values({
          type: 'payment',
          fromWalletId: lockedCustomerWallet.id,
          toWalletId: lockedMerchantWallet.id,
          amount: grossAmountCentimes,
          feeAmount: feeSplit.feeAmountCentimes,
          status: 'completed',
          referenceId: session.id,
          description: txDescription,
        })
        .returning();

      // 5. Mark checkout session completed
      await tx
        .update(checkoutSessions)
        .set({
          status: 'completed',
          feeAmountCentimes: feeSplit.feeAmountCentimes,
          netAmountCentimes: feeSplit.netMerchantCentimes,
          paidByCustomerId: parsedCustomerId,
          transactionId: createdTx.id,
          paidAt: now,
          updatedAt: now,
        })
        .where(eq(checkoutSessions.id, session.id));

      const newCustomerBalanceCentimes = Number(updatedCustomerWallet.balance);
      const newMerchantPayableCentimes = Number(updatedMerchantWallet.balance);

      const responsePayload = {
        message: 'Checkout payment confirmed successfully',
        sessionId: session.sessionToken,
        orderReference: session.orderReference ?? null,
        businessName,
        websiteDomain: merchantProfile?.websiteDomain ?? null,
        grossAmountDinars,
        grossAmountCentimes,
        customerFeeDinars: 0,
        customerFeeCentimes: 0,
        merchantFeeBps: feeSplit.feeBps,
        merchantFeeDinars: Math.floor(feeSplit.feeAmountCentimes / 100),
        merchantFeeCentimes: feeSplit.feeAmountCentimes,
        merchantNetDinars: Math.floor(feeSplit.netMerchantCentimes / 100),
        merchantNetCentimes: feeSplit.netMerchantCentimes,
        newCustomerBalanceDinars: Math.floor(newCustomerBalanceCentimes / 100),
        newCustomerBalanceCentimes,
        merchantPayableBalanceDinars: Math.floor(newMerchantPayableCentimes / 100),
        merchantPayableBalanceCentimes: newMerchantPayableCentimes,
        returnUrl: session.returnUrl,
        transaction: {
          id: createdTx.id,
          type: createdTx.type,
          amountDinars: grossAmountDinars,
          amountCentimes: grossAmountCentimes,
          feeAmountDinars: Math.floor(feeSplit.feeAmountCentimes / 100),
          feeAmountCentimes: feeSplit.feeAmountCentimes,
          status: createdTx.status,
          createdAt: toIsoOrNull(createdTx.createdAt),
        },
      };

      // 6. Save scoped idempotency record inside the same atomic transaction
      if (trimmedKey) {
        await tx.insert(idempotencyKeys).values({
          key: trimmedKey,
          userId: parsedCustomerId,
          endpoint: normalizedEndpoint,
          requestHash,
          statusCode: 200,
          responseBody: JSON.stringify(responsePayload),
        });
      }

      return responsePayload;
    });
  } catch (err) {
    if (expiredSessionRowId !== null) {
      try {
        await dbClient
          .update(checkoutSessions)
          .set({ status: 'expired', updatedAt: new Date() })
          .where(eq(checkoutSessions.id, expiredSessionRowId));
      } catch {
        // Ignore secondary cleanup errors
      }
    }
    throw err;
  }
}
