import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  users,
  wallets,
  transactions,
  merchantProfiles,
  merchantSubscriptions,
  merchantPayoutBatches,
  merchantPayouts,
  merchantPayoutAudits,
} from '../db/schema.js';
import { ensureWalletInTx } from './wallet.js';
import { ensurePlatformConfigInTx } from './config.js';
import { ALGIERS_UTC_OFFSET_MS } from '../config/limits.js';

export const SIMULATED_CCP_PAYOUT_NOTICE =
  'SIMULATED CCP PAYOUT — 100% FAKE PROTOTYPE DINARS (NO REAL ALGERIE POSTE / BANK TRANSFER)';

export const SMART_HYBRID_DAILY_FAST_TRACK_CENTIMES = 1000000; // 10,000 DZD
export const SMART_HYBRID_WEEKLY_SWEEP_CENTIMES = 100000; // 1,000 DZD

function createPayoutError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parsePositiveId(rawId, label = 'Invalid ID') {
  const str = String(rawId ?? '');
  if (!/^[1-9]\d*$/.test(str)) {
    throw createPayoutError(label, 400);
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed)) {
    throw createPayoutError(label, 400);
  }
  return parsed;
}

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

/**
 * Compute default daily cutoff key (`YYYY-MM-DD`) in `Africa/Algiers` (`UTC+1`, O-08 Confirmed).
 */
export function getAlgiersCutoffDateKey(referenceDate = new Date()) {
  const refMs =
    referenceDate instanceof Date
      ? referenceDate.getTime()
      : new Date(referenceDate).getTime();
  const algiersShifted = new Date(refMs + ALGIERS_UTC_OFFSET_MS);
  return algiersShifted.toISOString().slice(0, 10);
}

export function normalizeCutoffKey(rawCutoffKey) {
  if (rawCutoffKey === undefined || rawCutoffKey === null || rawCutoffKey === '') {
    return getAlgiersCutoffDateKey(new Date());
  }
  if (typeof rawCutoffKey !== 'string') {
    throw createPayoutError('cutoffKey must be a string', 400);
  }
  const trimmed = rawCutoffKey.trim();
  if (!/^[A-Za-z0-9_:-]{4,64}$/.test(trimmed)) {
    throw createPayoutError(
      'cutoffKey must be 4-64 characters using A-Z, a-z, 0-9, hyphen, underscore, or colon',
      400
    );
  }
  return trimmed;
}

export function serializePayoutBatch(batch) {
  if (!batch) return null;
  const minThresholdCentimes = Number(batch.minThresholdCentimes);
  const totalGrossCentimes = Number(batch.totalGrossCentimes);
  const totalFeeCentimes = Number(batch.totalFeeCentimes);
  const totalNetCentimes = Number(batch.totalNetCentimes);

  return {
    id: batch.id,
    cutoffKey: batch.cutoffKey,
    payoutMode: batch.payoutMode,
    minThresholdDinars: Math.trunc(minThresholdCentimes / 100),
    minThresholdCentimes,
    totalMerchantsCount: batch.totalMerchantsCount,
    totalGrossDinars: Math.trunc(totalGrossCentimes / 100),
    totalGrossCentimes,
    totalFeeDinars: Math.trunc(totalFeeCentimes / 100),
    totalFeeCentimes,
    totalNetDinars: Math.trunc(totalNetCentimes / 100),
    totalNetCentimes,
    status: batch.status,
    preparedByAdminId: batch.preparedByAdminId ?? null,
    settledAt: toIsoOrNull(batch.settledAt),
    createdAt: toIsoOrNull(batch.createdAt),
    updatedAt: toIsoOrNull(batch.updatedAt),
    simulatedNotice: SIMULATED_CCP_PAYOUT_NOTICE,
  };
}

export function serializePayoutItem(item) {
  if (!item) return null;
  const grossAmountCentimes = Number(item.grossAmountCentimes);
  const feeAmountCentimes = Number(item.feeAmountCentimes);
  const netAmountCentimes = Number(item.netAmountCentimes);

  return {
    id: item.id,
    batchId: item.batchId,
    merchantId: item.merchantId,
    cutoffKey: item.cutoffKey,
    businessName: item.businessNameSnapshot,
    ccpAccountDetails: item.ccpAccountSnapshot,
    grossAmountDinars: Math.trunc(grossAmountCentimes / 100),
    grossAmountCentimes,
    feeAmountDinars: Math.trunc(feeAmountCentimes / 100),
    feeAmountCentimes,
    netAmountDinars: Math.trunc(netAmountCentimes / 100),
    netAmountCentimes,
    isCloseoutPayout: Boolean(item.isCloseoutPayout),
    status: item.status,
    statusReason: item.statusReason ?? null,
    settlementTransactionId: item.settlementTransactionId ?? null,
    reversalTransactionId: item.reversalTransactionId ?? null,
    settledByAdminId: item.settledByAdminId ?? null,
    settledAt: toIsoOrNull(item.settledAt),
    reversedAt: toIsoOrNull(item.reversedAt),
    createdAt: toIsoOrNull(item.createdAt),
    updatedAt: toIsoOrNull(item.updatedAt),
    simulatedNotice: SIMULATED_CCP_PAYOUT_NOTICE,
  };
}

async function syncParentBatchStatusInTx(tx, batchId) {
  const items = await tx
    .select({ status: merchantPayouts.status })
    .from(merchantPayouts)
    .where(eq(merchantPayouts.batchId, batchId));

  const openCount = items.filter(
    (i) => i.status === 'prepared' || i.status === 'delayed'
  ).length;
  const settledOrHandledCount = items.length - openCount;

  let nextStatus = 'prepared';
  let settledAt = null;

  if (items.length === 0 || openCount === 0) {
    nextStatus = 'settled';
    settledAt = new Date();
  } else if (settledOrHandledCount > 0) {
    nextStatus = 'partially_settled';
  }

  const [updatedBatch] = await tx
    .update(merchantPayoutBatches)
    .set({
      status: nextStatus,
      settledAt,
      updatedAt: new Date(),
    })
    .where(eq(merchantPayoutBatches.id, batchId))
    .returning();

  return updatedBatch;
}

/**
 * Prepare Daily Merchant CCP Payout Batch (`POST /api/admin/payout-batches/prepare` — Task 30, R13, O-08 Confirmed).
 * - Active v1 baseline (`mode = 'daily_min_threshold'`): includes merchants with unqueued payable balance
 *   `>= cfg.minPayoutCentimes` (default `1,000 DZD` / `100,000` centimes), OR `> 0` centimes when a merchant's
 *   account/subscription is `canceled` (final leftover closeout payout).
 * - Also supports documented `smart_hybrid` mode (`>= 10,000 DZD` daily fast-track / `>= 1,000 DZD` weekly sweep).
 * - Already-earned payables settle regardless of `past_due` subscription status (`O-06b`).
 * - Idempotent per `cutoffKey` under `pg_advisory_xact_lock` so concurrent `Promise.all` runs never duplicate batches.
 */
export async function prepareDailyPayoutBatch(
  {
    adminUserId,
    cutoffKey,
    cutoffDate,
    mode = 'daily_min_threshold',
    isWeeklySweep = false,
  },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const normalizedCutoff = normalizeCutoffKey(cutoffKey ?? cutoffDate);

  if (mode !== 'daily_min_threshold' && mode !== 'smart_hybrid') {
    throw createPayoutError(
      'mode must be "daily_min_threshold" or "smart_hybrid"',
      400
    );
  }

  return await dbClient.transaction(async (tx) => {
    // Serialize concurrent cutoff batch preparation calls for the same cutoffKey
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(7030, hashtext(CAST(${normalizedCutoff} AS text)))`
    );

    const [existingBatch] = await tx
      .select()
      .from(merchantPayoutBatches)
      .where(eq(merchantPayoutBatches.cutoffKey, normalizedCutoff))
      .limit(1);

    if (existingBatch) {
      const existingItems = await tx
        .select()
        .from(merchantPayouts)
        .where(eq(merchantPayouts.batchId, existingBatch.id))
        .orderBy(asc(merchantPayouts.id));

      return {
        message: `Payout batch for cutoff ${normalizedCutoff} was already prepared`,
        alreadyPrepared: true,
        batch: serializePayoutBatch(existingBatch),
        payouts: existingItems.map(serializePayoutItem),
      };
    }

    const cfg = await ensurePlatformConfigInTx(tx, { forUpdate: false });
    const minThresholdCentimes =
      mode === 'smart_hybrid'
        ? isWeeklySweep
          ? SMART_HYBRID_WEEKLY_SWEEP_CENTIMES
          : SMART_HYBRID_DAILY_FAST_TRACK_CENTIMES
        : Number(cfg.minPayoutCentimes);

    // Fetch all onboarded merchants with CCP account details
    const onboardedRows = await tx
      .select({
        user: users,
        profile: merchantProfiles,
        subscription: merchantSubscriptions,
      })
      .from(merchantProfiles)
      .innerJoin(users, eq(merchantProfiles.userId, users.id))
      .leftJoin(
        merchantSubscriptions,
        eq(merchantSubscriptions.merchantId, users.id)
      )
      .where(eq(users.role, 'merchant'))
      .orderBy(asc(users.id));

    if (onboardedRows.length === 0) {
      const [emptyBatch] = await tx
        .insert(merchantPayoutBatches)
        .values({
          cutoffKey: normalizedCutoff,
          payoutMode: mode,
          minThresholdCentimes,
          totalMerchantsCount: 0,
          totalGrossCentimes: 0,
          totalFeeCentimes: 0,
          totalNetCentimes: 0,
          status: 'settled',
          preparedByAdminId: parsedAdminId,
          settledAt: new Date(),
        })
        .returning();

      return {
        message: 'Daily CCP payout batch prepared (0 eligible merchants)',
        alreadyPrepared: false,
        batch: serializePayoutBatch(emptyBatch),
        payouts: [],
      };
    }

    // Ensure & lock all merchant wallets in deterministic ascending wallet.id order
    const ensuredWallets = [];
    for (const row of onboardedRows) {
      const w = await ensureWalletInTx(tx, row.user.id);
      ensuredWallets.push(w);
    }

    const sortedWalletIds = ensuredWallets.map((w) => w.id).sort((a, b) => a - b);
    const lockedWallets = await tx
      .select()
      .from(wallets)
      .where(inArray(wallets.id, sortedWalletIds))
      .orderBy(asc(wallets.id))
      .for('update');

    const walletByUserId = new Map(lockedWallets.map((w) => [w.userId, w]));
    const merchantIds = onboardedRows.map((r) => r.user.id);

    // Fetch all existing payouts for these merchants to compute already-queued open amounts & last included tx ID
    const priorPayouts = await tx
      .select()
      .from(merchantPayouts)
      .where(inArray(merchantPayouts.merchantId, merchantIds))
      .orderBy(asc(merchantPayouts.id));

    const openQueuedByMerchant = new Map();
    const maxIncludedTxByMerchant = new Map();

    for (const p of priorPayouts) {
      if (p.status === 'prepared' || p.status === 'delayed') {
        openQueuedByMerchant.set(
          p.merchantId,
          (openQueuedByMerchant.get(p.merchantId) || 0) + Number(p.netAmountCentimes)
        );
      }
      if (
        ['prepared', 'delayed', 'settled', 'disputed'].includes(p.status) &&
        p.upToTransactionId
      ) {
        const prevMax = maxIncludedTxByMerchant.get(p.merchantId) || 0;
        if (p.upToTransactionId > prevMax) {
          maxIncludedTxByMerchant.set(p.merchantId, p.upToTransactionId);
        }
      }
    }

    const eligiblePlans = [];
    for (const { user, profile, subscription } of onboardedRows) {
      const wallet = walletByUserId.get(user.id);
      if (!wallet) continue;

      const walletBalanceCentimes = Number(wallet.balance);
      const alreadyQueuedCentimes = openQueuedByMerchant.get(user.id) || 0;
      const availablePayableCentimes = walletBalanceCentimes - alreadyQueuedCentimes;

      if (availablePayableCentimes <= 0) {
        continue;
      }

      // O-08 Confirmed: Final leftover closeout payout (> 0) when merchant cancels/closes account;
      // otherwise must meet minThresholdCentimes (default 1,000 DZD).
      const isCloseoutPayout = subscription?.status === 'canceled';
      if (!isCloseoutPayout && availablePayableCentimes < minThresholdCentimes) {
        continue;
      }

      const prevUpToTxId = maxIncludedTxByMerchant.get(user.id) || 0;
      const unpaidSales = await tx
        .select({
          id: transactions.id,
          amount: transactions.amount,
          feeAmount: transactions.feeAmount,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.toWalletId, wallet.id),
            eq(transactions.type, 'payment'),
            eq(transactions.status, 'completed'),
            gt(transactions.id, prevUpToTxId)
          )
        )
        .orderBy(asc(transactions.id));

      let txGrossSum = 0;
      let txFeeSum = 0;
      let maxTxId = prevUpToTxId > 0 ? prevUpToTxId : null;

      for (const t of unpaidSales) {
        txGrossSum += Number(t.amount);
        txFeeSum += Number(t.feeAmount || 0);
        if (maxTxId === null || t.id > maxTxId) {
          maxTxId = t.id;
        }
      }

      const txNetSum = txGrossSum - txFeeSum;
      const netAmountCentimes = availablePayableCentimes;
      let feeAmountCentimes = 0;
      let grossAmountCentimes = netAmountCentimes;

      if (txNetSum === netAmountCentimes) {
        grossAmountCentimes = txGrossSum;
        feeAmountCentimes = txFeeSum;
      } else if (txNetSum > 0 && txNetSum <= netAmountCentimes) {
        feeAmountCentimes = txFeeSum;
        grossAmountCentimes = netAmountCentimes + feeAmountCentimes;
      }

      eligiblePlans.push({
        merchantId: user.id,
        businessNameSnapshot: profile.businessName,
        ccpAccountSnapshot: profile.ccpAccountDetails,
        grossAmountCentimes,
        feeAmountCentimes,
        netAmountCentimes,
        isCloseoutPayout,
        upToTransactionId: maxTxId,
      });
    }

    const totalGrossCentimes = eligiblePlans.reduce(
      (s, p) => s + p.grossAmountCentimes,
      0
    );
    const totalFeeCentimes = eligiblePlans.reduce(
      (s, p) => s + p.feeAmountCentimes,
      0
    );
    const totalNetCentimes = eligiblePlans.reduce(
      (s, p) => s + p.netAmountCentimes,
      0
    );

    const [createdBatch] = await tx
      .insert(merchantPayoutBatches)
      .values({
        cutoffKey: normalizedCutoff,
        payoutMode: mode,
        minThresholdCentimes,
        totalMerchantsCount: eligiblePlans.length,
        totalGrossCentimes,
        totalFeeCentimes,
        totalNetCentimes,
        status: eligiblePlans.length === 0 ? 'settled' : 'prepared',
        preparedByAdminId: parsedAdminId,
        settledAt: eligiblePlans.length === 0 ? new Date() : null,
      })
      .returning();

    const createdItems = [];
    for (const plan of eligiblePlans) {
      const [item] = await tx
        .insert(merchantPayouts)
        .values({
          batchId: createdBatch.id,
          merchantId: plan.merchantId,
          cutoffKey: normalizedCutoff,
          businessNameSnapshot: plan.businessNameSnapshot,
          ccpAccountSnapshot: plan.ccpAccountSnapshot,
          grossAmountCentimes: plan.grossAmountCentimes,
          feeAmountCentimes: plan.feeAmountCentimes,
          netAmountCentimes: plan.netAmountCentimes,
          isCloseoutPayout: plan.isCloseoutPayout,
          status: 'prepared',
          upToTransactionId: plan.upToTransactionId,
        })
        .returning();

      await tx.insert(merchantPayoutAudits).values({
        payoutId: item.id,
        merchantId: plan.merchantId,
        adminId: parsedAdminId,
        previousStatus: null,
        newStatus: 'prepared',
        reason: plan.isCloseoutPayout
          ? `Closeout leftover CCP payout prepared for cutoff ${normalizedCutoff}`
          : `Daily CCP payout prepared for cutoff ${normalizedCutoff}`,
      });

      createdItems.push(item);
    }

    return {
      message: `Daily CCP payout batch prepared (${createdItems.length} eligible merchant(s))`,
      alreadyPrepared: false,
      batch: serializePayoutBatch(createdBatch),
      payouts: createdItems.map(serializePayoutItem),
    };
  });
}

/**
 * Settle an individual prepared/delayed Merchant CCP Payout item (`POST /api/admin/payouts/:payoutId/settle`).
 * Atomically debits Merchant Payable Balance (`CHECK >= 0`), appends immutable `'payout'` ledger row,
 * and transitions status `prepared | delayed -> settled` (at most once under `FOR UPDATE` row locks).
 */
export async function settleMerchantPayout(
  {
    adminUserId,
    payoutId,
    reason = null,
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const parsedPayoutId = parsePositiveId(payoutId, 'Invalid payout ID');
  const trimmedReason =
    typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null;

  return await dbClient.transaction(async (tx) => {
    const [payout] = await tx
      .select()
      .from(merchantPayouts)
      .where(eq(merchantPayouts.id, parsedPayoutId))
      .for('update')
      .limit(1);

    if (!payout) {
      throw createPayoutError('Merchant payout record not found', 404);
    }

    if (payout.status !== 'prepared' && payout.status !== 'delayed') {
      throw createPayoutError(
        `Payout #${payout.id} cannot be settled from status "${payout.status}"`,
        409
      );
    }

    await tx
      .select()
      .from(merchantPayoutBatches)
      .where(eq(merchantPayoutBatches.id, payout.batchId))
      .for('update')
      .limit(1);

    const walletInit = await ensureWalletInTx(tx, payout.merchantId);
    const [lockedWallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, walletInit.id))
      .for('update')
      .limit(1);

    const netCentimes = Number(payout.netAmountCentimes);
    if (Number(lockedWallet.balance) < netCentimes) {
      throw createPayoutError('Insufficient merchant payable balance for settlement', 400);
    }

    const [updatedWallet] = await tx
      .update(wallets)
      .set({
        balance: sql`${wallets.balance} - ${netCentimes}`,
      })
      .where(eq(wallets.id, lockedWallet.id))
      .returning();

    if (process.env.NODE_ENV !== 'production' && _testFailureAfterBalanceUpdate) {
      throw new Error('Simulated failure after balance update');
    }

    const now = new Date();
    const [settlementTx] = await tx
      .insert(transactions)
      .values({
        type: 'payout',
        fromWalletId: lockedWallet.id,
        toWalletId: null,
        amount: netCentimes,
        feeAmount: 0,
        status: 'completed',
        referenceId: payout.id,
        description: `Simulated CCP payout settled (${payout.ccpAccountSnapshot}, cutoff ${payout.cutoffKey})`,
      })
      .returning();

    const [settledItem] = await tx
      .update(merchantPayouts)
      .set({
        status: 'settled',
        settlementTransactionId: settlementTx.id,
        settledByAdminId: parsedAdminId,
        statusReason:
          trimmedReason ?? 'Admin confirmed simulated CCP payout transfer',
        settledAt: now,
        updatedAt: now,
      })
      .where(eq(merchantPayouts.id, payout.id))
      .returning();

    await tx.insert(merchantPayoutAudits).values({
      payoutId: payout.id,
      merchantId: payout.merchantId,
      adminId: parsedAdminId,
      previousStatus: payout.status,
      newStatus: 'settled',
      reason: trimmedReason ?? 'Admin confirmed simulated CCP payout transfer',
    });

    const updatedBatch = await syncParentBatchStatusInTx(tx, payout.batchId);
    const newPayableCentimes = Number(updatedWallet.balance);

    return {
      message: 'Simulated CCP payout settled successfully',
      payout: serializePayoutItem(settledItem),
      batch: serializePayoutBatch(updatedBatch),
      merchantPayableBalanceDinars: Math.trunc(newPayableCentimes / 100),
      merchantPayableBalanceCentimes: newPayableCentimes,
    };
  });
}

/**
 * Settle all `prepared` / `delayed` items in a payout batch atomically (`POST /api/admin/payout-batches/:batchId/settle`).
 */
export async function settlePayoutBatch(
  {
    adminUserId,
    batchId,
    reason = null,
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const parsedBatchId = parsePositiveId(batchId, 'Invalid batch ID');
  const trimmedReason =
    typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null;

  return await dbClient.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(merchantPayoutBatches)
      .where(eq(merchantPayoutBatches.id, parsedBatchId))
      .for('update')
      .limit(1);

    if (!batch) {
      throw createPayoutError('Payout batch not found', 404);
    }

    const openItems = await tx
      .select()
      .from(merchantPayouts)
      .where(
        and(
          eq(merchantPayouts.batchId, parsedBatchId),
          inArray(merchantPayouts.status, ['prepared', 'delayed'])
        )
      )
      .orderBy(asc(merchantPayouts.id))
      .for('update');

    if (openItems.length === 0) {
      throw createPayoutError(
        `Payout batch #${parsedBatchId} has no prepared or delayed payouts to settle`,
        409
      );
    }

    // Lock all involved merchant wallets in deterministic ascending wallet.id order
    const walletInits = [];
    for (const item of openItems) {
      const w = await ensureWalletInTx(tx, item.merchantId);
      walletInits.push(w);
    }
    const sortedWalletIds = [...new Set(walletInits.map((w) => w.id))].sort((a, b) => a - b);
    const lockedWallets = await tx
      .select()
      .from(wallets)
      .where(inArray(wallets.id, sortedWalletIds))
      .orderBy(asc(wallets.id))
      .for('update');
    const walletByUserId = new Map(lockedWallets.map((w) => [w.userId, w]));

    for (const item of openItems) {
      const w = walletByUserId.get(item.merchantId);
      if (!w || Number(w.balance) < Number(item.netAmountCentimes)) {
        throw createPayoutError(
          `Insufficient merchant payable balance for merchant #${item.merchantId}`,
          400
        );
      }
    }

    const now = new Date();
    for (const item of openItems) {
      const w = walletByUserId.get(item.merchantId);
      const netCentimes = Number(item.netAmountCentimes);
      await tx
        .update(wallets)
        .set({
          balance: sql`${wallets.balance} - ${netCentimes}`,
        })
        .where(eq(wallets.id, w.id));
    }

    if (process.env.NODE_ENV !== 'production' && _testFailureAfterBalanceUpdate) {
      throw new Error('Simulated failure after balance update');
    }

    const settledItems = [];
    for (const item of openItems) {
      const w = walletByUserId.get(item.merchantId);
      const netCentimes = Number(item.netAmountCentimes);

      const [settlementTx] = await tx
        .insert(transactions)
        .values({
          type: 'payout',
          fromWalletId: w.id,
          toWalletId: null,
          amount: netCentimes,
          feeAmount: 0,
          status: 'completed',
          referenceId: item.id,
          description: `Simulated CCP payout settled (${item.ccpAccountSnapshot}, cutoff ${item.cutoffKey})`,
        })
        .returning();

      const [updatedItem] = await tx
        .update(merchantPayouts)
        .set({
          status: 'settled',
          settlementTransactionId: settlementTx.id,
          settledByAdminId: parsedAdminId,
          statusReason:
            trimmedReason ?? 'Admin confirmed simulated CCP batch transfer',
          settledAt: now,
          updatedAt: now,
        })
        .where(eq(merchantPayouts.id, item.id))
        .returning();

      await tx.insert(merchantPayoutAudits).values({
        payoutId: item.id,
        merchantId: item.merchantId,
        adminId: parsedAdminId,
        previousStatus: item.status,
        newStatus: 'settled',
        reason: trimmedReason ?? 'Admin confirmed simulated CCP batch transfer',
      });

      settledItems.push(updatedItem);
    }

    const updatedBatch = await syncParentBatchStatusInTx(tx, parsedBatchId);

    return {
      message: `Settled ${settledItems.length} merchant CCP payout(s) in batch #${parsedBatchId}`,
      settledCount: settledItems.length,
      batch: serializePayoutBatch(updatedBatch),
      payouts: settledItems.map(serializePayoutItem),
    };
  });
}

/**
 * Transition a Merchant CCP Payout across exception states (`delayed`, `failed`, `disputed`, `reversed`, or resolve `disputed -> settled`)
 * (`POST /api/admin/payouts/:payoutId/status` — Task 30, Check 29).
 * - `prepared -> delayed`
 * - `prepared | delayed -> failed` (preserves Merchant Payable Balance untouched)
 * - `settled -> disputed`
 * - `disputed -> settled`
 * - `settled | disputed -> reversed` (atomically re-credits Merchant Payable Balance + appends offsetting `'payout_reversal'` row)
 */
export async function transitionMerchantPayoutStatus(
  {
    adminUserId,
    payoutId,
    status,
    reason,
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const parsedPayoutId = parsePositiveId(payoutId, 'Invalid payout ID');

  const allowedTargetStatuses = ['delayed', 'failed', 'disputed', 'reversed', 'settled'];
  if (typeof status !== 'string' || !allowedTargetStatuses.includes(status)) {
    throw createPayoutError(
      'status must be one of: delayed, failed, disputed, reversed, settled',
      400
    );
  }

  if (typeof reason !== 'string' || reason.trim() === '') {
    throw createPayoutError('A non-empty reason is required for payout exception transitions', 400);
  }
  const trimmedReason = reason.trim();

  return await dbClient.transaction(async (tx) => {
    const [payout] = await tx
      .select()
      .from(merchantPayouts)
      .where(eq(merchantPayouts.id, parsedPayoutId))
      .for('update')
      .limit(1);

    if (!payout) {
      throw createPayoutError('Merchant payout record not found', 404);
    }

    await tx
      .select()
      .from(merchantPayoutBatches)
      .where(eq(merchantPayoutBatches.id, payout.batchId))
      .for('update')
      .limit(1);

    const prevStatus = payout.status;

    // Validate state machine transitions strictly
    const validTransitions = {
      prepared: ['delayed', 'failed'],
      delayed: ['failed'],
      settled: ['disputed', 'reversed'],
      disputed: ['settled', 'reversed'],
      failed: [],
      reversed: [],
    };

    if (!(validTransitions[prevStatus] || []).includes(status)) {
      throw createPayoutError(
        `Invalid payout state transition from "${prevStatus}" to "${status}"`,
        409
      );
    }

    const now = new Date();
    let reversalTxId = payout.reversalTransactionId ?? null;
    let reversedAt = payout.reversedAt ?? null;

    const walletInit = await ensureWalletInTx(tx, payout.merchantId);
    let [lockedWallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, walletInit.id))
      .for('update')
      .limit(1);

    if (status === 'reversed') {
      const netCentimes = Number(payout.netAmountCentimes);
      [lockedWallet] = await tx
        .update(wallets)
        .set({
          balance: sql`${wallets.balance} + ${netCentimes}`,
        })
        .where(eq(wallets.id, lockedWallet.id))
        .returning();

      if (process.env.NODE_ENV !== 'production' && _testFailureAfterBalanceUpdate) {
        throw new Error('Simulated failure after balance update');
      }

      const [reversalTx] = await tx
        .insert(transactions)
        .values({
          type: 'payout_reversal',
          fromWalletId: null,
          toWalletId: lockedWallet.id,
          amount: netCentimes,
          feeAmount: 0,
          status: 'completed',
          referenceId: payout.id,
          description: `Simulated CCP payout reversal credited back to merchant (${trimmedReason})`,
        })
        .returning();

      reversalTxId = reversalTx.id;
      reversedAt = now;
    }

    const [updatedItem] = await tx
      .update(merchantPayouts)
      .set({
        status,
        statusReason: trimmedReason,
        reversalTransactionId: reversalTxId,
        reversedAt,
        updatedAt: now,
      })
      .where(eq(merchantPayouts.id, payout.id))
      .returning();

    await tx.insert(merchantPayoutAudits).values({
      payoutId: payout.id,
      merchantId: payout.merchantId,
      adminId: parsedAdminId,
      previousStatus: prevStatus,
      newStatus: status,
      reason: trimmedReason,
    });

    const updatedBatch = await syncParentBatchStatusInTx(tx, payout.batchId);
    const payableCentimes = Number(lockedWallet.balance);

    return {
      message: `Payout #${payout.id} transitioned from ${prevStatus} to ${status}`,
      payout: serializePayoutItem(updatedItem),
      batch: serializePayoutBatch(updatedBatch),
      merchantPayableBalanceDinars: Math.trunc(payableCentimes / 100),
      merchantPayableBalanceCentimes: payableCentimes,
    };
  });
}

/**
 * Admin: List all daily CCP payout batches (`GET /api/admin/payout-batches`)
 */
export async function listAdminPayoutBatches(dbClient = db) {
  const rows = await dbClient
    .select()
    .from(merchantPayoutBatches)
    .orderBy(desc(merchantPayoutBatches.createdAt), desc(merchantPayoutBatches.id));

  return {
    batches: rows.map(serializePayoutBatch),
  };
}

/**
 * Admin: Get payout batch detail + all merchant payout items (`GET /api/admin/payout-batches/:batchId`)
 */
export async function getAdminPayoutBatchDetail({ batchId }, dbClient = db) {
  const parsedBatchId = parsePositiveId(batchId, 'Invalid batch ID');

  const [batch] = await dbClient
    .select()
    .from(merchantPayoutBatches)
    .where(eq(merchantPayoutBatches.id, parsedBatchId))
    .limit(1);

  if (!batch) {
    throw createPayoutError('Payout batch not found', 404);
  }

  const items = await dbClient
    .select()
    .from(merchantPayouts)
    .where(eq(merchantPayouts.batchId, parsedBatchId))
    .orderBy(asc(merchantPayouts.id));

  return {
    batch: serializePayoutBatch(batch),
    payouts: items.map(serializePayoutItem),
  };
}

/**
 * Admin: List immutable audit trail for a payout item (`GET /api/admin/payouts/:payoutId/audits`)
 */
export async function listPayoutAudits({ payoutId }, dbClient = db) {
  const parsedPayoutId = parsePositiveId(payoutId, 'Invalid payout ID');

  const rows = await dbClient
    .select()
    .from(merchantPayoutAudits)
    .where(eq(merchantPayoutAudits.payoutId, parsedPayoutId))
    .orderBy(desc(merchantPayoutAudits.createdAt), desc(merchantPayoutAudits.id));

  return {
    payoutId: parsedPayoutId,
    audits: rows.map((r) => ({
      id: r.id,
      payoutId: r.payoutId,
      merchantId: r.merchantId,
      adminId: r.adminId,
      previousStatus: r.previousStatus,
      newStatus: r.newStatus,
      reason: r.reason,
      createdAt: toIsoOrNull(r.createdAt),
    })),
  };
}

/**
 * Merchant: Retrieve isolated CCP payout history & current unpaid payable balance (`GET /api/merchant/payouts`)
 */
export async function getMerchantPayoutHistory({ merchantUserId }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantUserId, 'Invalid merchant ID');

  const [wallet] = await dbClient
    .select()
    .from(wallets)
    .where(eq(wallets.userId, parsedMerchantId))
    .limit(1);

  const items = await dbClient
    .select()
    .from(merchantPayouts)
    .where(eq(merchantPayouts.merchantId, parsedMerchantId))
    .orderBy(desc(merchantPayouts.createdAt), desc(merchantPayouts.id));

  const payableCentimes = wallet ? Number(wallet.balance) : 0;
  const totalSettledCentimes = items
    .filter((i) => i.status === 'settled' || i.status === 'disputed')
    .reduce((sum, i) => sum + Number(i.netAmountCentimes), 0);

  return {
    merchantId: parsedMerchantId,
    payableBalanceDinars: Math.trunc(payableCentimes / 100),
    payableBalanceCentimes: payableCentimes,
    totalSettledDinars: Math.trunc(totalSettledCentimes / 100),
    totalSettledCentimes,
    payouts: items.map(serializePayoutItem),
    simulatedNotice: SIMULATED_CCP_PAYOUT_NOTICE,
  };
}
