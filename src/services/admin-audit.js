import { and, desc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  users,
  wallets,
  transactions,
  topUps,
  cashHandIns,
  riskFlags,
  offices,
  agentProfiles,
  passportVerifications,
  merchantProfiles,
  merchantSubscriptions,
  merchantPayouts,
  refundRequests,
} from '../db/schema.js';
import { ensurePlatformConfigInTx } from './config.js';
import { parseWholeDinars } from './validation.js';

export const OVERDUE_HAND_IN_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 24 hours

function createAuditError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

/**
 * Scan for un-submitted `pending_hand_in` receipts older than 24 hours and emit informational-only
 * `overdue_hand_in` risk flags (`R8-B`: informational flags for Admin review ONLY — never automatic bans).
 */
export async function scanOverdueHandInFlags(
  { referenceNow = new Date() } = {},
  dbClient = db
) {
  const now = referenceNow instanceof Date ? referenceNow : new Date(referenceNow);
  const overdueCutoffMs = now.getTime() - OVERDUE_HAND_IN_THRESHOLD_MS;

  const unsubmittedPending = await dbClient
    .select()
    .from(topUps)
    .where(and(eq(topUps.status, 'pending_hand_in'), isNull(topUps.handInId)));

  const overdueByAgent = new Map();
  for (const tu of unsubmittedPending) {
    const createdMs = new Date(tu.createdAt).getTime();
    if (createdMs <= overdueCutoffMs) {
      const prev = overdueByAgent.get(tu.agentId) || { count: 0, totalCentimes: 0 };
      prev.count += 1;
      prev.totalCentimes += Number(tu.amountCentimes);
      overdueByAgent.set(tu.agentId, prev);
    }
  }

  let createdFlagsCount = 0;
  for (const [agentId, info] of overdueByAgent.entries()) {
    const [existingOpenFlag] = await dbClient
      .select({ id: riskFlags.id })
      .from(riskFlags)
      .where(
        and(
          eq(riskFlags.flagType, 'overdue_hand_in'),
          eq(riskFlags.agentId, agentId),
          eq(riskFlags.acknowledged, false)
        )
      )
      .limit(1);

    if (!existingOpenFlag) {
      await dbClient.insert(riskFlags).values({
        flagType: 'overdue_hand_in',
        severity: 'warning',
        agentId,
        message: `Agent #${agentId} has ${info.count} overdue pending_hand_in top-up(s) (> 24h) totaling ${Math.trunc(info.totalCentimes / 100)} DZD awaiting physical cash hand-in.`,
        informationalOnly: true,
      });
      createdFlagsCount += 1;
    }
  }

  return { createdFlagsCount };
}

/**
 * Compute live Two-Part Financial Conservation & Unified Reconciliation Identity strictly in integer centimes
 * (`GET /api/admin/conservation` — Task 33, `_docs/plan.md` Section 5.6 Confirmed & Check 34).
 *
 * Part 1 (Digital Value Conservation):
 *   C_spend + C_locked + M_payable + F_acc + R_paid + P_settled === H_confirmed (+ legacy admin_load if any)
 * Part 2 (Top-Up Cash Custody Conservation):
 *   A_collected_valid === T_pending + H_confirmed
 * Unified Reconciliation Identity:
 *   C_spend + C_locked + M_payable + F_acc + R_paid + P_settled + T_pending === A_collected_valid (+ legacy admin_load if any)
 *
 * Separate Stream 1 B2B `merchant_subscriptions` sit strictly outside customer-funds conservation (`O-06b`).
 */
export async function computePlatformConservationAudit(dbClient = db) {
  const cfg = await ensurePlatformConfigInTx(dbClient, { forUpdate: false });

  const [
    allUsers,
    allWallets,
    allTopUps,
    allPayouts,
    allRefunds,
    allTransactions,
    allOffices,
    allAgentProfiles,
    allSubscriptions,
  ] = await Promise.all([
    dbClient.select({ id: users.id, role: users.role }).from(users),
    dbClient.select().from(wallets),
    dbClient.select().from(topUps),
    dbClient.select().from(merchantPayouts),
    dbClient.select().from(refundRequests),
    dbClient.select().from(transactions),
    dbClient.select().from(offices),
    dbClient.select().from(agentProfiles),
    dbClient.select().from(merchantSubscriptions),
  ]);

  const roleByUserId = new Map(allUsers.map((u) => [u.id, u.role]));

  let cSpendBig = 0n;
  let cLockedBig = 0n;
  let mPayableBig = 0n;
  let negativeBalancesCount = 0;

  for (const w of allWallets) {
    const bal = BigInt(w.balance);
    const locked = BigInt(w.lockedRefundBalance || 0);
    if (bal < 0n || locked < 0n) {
      negativeBalancesCount += 1;
    }
    const role = roleByUserId.get(w.userId);
    if (role === 'customer') {
      cSpendBig += bal;
      cLockedBig += locked;
    } else if (role === 'merchant') {
      mPayableBig += bal;
    }
  }

  for (const off of allOffices) {
    if (BigInt(off.refundPettyFloatBalance || 0) < 0n) {
      negativeBalancesCount += 1;
    }
  }

  for (const ag of allAgentProfiles) {
    if (BigInt(ag.currentExposureCentimes || 0) < 0n) {
      negativeBalancesCount += 1;
    }
  }

  const fAccConfigBig = BigInt(cfg.accumulatedFeesCentimes || 0);
  let fAccLedgerBig = 0n;
  let legacyAdminLoadBig = 0n;

  for (const tx of allTransactions) {
    if (tx.type === 'payment' && tx.status === 'completed') {
      fAccLedgerBig += BigInt(tx.feeAmount || 0);
    } else if (tx.type === 'admin_load' && tx.status === 'completed') {
      legacyAdminLoadBig += BigInt(tx.amount || 0);
    }
  }

  let rPaidBig = 0n;
  for (const r of allRefunds) {
    if (r.status === 'paid' || (r.status === 'disputed' && r.paidAt !== null)) {
      rPaidBig += BigInt(r.amountCentimes);
    }
  }

  let pSettledBig = 0n;
  for (const p of allPayouts) {
    if (p.status === 'settled' || p.status === 'disputed') {
      pSettledBig += BigInt(p.netAmountCentimes);
    }
  }

  let hConfirmedBig = 0n;
  let tPendingBig = 0n;
  let aCollectedValidBig = 0n;

  for (const tu of allTopUps) {
    if (tu.status === 'voided') continue;
    const amt = BigInt(tu.amountCentimes);
    aCollectedValidBig += amt;
    if (tu.status === 'confirmed') {
      hConfirmedBig += amt;
    } else if (['pending_hand_in', 'shortage_hold', 'disputed'].includes(tu.status)) {
      tPendingBig += amt;
    }
  }

  const part1LeftBig =
    cSpendBig + cLockedBig + mPayableBig + fAccConfigBig + rPaidBig + pSettledBig;
  const part1RightBig = hConfirmedBig + legacyAdminLoadBig;
  const part1DiffBig = part1LeftBig - part1RightBig;

  const part2LeftBig = aCollectedValidBig;
  const part2RightBig = tPendingBig + hConfirmedBig;
  const part2DiffBig = part2LeftBig - part2RightBig;

  const unifiedLeftBig = part1LeftBig + tPendingBig;
  const unifiedRightBig = aCollectedValidBig + legacyAdminLoadBig;
  const unifiedDiffBig = unifiedLeftBig - unifiedRightBig;

  const feeLedgerMatchesConfig = fAccConfigBig === fAccLedgerBig;
  const digitalConserved = part1DiffBig === 0n && feeLedgerMatchesConfig;
  const cashCustodyConserved = part2DiffBig === 0n;
  const unifiedConserved = unifiedDiffBig === 0n;

  const toPair = (bigVal) => {
    const centimes = Number(bigVal);
    return {
      centimes,
      dinars: Math.trunc(centimes / 100),
    };
  };

  return {
    status:
      digitalConserved && cashCustodyConserved && unifiedConserved && negativeBalancesCount === 0
        ? 'balanced'
        : 'discrepancy_detected',
    digitalConserved,
    cashCustodyConserved,
    unifiedConserved,
    feeLedgerMatchesConfig,
    negativeBalancesCount,
    buckets: {
      cSpend: toPair(cSpendBig),
      cLocked: toPair(cLockedBig),
      mPayable: toPair(mPayableBig),
      fAcc: toPair(fAccConfigBig),
      rPaid: toPair(rPaidBig),
      pSettled: toPair(pSettledBig),
      hConfirmed: toPair(hConfirmedBig),
      tPending: toPair(tPendingBig),
      aCollectedValid: toPair(aCollectedValidBig),
      legacyAdminLoad: toPair(legacyAdminLoadBig),
    },
    part1Digital: {
      formula: 'C_spend + C_locked + M_payable + F_acc + R_paid + P_settled = H_confirmed',
      leftCentimes: Number(part1LeftBig),
      leftDinars: Math.trunc(Number(part1LeftBig) / 100),
      rightCentimes: Number(part1RightBig),
      rightDinars: Math.trunc(Number(part1RightBig) / 100),
      differenceCentimes: Number(part1DiffBig),
      conserved: digitalConserved,
    },
    part2CashCustody: {
      formula: 'A_collected_valid = T_pending + H_confirmed',
      leftCentimes: Number(part2LeftBig),
      leftDinars: Math.trunc(Number(part2LeftBig) / 100),
      rightCentimes: Number(part2RightBig),
      rightDinars: Math.trunc(Number(part2RightBig) / 100),
      differenceCentimes: Number(part2DiffBig),
      conserved: cashCustodyConserved,
    },
    unifiedIdentity: {
      formula:
        'C_spend + C_locked + M_payable + F_acc + R_paid + P_settled + T_pending = A_collected_valid',
      leftCentimes: Number(unifiedLeftBig),
      rightCentimes: Number(unifiedRightBig),
      differenceCentimes: Number(unifiedDiffBig),
      conserved: unifiedConserved,
    },
    b2bSubscriptionsOutsideConservation: {
      includedInCustomerConservation: false,
      totalSubscriptions: allSubscriptions.length,
      activeCount: allSubscriptions.filter((s) => s.status === 'active').length,
      pastDueCount: allSubscriptions.filter((s) => s.status === 'past_due').length,
      pendingVerificationCount: allSubscriptions.filter(
        (s) => s.status === 'pending_verification'
      ).length,
      canceledCount: allSubscriptions.filter((s) => s.status === 'canceled').length,
    },
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Filterable platform-wide append-only ledger search (`GET /api/admin/transactions` — Task 33)
 */
export async function searchAdminLedger(
  { type, userId, walletId, minAmountDinars, maxAmountDinars, limit } = {},
  dbClient = db
) {
  const conditions = [];

  if (type !== undefined && type !== '') {
    const allowedTypes = [
      'admin_load',
      'top_up',
      'payment',
      'transfer',
      'reversal',
      'payout',
      'payout_reversal',
      'refund_lock',
      'refund_unlock',
      'refund_payout',
    ];
    if (typeof type !== 'string' || !allowedTypes.includes(type)) {
      throw createAuditError('Invalid transaction type filter', 400);
    }
    conditions.push(eq(transactions.type, type));
  }

  if (userId !== undefined && userId !== '') {
    const str = String(userId).trim();
    if (!/^[1-9]\d*$/.test(str)) {
      throw createAuditError('Invalid userId filter', 400);
    }
    const [targetWallet] = await dbClient
      .select({ id: wallets.id })
      .from(wallets)
      .where(eq(wallets.userId, Number(str)))
      .limit(1);

    if (!targetWallet) {
      return { totalReturned: 0, transactions: [] };
    }
    conditions.push(
      or(
        eq(transactions.fromWalletId, targetWallet.id),
        eq(transactions.toWalletId, targetWallet.id)
      )
    );
  }

  if (walletId !== undefined && walletId !== '') {
    const str = String(walletId).trim();
    if (!/^[1-9]\d*$/.test(str)) {
      throw createAuditError('Invalid walletId filter', 400);
    }
    const wid = Number(str);
    conditions.push(
      or(eq(transactions.fromWalletId, wid), eq(transactions.toWalletId, wid))
    );
  }

  if (minAmountDinars !== undefined && minAmountDinars !== '') {
    const minVal = parseWholeDinars(Number(minAmountDinars), {
      fieldLabel: 'minAmountDinars',
    });
    conditions.push(gte(transactions.amount, minVal * 100));
  }

  if (maxAmountDinars !== undefined && maxAmountDinars !== '') {
    const maxVal = parseWholeDinars(Number(maxAmountDinars), {
      fieldLabel: 'maxAmountDinars',
    });
    conditions.push(lte(transactions.amount, maxVal * 100));
  }

  let parsedLimit = 100;
  if (limit !== undefined && limit !== '') {
    const str = String(limit).trim();
    if (!/^[1-9]\d*$/.test(str) || Number(str) > 500) {
      throw createAuditError('limit must be an integer between 1 and 500', 400);
    }
    parsedLimit = Number(str);
  }

  let query = dbClient.select().from(transactions);
  if (conditions.length > 0) {
    query = query.where(and(...conditions));
  }

  const rows = await query
    .orderBy(desc(transactions.createdAt), desc(transactions.id))
    .limit(parsedLimit);

  const walletIds = [
    ...new Set(
      rows
        .flatMap((r) => [r.fromWalletId, r.toWalletId])
        .filter((id) => id !== null && id !== undefined)
    ),
  ];

  const ownerByWalletId = new Map();
  if (walletIds.length > 0) {
    const owners = await dbClient
      .select({
        walletId: wallets.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
      })
      .from(wallets)
      .innerJoin(users, eq(wallets.userId, users.id))
      .where(inArray(wallets.id, walletIds));

    for (const o of owners) {
      ownerByWalletId.set(o.walletId, {
        userId: o.userId,
        name: o.name,
        email: o.email,
        role: o.role,
      });
    }
  }

  return {
    appendOnlyLedger: true,
    totalReturned: rows.length,
    transactions: rows.map((r) => {
      const amountCentimes = Number(r.amount);
      const feeAmountCentimes = Number(r.feeAmount || 0);
      return {
        id: r.id,
        type: r.type,
        amountDinars: Math.trunc(amountCentimes / 100),
        amountCentimes,
        feeAmountDinars: Math.trunc(feeAmountCentimes / 100),
        feeAmountCentimes,
        status: r.status,
        referenceId: r.referenceId ?? null,
        description: r.description ?? null,
        fromWalletId: r.fromWalletId ?? null,
        toWalletId: r.toWalletId ?? null,
        fromActor: r.fromWalletId ? ownerByWalletId.get(r.fromWalletId) || null : null,
        toActor: r.toWalletId ? ownerByWalletId.get(r.toWalletId) || null : null,
        createdAt: toIsoOrNull(r.createdAt),
      };
    }),
  };
}

/**
 * Unified Admin Risk & Operational Queue Summary (`GET /api/admin/risk-queue` — Task 33, Section 6.9 & 6.10)
 */
export async function getAdminOperationalQueues(dbClient = db) {
  await scanOverdueHandInFlags({}, dbClient);

  const [
    openFlags,
    submittedHandIns,
    shortageHoldHandIns,
    pendingKycReviews,
    unverifiedMerchants,
    pastDueSubscriptions,
    preparedPayouts,
    scheduledRefunds,
  ] = await Promise.all([
    dbClient
      .select()
      .from(riskFlags)
      .where(eq(riskFlags.acknowledged, false))
      .orderBy(desc(riskFlags.createdAt), desc(riskFlags.id)),
    dbClient
      .select({ id: cashHandIns.id })
      .from(cashHandIns)
      .where(eq(cashHandIns.status, 'submitted')),
    dbClient
      .select({ id: cashHandIns.id })
      .from(cashHandIns)
      .where(eq(cashHandIns.status, 'shortage_hold')),
    dbClient
      .select({ id: passportVerifications.id })
      .from(passportVerifications)
      .where(eq(passportVerifications.verificationStatus, 'pending_admin_review')),
    dbClient
      .select({ id: merchantProfiles.id })
      .from(merchantProfiles)
      .where(eq(merchantProfiles.verificationStatus, 'unverified')),
    dbClient
      .select({ id: merchantSubscriptions.id })
      .from(merchantSubscriptions)
      .where(eq(merchantSubscriptions.status, 'past_due')),
    dbClient
      .select({ id: merchantPayouts.id })
      .from(merchantPayouts)
      .where(inArray(merchantPayouts.status, ['prepared', 'delayed'])),
    dbClient
      .select({ id: refundRequests.id })
      .from(refundRequests)
      .where(eq(refundRequests.status, 'scheduled_next_day_pickup')),
  ]);

  return {
    informationalFlagsOnlyNoAutoBan: true,
    counts: {
      unacknowledgedRiskFlags: openFlags.length,
      pendingCashHandIns: submittedHandIns.length,
      shortageHoldBatches: shortageHoldHandIns.length,
      pendingKycAdminReviews: pendingKycReviews.length,
      unverifiedMerchants: unverifiedMerchants.length,
      pastDueSubscriptions: pastDueSubscriptions.length,
      preparedOrDelayedPayouts: preparedPayouts.length,
      scheduledNextDayRefunds: scheduledRefunds.length,
    },
    unacknowledgedFlags: openFlags.map((f) => ({
      id: f.id,
      flagType: f.flagType,
      severity: f.severity,
      agentId: f.agentId ?? null,
      handInId: f.handInId ?? null,
      message: f.message,
      informationalOnly: Boolean(f.informationalOnly),
      acknowledged: Boolean(f.acknowledged),
      createdAt: toIsoOrNull(f.createdAt),
    })),
  };
}
