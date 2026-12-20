import { eq, asc, desc, and, ilike, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, accountStatusAudits } from '../db/schema.js';
import { getCustomerBalance, getCustomerLockedRefundBalance } from './wallet.js';
import { getCustomerPendingTopUpsSummary } from './topup.js';

export const SUSPENSION_NOTICE =
  'Account suspended (Read-Only Mode). Existing balances and transaction history are preserved; financial and state-changing actions are disabled pending Admin review.';
export const APPEAL_NOTICE =
  'Contact Blendinar support to appeal. Your funds are preserved and are never deleted or confiscated.';
export const IN_FLIGHT_HOLD_NOTICE =
  'Any pending top-ups or locked refunds remain held for Administrator review.';
export const DEFAULT_REACTIVATION_REASON = 'Reactivated by administrator after review';

function statusError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function parseUserIdParam(raw) {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
    throw statusError('Invalid user ID', 400);
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) {
    throw statusError('Invalid user ID', 400);
  }
  return id;
}

function iso(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function statusSummary(user) {
  return {
    id: user.id,
    role: user.role,
    status: user.status,
    suspendedAt: iso(user.suspendedAt),
    suspendedReason: user.suspendedReason ?? null,
    suspendedBy: user.suspendedBy ?? null,
  };
}

function auditView(a) {
  return {
    id: a.id,
    targetUserId: a.targetUserId,
    adminUserId: a.adminUserId,
    previousStatus: a.previousStatus,
    newStatus: a.newStatus,
    reason: a.reason,
    inFlightHeldForReview: a.inFlightHeldForReview,
    createdAt: iso(a.createdAt),
  };
}

export async function suspendUser({ adminUserId, targetUserId, reason }, dbClient = db) {
  const id = parseUserIdParam(String(targetUserId));
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw statusError('Suspension reason is required', 400);
  }
  const trimmedReason = reason.trim();
  if (id === adminUserId) {
    throw statusError('Administrators cannot suspend themselves', 400);
  }

  return dbClient.transaction(async (tx) => {
    const [target] = await tx.select().from(users).where(eq(users.id, id)).for('update');
    if (!target) throw statusError('User not found', 404);
    if (target.role === 'admin') {
      throw statusError('Administrator accounts cannot be suspended', 400);
    }
    if (target.status === 'suspended') {
      throw statusError('Account is already suspended', 409);
    }

    const [updated] = await tx
      .update(users)
      .set({
        status: 'suspended',
        suspendedAt: sql`now()`,
        suspendedReason: trimmedReason,
        suspendedBy: adminUserId,
      })
      .where(eq(users.id, id))
      .returning();

    const [audit] = await tx
      .insert(accountStatusAudits)
      .values({
        targetUserId: id,
        adminUserId,
        previousStatus: 'active',
        newStatus: 'suspended',
        reason: trimmedReason,
        inFlightHeldForReview: true,
      })
      .returning();

    return {
      message: 'User account suspended',
      user: statusSummary(updated),
      audit: auditView(audit),
      inFlightHeldForReview: true,
    };
  });
}

export async function reactivateUser({ adminUserId, targetUserId, reason }, dbClient = db) {
  const id = parseUserIdParam(String(targetUserId));
  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    throw statusError('Reason must be a string', 400);
  }
  const trimmedReason =
    typeof reason === 'string' && reason.trim() !== ''
      ? reason.trim()
      : DEFAULT_REACTIVATION_REASON;

  return dbClient.transaction(async (tx) => {
    const [target] = await tx.select().from(users).where(eq(users.id, id)).for('update');
    if (!target) throw statusError('User not found', 404);
    if (target.status !== 'suspended') {
      throw statusError('Account is not currently suspended', 409);
    }

    const [updated] = await tx
      .update(users)
      .set({ status: 'active', suspendedAt: null, suspendedReason: null, suspendedBy: null })
      .where(eq(users.id, id))
      .returning();

    const [audit] = await tx
      .insert(accountStatusAudits)
      .values({
        targetUserId: id,
        adminUserId,
        previousStatus: 'suspended',
        newStatus: 'active',
        reason: trimmedReason,
        inFlightHeldForReview: false,
      })
      .returning();

    return {
      message: 'User account reactivated',
      user: statusSummary(updated),
      audit: auditView(audit),
      inFlightHeldForReview: false,
    };
  });
}

export async function listStatusAudits({ targetUserId }, dbClient = db) {
  const id = parseUserIdParam(String(targetUserId));
  const [target] = await dbClient.select().from(users).where(eq(users.id, id)).limit(1);
  if (!target) throw statusError('User not found', 404);
  const rows = await dbClient
    .select()
    .from(accountStatusAudits)
    .where(eq(accountStatusAudits.targetUserId, id))
    .orderBy(asc(accountStatusAudits.createdAt), asc(accountStatusAudits.id));
  return { user: statusSummary(target), audits: rows.map(auditView) };
}

export async function getCustomerProfile(userId, dbClient = db) {
  const [user] = await dbClient.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw statusError('User not found', 404);
  const balance = await getCustomerBalance(userId, dbClient);
  const lockedSummary = await getCustomerLockedRefundBalance(userId, dbClient);
  const pendingSummary = await getCustomerPendingTopUpsSummary(userId, dbClient);
  const suspended = user.status === 'suspended';
  return {
    id: user.id,
    email: user.email,
    phone: user.phone ?? null,
    name: user.name,
    role: user.role,
    emailVerified: user.emailVerified,
    phoneVerified: user.phoneVerified,
    passportVerified: user.passportVerified,
    kycStatus: user.kycStatus,
    createdAt: iso(user.createdAt),
    status: user.status,
    readOnly: suspended,
    suspension: suspended
      ? {
          reason: user.suspendedReason ?? null,
          suspendedAt: iso(user.suspendedAt),
          appealNotice: APPEAL_NOTICE,
          inFlightHoldNotice: IN_FLIGHT_HOLD_NOTICE,
        }
      : null,
    spendableBalanceDinars: balance.balanceDinars,
    spendableBalanceCentimes: balance.balanceCentimes,
    pendingTopUpsDinars: pendingSummary.pendingTopUpsDinars,
    pendingTopUpsCentimes: pendingSummary.pendingTopUpsCentimes,
    pendingTopUps: pendingSummary.pendingTopUps,
    lockedRefundBalanceDinars: lockedSummary.lockedRefundBalanceDinars,
    lockedRefundBalanceCentimes: lockedSummary.lockedRefundBalanceCentimes,
  };
}

/**
 * Admin: GET /api/admin/users
 * Safe user directory with optional role, status, and search filters (never returns passwordHash).
 */
export async function listAdminUsers({ role, status, search } = {}, dbClient = db) {
  const conditions = [];

  if (role !== undefined && role !== '') {
    const allowedRoles = ['customer', 'agent', 'merchant', 'admin'];
    if (typeof role !== 'string' || !allowedRoles.includes(role)) {
      throw statusError('Invalid role filter', 400);
    }
    conditions.push(eq(users.role, role));
  }

  if (status !== undefined && status !== '') {
    const allowedStatuses = ['active', 'suspended'];
    if (typeof status !== 'string' || !allowedStatuses.includes(status)) {
      throw statusError('Invalid status filter', 400);
    }
    conditions.push(eq(users.status, status));
  }

  if (typeof search === 'string' && search.trim() !== '') {
    const pattern = `%${search.trim()}%`;
    conditions.push(or(ilike(users.email, pattern), ilike(users.name, pattern)));
  }

  let query = dbClient
    .select({
      id: users.id,
      email: users.email,
      phone: users.phone,
      name: users.name,
      role: users.role,
      status: users.status,
      isVerified: users.isVerified,
      emailVerified: users.emailVerified,
      phoneVerified: users.phoneVerified,
      passportVerified: users.passportVerified,
      kycStatus: users.kycStatus,
      suspendedAt: users.suspendedAt,
      suspendedReason: users.suspendedReason,
      suspendedBy: users.suspendedBy,
      createdAt: users.createdAt,
    })
    .from(users);

  if (conditions.length > 0) {
    query = query.where(and(...conditions));
  }

  const rows = await query.orderBy(desc(users.createdAt), desc(users.id));

  return {
    users: rows.map((u) => ({
      id: u.id,
      email: u.email,
      phone: u.phone ?? null,
      name: u.name,
      role: u.role,
      status: u.status,
      isVerified: Boolean(u.isVerified),
      emailVerified: Boolean(u.emailVerified),
      phoneVerified: Boolean(u.phoneVerified),
      passportVerified: Boolean(u.passportVerified),
      kycStatus: u.kycStatus,
      suspendedAt: iso(u.suspendedAt),
      suspendedReason: u.suspendedReason ?? null,
      suspendedBy: u.suspendedBy ?? null,
      createdAt: iso(u.createdAt),
    })),
  };
}
