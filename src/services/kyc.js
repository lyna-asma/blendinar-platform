import { and, desc, eq, ne } from 'drizzle-orm';
import { db } from '../db/index.js';
import { passportVerifications, users } from '../db/schema.js';
import { normalizeEmail } from './auth.js';
import { isOtpExposed } from './otp.js';
import { checkMrzNameMatch, parseAndValidateTd3Mrz } from './passport-mrz.js';

const PROHIBITED_PHOTO_KEYS = ['photo', 'passportPhoto', 'image', 'rawImage', 'scanImage'];
const PROHIBITED_MANUAL_PASSPORT_KEYS = ['passportNumber', 'mrz', 'mrzLine1', 'mrzLine2'];
const ALLOWED_ADMIN_REVIEW_STATUSES = [
  'pending_admin_review',
  'prechecked_pending_agent',
  'verified',
  'passport_rejected',
  'all',
];

function createKycError(message, statusCode = 400, payload = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (payload) {
    err.payload = payload;
  }
  return err;
}

function getPgError(err) {
  if (err?.code) return err;
  if (err?.cause?.code) return err.cause;
  return null;
}

function toIsoOrNull(value) {
  if (!value) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function parsePositiveUserId(rawId, message = 'Invalid customer user ID') {
  if (typeof rawId === 'number') {
    if (!Number.isSafeInteger(rawId) || rawId <= 0) {
      throw createKycError(message, 400);
    }
    return rawId;
  }
  if (typeof rawId === 'string') {
    const trimmed = rawId.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      throw createKycError(message, 400);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      throw createKycError(message, 400);
    }
    return parsed;
  }
  throw createKycError(message, 400);
}

function assertNoProhibitedKeys(payload, keys, errorMessage) {
  if (!payload || typeof payload !== 'object') {
    return;
  }
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined) {
      throw createKycError(errorMessage, 400);
    }
  }
}

export function serializeVerification(record) {
  if (!record) {
    return null;
  }
  return {
    id: record.id,
    userId: record.userId,
    maskedHint: record.maskedHint,
    issuingCountry: record.issuingCountry,
    expiresAt: toIsoOrNull(record.expiresAt),
    verificationStatus: record.verificationStatus,
    anomalyReason: record.anomalyReason ?? null,
    verifiedByAgentId: record.verifiedByAgentId ?? null,
    verifiedAt: toIsoOrNull(record.verifiedAt),
    rejectionReason: record.rejectionReason ?? null,
    updatedAt: toIsoOrNull(record.updatedAt),
    createdAt: toIsoOrNull(record.createdAt),
  };
}

export function isCustomerTopUpKycEligible(user, verification, now = new Date()) {
  return Boolean(
    user &&
      user.emailVerified &&
      user.isVerified &&
      user.passportVerified &&
      user.kycStatus === 'verified' &&
      user?.status !== 'suspended' &&
      verification !== null &&
      verification !== undefined &&
      verification.verificationStatus === 'verified' &&
      new Date(verification.expiresAt) > now
  );
}

function sendKycNotification({ email, kycStatus, rejectionReason }) {
  const exposed = isOtpExposed();
  const message =
    kycStatus === 'verified'
      ? 'Your passport verification has been approved. Cash top-ups are now unlocked.'
      : `Your passport verification was rejected: ${rejectionReason}`;

  if (exposed) {
    console.log(
      `[KYC SIMULATOR] Channel: email, Target: ${email}, Status: ${kycStatus}, Message: ${message}`
    );
    return {
      sent: true,
      channel: 'email',
      exposed: true,
      target: email,
      status: kycStatus,
      message,
    };
  }

  return {
    sent: true,
    channel: 'email',
    exposed: false,
  };
}

/**
 * Customer: GET /api/customer/kyc/passport
 */
export async function getCustomerKycSummary(userId, dbClient = db) {
  const parsedUserId = parsePositiveUserId(userId, 'Invalid user ID');

  const [user] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, parsedUserId))
    .limit(1);

  if (!user) {
    throw createKycError('User not found', 404);
  }

  const [verification] = await dbClient
    .select()
    .from(passportVerifications)
    .where(eq(passportVerifications.userId, parsedUserId))
    .limit(1);

  return {
    emailVerified: Boolean(user.emailVerified),
    passportVerified: Boolean(user.passportVerified),
    kycStatus: user.kycStatus,
    topUpEligible: isCustomerTopUpKycEligible(user, verification || null),
    verification: serializeVerification(verification || null),
  };
}

/**
 * Customer Step 1: POST /api/customer/kyc/passport/precheck
 */
export async function submitPassportMrzPrecheck(
  { userId, actorStatus = null, body, mrz, mrzLine1, mrzLine2 },
  dbClient = db
) {
  const parsedUserId = parsePositiveUserId(userId, 'Invalid user ID');
  const payload = body && typeof body === 'object' ? body : { mrz, mrzLine1, mrzLine2 };

  const [initialUser] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, parsedUserId))
    .limit(1);

  if (!initialUser) {
    throw createKycError('User not found', 404);
  }

  if (
    !initialUser.emailVerified ||
    !initialUser.isVerified ||
    actorStatus === 'suspended' ||
    initialUser?.status === 'suspended'
  ) {
    throw createKycError(
      actorStatus === 'suspended' || initialUser?.status === 'suspended'
        ? 'Account is suspended'
        : 'Email verification is required before passport verification',
      403
    );
  }

  assertNoProhibitedKeys(
    payload,
    PROHIBITED_PHOTO_KEYS,
    'Raw passport photos or images are not permitted'
  );

  const parsed = parseAndValidateTd3Mrz(payload);

  try {
    return await dbClient.transaction(async (tx) => {
      // Deterministic lock order: users first, then passport_verifications
      const [lockedUser] = await tx
        .select()
        .from(users)
        .where(eq(users.id, parsedUserId))
        .for('update')
        .limit(1);

      if (!lockedUser) {
        throw createKycError('User not found', 404);
      }

      if (
        !lockedUser.emailVerified ||
        !lockedUser.isVerified ||
        actorStatus === 'suspended' ||
        lockedUser?.status === 'suspended'
      ) {
        throw createKycError(
          actorStatus === 'suspended' || lockedUser?.status === 'suspended'
            ? 'Account is suspended'
            : 'Email verification is required before passport verification',
          403
        );
      }

      const [existingVerification] = await tx
        .select()
        .from(passportVerifications)
        .where(eq(passportVerifications.userId, parsedUserId))
        .for('update')
        .limit(1);

      const lockedStates = ['verified', 'prechecked_pending_agent', 'pending_admin_review'];
      if (
        lockedStates.includes(lockedUser.kycStatus) ||
        (existingVerification && lockedStates.includes(existingVerification.verificationStatus))
      ) {
        const message =
          lockedUser.kycStatus === 'verified'
            ? 'Passport is already verified'
            : 'Passport verification is already submitted and pending review';
        throw createKycError(message, 409);
      }

      const [duplicatePassportOwner] = await tx
        .select({ id: passportVerifications.id })
        .from(passportVerifications)
        .where(
          and(
            eq(passportVerifications.passportHash, parsed.passportHash),
            ne(passportVerifications.userId, parsedUserId)
          )
        )
        .limit(1);

      if (duplicatePassportOwner) {
        throw createKycError('Passport is already registered to another account', 409);
      }

      const nameMatched = checkMrzNameMatch(lockedUser.name, parsed.mrzNameField);
      const isResubmission = lockedUser.kycStatus === 'passport_rejected';

      let nextStatus;
      let anomalyReason;
      let httpStatus;

      if (isResubmission) {
        nextStatus = 'pending_admin_review';
        anomalyReason = nameMatched
          ? 'Resubmission after prior passport rejection'
          : 'Resubmission after prior passport rejection; Name mismatch between account profile and passport MRZ';
        httpStatus = 200;
      } else {
        nextStatus = nameMatched ? 'prechecked_pending_agent' : 'pending_admin_review';
        anomalyReason = nameMatched
          ? null
          : 'Name mismatch between account profile and passport MRZ';
        httpStatus = 201;
      }

      const now = new Date();
      let savedVerification;

      if (existingVerification) {
        [savedVerification] = await tx
          .update(passportVerifications)
          .set({
            passportHash: parsed.passportHash,
            maskedHint: parsed.maskedHint,
            issuingCountry: parsed.issuingCountry,
            expiresAt: parsed.expiresAt,
            verificationStatus: nextStatus,
            anomalyReason,
            verifiedByAgentId: null,
            verifiedAt: null,
            rejectionReason: null,
            updatedAt: now,
          })
          .where(eq(passportVerifications.id, existingVerification.id))
          .returning();
      } else {
        [savedVerification] = await tx
          .insert(passportVerifications)
          .values({
            userId: parsedUserId,
            passportHash: parsed.passportHash,
            maskedHint: parsed.maskedHint,
            issuingCountry: parsed.issuingCountry,
            expiresAt: parsed.expiresAt,
            verificationStatus: nextStatus,
            anomalyReason,
            verifiedByAgentId: null,
            verifiedAt: null,
            rejectionReason: null,
            updatedAt: now,
          })
          .returning();
      }

      const [updatedUser] = await tx
        .update(users)
        .set({
          passportVerified: false,
          kycStatus: nextStatus,
        })
        .where(eq(users.id, parsedUserId))
        .returning();

      return {
        statusCode: httpStatus,
        body: {
          message:
            nextStatus === 'prechecked_pending_agent'
              ? 'Passport MRZ pre-check succeeded. Present your physical passport to an agent at your first cash top-up.'
              : 'Passport MRZ submitted for administrator review.',
          emailVerified: Boolean(updatedUser.emailVerified),
          passportVerified: false,
          kycStatus: updatedUser.kycStatus,
          topUpEligible: false,
          nameMatched,
          verification: serializeVerification(savedVerification),
        },
      };
    });
  } catch (err) {
    if (err.statusCode) {
      throw err;
    }
    const pgErr = getPgError(err);
    if (pgErr?.code === '23505') {
      const constraint = String(pgErr.constraint || '').toLowerCase();
      if (constraint.includes('passport_hash')) {
        throw createKycError('Passport is already registered to another account', 409);
      }
      throw createKycError('Passport verification is already submitted for this account', 409);
    }
    throw err;
  }
}

/**
 * Agent/Admin read: GET /api/agent/kyc/customers/:userId
 */
export async function getAgentCustomerKycDetails(targetUserId, dbClient = db) {
  const parsedTargetUserId = parsePositiveUserId(targetUserId);

  const [customer] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, parsedTargetUserId))
    .limit(1);

  if (!customer) {
    throw createKycError('Customer not found', 404);
  }

  if (customer.role !== 'customer') {
    throw createKycError('Target user is not a customer', 400);
  }

  const [verification] = await dbClient
    .select()
    .from(passportVerifications)
    .where(eq(passportVerifications.userId, parsedTargetUserId))
    .limit(1);

  return {
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      emailVerified: Boolean(customer.emailVerified),
      passportVerified: Boolean(customer.passportVerified),
      kycStatus: customer.kycStatus,
      topUpEligible: isCustomerTopUpKycEligible(customer, verification || null),
    },
    verification: serializeVerification(verification || null),
  };
}

/**
 * Step 2 Agent decision & Admin review:
 * - POST /api/agent/kyc/customers/:userId/decision (mode = 'agent')
 * - POST /api/admin/kyc/customers/:userId/review (mode = 'admin')
 */
export async function reviewCustomerPassportKyc(
  {
    actorUserId,
    actorRole,
    targetUserId,
    decision,
    rejectionReason,
    mode = 'agent',
    body,
  },
  dbClient = db
) {
  const parsedTargetUserId = parsePositiveUserId(targetUserId);
  const payload = body && typeof body === 'object' ? body : {};

  assertNoProhibitedKeys(
    payload,
    PROHIBITED_MANUAL_PASSPORT_KEYS,
    'Manual passport entry is not permitted for agents'
  );

  const resolvedDecision = decision !== undefined ? decision : payload.decision;
  if (resolvedDecision !== 'approve' && resolvedDecision !== 'reject') {
    throw createKycError('Decision must be either "approve" or "reject"', 400);
  }

  const rawReason =
    rejectionReason !== undefined ? rejectionReason : payload.rejectionReason;
  let trimmedReason = null;
  if (resolvedDecision === 'reject') {
    if (typeof rawReason !== 'string' || rawReason.trim() === '') {
      throw createKycError('Rejection reason is required when rejecting passport verification', 400);
    }
    trimmedReason = rawReason.trim();
  }

  if (parsedTargetUserId === actorUserId) {
    throw createKycError('Cannot review your own KYC verification', 400);
  }

  const txResult = await dbClient.transaction(async (tx) => {
    // Deterministic lock order: users first, then passport_verifications
    const [lockedCustomer] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsedTargetUserId))
      .for('update')
      .limit(1);

    if (!lockedCustomer) {
      throw createKycError('Customer not found', 404);
    }

    if (lockedCustomer.role !== 'customer') {
      throw createKycError('Target user is not a customer', 400);
    }

    const [lockedVerification] = await tx
      .select()
      .from(passportVerifications)
      .where(eq(passportVerifications.userId, parsedTargetUserId))
      .for('update')
      .limit(1);

    if (!lockedCustomer.emailVerified || !lockedCustomer.isVerified) {
      throw createKycError('Customer email is not verified', 400);
    }

    if (lockedCustomer.kycStatus === 'unverified_passport' || !lockedVerification) {
      throw createKycError('Customer has not submitted passport pre-check', 400);
    }

    if (lockedCustomer.kycStatus === 'verified') {
      throw createKycError('Customer passport is already verified', 409);
    }

    if (mode === 'agent') {
      if (lockedCustomer.kycStatus === 'passport_rejected') {
        throw createKycError('Customer passport is already rejected', 409);
      }
      if (lockedCustomer.kycStatus === 'pending_admin_review' && actorRole === 'agent') {
        throw createKycError('Pending admin review requires an administrator', 403);
      }
    }

    const now = new Date();
    if (resolvedDecision === 'approve' && new Date(lockedVerification.expiresAt) <= now) {
      throw createKycError('Passport has expired', 400);
    }

    const nextStatus = resolvedDecision === 'approve' ? 'verified' : 'passport_rejected';
    const nextPassportVerified = resolvedDecision === 'approve';
    const nextRejectionReason = resolvedDecision === 'approve' ? null : trimmedReason;

    const [updatedVerification] = await tx
      .update(passportVerifications)
      .set({
        verificationStatus: nextStatus,
        verifiedByAgentId: actorUserId,
        verifiedAt: now,
        rejectionReason: nextRejectionReason,
        updatedAt: now,
      })
      .where(eq(passportVerifications.id, lockedVerification.id))
      .returning();

    const [updatedCustomer] = await tx
      .update(users)
      .set({
        passportVerified: nextPassportVerified,
        kycStatus: nextStatus,
      })
      .where(eq(users.id, lockedCustomer.id))
      .returning();

    return {
      customer: updatedCustomer,
      verification: updatedVerification,
    };
  });

  const notification = sendKycNotification({
    email: txResult.customer.email,
    kycStatus: txResult.customer.kycStatus,
    rejectionReason: txResult.verification.rejectionReason,
  });

  return {
    message:
      resolvedDecision === 'approve'
        ? 'Customer passport verification approved'
        : 'Customer passport verification rejected',
    customer: {
      id: txResult.customer.id,
      name: txResult.customer.name,
      email: txResult.customer.email,
      emailVerified: Boolean(txResult.customer.emailVerified),
      passportVerified: Boolean(txResult.customer.passportVerified),
      kycStatus: txResult.customer.kycStatus,
      topUpEligible: isCustomerTopUpKycEligible(txResult.customer, txResult.verification),
    },
    verification: serializeVerification(txResult.verification),
    notification,
  };
}

/**
 * Admin: GET /api/admin/kyc/reviews?status=...
 */
export async function listAdminKycReviews({ status } = {}, dbClient = db) {
  const resolvedStatus = status === undefined ? 'pending_admin_review' : status;

  if (
    typeof resolvedStatus !== 'string' ||
    !ALLOWED_ADMIN_REVIEW_STATUSES.includes(resolvedStatus)
  ) {
    throw createKycError('Invalid KYC status filter', 400);
  }

  let query = dbClient
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      emailVerified: users.emailVerified,
      passportVerified: users.passportVerified,
      kycStatus: users.kycStatus,
      verification: {
        id: passportVerifications.id,
        userId: passportVerifications.userId,
        maskedHint: passportVerifications.maskedHint,
        issuingCountry: passportVerifications.issuingCountry,
        expiresAt: passportVerifications.expiresAt,
        verificationStatus: passportVerifications.verificationStatus,
        anomalyReason: passportVerifications.anomalyReason,
        verifiedByAgentId: passportVerifications.verifiedByAgentId,
        verifiedAt: passportVerifications.verifiedAt,
        rejectionReason: passportVerifications.rejectionReason,
        updatedAt: passportVerifications.updatedAt,
        createdAt: passportVerifications.createdAt,
      },
    })
    .from(passportVerifications)
    .innerJoin(users, eq(passportVerifications.userId, users.id));

  if (resolvedStatus !== 'all') {
    query = query.where(eq(passportVerifications.verificationStatus, resolvedStatus));
  }

  const rows = await query.orderBy(
    desc(passportVerifications.updatedAt),
    desc(passportVerifications.id)
  );

  return {
    reviews: rows.map((row) => ({
      userId: row.userId,
      name: row.name,
      email: row.email,
      emailVerified: Boolean(row.emailVerified),
      passportVerified: Boolean(row.passportVerified),
      kycStatus: row.kycStatus,
      verification: serializeVerification(row.verification),
    })),
  };
}

/**
 * Agent: GET /api/agent/kyc/pending
 * Lists customers waiting in `prechecked_pending_agent` with masked passport summaries only
 * (zero hash, raw MRZ, passport number, or photos) so Agents can pick a customer in the portal.
 */
export async function listPendingAgentKycCustomers(dbClient = db) {
  const rows = await dbClient
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      status: users.status,
      emailVerified: users.emailVerified,
      passportVerified: users.passportVerified,
      kycStatus: users.kycStatus,
      verification: {
        id: passportVerifications.id,
        userId: passportVerifications.userId,
        maskedHint: passportVerifications.maskedHint,
        issuingCountry: passportVerifications.issuingCountry,
        expiresAt: passportVerifications.expiresAt,
        verificationStatus: passportVerifications.verificationStatus,
        anomalyReason: passportVerifications.anomalyReason,
        verifiedByAgentId: passportVerifications.verifiedByAgentId,
        verifiedAt: passportVerifications.verifiedAt,
        rejectionReason: passportVerifications.rejectionReason,
        updatedAt: passportVerifications.updatedAt,
        createdAt: passportVerifications.createdAt,
      },
    })
    .from(passportVerifications)
    .innerJoin(users, eq(passportVerifications.userId, users.id))
    .where(
      and(
        eq(users.role, 'customer'),
        eq(passportVerifications.verificationStatus, 'prechecked_pending_agent')
      )
    )
    .orderBy(desc(passportVerifications.updatedAt), desc(passportVerifications.id));

  return {
    pendingCustomers: rows.map((row) => ({
      userId: row.userId,
      name: row.name,
      email: row.email,
      status: row.status,
      emailVerified: Boolean(row.emailVerified),
      passportVerified: Boolean(row.passportVerified),
      kycStatus: row.kycStatus,
      verification: serializeVerification(row.verification),
    })),
  };
}

/**
 * Stage 3 Top-Up Eligibility Gate:
 * Used by POST /api/agent/top-ups/check-eligibility and future Option B top-up flows.
 */
export async function assertCustomerTopUpKycEligible(input, dbClient = db) {
  let customerId;
  let customerEmail;

  if (typeof input === 'number' || typeof input === 'string') {
    customerId = input;
  } else if (input && typeof input === 'object') {
    customerId = input.customerId;
    customerEmail = input.customerEmail;
  }

  const hasCustomerId = customerId !== undefined && customerId !== null;
  const hasCustomerEmail = customerEmail !== undefined && customerEmail !== null;

  if (!hasCustomerId && !hasCustomerEmail) {
    throw createKycError('customerId or customerEmail is required', 400);
  }

  const parsedCustomerId = hasCustomerId
    ? parsePositiveUserId(customerId, 'Invalid customerId')
    : null;
  const normalizedCustomerEmail = hasCustomerEmail
    ? normalizeEmail(customerEmail, { requiredMessage: 'Invalid customerEmail' })
    : null;

  let customer = null;

  if (parsedCustomerId !== null && normalizedCustomerEmail !== null) {
    const [byId] = await dbClient
      .select()
      .from(users)
      .where(eq(users.id, parsedCustomerId))
      .limit(1);
    const [byEmail] = await dbClient
      .select()
      .from(users)
      .where(eq(users.email, normalizedCustomerEmail))
      .limit(1);

    if (!byId && !byEmail) {
      throw createKycError('Customer not found', 404);
    }
    if (!byId || !byEmail || byId.id !== byEmail.id) {
      throw createKycError('customerId and customerEmail do not match the same customer', 400);
    }
    customer = byId;
  } else if (parsedCustomerId !== null) {
    const [byId] = await dbClient
      .select()
      .from(users)
      .where(eq(users.id, parsedCustomerId))
      .limit(1);
    if (!byId) {
      throw createKycError('Customer not found', 404);
    }
    customer = byId;
  } else {
    const [byEmail] = await dbClient
      .select()
      .from(users)
      .where(eq(users.email, normalizedCustomerEmail))
      .limit(1);
    if (!byEmail) {
      throw createKycError('Customer not found', 404);
    }
    customer = byEmail;
  }

  if (customer.role !== 'customer') {
    throw createKycError('Target user is not a customer', 400);
  }

  const [verification] = await dbClient
    .select()
    .from(passportVerifications)
    .where(eq(passportVerifications.userId, customer.id))
    .limit(1);

  const buildIneligiblePayload = (message) => ({
    error: message,
    eligible: false,
    kycStatus: customer.kycStatus,
    passportVerified: Boolean(customer.passportVerified),
    emailVerified: Boolean(customer.emailVerified),
  });

  if (customer?.status === 'suspended') {
    throw createKycError(
      'Account is suspended',
      403,
      buildIneligiblePayload('Account is suspended')
    );
  }

  if (!customer.emailVerified || !customer.isVerified) {
    throw createKycError(
      'Customer email is not verified',
      403,
      buildIneligiblePayload('Customer email is not verified')
    );
  }

  if (
    !customer.passportVerified ||
    customer.kycStatus !== 'verified' ||
    !verification ||
    verification.verificationStatus !== 'verified'
  ) {
    throw createKycError(
      'Passport verification is not approved for top-up',
      403,
      buildIneligiblePayload('Passport verification is not approved for top-up')
    );
  }

  if (new Date(verification.expiresAt) <= new Date()) {
    throw createKycError(
      'Customer passport has expired',
      403,
      buildIneligiblePayload('Customer passport has expired')
    );
  }

  return {
    eligible: true,
    customerId: customer.id,
    emailVerified: true,
    passportVerified: true,
    kycStatus: 'verified',
  };
}
