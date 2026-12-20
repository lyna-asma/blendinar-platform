import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  users,
  wallets,
  transactions,
  offices,
  agentProfiles,
  passportVerifications,
  idempotencyKeys,
  refundRequests,
  officeFloatAudits,
  userNotifications,
  riskFlags,
} from '../db/schema.js';
import { ensureWalletInTx } from './wallet.js';
import { extractRawAmountInput, parseWholeDinars } from './validation.js';
import { isOtpExposed } from './otp.js';

export const WALK_IN_PETTY_FLOAT_MAX_DINARS = 20000;
export const WALK_IN_PETTY_FLOAT_MAX_CENTIMES = 2000000; // 20,000 DZD (O-09 Confirmed)
export const REFUND_EXPIRY_HOURS = 72;
export const REFUND_EXPIRY_MS = REFUND_EXPIRY_HOURS * 60 * 60 * 1000; // 72 hours (O-10 Confirmed)
export const REFUND_PRE_EXPIRY_REMINDER_MS = 24 * 60 * 60 * 1000; // 24 hours before 72h cutoff

export const OPEN_REFUND_STATUSES = [
  'locked_refund',
  'scheduled_next_day_pickup',
  'ready_for_pickup',
];

export const PRE_DEPARTURE_REFUND_BANNER =
  'Pre-Departure Cash Refund Notice (0 DZD Fee): Walk-in refunds up to 20,000 DZD are paid immediately at Fixed-Location Offices while petty float lasts; refunds above 20,000 DZD (or when office float is low) schedule next-day office pickup — please request refunds at least 24 hours before departing Algeria.';

function createRefundError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parsePositiveId(rawId, label = 'Invalid ID') {
  const str = String(rawId ?? '').trim();
  if (!/^[1-9]\d*$/.test(str)) {
    throw createRefundError(label, 400);
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed)) {
    throw createRefundError(label, 400);
  }
  return parsed;
}

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function generatePickupCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `RF-${suffix}`;
}

async function emitRefundNotificationInTx(
  tx,
  { userId, category, title, message, referenceId = null }
) {
  const [notif] = await tx
    .insert(userNotifications)
    .values({
      userId,
      category,
      title,
      message,
      referenceId,
      isRead: false,
    })
    .returning();

  if (isOtpExposed()) {
    console.log(`[REFUND NOTIFICATION SIMULATOR] user=${userId} [${category}]: ${message}`);
  }

  return notif;
}

export function serializeRefundRequest(row, office = null) {
  if (!row) return null;
  const amountCentimes = Number(row.amountCentimes);
  return {
    id: row.id,
    customerId: row.customerId,
    officeId: row.officeId,
    office: office
      ? {
          id: office.id,
          name: office.name,
          address: office.address,
          city: office.city ?? null,
          openingHours: office.openingHours,
          contactInfo: office.contactInfo,
        }
      : undefined,
    amountDinars: Math.trunc(amountCentimes / 100),
    amountCentimes,
    customerFeeDinars: 0,
    customerFeeCentimes: 0,
    pickupCode: row.pickupCode,
    cashSourceType: row.cashSourceType,
    status: row.status,
    expiryReminderSent: Boolean(row.expiryReminderSent),
    disputedReason: row.disputedReason ?? null,
    fundedByAdminId: row.fundedByAdminId ?? null,
    fundedAt: toIsoOrNull(row.fundedAt),
    paidByAgentId: row.paidByAgentId ?? null,
    paidAt: toIsoOrNull(row.paidAt),
    cancelledAt: toIsoOrNull(row.cancelledAt),
    expiredAt: toIsoOrNull(row.expiredAt),
    expiresAt: toIsoOrNull(row.expiresAt),
    createdAt: toIsoOrNull(row.createdAt),
    updatedAt: toIsoOrNull(row.updatedAt),
  };
}

/**
 * Unlock a single expired refund inside an atomic transaction (`O-10 Confirmed`: 72-hour auto-expiry).
 */
async function expireSingleRefundIfDue(refundId, referenceNow = new Date(), dbClient = db) {
  return await dbClient.transaction(async (tx) => {
    const [refund] = await tx
      .select()
      .from(refundRequests)
      .where(eq(refundRequests.id, refundId))
      .for('update')
      .limit(1);

    if (!refund || !OPEN_REFUND_STATUSES.includes(refund.status)) {
      return null;
    }

    const expiresAtMs = new Date(refund.expiresAt).getTime();
    if (referenceNow.getTime() <= expiresAtMs) {
      return null;
    }

    const walletInit = await ensureWalletInTx(tx, refund.customerId);
    const [lockedWallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, walletInit.id))
      .for('update')
      .limit(1);

    const amountCentimes = Number(refund.amountCentimes);

    await tx
      .update(wallets)
      .set({
        balance: sql`${wallets.balance} + ${amountCentimes}`,
        lockedRefundBalance: sql`${wallets.lockedRefundBalance} - ${amountCentimes}`,
      })
      .where(eq(wallets.id, lockedWallet.id));

    const [unlockTx] = await tx
      .insert(transactions)
      .values({
        type: 'refund_unlock',
        fromWalletId: null,
        toWalletId: lockedWallet.id,
        amount: amountCentimes,
        feeAmount: 0,
        status: 'completed',
        referenceId: refund.id,
        description: `Cash refund request ${refund.pickupCode} auto-expired after 72h — unlocked to Spendable Balance`,
      })
      .returning();

    const [expiredRow] = await tx
      .update(refundRequests)
      .set({
        status: 'expired',
        expiredAt: referenceNow,
        unlockTransactionId: unlockTx.id,
        updatedAt: referenceNow,
      })
      .where(eq(refundRequests.id, refund.id))
      .returning();

    await emitRefundNotificationInTx(tx, {
      userId: refund.customerId,
      category: 'refund_expired',
      title: 'Cash Refund Request Expired (72h)',
      message: `Your uncollected ${Math.trunc(amountCentimes / 100)} DZD cash refund (${refund.pickupCode}) expired after 72 hours and has been returned to your Spendable Balance.`,
      referenceId: refund.id,
    });

    return expiredRow;
  });
}

/**
 * Sweep uncollected refunds for 72h auto-expiry AND pre-72h expiry reminders (`<= 24h` remaining)
 * (`O-10 Confirmed`, Section 6.10).
 */
export async function sweepAndRemindRefunds(
  { customerId = null, referenceNow = null } = {},
  dbClient = db
) {
  const now = referenceNow ? new Date(referenceNow) : new Date();

  const whereCond =
    customerId !== null
      ? and(
          eq(refundRequests.customerId, Number(customerId)),
          inArray(refundRequests.status, OPEN_REFUND_STATUSES)
        )
      : inArray(refundRequests.status, OPEN_REFUND_STATUSES);

  const openRows = await dbClient
    .select()
    .from(refundRequests)
    .where(whereCond)
    .orderBy(asc(refundRequests.id));

  let expiredCount = 0;
  let remindedCount = 0;

  for (const row of openRows) {
    const expiresAtMs = new Date(row.expiresAt).getTime();
    const remainingMs = expiresAtMs - now.getTime();

    if (remainingMs <= 0) {
      const expired = await expireSingleRefundIfDue(row.id, now, dbClient);
      if (expired) expiredCount += 1;
    } else if (!row.expiryReminderSent && remainingMs <= REFUND_PRE_EXPIRY_REMINDER_MS) {
      await dbClient.transaction(async (tx) => {
        const [lockedRow] = await tx
          .select()
          .from(refundRequests)
          .where(eq(refundRequests.id, row.id))
          .for('update')
          .limit(1);

        if (
          lockedRow &&
          OPEN_REFUND_STATUSES.includes(lockedRow.status) &&
          !lockedRow.expiryReminderSent
        ) {
          await tx
            .update(refundRequests)
            .set({ expiryReminderSent: true, updatedAt: now })
            .where(eq(refundRequests.id, lockedRow.id));

          await emitRefundNotificationInTx(tx, {
            userId: lockedRow.customerId,
            category: 'refund_expiry_reminder',
            title: 'Pre-72h Cash Refund Expiry Reminder',
            message: `Reminder: Your ${Math.trunc(Number(lockedRow.amountCentimes) / 100)} DZD cash refund (${lockedRow.pickupCode}) expires in less than 24 hours. Uncollected refunds automatically unlock back to Spendable Balance at 72h.`,
            referenceId: lockedRow.id,
          });
          remindedCount += 1;
        }
      });
    }
  }

  return {
    expiredCount,
    remindedCount,
    checkedAt: now.toISOString(),
  };
}

/**
 * Task 31: Request a pre-departure cash refund of unused Spendable Balance (`0 DZD` fee)
 * (`POST /api/customer/refunds` — R14, O-09 Confirmed Option 4 Hybrid, O-10 Confirmed).
 * - Immediately & atomically locks funds (`Spendable -> Locked Refund Balance`) under `SELECT ... FOR UPDATE`.
 * - Classifies `<= 20,000 DZD` with available Fixed-Office petty float as `locked_refund` (`office_petty_float`),
 *   and `> 20,000 DZD` or insufficient petty float as `scheduled_next_day_pickup` (`admin_scheduled_funding`).
 */
export async function createRefundRequest(
  {
    customerUserId,
    officeId,
    amountDinars,
    amount,
    body,
    idempotencyKey = null,
    endpoint = 'POST /api/customer/refunds',
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  const parsedCustomerId = parsePositiveId(customerUserId, 'Invalid customer ID');
  const parsedOfficeId = parsePositiveId(
    officeId ?? body?.officeId,
    'Valid Fixed-Location Office (officeId) is required'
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

  let trimmedKey = null;
  if (idempotencyKey !== null && idempotencyKey !== undefined) {
    if (typeof idempotencyKey !== 'string') {
      throw createRefundError('Invalid idempotency key', 400);
    }
    const candidate = idempotencyKey.trim();
    if (candidate.length > 255) {
      throw createRefundError('Invalid idempotency key', 400);
    }
    if (candidate !== '') {
      trimmedKey = candidate;
    }
  }

  const normalizedEndpoint =
    typeof endpoint === 'string' && endpoint.trim() !== ''
      ? endpoint.trim()
      : 'POST /api/customer/refunds';

  const requestHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        officeId: parsedOfficeId,
        amountDinars: validatedAmountDinars,
      })
    )
    .digest('hex');

  return await dbClient.transaction(async (tx) => {
    const [customerUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsedCustomerId))
      .for('share')
      .limit(1);

    if (!customerUser || customerUser.role !== 'customer') {
      throw createRefundError('Customer not found', 404);
    }

    if (customerUser.status === 'suspended') {
      throw createRefundError('Account suspended', 403);
    }

    if (!customerUser.emailVerified || !customerUser.isVerified) {
      throw createRefundError('Customer email is not verified', 403);
    }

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
          throw createRefundError(
            'Idempotency key has already been used with different request parameters',
            409
          );
        }
        return {
          statusCode: existingKey.statusCode,
          body: JSON.parse(existingKey.responseBody),
          replayed: true,
        };
      }
    }

    const [office] = await tx
      .select()
      .from(offices)
      .where(eq(offices.id, parsedOfficeId))
      .for('update')
      .limit(1);

    if (!office) {
      throw createRefundError('Fixed-Location Office not found', 404);
    }

    if (!office.active) {
      throw createRefundError('Selected Fixed-Location Office is currently inactive', 400);
    }

    // Lock customer wallet FOR UPDATE (prevents simultaneous checkout payment + refund lock double-spend!)
    const walletInit = await ensureWalletInTx(tx, parsedCustomerId);
    const [lockedWallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, walletInit.id))
      .for('update')
      .limit(1);

    if (Number(lockedWallet.balance) < amountCentimes) {
      throw createRefundError('Insufficient spendable balance', 400);
    }

    // O-09 Confirmed Option 4 Hybrid classification:
    // <= 20,000 DZD AND office petty float >= amount -> walk-in eligible ('locked_refund' / 'office_petty_float')
    // > 20,000 DZD OR insufficient office petty float -> 'scheduled_next_day_pickup' / 'admin_scheduled_funding'
    const qualifiesWalkInPettyFloat =
      amountCentimes <= WALK_IN_PETTY_FLOAT_MAX_CENTIMES &&
      Number(office.refundPettyFloatBalance) >= amountCentimes;

    const initialStatus = qualifiesWalkInPettyFloat
      ? 'locked_refund'
      : 'scheduled_next_day_pickup';
    const cashSourceType = qualifiesWalkInPettyFloat
      ? 'office_petty_float'
      : 'admin_scheduled_funding';

    // Immediate atomic balance lock: Spendable -= amount, Locked Refund += amount (C_spend + C_locked unchanged!)
    const [updatedWallet] = await tx
      .update(wallets)
      .set({
        balance: sql`${wallets.balance} - ${amountCentimes}`,
        lockedRefundBalance: sql`${wallets.lockedRefundBalance} + ${amountCentimes}`,
      })
      .where(eq(wallets.id, lockedWallet.id))
      .returning();

    if (process.env.NODE_ENV !== 'production' && _testFailureAfterBalanceUpdate) {
      throw new Error('Simulated failure after balance update');
    }

    let pickupCode = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generatePickupCode();
      const [dup] = await tx
        .select({ id: refundRequests.id })
        .from(refundRequests)
        .where(eq(refundRequests.pickupCode, candidate))
        .limit(1);
      if (!dup) {
        pickupCode = candidate;
        break;
      }
    }
    if (!pickupCode) {
      throw createRefundError('Failed to generate unique refund pickup code', 500);
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + REFUND_EXPIRY_MS);

    const [lockTx] = await tx
      .insert(transactions)
      .values({
        type: 'refund_lock',
        fromWalletId: lockedWallet.id,
        toWalletId: null,
        amount: amountCentimes,
        feeAmount: 0,
        status: 'completed',
        description: `Pre-departure cash refund locked (${pickupCode} at ${office.name}, 0 DZD fee)`,
      })
      .returning();

    const [createdRefund] = await tx
      .insert(refundRequests)
      .values({
        customerId: parsedCustomerId,
        officeId: office.id,
        amountCentimes,
        feeAmountCentimes: 0,
        pickupCode,
        cashSourceType,
        status: initialStatus,
        lockTransactionId: lockTx.id,
        expiresAt,
      })
      .returning();

    if (initialStatus === 'locked_refund') {
      await emitRefundNotificationInTx(tx, {
        userId: parsedCustomerId,
        category: 'refund_locked',
        title: 'Walk-In Cash Refund Locked (0 DZD Fee)',
        message: `Your ${validatedAmountDinars} DZD refund (${pickupCode}) is locked and eligible for walk-in cash pickup at ${office.name} within 72 hours (bring your physical passport).`,
        referenceId: createdRefund.id,
      });
    } else {
      await emitRefundNotificationInTx(tx, {
        userId: parsedCustomerId,
        category: 'refund_scheduled',
        title: 'Next-Day Office Cash Refund Scheduled',
        message: `Your ${validatedAmountDinars} DZD refund (${pickupCode}) is scheduled_next_day_pickup at ${office.name}. You will receive a ready_for_pickup alert once Admin funds the office cash batch.`,
        referenceId: createdRefund.id,
      });
    }

    const newSpendableCentimes = Number(updatedWallet.balance);
    const newLockedCentimes = Number(updatedWallet.lockedRefundBalance);

    const responseBody = {
      message:
        initialStatus === 'locked_refund'
          ? 'Cash refund locked — eligible for walk-in pickup at Fixed-Location Office'
          : 'Cash refund locked and scheduled for next-day Fixed-Office pickup',
      refund: serializeRefundRequest(createdRefund, office),
      spendableBalanceDinars: Math.trunc(newSpendableCentimes / 100),
      spendableBalanceCentimes: newSpendableCentimes,
      lockedRefundBalanceDinars: Math.trunc(newLockedCentimes / 100),
      lockedRefundBalanceCentimes: newLockedCentimes,
      preDepartureBanner: PRE_DEPARTURE_REFUND_BANNER,
    };

    if (trimmedKey) {
      await tx.insert(idempotencyKeys).values({
        key: trimmedKey,
        userId: parsedCustomerId,
        endpoint: normalizedEndpoint,
        requestHash,
        statusCode: 201,
        responseBody: JSON.stringify(responseBody),
      });
    }

    return {
      statusCode: 201,
      body: responseBody,
      replayed: false,
    };
  });
}

/**
 * Task 31: Customer self-cancellation of an uncollected refund (`POST /api/customer/refunds/:refundId/cancel` — O-10 Confirmed).
 * Atomically unlocks funds from `Locked Refund Balance` back to `Spendable Balance` and prevents cancel-vs-payout races!
 */
export async function cancelRefundRequest(
  {
    customerUserId,
    refundId,
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  const parsedCustomerId = parsePositiveId(customerUserId, 'Invalid customer ID');
  const parsedRefundId = parsePositiveId(refundId, 'Invalid refund ID');

  let expiredRowId = null;

  try {
    return await dbClient.transaction(async (tx) => {
      const [customerUser] = await tx
        .select()
        .from(users)
        .where(eq(users.id, parsedCustomerId))
        .for('share')
        .limit(1);

      if (!customerUser) {
        throw createRefundError('Customer not found', 404);
      }
      if (customerUser.status === 'suspended') {
        throw createRefundError('Account suspended', 403);
      }

      const [refund] = await tx
        .select()
        .from(refundRequests)
        .where(eq(refundRequests.id, parsedRefundId))
        .for('update')
        .limit(1);

      if (!refund) {
        throw createRefundError('Refund request not found', 404);
      }

      if (refund.customerId !== parsedCustomerId) {
        throw createRefundError('Access denied: refund belongs to another customer', 403);
      }

      if (!OPEN_REFUND_STATUSES.includes(refund.status)) {
        throw createRefundError(
          `Refund request cannot be cancelled from status "${refund.status}"`,
          409
        );
      }

      const now = new Date();
      if (now.getTime() > new Date(refund.expiresAt).getTime()) {
        expiredRowId = refund.id;
        throw createRefundError(
          'Refund request has already expired after 72 hours (funds returned to Spendable Balance)',
          400
        );
      }

      const walletInit = await ensureWalletInTx(tx, parsedCustomerId);
      const [lockedWallet] = await tx
        .select()
        .from(wallets)
        .where(eq(wallets.id, walletInit.id))
        .for('update')
        .limit(1);

      const amountCentimes = Number(refund.amountCentimes);

      const [updatedWallet] = await tx
        .update(wallets)
        .set({
          balance: sql`${wallets.balance} + ${amountCentimes}`,
          lockedRefundBalance: sql`${wallets.lockedRefundBalance} - ${amountCentimes}`,
        })
        .where(eq(wallets.id, lockedWallet.id))
        .returning();

      if (process.env.NODE_ENV !== 'production' && _testFailureAfterBalanceUpdate) {
        throw new Error('Simulated failure after balance update');
      }

      const [unlockTx] = await tx
        .insert(transactions)
        .values({
          type: 'refund_unlock',
          fromWalletId: null,
          toWalletId: lockedWallet.id,
          amount: amountCentimes,
          feeAmount: 0,
          status: 'completed',
          referenceId: refund.id,
          description: `Customer cancelled cash refund ${refund.pickupCode} — unlocked to Spendable Balance`,
        })
        .returning();

      const [cancelledRow] = await tx
        .update(refundRequests)
        .set({
          status: 'cancelled',
          cancelledAt: now,
          unlockTransactionId: unlockTx.id,
          updatedAt: now,
        })
        .where(eq(refundRequests.id, refund.id))
        .returning();

      const newSpendableCentimes = Number(updatedWallet.balance);
      const newLockedCentimes = Number(updatedWallet.lockedRefundBalance);

      return {
        message: 'Cash refund request cancelled and funds unlocked to Spendable Balance',
        refund: serializeRefundRequest(cancelledRow),
        spendableBalanceDinars: Math.trunc(newSpendableCentimes / 100),
        spendableBalanceCentimes: newSpendableCentimes,
        lockedRefundBalanceDinars: Math.trunc(newLockedCentimes / 100),
        lockedRefundBalanceCentimes: newLockedCentimes,
      };
    });
  } catch (err) {
    if (expiredRowId !== null) {
      await expireSingleRefundIfDue(expiredRowId, new Date(), dbClient);
    }
    throw err;
  }
}

/**
 * Customer: List own refund requests (lazily sweeping 72h expiry & pre-72h reminders) + Pre-Departure Banner
 * (`GET /api/customer/refunds`)
 */
export async function getCustomerRefunds({ customerUserId }, dbClient = db) {
  const parsedCustomerId = parsePositiveId(customerUserId, 'Invalid customer ID');
  await sweepAndRemindRefunds({ customerId: parsedCustomerId }, dbClient);

  const rows = await dbClient
    .select({
      refund: refundRequests,
      office: offices,
    })
    .from(refundRequests)
    .innerJoin(offices, eq(refundRequests.officeId, offices.id))
    .where(eq(refundRequests.customerId, parsedCustomerId))
    .orderBy(desc(refundRequests.createdAt), desc(refundRequests.id));

  const [wallet] = await dbClient
    .select()
    .from(wallets)
    .where(eq(wallets.userId, parsedCustomerId))
    .limit(1);

  const spendableCentimes = wallet ? Number(wallet.balance) : 0;
  const lockedCentimes = wallet ? Number(wallet.lockedRefundBalance) : 0;

  return {
    preDepartureBanner: PRE_DEPARTURE_REFUND_BANNER,
    spendableBalanceDinars: Math.trunc(spendableCentimes / 100),
    spendableBalanceCentimes: spendableCentimes,
    lockedRefundBalanceDinars: Math.trunc(lockedCentimes / 100),
    lockedRefundBalanceCentimes: lockedCentimes,
    refunds: rows.map(({ refund, office }) => serializeRefundRequest(refund, office)),
  };
}

/**
 * Customer: Retrieve in-app bell/feed notifications (`GET /api/customer/notifications` — Section 6.10)
 */
export async function getCustomerNotifications({ customerUserId }, dbClient = db) {
  const parsedCustomerId = parsePositiveId(customerUserId, 'Invalid customer ID');
  await sweepAndRemindRefunds({ customerId: parsedCustomerId }, dbClient);

  const rows = await dbClient
    .select()
    .from(userNotifications)
    .where(eq(userNotifications.userId, parsedCustomerId))
    .orderBy(desc(userNotifications.createdAt), desc(userNotifications.id));

  return {
    notifications: rows.map((n) => ({
      id: n.id,
      userId: n.userId,
      category: n.category,
      title: n.title,
      message: n.message,
      referenceId: n.referenceId ?? null,
      isRead: Boolean(n.isRead),
      createdAt: toIsoOrNull(n.createdAt),
    })),
  };
}

/**
 * Customer: Mark one or all notifications as read (`POST /api/customer/notifications/read`)
 */
export async function markCustomerNotificationsRead(
  { customerUserId, notificationIds } = {},
  dbClient = db
) {
  const parsedCustomerId = parsePositiveId(customerUserId, 'Invalid customer ID');

  let updatedRows;
  if (Array.isArray(notificationIds) && notificationIds.length > 0) {
    const validIds = notificationIds.map((id) => parsePositiveId(id, 'Invalid notification ID'));
    updatedRows = await dbClient
      .update(userNotifications)
      .set({ isRead: true })
      .where(
        and(
          eq(userNotifications.userId, parsedCustomerId),
          inArray(userNotifications.id, validIds)
        )
      )
      .returning({ id: userNotifications.id });
  } else {
    updatedRows = await dbClient
      .update(userNotifications)
      .set({ isRead: true })
      .where(
        and(
          eq(userNotifications.userId, parsedCustomerId),
          eq(userNotifications.isRead, false)
        )
      )
      .returning({ id: userNotifications.id });
  }

  return {
    markedCount: updatedRows.length,
    updatedIds: updatedRows.map((r) => r.id),
  };
}

/**
 * Agent/Admin: List open cash refund requests for the Agent's Fixed Office (`GET /api/agent/refunds`)
 */
export async function listAgentRefunds({ actorUserId, actorRole, status } = {}, dbClient = db) {
  if (actorRole !== 'agent' && actorRole !== 'admin') {
    throw createRefundError('Insufficient permissions', 403);
  }
  const parsedActorId = parsePositiveId(actorUserId, 'Invalid actor ID');

  let officeIdFilter = null;
  if (actorRole === 'agent') {
    const [agentProfile] = await dbClient
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, parsedActorId))
      .limit(1);

    if (!agentProfile || !agentProfile.active) {
      throw createRefundError('Active agent profile required', 403);
    }
    if (agentProfile.agentType !== 'fixed_office' || !agentProfile.officeId) {
      return { officeId: null, refunds: [] };
    }
    officeIdFilter = agentProfile.officeId;
  }

  const conditions = [];
  if (officeIdFilter !== null) {
    conditions.push(eq(refundRequests.officeId, officeIdFilter));
  }
  if (typeof status === 'string' && status.trim() !== '' && status !== 'all') {
    const allowedStatuses = [
      'locked_refund',
      'scheduled_next_day_pickup',
      'ready_for_pickup',
      'paid',
      'cancelled',
      'expired',
      'disputed',
    ];
    if (!allowedStatuses.includes(status)) {
      throw createRefundError('Invalid refund status filter', 400);
    }
    conditions.push(eq(refundRequests.status, status));
  } else {
    conditions.push(inArray(refundRequests.status, OPEN_REFUND_STATUSES));
  }

  const rows = await dbClient
    .select({
      refund: refundRequests,
      office: offices,
      customer: {
        id: users.id,
        name: users.name,
        email: users.email,
        passportVerified: users.passportVerified,
        kycStatus: users.kycStatus,
      },
      passport: {
        maskedHint: passportVerifications.maskedHint,
        issuingCountry: passportVerifications.issuingCountry,
        expiresAt: passportVerifications.expiresAt,
      },
    })
    .from(refundRequests)
    .innerJoin(offices, eq(refundRequests.officeId, offices.id))
    .innerJoin(users, eq(refundRequests.customerId, users.id))
    .leftJoin(passportVerifications, eq(passportVerifications.userId, users.id))
    .where(and(...conditions))
    .orderBy(asc(refundRequests.expiresAt), asc(refundRequests.id));

  return {
    officeId: officeIdFilter,
    refunds: rows.map(({ refund, office, customer, passport }) => ({
      ...serializeRefundRequest(refund, office),
      customer,
      passportSummary: passport
        ? {
            maskedHint: passport.maskedHint,
            issuingCountry: passport.issuingCountry,
            expiresAt: toIsoOrNull(passport.expiresAt),
          }
        : null,
    })),
  };
}

/**
 * Task 32: Admin funds/replenishes a Fixed-Location Office's petty-cash refund float (`O-09 Confirmed`)
 * (`POST /api/admin/offices/:officeId/refund-float`)
 */
export async function fundOfficeRefundPettyFloat(
  { adminUserId, officeId, amountDinars, amount, body, notes },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const parsedOfficeId = parsePositiveId(officeId, 'Invalid office ID');

  const { hasValue, rawAmount } = extractRawAmountInput({
    amountDinars,
    amount,
    body,
  });
  const validatedDinars = parseWholeDinars(rawAmount, {
    hasValue,
    fieldLabel: 'amountDinars',
  });
  const amountCentimes = validatedDinars * 100;

  return await dbClient.transaction(async (tx) => {
    const [office] = await tx
      .select()
      .from(offices)
      .where(eq(offices.id, parsedOfficeId))
      .for('update')
      .limit(1);

    if (!office) {
      throw createRefundError('Fixed-Location Office not found', 404);
    }

    const [updatedOffice] = await tx
      .update(offices)
      .set({
        refundPettyFloatBalance: sql`${offices.refundPettyFloatBalance} + ${amountCentimes}`,
        updatedAt: new Date(),
      })
      .where(eq(offices.id, office.id))
      .returning();

    const [audit] = await tx
      .insert(officeFloatAudits)
      .values({
        officeId: office.id,
        adminId: parsedAdminId,
        eventType: 'admin_petty_float_fund',
        amountCentimes,
        notes:
          typeof notes === 'string' && notes.trim() !== ''
            ? notes.trim()
            : `Admin replenished Fixed-Office petty-cash refund float (+${validatedDinars} DZD)`,
      })
      .returning();

    const newFloatCentimes = Number(updatedOffice.refundPettyFloatBalance);

    return {
      message: `Fixed-Office petty-cash refund float replenished (+${validatedDinars} DZD)`,
      office: {
        id: updatedOffice.id,
        name: updatedOffice.name,
        refundPettyFloatDinars: Math.trunc(newFloatCentimes / 100),
        refundPettyFloatCentimes: newFloatCentimes,
      },
      audit: {
        id: audit.id,
        eventType: audit.eventType,
        amountDinars: validatedDinars,
        amountCentimes,
        createdAt: toIsoOrNull(audit.createdAt),
      },
    };
  });
}

/**
 * Task 32: Admin funds a scheduled next-day office refund (`scheduled_next_day_pickup -> ready_for_pickup`),
 * emitting the customer `ready_for_pickup at [Fixed Office]` notification (`O-09 Confirmed`)
 * (`POST /api/admin/refunds/:refundId/fund`).
 */
export async function fundScheduledRefundPickup(
  { adminUserId, refundId, notes = null },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const parsedRefundId = parsePositiveId(refundId, 'Invalid refund ID');

  let expiredRowId = null;

  try {
    return await dbClient.transaction(async (tx) => {
      const [refund] = await tx
        .select()
        .from(refundRequests)
        .where(eq(refundRequests.id, parsedRefundId))
        .for('update')
        .limit(1);

      if (!refund) {
        throw createRefundError('Refund request not found', 404);
      }

      const now = new Date();
      if (
        OPEN_REFUND_STATUSES.includes(refund.status) &&
        now.getTime() > new Date(refund.expiresAt).getTime()
      ) {
        expiredRowId = refund.id;
        throw createRefundError('Refund request has expired (72h window elapsed)', 400);
      }

      if (
        refund.status !== 'scheduled_next_day_pickup' &&
        refund.status !== 'locked_refund'
      ) {
        throw createRefundError(
          `Refund request cannot be funded from status "${refund.status}"`,
          409
        );
      }

      const [office] = await tx
        .select()
        .from(offices)
        .where(eq(offices.id, refund.officeId))
        .for('update')
        .limit(1);

      if (!office) {
        throw createRefundError('Fixed-Location Office not found', 404);
      }

      const amountCentimes = Number(refund.amountCentimes);
      const amountDinars = Math.trunc(amountCentimes / 100);

      const [updatedRefund] = await tx
        .update(refundRequests)
        .set({
          status: 'ready_for_pickup',
          cashSourceType: 'admin_scheduled_funding',
          fundedByAdminId: parsedAdminId,
          fundedAt: now,
          updatedAt: now,
        })
        .where(eq(refundRequests.id, refund.id))
        .returning();

      await tx.insert(officeFloatAudits).values({
        officeId: office.id,
        adminId: parsedAdminId,
        refundRequestId: refund.id,
        eventType: 'admin_scheduled_refund_fund',
        amountCentimes,
        notes:
          typeof notes === 'string' && notes.trim() !== ''
            ? notes.trim()
            : `Admin funded scheduled cash refund ${refund.pickupCode} at ${office.name}`,
      });

      const notification = await emitRefundNotificationInTx(tx, {
        userId: refund.customerId,
        category: 'refund_ready_for_pickup',
        title: `Ready for Pickup at ${office.name}`,
        message: `Your ${amountDinars} DZD cash refund (${refund.pickupCode}) is ready_for_pickup at ${office.name}. Bring your physical passport before ${toIsoOrNull(refund.expiresAt)}.`,
        referenceId: refund.id,
      });

      return {
        message: `Scheduled refund funded — now ready_for_pickup at ${office.name}`,
        refund: serializeRefundRequest(updatedRefund, office),
        notification: {
          id: notification.id,
          category: notification.category,
          title: notification.title,
          message: notification.message,
        },
      };
    });
  } catch (err) {
    if (expiredRowId !== null) {
      await expireSingleRefundIfDue(expiredRowId, new Date(), dbClient);
    }
    throw err;
  }
}

/**
 * Task 32: Agent inspects a customer's refund request + masked passport summary side-by-side (`GET /api/agent/refunds/:identifier`)
 */
export async function inspectRefundForAgent(
  { actorUserId, actorRole, identifier },
  dbClient = db
) {
  if (actorRole !== 'agent' && actorRole !== 'admin') {
    throw createRefundError('Insufficient permissions', 403);
  }

  if (typeof identifier !== 'string' || identifier.trim() === '') {
    throw createRefundError('Refund identifier is required', 400);
  }
  const trimmed = identifier.trim();

  const whereClause = /^[1-9]\d*$/.test(trimmed)
    ? eq(refundRequests.id, Number(trimmed))
    : eq(refundRequests.pickupCode, trimmed.toUpperCase());

  const [found] = await dbClient
    .select()
    .from(refundRequests)
    .where(whereClause)
    .limit(1);

  if (!found) {
    throw createRefundError('Refund request not found', 404);
  }

  if (
    OPEN_REFUND_STATUSES.includes(found.status) &&
    new Date().getTime() > new Date(found.expiresAt).getTime()
  ) {
    await expireSingleRefundIfDue(found.id, new Date(), dbClient);
  }

  const [refreshed] = await dbClient
    .select()
    .from(refundRequests)
    .where(eq(refundRequests.id, found.id))
    .limit(1);

  const [customer] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, refreshed.customerId))
    .limit(1);

  const [passport] = await dbClient
    .select()
    .from(passportVerifications)
    .where(eq(passportVerifications.userId, refreshed.customerId))
    .limit(1);

  const [office] = await dbClient
    .select()
    .from(offices)
    .where(eq(offices.id, refreshed.officeId))
    .limit(1);

  if (actorRole === 'agent') {
    const [agentProfile] = await dbClient
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, Number(actorUserId)))
      .limit(1);

    if (
      !agentProfile ||
      !agentProfile.active ||
      agentProfile.agentType !== 'fixed_office' ||
      agentProfile.officeId !== refreshed.officeId
    ) {
      throw createRefundError(
        'Access denied: only active Fixed-Office agents assigned to the designated office can inspect/disburse this refund',
        403
      );
    }
  }

  return {
    refund: serializeRefundRequest(refreshed, office),
    officePettyFloatDinars: office ? Math.trunc(Number(office.refundPettyFloatBalance) / 100) : 0,
    customer: customer
      ? {
          id: customer.id,
          name: customer.name,
          email: customer.email,
          status: customer.status,
          passportVerified: Boolean(customer.passportVerified),
          kycStatus: customer.kycStatus,
          passportSummary: passport
            ? {
                maskedHint: passport.maskedHint,
                issuingCountry: passport.issuingCountry,
                expiresAt: toIsoOrNull(passport.expiresAt),
                verificationStatus: passport.verificationStatus,
              }
            : null,
        }
      : null,
  };
}

/**
 * Task 32: Fixed-Office Agent verifies tourist passport + active (< 72h) refund request and disburses physical cash (`status: paid`)
 * (`POST /api/agent/refunds/:refundId/pay` — R14, Check 31, O-09 Confirmed, O-10 Confirmed).
 */
export async function disburseCashRefund(
  {
    actorUserId,
    actorRole,
    refundId,
    pickupCode,
    notes = null,
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  if (actorRole !== 'agent' && actorRole !== 'admin') {
    throw createRefundError('Insufficient permissions', 403);
  }

  const parsedActorId = parsePositiveId(actorUserId, 'Invalid actor ID');
  const parsedRefundId = parsePositiveId(refundId, 'Invalid refund ID');

  let expiredRowId = null;

  try {
    return await dbClient.transaction(async (tx) => {
      const [actorUser] = await tx
        .select()
        .from(users)
        .where(eq(users.id, parsedActorId))
        .for('share')
        .limit(1);

      if (!actorUser || actorUser.status === 'suspended') {
        throw createRefundError('Account suspended', 403);
      }

      const [refund] = await tx
        .select()
        .from(refundRequests)
        .where(eq(refundRequests.id, parsedRefundId))
        .for('update')
        .limit(1);

      if (!refund) {
        throw createRefundError('Refund request not found', 404);
      }

      if (actorRole === 'agent') {
        const [agentProfile] = await tx
          .select()
          .from(agentProfiles)
          .where(eq(agentProfiles.userId, parsedActorId))
          .limit(1);

        if (
          !agentProfile ||
          !agentProfile.active ||
          agentProfile.agentType !== 'fixed_office' ||
          agentProfile.officeId !== refund.officeId
        ) {
          throw createRefundError(
            'Only an active Fixed-Office agent assigned to the designated office can pay this cash refund',
            403
          );
        }
      }

      // Check 72h expiry strictly inside the row lock!
      const now = new Date();
      if (
        OPEN_REFUND_STATUSES.includes(refund.status) &&
        now.getTime() > new Date(refund.expiresAt).getTime()
      ) {
        expiredRowId = refund.id;
        throw createRefundError('Refund request has expired (72h window elapsed)', 400);
      }

      if (refund.status === 'scheduled_next_day_pickup') {
        throw createRefundError(
          'Scheduled next-day refund is not yet ready_for_pickup (awaiting Admin office funding)',
          400
        );
      }

      if (refund.status !== 'locked_refund' && refund.status !== 'ready_for_pickup') {
        throw createRefundError(
          `Refund request cannot be paid from status "${refund.status}"`,
          409
        );
      }

      if (pickupCode !== undefined && pickupCode !== null && pickupCode !== '') {
        if (
          typeof pickupCode !== 'string' ||
          pickupCode.trim().toUpperCase() !== refund.pickupCode
        ) {
          throw createRefundError('Invalid refund pickup code', 400);
        }
      }

      // Verify customer account & physical passport KYC eligibility
      const [customerUser] = await tx
        .select()
        .from(users)
        .where(eq(users.id, refund.customerId))
        .for('share')
        .limit(1);

      if (!customerUser) {
        throw createRefundError('Customer not found', 404);
      }
      if (customerUser.status === 'suspended') {
        throw createRefundError(
          'Customer account is suspended — locked refund held for Admin review',
          403
        );
      }
      if (!customerUser.passportVerified || customerUser.kycStatus !== 'verified') {
        throw createRefundError(
          'Verified physical passport is required before cash refund disbursement',
          403
        );
      }

      const [passportRow] = await tx
        .select()
        .from(passportVerifications)
        .where(eq(passportVerifications.userId, customerUser.id))
        .limit(1);
      if (!passportRow || now.getTime() > new Date(passportRow.expiresAt).getTime()) {
        throw createRefundError('Customer passport has expired', 403);
      }

      // Lock customer wallet & designated Fixed Office
      const walletInit = await ensureWalletInTx(tx, customerUser.id);
      const [lockedWallet] = await tx
        .select()
        .from(wallets)
        .where(eq(wallets.id, walletInit.id))
        .for('update')
        .limit(1);

      const [lockedOffice] = await tx
        .select()
        .from(offices)
        .where(eq(offices.id, refund.officeId))
        .for('update')
        .limit(1);

      if (!lockedOffice || !lockedOffice.active) {
        throw createRefundError('Designated Fixed-Location Office is inactive', 400);
      }

      const amountCentimes = Number(refund.amountCentimes);
      if (Number(lockedWallet.lockedRefundBalance) < amountCentimes) {
        throw createRefundError('Insufficient locked refund balance', 400);
      }

      let updatedOffice = lockedOffice;
      let floatAuditType = 'scheduled_refund_payout';

      // Path A: Walk-in Fixed-Office petty float (status === 'locked_refund')
      if (refund.status === 'locked_refund') {
        if (Number(lockedOffice.refundPettyFloatBalance) < amountCentimes) {
          throw createRefundError(
            'Insufficient Fixed-Office petty-cash refund float (Admin funding required)',
            400
          );
        }

        [updatedOffice] = await tx
          .update(offices)
          .set({
            refundPettyFloatBalance: sql`${offices.refundPettyFloatBalance} - ${amountCentimes}`,
            updatedAt: now,
          })
          .where(eq(offices.id, lockedOffice.id))
          .returning();

        floatAuditType = 'walk_in_petty_float_payout';
      }

      // Clear customer Locked Refund Balance -> 0 (for this refund) and increment R_paid via status='paid'
      const [updatedWallet] = await tx
        .update(wallets)
        .set({
          lockedRefundBalance: sql`${wallets.lockedRefundBalance} - ${amountCentimes}`,
        })
        .where(eq(wallets.id, lockedWallet.id))
        .returning();

      if (process.env.NODE_ENV !== 'production' && _testFailureAfterBalanceUpdate) {
        throw new Error('Simulated failure after balance update');
      }

      const [payoutTx] = await tx
        .insert(transactions)
        .values({
          type: 'refund_payout',
          fromWalletId: lockedWallet.id,
          toWalletId: null,
          amount: amountCentimes,
          feeAmount: 0,
          status: 'completed',
          referenceId: refund.id,
          description: `Cash refund ${refund.pickupCode} paid in physical DZD at ${lockedOffice.name} (0 DZD fee)`,
        })
        .returning();

      await tx.insert(officeFloatAudits).values({
        officeId: lockedOffice.id,
        agentId: actorRole === 'agent' ? parsedActorId : null,
        adminId: actorRole === 'admin' ? parsedActorId : null,
        refundRequestId: refund.id,
        eventType: floatAuditType,
        amountCentimes,
        notes:
          typeof notes === 'string' && notes.trim() !== ''
            ? notes.trim()
            : `Disbursed ${Math.trunc(amountCentimes / 100)} DZD cash refund (${refund.pickupCode})`,
      });

      const [paidRefund] = await tx
        .update(refundRequests)
        .set({
          status: 'paid',
          paidByAgentId: parsedActorId,
          paidAt: now,
          payoutTransactionId: payoutTx.id,
          updatedAt: now,
        })
        .where(eq(refundRequests.id, refund.id))
        .returning();

      await emitRefundNotificationInTx(tx, {
        userId: customerUser.id,
        category: 'refund_paid',
        title: 'Cash Refund Paid',
        message: `Your ${Math.trunc(amountCentimes / 100)} DZD cash refund (${refund.pickupCode}) has been paid at ${lockedOffice.name}.`,
        referenceId: refund.id,
      });

      return {
        message: 'Cash refund paid successfully',
        refund: serializeRefundRequest(paidRefund, updatedOffice),
        officePettyFloatDinars: Math.trunc(Number(updatedOffice.refundPettyFloatBalance) / 100),
        officePettyFloatCentimes: Number(updatedOffice.refundPettyFloatBalance),
        customerLockedRefundBalanceDinars: Math.trunc(
          Number(updatedWallet.lockedRefundBalance) / 100
        ),
        customerLockedRefundBalanceCentimes: Number(updatedWallet.lockedRefundBalance),
      };
    });
  } catch (err) {
    if (expiredRowId !== null) {
      await expireSingleRefundIfDue(expiredRowId, new Date(), dbClient);
    }
    throw err;
  }
}

/**
 * Task 32: Escalate a disputed cash-handover claim to Admin review (`O-10 Confirmed`)
 * without auto-banning or deleting ledger history (`POST /api/customer/refunds/:refundId/dispute` or Admin/Agent).
 */
export async function escalateRefundDispute(
  { actorUserId, actorRole, refundId, reason },
  dbClient = db
) {
  const parsedActorId = parsePositiveId(actorUserId, 'Invalid user ID');
  const parsedRefundId = parsePositiveId(refundId, 'Invalid refund ID');

  if (typeof reason !== 'string' || reason.trim() === '') {
    throw createRefundError('Dispute reason is required', 400);
  }
  const trimmedReason = reason.trim();

  return await dbClient.transaction(async (tx) => {
    const [refund] = await tx
      .select()
      .from(refundRequests)
      .where(eq(refundRequests.id, parsedRefundId))
      .for('update')
      .limit(1);

    if (!refund) {
      throw createRefundError('Refund request not found', 404);
    }

    if (actorRole === 'customer' && refund.customerId !== parsedActorId) {
      throw createRefundError('Access denied: refund belongs to another customer', 403);
    }

    if (refund.status === 'cancelled' || refund.status === 'expired') {
      throw createRefundError(
        `Cannot dispute a refund in status "${refund.status}"`,
        409
      );
    }

    const [disputedRefund] = await tx
      .update(refundRequests)
      .set({
        status: 'disputed',
        disputedReason: trimmedReason,
        updatedAt: new Date(),
      })
      .where(eq(refundRequests.id, refund.id))
      .returning();

    const [flag] = await tx
      .insert(riskFlags)
      .values({
        flagType: 'refund_dispute',
        severity: 'high',
        agentId: refund.paidByAgentId ?? null,
        message: `Refund dispute raised on ${refund.pickupCode} (${Math.trunc(Number(refund.amountCentimes) / 100)} DZD): ${trimmedReason}`,
        informationalOnly: true,
      })
      .returning();

    await emitRefundNotificationInTx(tx, {
      userId: refund.customerId,
      category: 'refund_disputed',
      title: 'Cash Refund Escalated to Admin Review',
      message: `Your cash refund (${refund.pickupCode}) has been escalated to Blendinar Admin review. All ledger history and balances remain preserved.`,
      referenceId: refund.id,
    });

    return {
      message: 'Refund escalated to Administrator review (informational flag raised; zero auto-ban)',
      refund: serializeRefundRequest(disputedRefund),
      riskFlag: {
        id: flag.id,
        flagType: flag.flagType,
        informationalOnly: flag.informationalOnly,
      },
    };
  });
}

/**
 * Admin: List all customer refund requests (`GET /api/admin/refunds`)
 */
export async function listAdminRefunds({ status } = {}, dbClient = db) {
  await sweepAndRemindRefunds({}, dbClient);

  const rows = await dbClient
    .select({
      refund: refundRequests,
      office: offices,
    })
    .from(refundRequests)
    .innerJoin(offices, eq(refundRequests.officeId, offices.id))
    .orderBy(desc(refundRequests.createdAt), desc(refundRequests.id));

  const filtered =
    status !== undefined
      ? rows.filter(({ refund }) => refund.status === status)
      : rows;

  return {
    refunds: filtered.map(({ refund, office }) => serializeRefundRequest(refund, office)),
  };
}
