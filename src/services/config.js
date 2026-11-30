import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { platformConfig, configAudits, transactions } from '../db/schema.js';
import { parseWholeDinars } from './validation.js';
import {
  DEFAULT_LIMITS,
  getAlgiersDayBoundsUtc,
  validateNonNegativeWholeDinars,
} from '../config/limits.js';

function createConfigError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export function serializePlatformConfig(cfg) {
  const presets = Array.isArray(cfg.topUpPresetsDinars)
    ? cfg.topUpPresetsDinars
    : [...DEFAULT_LIMITS.topUpPresetsDinars];

  const customerTxLimitCentimes = Number(cfg.customerTxLimitCentimes);
  const customerDailyLimitCentimes = Number(cfg.customerDailyLimitCentimes);
  const customerMaxBalanceCentimes = Number(cfg.customerMaxBalanceCentimes);
  const unverifiedMerchantTxLimitCentimes = Number(cfg.unverifiedMerchantTxLimitCentimes);
  const verifiedMerchantTxLimitCentimes = Number(cfg.verifiedMerchantTxLimitCentimes);
  const individualAgentExposureLimitCentimes = Number(cfg.individualAgentExposureLimitCentimes);
  const fixedOfficeExposureLimitCentimes = Number(cfg.fixedOfficeExposureLimitCentimes);
  const merchantMonthlySubscriptionCentimes = Number(cfg.merchantMonthlySubscriptionCentimes);
  const minPayoutCentimes = Number(cfg.minPayoutCentimes);
  const accumulatedFeesCentimes = Number(cfg.accumulatedFeesCentimes);

  return {
    configKey: cfg.configKey,
    topUpPresetsDinars: presets,
    customerTxLimitDinars: Math.trunc(customerTxLimitCentimes / 100),
    customerTxLimitCentimes,
    customerDailyLimitDinars: Math.trunc(customerDailyLimitCentimes / 100),
    customerDailyLimitCentimes,
    customerMaxBalanceDinars: Math.trunc(customerMaxBalanceCentimes / 100),
    customerMaxBalanceCentimes,
    unverifiedMerchantTxLimitDinars: Math.trunc(unverifiedMerchantTxLimitCentimes / 100),
    unverifiedMerchantTxLimitCentimes,
    verifiedMerchantTxLimitDinars: Math.trunc(verifiedMerchantTxLimitCentimes / 100),
    verifiedMerchantTxLimitCentimes,
    individualAgentExposureLimitDinars: Math.trunc(individualAgentExposureLimitCentimes / 100),
    individualAgentExposureLimitCentimes,
    fixedOfficeExposureLimitDinars: Math.trunc(fixedOfficeExposureLimitCentimes / 100),
    fixedOfficeExposureLimitCentimes,
    merchantFeeBps: Number(cfg.merchantFeeBps),
    merchantFeePercent: Number(cfg.merchantFeeBps) / 100,
    customerFeeDinars: 0,
    merchantMonthlySubscriptionDinars: Math.trunc(merchantMonthlySubscriptionCentimes / 100),
    merchantMonthlySubscriptionCentimes,
    minPayoutDinars: Math.trunc(minPayoutCentimes / 100),
    minPayoutCentimes,
    accumulatedFeesDinars: Math.trunc(accumulatedFeesCentimes / 100),
    accumulatedFeesCentimes,
    updatedAt: toIsoOrNull(cfg.updatedAt),
  };
}

/**
 * Ensure the singleton `default` platform_config row exists (optionally locking it FOR UPDATE inside a tx).
 */
export async function ensurePlatformConfigInTx(txOrDb = db, { forUpdate = false } = {}) {
  let query = txOrDb
    .select()
    .from(platformConfig)
    .where(eq(platformConfig.configKey, 'default'))
    .limit(1);

  let [cfg] = forUpdate ? await query.for('update') : await query;

  if (!cfg) {
    await txOrDb
      .insert(platformConfig)
      .values({
        configKey: 'default',
        topUpPresetsDinars: [...DEFAULT_LIMITS.topUpPresetsDinars],
        customerTxLimitCentimes: DEFAULT_LIMITS.customerTxLimitCentimes,
        customerDailyLimitCentimes: DEFAULT_LIMITS.customerDailyLimitCentimes,
        customerMaxBalanceCentimes: DEFAULT_LIMITS.customerMaxBalanceCentimes,
        unverifiedMerchantTxLimitCentimes: DEFAULT_LIMITS.unverifiedMerchantTxLimitCentimes,
        verifiedMerchantTxLimitCentimes: DEFAULT_LIMITS.verifiedMerchantTxLimitCentimes,
        individualAgentExposureLimitCentimes: DEFAULT_LIMITS.individualAgentExposureLimitCentimes,
        fixedOfficeExposureLimitCentimes: DEFAULT_LIMITS.fixedOfficeExposureLimitCentimes,
        merchantFeeBps: DEFAULT_LIMITS.merchantFeeBps,
        merchantMonthlySubscriptionCentimes: DEFAULT_LIMITS.merchantMonthlySubscriptionCentimes,
        minPayoutCentimes: DEFAULT_LIMITS.minPayoutCentimes,
        accumulatedFeesCentimes: 0,
      })
      .onConflictDoNothing({ target: platformConfig.configKey });

    let reQuery = txOrDb
      .select()
      .from(platformConfig)
      .where(eq(platformConfig.configKey, 'default'))
      .limit(1);
    [cfg] = forUpdate ? await reQuery.for('update') : await reQuery;
  }

  return cfg;
}

/**
 * Sum completed outgoing customer payment transactions within the current `Africa/Algiers` (`UTC+1`) day.
 * MUST be called inside a transaction AFTER locking `customerWallet` with `SELECT ... FOR UPDATE`
 * so concurrent `Promise.all` payments cannot race past `customerDailyLimitCentimes`.
 */
export async function getCustomerDailyOutgoingSpendCentimesInTx(
  tx,
  customerWalletId,
  referenceDate = new Date()
) {
  const { startUtc, endUtc } = getAlgiersDayBoundsUtc(referenceDate);
  const [row] = await tx
    .select({
      spentCentimes: sql`COALESCE(SUM(${transactions.amount}), 0)`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.fromWalletId, customerWalletId),
        eq(transactions.type, 'payment'),
        eq(transactions.status, 'completed'),
        gte(transactions.createdAt, startUtc),
        lt(transactions.createdAt, endUtc)
      )
    );

  return Number(row?.spentCentimes ?? 0);
}

/**
 * Admin: Retrieve centralized platform limits, presets, and fee configuration
 * (`GET /api/admin/config/limits`)
 */
export async function getPlatformLimitsConfig(dbClient = db) {
  const cfg = await ensurePlatformConfigInTx(dbClient, { forUpdate: false });
  return {
    config: serializePlatformConfig(cfg),
  };
}

/**
 * Admin: Update centralized platform limits, presets, and merchant fee rules with an immutable audit log
 * (`PUT /api/admin/config/limits`)
 */
export async function updatePlatformLimitsConfig(
  { adminUserId, updates = {}, reason = null },
  dbClient = db
) {
  const parsedAdminId = Number(adminUserId);
  if (!Number.isSafeInteger(parsedAdminId) || parsedAdminId <= 0) {
    throw createConfigError('Invalid admin ID', 400);
  }

  const patch = {};

  if (updates.topUpPresetsDinars !== undefined) {
    if (!Array.isArray(updates.topUpPresetsDinars) || updates.topUpPresetsDinars.length === 0) {
      throw createConfigError(
        'topUpPresetsDinars must be a non-empty array of positive integers',
        400
      );
    }
    const set = new Set();
    for (const item of updates.topUpPresetsDinars) {
      set.add(parseWholeDinars(item, { fieldLabel: 'topUpPresetDinars' }));
    }
    patch.topUpPresetsDinars = [...set].sort((a, b) => a - b);
  }

  if (updates.customerTxLimitDinars !== undefined) {
    const val = parseWholeDinars(updates.customerTxLimitDinars, {
      fieldLabel: 'customerTxLimitDinars',
    });
    patch.customerTxLimitCentimes = val * 100;
  }

  if (updates.customerDailyLimitDinars !== undefined) {
    const val = parseWholeDinars(updates.customerDailyLimitDinars, {
      fieldLabel: 'customerDailyLimitDinars',
    });
    patch.customerDailyLimitCentimes = val * 100;
  }

  if (updates.customerMaxBalanceDinars !== undefined) {
    const val = parseWholeDinars(updates.customerMaxBalanceDinars, {
      fieldLabel: 'customerMaxBalanceDinars',
    });
    patch.customerMaxBalanceCentimes = val * 100;
  }

  if (updates.unverifiedMerchantTxLimitDinars !== undefined) {
    const val = validateNonNegativeWholeDinars(
      updates.unverifiedMerchantTxLimitDinars,
      'unverifiedMerchantTxLimitDinars'
    );
    patch.unverifiedMerchantTxLimitCentimes = val * 100;
  }

  if (updates.verifiedMerchantTxLimitDinars !== undefined) {
    const val = parseWholeDinars(updates.verifiedMerchantTxLimitDinars, {
      fieldLabel: 'verifiedMerchantTxLimitDinars',
    });
    patch.verifiedMerchantTxLimitCentimes = val * 100;
  }

  if (updates.individualAgentExposureLimitDinars !== undefined) {
    const val = parseWholeDinars(updates.individualAgentExposureLimitDinars, {
      fieldLabel: 'individualAgentExposureLimitDinars',
    });
    patch.individualAgentExposureLimitCentimes = val * 100;
  }

  if (updates.fixedOfficeExposureLimitDinars !== undefined) {
    const val = parseWholeDinars(updates.fixedOfficeExposureLimitDinars, {
      fieldLabel: 'fixedOfficeExposureLimitDinars',
    });
    patch.fixedOfficeExposureLimitCentimes = val * 100;
  }

  if (updates.merchantFeeBps !== undefined) {
    if (
      typeof updates.merchantFeeBps !== 'number' ||
      !Number.isFinite(updates.merchantFeeBps) ||
      !Number.isInteger(updates.merchantFeeBps) ||
      updates.merchantFeeBps < 0 ||
      updates.merchantFeeBps >= 10000
    ) {
      throw createConfigError('merchantFeeBps must be an integer between 0 and 9999', 400);
    }
    if (Math.round((100 * updates.merchantFeeBps) / 10000) >= 100) {
      throw createConfigError(
        'merchantFeeBps cannot produce a fee equal to or exceeding the minimum 1 DZD payment',
        400
      );
    }
    patch.merchantFeeBps = updates.merchantFeeBps;
  }

  if (updates.merchantMonthlySubscriptionDinars !== undefined) {
    const val = parseWholeDinars(updates.merchantMonthlySubscriptionDinars, {
      fieldLabel: 'merchantMonthlySubscriptionDinars',
    });
    patch.merchantMonthlySubscriptionCentimes = val * 100;
  }

  if (updates.minPayoutDinars !== undefined) {
    const val = validateNonNegativeWholeDinars(updates.minPayoutDinars, 'minPayoutDinars');
    patch.minPayoutCentimes = val * 100;
  }

  if (Object.keys(patch).length === 0) {
    throw createConfigError('At least one valid configuration field is required', 400);
  }

  return await dbClient.transaction(async (tx) => {
    const current = await ensurePlatformConfigInTx(tx, { forUpdate: true });
    const previousSnapshot = serializePlatformConfig(current);

    const nextTxLimit = patch.customerTxLimitCentimes ?? Number(current.customerTxLimitCentimes);
    const nextDailyLimit =
      patch.customerDailyLimitCentimes ?? Number(current.customerDailyLimitCentimes);

    if (nextTxLimit > nextDailyLimit) {
      throw createConfigError(
        'customerTxLimitDinars cannot exceed customerDailyLimitDinars',
        400
      );
    }

    const [updated] = await tx
      .update(platformConfig)
      .set({
        ...patch,
        updatedAt: new Date(),
      })
      .where(eq(platformConfig.id, current.id))
      .returning();

    const newSnapshot = serializePlatformConfig(updated);

    // Strip runtime accumulatedFees from config-change snapshots to keep audit focused on rules
    await tx.insert(configAudits).values({
      adminId: parsedAdminId,
      previousConfig: previousSnapshot,
      newConfig: newSnapshot,
      reason:
        typeof reason === 'string' && reason.trim() !== ''
          ? reason.trim()
          : 'Admin updated centralized platform configuration',
    });

    return {
      message: 'Centralized platform configuration updated',
      config: newSnapshot,
    };
  });
}

/**
 * Admin: List immutable configuration change audit logs (`GET /api/admin/config/audits`)
 */
export async function listConfigAudits(dbClient = db) {
  const rows = await dbClient
    .select()
    .from(configAudits)
    .orderBy(desc(configAudits.createdAt), desc(configAudits.id));

  return {
    audits: rows.map((r) => ({
      id: r.id,
      adminId: r.adminId,
      previousConfig: r.previousConfig,
      newConfig: r.newConfig,
      reason: r.reason,
      createdAt: toIsoOrNull(r.createdAt),
    })),
  };
}
