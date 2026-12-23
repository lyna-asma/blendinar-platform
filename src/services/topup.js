import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  users,
  wallets,
  offices,
  agentProfiles,
  passportVerifications,
  platformConfig,
  topUps,
  riskFlags,
} from '../db/schema.js';
import { ensureWalletInTx } from './wallet.js';
import { extractRawAmountInput, parseWholeDinars } from './validation.js';

export const DEFAULT_TOP_UP_PRESETS_DINARS = [1000, 2000, 5000, 10000, 20000];
export const DEFAULT_CUSTOMER_MAX_BALANCE_CENTIMES = 20000000; // 200,000 DZD

function createTopUpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parsePositiveId(raw, label = 'ID') {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw createTopUpError(`Invalid ${label}`, 400);
    }
    return raw;
  }
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw.trim())) {
    throw createTopUpError(`Invalid ${label}`, 400);
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw createTopUpError(`Invalid ${label}`, 400);
  }
  return parsed;
}

export async function ensurePlatformConfig(dbClient = db) {
  let [cfg] = await dbClient
    .select()
    .from(platformConfig)
    .where(eq(platformConfig.configKey, 'default'))
    .limit(1);

  if (!cfg) {
    await dbClient
      .insert(platformConfig)
      .values({
        configKey: 'default',
        topUpPresetsDinars: DEFAULT_TOP_UP_PRESETS_DINARS,
        customerMaxBalanceCentimes: DEFAULT_CUSTOMER_MAX_BALANCE_CENTIMES,
      })
      .onConflictDoNothing({ target: platformConfig.configKey });

    [cfg] = await dbClient
      .select()
      .from(platformConfig)
      .where(eq(platformConfig.configKey, 'default'))
      .limit(1);
  }

  return cfg;
}

export async function getTopUpConfig(dbClient = db) {
  const cfg = await ensurePlatformConfig(dbClient);
  const presetsDinars = Array.isArray(cfg.topUpPresetsDinars)
    ? cfg.topUpPresetsDinars
    : DEFAULT_TOP_UP_PRESETS_DINARS;

  return {
    presetsDinars,
    customerMaxBalanceDinars: Math.trunc(cfg.customerMaxBalanceCentimes / 100),
    customerMaxBalanceCentimes: cfg.customerMaxBalanceCentimes,
    updatedAt: cfg.updatedAt,
  };
}

export async function updateTopUpPresets({ presetsDinars }, dbClient = db) {
  if (!Array.isArray(presetsDinars) || presetsDinars.length === 0) {
    throw createTopUpError('presetsDinars must be a non-empty array of positive integers', 400);
  }

  const parsedSet = new Set();
  for (const val of presetsDinars) {
    const dinars = parseWholeDinars(val, { fieldLabel: 'presetDinars' });
    parsedSet.add(dinars);
  }
  const normalized = [...parsedSet].sort((a, b) => a - b);

  await ensurePlatformConfig(dbClient);

  const [updated] = await dbClient
    .update(platformConfig)
    .set({
      topUpPresetsDinars: normalized,
      updatedAt: sql`now()`,
    })
    .where(eq(platformConfig.configKey, 'default'))
    .returning();

  return {
    presetsDinars: updated.topUpPresetsDinars,
    customerMaxBalanceDinars: Math.trunc(updated.customerMaxBalanceCentimes / 100),
    customerMaxBalanceCentimes: updated.customerMaxBalanceCentimes,
    updatedAt: updated.updatedAt,
  };
}

export async function getCustomerPendingTopUpsSummary(customerId, dbClient = db) {
  const rows = await dbClient
    .select({
      topUp: topUps,
      agentUser: users,
      agentProfile: agentProfiles,
    })
    .from(topUps)
    .innerJoin(users, eq(topUps.agentId, users.id))
    .leftJoin(agentProfiles, eq(agentProfiles.userId, users.id))
    .where(
      and(
        eq(topUps.customerId, customerId),
        inArray(topUps.status, ['pending_hand_in', 'shortage_hold'])
      )
    )
    .orderBy(desc(topUps.createdAt), desc(topUps.id));

  let pendingCentimes = 0;
  const pendingItems = rows.map(({ topUp, agentUser, agentProfile }) => {
    pendingCentimes += Number(topUp.amountCentimes);
    return {
      id: topUp.id,
      amountDinars: Math.trunc(Number(topUp.amountCentimes) / 100),
      amountCentimes: Number(topUp.amountCentimes),
      status: topUp.status,
      notYetSpendable: true,
      agent: {
        id: agentUser.id,
        name: agentUser.name,
        agentType: agentProfile?.agentType ?? null,
        verificationCode: agentProfile?.verificationCode ?? null,
      },
      createdAt: topUp.createdAt,
    };
  });

  return {
    pendingTopUpsDinars: Math.trunc(pendingCentimes / 100),
    pendingTopUpsCentimes: pendingCentimes,
    pendingTopUps: pendingItems,
  };
}

export async function getCustomerTopUps(customerId, dbClient = db) {
  const rows = await dbClient
    .select({
      topUp: topUps,
      agentUser: users,
      agentProfile: agentProfiles,
    })
    .from(topUps)
    .innerJoin(users, eq(topUps.agentId, users.id))
    .leftJoin(agentProfiles, eq(agentProfiles.userId, users.id))
    .where(eq(topUps.customerId, customerId))
    .orderBy(desc(topUps.createdAt), desc(topUps.id));

  let pendingCentimes = 0;
  const items = rows.map(({ topUp, agentUser, agentProfile }) => {
    const isPending =
      topUp.status === 'pending_hand_in' || topUp.status === 'shortage_hold';
    if (isPending) {
      pendingCentimes += Number(topUp.amountCentimes);
    }
    return {
      id: topUp.id,
      amountDinars: Math.trunc(Number(topUp.amountCentimes) / 100),
      amountCentimes: Number(topUp.amountCentimes),
      status: topUp.status,
      notYetSpendable: isPending,
      agent: {
        id: agentUser.id,
        name: agentUser.name,
        agentType: agentProfile?.agentType ?? null,
        verificationCode: agentProfile?.verificationCode ?? null,
      },
      notes: topUp.notes ?? null,
      createdAt: topUp.createdAt,
    };
  });

  return {
    pendingTopUpsDinars: Math.trunc(pendingCentimes / 100),
    pendingTopUpsCentimes: pendingCentimes,
    topUps: items,
  };
}

export async function getAgentTopUps(agentUserId, dbClient = db) {
  const [profile] = await dbClient
    .select()
    .from(agentProfiles)
    .where(eq(agentProfiles.userId, agentUserId))
    .limit(1);

  if (!profile) {
    throw createTopUpError('Agent profile not found', 404);
  }

  const rows = await dbClient
    .select({
      topUp: topUps,
      customer: users,
    })
    .from(topUps)
    .innerJoin(users, eq(topUps.customerId, users.id))
    .where(eq(topUps.agentId, agentUserId))
    .orderBy(desc(topUps.createdAt), desc(topUps.id));

  return {
    agentExposure: {
      cashExposureLimitDinars: Math.trunc(profile.cashExposureLimitCentimes / 100),
      cashExposureLimitCentimes: profile.cashExposureLimitCentimes,
      currentExposureDinars: Math.trunc(profile.currentExposureCentimes / 100),
      currentExposureCentimes: profile.currentExposureCentimes,
      remainingExposureDinars: Math.trunc(
        Math.max(0, profile.cashExposureLimitCentimes - profile.currentExposureCentimes) / 100
      ),
      isPrepaidFloat: false,
    },
    topUps: rows.map(({ topUp, customer }) => ({
      id: topUp.id,
      handInId: topUp.handInId ?? null,
      amountDinars: Math.trunc(Number(topUp.amountCentimes) / 100),
      amountCentimes: Number(topUp.amountCentimes),
      status: topUp.status,
      customer: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
      },
      createdAt: topUp.createdAt,
    })),
  };
}

/**
 * Option B Agent Cash-Receipt Recording (Task 24).
 * Records a pending_hand_in top-up without crediting Spendable Balance.
 */
export async function recordAgentCashTopUp(
  { agentUserId, customerId, customerEmail, amountDinars, amount, body, notes },
  dbClient = db
) {
  const { hasValue, rawAmount } = extractRawAmountInput({
    amountDinars,
    amount,
    body,
  });

  const validDinars = parseWholeDinars(rawAmount, { hasValue });
  const amountCentimes = validDinars * 100;

  if (customerId === undefined && (typeof customerEmail !== 'string' || customerEmail.trim() === '')) {
    throw createTopUpError('customerId or customerEmail is required', 400);
  }

  const parsedCustomerId =
    customerId !== undefined ? parsePositiveId(customerId, 'customerId') : null;
  const normalizedCustomerEmail =
    parsedCustomerId === null ? customerEmail.trim().toLowerCase() : null;

  return dbClient.transaction(async (tx) => {
    const cfg = await ensurePlatformConfig(tx);
    const activePresets = Array.isArray(cfg.topUpPresetsDinars)
      ? cfg.topUpPresetsDinars
      : DEFAULT_TOP_UP_PRESETS_DINARS;

    if (!activePresets.includes(validDinars)) {
      throw createTopUpError(
        `Amount must match an active top-up preset (${activePresets.join(', ')} DZD)`,
        400
      );
    }

    // Lookup target customer ID first so we can lock users in deterministic ascending ID order
    let targetCustomerRow;
    if (parsedCustomerId !== null) {
      [targetCustomerRow] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, parsedCustomerId))
        .limit(1);
    } else {
      [targetCustomerRow] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, normalizedCustomerEmail))
        .limit(1);
    }

    if (!targetCustomerRow) {
      throw createTopUpError('Customer not found', 404);
    }

    if (targetCustomerRow.id === agentUserId) {
      throw createTopUpError('Agents cannot top up their own account', 400);
    }

    // Deterministic ascending lock order on users
    const lockIds = [agentUserId, targetCustomerRow.id].sort((a, b) => a - b);
    const lockedUsers = [];
    for (const uid of lockIds) {
      const [u] = await tx
        .select()
        .from(users)
        .where(eq(users.id, uid))
        .for('update')
        .limit(1);
      if (u) lockedUsers.push(u);
    }

    const agentUser = lockedUsers.find((u) => u.id === agentUserId);
    const customerUser = lockedUsers.find((u) => u.id === targetCustomerRow.id);

    if (!agentUser || agentUser.role !== 'agent') {
      throw createTopUpError('Only active employee agents can record cash top-ups', 403);
    }
    if (agentUser.status === 'suspended') {
      throw createTopUpError('Account suspended', 403);
    }

    const [agentProfile] = await tx
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, agentUserId))
      .for('update')
      .limit(1);

    if (!agentProfile) {
      throw createTopUpError('Agent profile not found', 404);
    }
    if (!agentProfile.active) {
      throw createTopUpError('Agent profile is inactive', 403);
    }

    if (agentProfile.agentType === 'fixed_office' && agentProfile.officeId) {
      const [office] = await tx
        .select()
        .from(offices)
        .where(eq(offices.id, agentProfile.officeId))
        .limit(1);
      if (!office || !office.active) {
        throw createTopUpError('Assigned office is inactive', 403);
      }
    }

    if (!customerUser) {
      throw createTopUpError('Customer not found', 404);
    }
    if (customerUser.role !== 'customer') {
      throw createTopUpError('Target user must be a customer', 400);
    }
    if (customerUser.status === 'suspended') {
      throw createTopUpError('Customer account is suspended', 403);
    }
    if (!customerUser.emailVerified) {
      throw createTopUpError('Customer email is not verified', 403);
    }
    if (!customerUser.passportVerified || customerUser.kycStatus !== 'verified') {
      throw createTopUpError('Customer passport verification is required before cash top-ups', 403);
    }

    const [passportRow] = await tx
      .select()
      .from(passportVerifications)
      .where(eq(passportVerifications.userId, customerUser.id))
      .limit(1);
    if (!passportRow || new Date() > new Date(passportRow.expiresAt)) {
      throw createTopUpError('Customer passport verification has expired', 403);
    }

    const wallet = await ensureWalletInTx(tx, customerUser.id);
    const [lockedWallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, wallet.id))
      .for('update')
      .limit(1);

    const existingPendingRows = await tx
      .select({ amountCentimes: topUps.amountCentimes })
      .from(topUps)
      .where(
        and(
          eq(topUps.customerId, customerUser.id),
          inArray(topUps.status, ['pending_hand_in', 'shortage_hold'])
        )
      );

    let existingPendingCentimes = 0;
    for (const r of existingPendingRows) {
      existingPendingCentimes += Number(r.amountCentimes);
    }

    const spendableCentimes = Number(lockedWallet.balance);
    const lockedRefundCentimes = Number(lockedWallet.lockedRefundBalance || 0);
    const maxBalanceCentimes = Number(cfg.customerMaxBalanceCentimes);

    if (
      spendableCentimes + lockedRefundCentimes + existingPendingCentimes + amountCentimes >
      maxBalanceCentimes
    ) {
      throw createTopUpError(
        `Customer wallet cap of ${Math.trunc(maxBalanceCentimes / 100)} DZD exceeded`,
        400
      );
    }

    const currentExposure = Number(agentProfile.currentExposureCentimes);
    const exposureLimit = Number(agentProfile.cashExposureLimitCentimes);

    if (currentExposure + amountCentimes > exposureLimit) {
      throw createTopUpError(
        `Agent cash exposure limit of ${Math.trunc(exposureLimit / 100)} DZD exceeded`,
        400
      );
    }

    const [createdTopUp] = await tx
      .insert(topUps)
      .values({
        customerId: customerUser.id,
        agentId: agentUserId,
        officeId: agentProfile.officeId ?? null,
        amountCentimes,
        status: 'pending_hand_in',
        notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null,
      })
      .returning();

    const newExposure = currentExposure + amountCentimes;
    await tx
      .update(agentProfiles)
      .set({
        currentExposureCentimes: newExposure,
        updatedAt: sql`now()`,
      })
      .where(eq(agentProfiles.id, agentProfile.id));

    // Informational-only 80% exposure warning flag (never auto-bans)
    if (newExposure * 100 >= exposureLimit * 80) {
      await tx.insert(riskFlags).values({
        flagType: 'high_exposure',
        severity: 'warning',
        agentId: agentUserId,
        message: `Agent ${agentProfile.verificationCode} reached ${Math.trunc((newExposure * 100) / exposureLimit)}% of Cash Exposure Limit (${Math.trunc(newExposure / 100)} / ${Math.trunc(exposureLimit / 100)} DZD).`,
        informationalOnly: true,
      });
    }

    const newPendingCentimes = existingPendingCentimes + amountCentimes;

    return {
      message: 'Cash top-up recorded as Pending (Not yet spendable)',
      topUp: {
        id: createdTopUp.id,
        customerId: customerUser.id,
        agentId: agentUserId,
        officeId: createdTopUp.officeId ?? null,
        amountDinars: validDinars,
        amountCentimes,
        status: createdTopUp.status,
        notYetSpendable: true,
        agent: {
          id: agentUser.id,
          name: agentUser.name,
          agentType: agentProfile.agentType,
          verificationCode: agentProfile.verificationCode,
        },
        createdAt: createdTopUp.createdAt,
      },
      agentExposure: {
        cashExposureLimitDinars: Math.trunc(exposureLimit / 100),
        currentExposureDinars: Math.trunc(newExposure / 100),
        remainingExposureDinars: Math.trunc((exposureLimit - newExposure) / 100),
        isPrepaidFloat: false,
      },
      customerBalances: {
        spendableBalanceDinars: Math.trunc(spendableCentimes / 100),
        spendableBalanceCentimes: spendableCentimes,
        pendingTopUpsDinars: Math.trunc(newPendingCentimes / 100),
        pendingTopUpsCentimes: newPendingCentimes,
        lockedRefundBalanceDinars: 0,
        lockedRefundBalanceCentimes: 0,
      },
    };
  });
}
