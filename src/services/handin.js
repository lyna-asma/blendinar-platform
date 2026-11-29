import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  users,
  wallets,
  transactions,
  agentProfiles,
  topUps,
  cashHandIns,
  shortageAudits,
  riskFlags,
} from '../db/schema.js';
import { ensureWalletInTx } from './wallet.js';
import { ensurePlatformConfig } from './topup.js';
import { MAX_SAFE_DINARS, parseWholeDinars } from './validation.js';

function createHandInError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parsePositiveId(raw, label = 'ID') {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw createHandInError(`Invalid ${label}`, 400);
    }
    return raw;
  }
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw.trim())) {
    throw createHandInError(`Invalid ${label}`, 400);
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw createHandInError(`Invalid ${label}`, 400);
  }
  return parsed;
}

function serializeHandIn(handIn) {
  return {
    id: handIn.id,
    agentId: handIn.agentId,
    officeId: handIn.officeId ?? null,
    expectedAmountDinars: Math.trunc(Number(handIn.expectedAmountCentimes) / 100),
    expectedAmountCentimes: Number(handIn.expectedAmountCentimes),
    confirmedAmountDinars:
      handIn.confirmedAmountCentimes !== null && handIn.confirmedAmountCentimes !== undefined
        ? Math.trunc(Number(handIn.confirmedAmountCentimes) / 100)
        : null,
    confirmedAmountCentimes:
      handIn.confirmedAmountCentimes !== null && handIn.confirmedAmountCentimes !== undefined
        ? Number(handIn.confirmedAmountCentimes)
        : null,
    shortageAmountDinars: Math.trunc(Number(handIn.shortageAmountCentimes ?? 0) / 100),
    shortageAmountCentimes: Number(handIn.shortageAmountCentimes ?? 0),
    status: handIn.status,
    confirmedByAdminId: handIn.confirmedByAdminId ?? null,
    notes: handIn.notes ?? null,
    submittedAt: handIn.submittedAt,
    confirmedAt: handIn.confirmedAt ?? null,
  };
}

/**
 * Agent submits a cash hand-in batch of their pending_hand_in top-ups (Task 25).
 */
export async function submitAgentHandIn({ agentUserId, topUpIds, notes } = {}, dbClient = db) {
  let requestedIds = null;
  if (topUpIds !== undefined) {
    if (!Array.isArray(topUpIds) || topUpIds.length === 0) {
      throw createHandInError('topUpIds must be a non-empty array of positive integers', 400);
    }
    requestedIds = [...new Set(topUpIds.map((id) => parsePositiveId(id, 'topUpId')))].sort(
      (a, b) => a - b
    );
  }

  return dbClient.transaction(async (tx) => {
    const [agentUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, agentUserId))
      .for('update')
      .limit(1);

    if (!agentUser || agentUser.role !== 'agent') {
      throw createHandInError('Only active employee agents can submit cash hand-ins', 403);
    }
    if (agentUser.status === 'suspended') {
      throw createHandInError('Account suspended', 403);
    }

    const [agentProfile] = await tx
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, agentUserId))
      .for('update')
      .limit(1);

    if (!agentProfile || !agentProfile.active) {
      throw createHandInError('Agent profile is inactive', 403);
    }

    let lockedTopUps;
    if (requestedIds) {
      lockedTopUps = await tx
        .select()
        .from(topUps)
        .where(inArray(topUps.id, requestedIds))
        .orderBy(asc(topUps.id))
        .for('update');

      if (lockedTopUps.length !== requestedIds.length) {
        throw createHandInError('One or more requested top-ups were not found', 404);
      }

      for (const tu of lockedTopUps) {
        if (tu.agentId !== agentUserId) {
          throw createHandInError('Cannot submit another agent’s top-up in your hand-in', 403);
        }
        if (tu.status !== 'pending_hand_in' || tu.handInId !== null) {
          throw createHandInError(
            `Top-up #${tu.id} is not eligible for hand-in submission`,
            409
          );
        }
      }
    } else {
      lockedTopUps = await tx
        .select()
        .from(topUps)
        .where(
          and(
            eq(topUps.agentId, agentUserId),
            eq(topUps.status, 'pending_hand_in'),
            isNull(topUps.handInId)
          )
        )
        .orderBy(asc(topUps.id))
        .for('update');

      if (lockedTopUps.length === 0) {
        throw createHandInError('No pending top-ups available for hand-in', 400);
      }
    }

    let expectedAmountCentimes = 0;
    for (const tu of lockedTopUps) {
      expectedAmountCentimes += Number(tu.amountCentimes);
    }

    const [createdHandIn] = await tx
      .insert(cashHandIns)
      .values({
        agentId: agentUserId,
        officeId: agentProfile.officeId ?? null,
        expectedAmountCentimes,
        status: 'submitted',
        notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null,
      })
      .returning();

    const linkedIds = lockedTopUps.map((tu) => tu.id);
    await tx
      .update(topUps)
      .set({
        handInId: createdHandIn.id,
        updatedAt: sql`now()`,
      })
      .where(inArray(topUps.id, linkedIds));

    return {
      message: 'Cash hand-in batch submitted for Administrator confirmation',
      handIn: serializeHandIn(createdHandIn),
      topUpIds: linkedIds,
    };
  });
}

/**
 * Admin confirms Option B Agent Cash Hand-In (Task 25).
 * Atomically transitions top-ups to confirmed, credits customer Spendable Balances,
 * lowers Agent cash exposure, and appends immutable ledger transactions.
 */
export async function confirmAdminHandIn(
  {
    adminUserId,
    handInId: handInIdRaw,
    receivedAmountDinars,
    notes,
    _testFailureAfterBalanceUpdate = false,
  },
  dbClient = db
) {
  const handInId = parsePositiveId(handInIdRaw, 'handInId');

  let explicitReceivedDinars = null;
  if (receivedAmountDinars !== undefined) {
    if (
      typeof receivedAmountDinars !== 'number' ||
      !Number.isFinite(receivedAmountDinars) ||
      !Number.isInteger(receivedAmountDinars) ||
      receivedAmountDinars < 0 ||
      receivedAmountDinars > MAX_SAFE_DINARS
    ) {
      throw createHandInError(
        'receivedAmountDinars must be a non-negative integer within safe bounds',
        400
      );
    }
    explicitReceivedDinars = receivedAmountDinars;
  }

  return dbClient.transaction(async (tx) => {
    const [handIn] = await tx
      .select()
      .from(cashHandIns)
      .where(eq(cashHandIns.id, handInId))
      .for('update')
      .limit(1);

    if (!handIn) {
      throw createHandInError('Cash hand-in batch not found', 404);
    }

    if (handIn.status !== 'submitted') {
      throw createHandInError(`Cash hand-in batch is already ${handIn.status}`, 409);
    }

    const expectedCentimes = Number(handIn.expectedAmountCentimes);
    const receivedCentimes =
      explicitReceivedDinars !== null ? explicitReceivedDinars * 100 : expectedCentimes;

    if (receivedCentimes > expectedCentimes) {
      throw createHandInError(
        `Received amount cannot exceed expected batch amount (${Math.trunc(expectedCentimes / 100)} DZD)`,
        400
      );
    }

    const linkedTopUps = await tx
      .select()
      .from(topUps)
      .where(eq(topUps.handInId, handIn.id))
      .orderBy(asc(topUps.id))
      .for('update');

    if (linkedTopUps.length === 0) {
      throw createHandInError('Cash hand-in batch has no linked top-ups', 400);
    }

    for (const tu of linkedTopUps) {
      if (tu.status !== 'pending_hand_in') {
        throw createHandInError(`Linked top-up #${tu.id} is not pending_hand_in`, 409);
      }
    }

    // O-05 Confirmed: Any shortage places the ENTIRE batch into shortage_hold with 0 Dinars released
    if (receivedCentimes < expectedCentimes) {
      const shortageCentimes = expectedCentimes - receivedCentimes;

      await tx
        .update(topUps)
        .set({
          status: 'shortage_hold',
          updatedAt: sql`now()`,
        })
        .where(eq(topUps.handInId, handIn.id));

      const [shortHandIn] = await tx
        .update(cashHandIns)
        .set({
          status: 'shortage_hold',
          confirmedAmountCentimes: receivedCentimes,
          shortageAmountCentimes: shortageCentimes,
          confirmedByAdminId: adminUserId,
          notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : handIn.notes,
          confirmedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(cashHandIns.id, handIn.id))
        .returning();

      const [audit] = await tx
        .insert(shortageAudits)
        .values({
          handInId: handIn.id,
          agentId: handIn.agentId,
          adminId: adminUserId,
          eventType: 'shortage_recorded',
          expectedAmountCentimes: expectedCentimes,
          receivedAmountCentimes: receivedCentimes,
          shortageAmountCentimes: shortageCentimes,
          confirmedTopUpIds: [],
          disputedTopUpIds: linkedTopUps.map((tu) => tu.id),
          notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null,
        })
        .returning();

      const [flag] = await tx
        .insert(riskFlags)
        .values({
          flagType: 'cash_shortage',
          severity: 'high',
          agentId: handIn.agentId,
          handInId: handIn.id,
          message: `Cash shortage of ${Math.trunc(shortageCentimes / 100)} DZD on hand-in #${handIn.id} (expected ${Math.trunc(expectedCentimes / 100)} DZD, received ${Math.trunc(receivedCentimes / 100)} DZD). Batch placed in shortage_hold for Admin review.`,
          informationalOnly: true,
        })
        .returning();

      return {
        message:
          'Cash shortage detected; entire batch placed in shortage_hold with 0 Dinars released',
        handIn: serializeHandIn(shortHandIn),
        shortageAudit: audit,
        riskFlag: flag,
        releasedTopUpsCount: 0,
        totalReleasedDinars: 0,
      };
    }

    const [agentProfile] = await tx
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, handIn.agentId))
      .for('update')
      .limit(1);

    if (!agentProfile) {
      throw createHandInError('Agent profile not found', 404);
    }

    const cfg = await ensurePlatformConfig(tx);
    const maxBalanceCentimes = Number(cfg.customerMaxBalanceCentimes);

    // Ensure wallets exist and lock them in deterministic ascending wallet ID order
    const uniqueCustomerIds = [...new Set(linkedTopUps.map((tu) => tu.customerId))].sort(
      (a, b) => a - b
    );
    const ensuredWallets = [];
    for (const cid of uniqueCustomerIds) {
      const w = await ensureWalletInTx(tx, cid);
      ensuredWallets.push(w);
    }
    ensuredWallets.sort((a, b) => a.id - b.id);

    const lockedWalletsByUserId = new Map();
    for (const w of ensuredWallets) {
      const [locked] = await tx
        .select()
        .from(wallets)
        .where(eq(wallets.id, w.id))
        .for('update')
        .limit(1);
      lockedWalletsByUserId.set(locked.userId, locked);
    }

    // Group top-ups per customer and verify max balance cap inside the lock
    const creditByCustomer = new Map();
    for (const tu of linkedTopUps) {
      const prev = creditByCustomer.get(tu.customerId) ?? 0;
      creditByCustomer.set(tu.customerId, prev + Number(tu.amountCentimes));
    }

    for (const [cid, addCentimes] of creditByCustomer.entries()) {
      const wallet = lockedWalletsByUserId.get(cid);
      if (Number(wallet.balance) + addCentimes > maxBalanceCentimes) {
        throw createHandInError(
          `Customer #${cid} wallet cap of ${Math.trunc(maxBalanceCentimes / 100)} DZD exceeded`,
          400
        );
      }
    }

    if (Number(agentProfile.currentExposureCentimes) < expectedCentimes) {
      throw createHandInError('Agent exposure is lower than batch expected amount', 409);
    }

    // Credit each customer's Spendable Balance & append immutable ledger row per top-up
    for (const tu of linkedTopUps) {
      const wallet = lockedWalletsByUserId.get(tu.customerId);
      const newBalance = Number(wallet.balance) + Number(tu.amountCentimes);
      wallet.balance = newBalance;

      await tx
        .update(wallets)
        .set({ balance: newBalance })
        .where(eq(wallets.id, wallet.id));

      await tx.insert(transactions).values({
        type: 'top_up',
        fromWalletId: null,
        toWalletId: wallet.id,
        amount: Number(tu.amountCentimes),
        feeAmount: 0,
        status: 'completed',
        referenceId: tu.id,
        description: `Option B cash top-up confirmed via hand-in #${handIn.id}`,
      });
    }

    if (_testFailureAfterBalanceUpdate && process.env.NODE_ENV !== 'production') {
      throw new Error('Simulated failure after balance update');
    }

    await tx
      .update(topUps)
      .set({
        status: 'confirmed',
        updatedAt: sql`now()`,
      })
      .where(eq(topUps.handInId, handIn.id));

    const newExposure = Number(agentProfile.currentExposureCentimes) - expectedCentimes;
    await tx
      .update(agentProfiles)
      .set({
        currentExposureCentimes: newExposure,
        updatedAt: sql`now()`,
      })
      .where(eq(agentProfiles.id, agentProfile.id));

    const [confirmedHandIn] = await tx
      .update(cashHandIns)
      .set({
        status: 'confirmed',
        confirmedAmountCentimes: expectedCentimes,
        shortageAmountCentimes: 0,
        confirmedByAdminId: adminUserId,
        notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : handIn.notes,
        confirmedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(eq(cashHandIns.id, handIn.id))
      .returning();

    return {
      message: 'Cash hand-in confirmed and customer spendable balances credited',
      handIn: serializeHandIn(confirmedHandIn),
      releasedTopUpsCount: linkedTopUps.length,
      totalReleasedDinars: Math.trunc(expectedCentimes / 100),
      agentExposure: {
        cashExposureLimitDinars: Math.trunc(Number(agentProfile.cashExposureLimitCentimes) / 100),
        currentExposureDinars: Math.trunc(newExposure / 100),
        remainingExposureDinars: Math.trunc(
          (Number(agentProfile.cashExposureLimitCentimes) - newExposure) / 100
        ),
        isPrepaidFloat: false,
      },
    };
  });
}

export async function listAgentHandIns(agentUserId, dbClient = db) {
  const rows = await dbClient
    .select()
    .from(cashHandIns)
    .where(eq(cashHandIns.agentId, agentUserId))
    .orderBy(desc(cashHandIns.submittedAt), desc(cashHandIns.id));

  return { handIns: rows.map(serializeHandIn) };
}

export async function listAdminHandIns({ status } = {}, dbClient = db) {
  const rows = await dbClient
    .select()
    .from(cashHandIns)
    .where(status ? eq(cashHandIns.status, status) : undefined)
    .orderBy(desc(cashHandIns.submittedAt), desc(cashHandIns.id));

  return { handIns: rows.map(serializeHandIn) };
}

/**
 * Admin explicit reconciliation of a shortage_hold batch (Task 26, O-05 Confirmed).
 * Releases ONLY explicitly confirmed cash-backed receipts (<= received_amount) and marks the rest disputed.
 */
export async function reconcileShortageHandIn(
  { adminUserId, handInId: handInIdRaw, confirmedTopUpIds = [], notes },
  dbClient = db
) {
  const handInId = parsePositiveId(handInIdRaw, 'handInId');

  if (!Array.isArray(confirmedTopUpIds)) {
    throw createHandInError('confirmedTopUpIds must be an array of top-up IDs', 400);
  }
  const uniqueConfirmedIds = [
    ...new Set(confirmedTopUpIds.map((id) => parsePositiveId(id, 'topUpId'))),
  ].sort((a, b) => a - b);

  return dbClient.transaction(async (tx) => {
    const [handIn] = await tx
      .select()
      .from(cashHandIns)
      .where(eq(cashHandIns.id, handInId))
      .for('update')
      .limit(1);

    if (!handIn) {
      throw createHandInError('Cash hand-in batch not found', 404);
    }
    if (handIn.status !== 'shortage_hold') {
      throw createHandInError(`Cash hand-in batch is ${handIn.status}, not shortage_hold`, 409);
    }

    const linkedTopUps = await tx
      .select()
      .from(topUps)
      .where(eq(topUps.handInId, handIn.id))
      .orderBy(asc(topUps.id))
      .for('update');

    const linkedIdSet = new Set(linkedTopUps.map((tu) => tu.id));
    for (const cid of uniqueConfirmedIds) {
      if (!linkedIdSet.has(cid)) {
        throw createHandInError(`Top-up #${cid} does not belong to hand-in #${handIn.id}`, 400);
      }
    }

    const confirmedSet = new Set(uniqueConfirmedIds);
    const confirmedTopUps = linkedTopUps.filter((tu) => confirmedSet.has(tu.id));
    const disputedTopUps = linkedTopUps.filter((tu) => !confirmedSet.has(tu.id));

    const totalConfirmedCentimes = confirmedTopUps.reduce(
      (sum, tu) => sum + Number(tu.amountCentimes),
      0
    );
    const receivedCentimes = Number(handIn.confirmedAmountCentimes ?? 0);

    if (totalConfirmedCentimes > receivedCentimes) {
      throw createHandInError(
        `Confirmed top-ups total (${Math.trunc(totalConfirmedCentimes / 100)} DZD) exceeds actual cash received (${Math.trunc(receivedCentimes / 100)} DZD)`,
        400
      );
    }

    const [agentProfile] = await tx
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, handIn.agentId))
      .for('update')
      .limit(1);

    if (!agentProfile) {
      throw createHandInError('Agent profile not found', 404);
    }

    if (confirmedTopUps.length > 0) {
      const cfg = await ensurePlatformConfig(tx);
      const maxBalanceCentimes = Number(cfg.customerMaxBalanceCentimes);

      const uniqueCustomerIds = [...new Set(confirmedTopUps.map((tu) => tu.customerId))].sort(
        (a, b) => a - b
      );
      const ensuredWallets = [];
      for (const cid of uniqueCustomerIds) {
        ensuredWallets.push(await ensureWalletInTx(tx, cid));
      }
      ensuredWallets.sort((a, b) => a.id - b.id);

      const lockedWalletsByUserId = new Map();
      for (const w of ensuredWallets) {
        const [locked] = await tx
          .select()
          .from(wallets)
          .where(eq(wallets.id, w.id))
          .for('update')
          .limit(1);
        lockedWalletsByUserId.set(locked.userId, locked);
      }

      const creditByCustomer = new Map();
      for (const tu of confirmedTopUps) {
        creditByCustomer.set(
          tu.customerId,
          (creditByCustomer.get(tu.customerId) ?? 0) + Number(tu.amountCentimes)
        );
      }
      for (const [cid, addCentimes] of creditByCustomer.entries()) {
        const wallet = lockedWalletsByUserId.get(cid);
        if (Number(wallet.balance) + addCentimes > maxBalanceCentimes) {
          throw createHandInError(
            `Customer #${cid} wallet cap of ${Math.trunc(maxBalanceCentimes / 100)} DZD exceeded`,
            400
          );
        }
      }

      for (const tu of confirmedTopUps) {
        const wallet = lockedWalletsByUserId.get(tu.customerId);
        const newBalance = Number(wallet.balance) + Number(tu.amountCentimes);
        wallet.balance = newBalance;

        await tx
          .update(wallets)
          .set({ balance: newBalance })
          .where(eq(wallets.id, wallet.id));

        await tx.insert(transactions).values({
          type: 'top_up',
          fromWalletId: null,
          toWalletId: wallet.id,
          amount: Number(tu.amountCentimes),
          feeAmount: 0,
          status: 'completed',
          referenceId: tu.id,
          description: `Option B cash top-up reconciled from shortage_hold hand-in #${handIn.id}`,
        });
      }

      await tx
        .update(topUps)
        .set({ status: 'confirmed', updatedAt: sql`now()` })
        .where(inArray(topUps.id, uniqueConfirmedIds));

      const newExposure = Math.max(
        0,
        Number(agentProfile.currentExposureCentimes) - totalConfirmedCentimes
      );
      await tx
        .update(agentProfiles)
        .set({ currentExposureCentimes: newExposure, updatedAt: sql`now()` })
        .where(eq(agentProfiles.id, agentProfile.id));
    }

    if (disputedTopUps.length > 0) {
      await tx
        .update(topUps)
        .set({ status: 'disputed', updatedAt: sql`now()` })
        .where(
          inArray(
            topUps.id,
            disputedTopUps.map((tu) => tu.id)
          )
        );
    }

    const [reconciledHandIn] = await tx
      .update(cashHandIns)
      .set({
        status: 'reconciled',
        notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : handIn.notes,
        updatedAt: sql`now()`,
      })
      .where(eq(cashHandIns.id, handIn.id))
      .returning();

    const [audit] = await tx
      .insert(shortageAudits)
      .values({
        handInId: handIn.id,
        agentId: handIn.agentId,
        adminId: adminUserId,
        eventType: 'shortage_reconciled',
        expectedAmountCentimes: Number(handIn.expectedAmountCentimes),
        receivedAmountCentimes: receivedCentimes,
        shortageAmountCentimes: Number(handIn.shortageAmountCentimes ?? 0),
        confirmedTopUpIds: uniqueConfirmedIds,
        disputedTopUpIds: disputedTopUps.map((tu) => tu.id),
        notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null,
      })
      .returning();

    return {
      message: 'Shortage batch reconciled',
      handIn: serializeHandIn(reconciledHandIn),
      shortageAudit: audit,
      confirmedTopUpsCount: confirmedTopUps.length,
      disputedTopUpsCount: disputedTopUps.length,
      totalReleasedDinars: Math.trunc(totalConfirmedCentimes / 100),
    };
  });
}

export async function listShortageAudits({ handInId } = {}, dbClient = db) {
  const rows = await dbClient
    .select()
    .from(shortageAudits)
    .where(handInId ? eq(shortageAudits.handInId, parsePositiveId(handInId, 'handInId')) : undefined)
    .orderBy(desc(shortageAudits.createdAt), desc(shortageAudits.id));

  return { audits: rows };
}

export async function listAdminRiskFlags({ flagType, acknowledged } = {}, dbClient = db) {
  const conditions = [];
  if (flagType) conditions.push(eq(riskFlags.flagType, flagType));
  if (acknowledged !== undefined) {
    conditions.push(eq(riskFlags.acknowledged, acknowledged === 'true' || acknowledged === true));
  }

  const rows = await dbClient
    .select()
    .from(riskFlags)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(riskFlags.createdAt), desc(riskFlags.id));

  return { riskFlags: rows };
}

export async function acknowledgeRiskFlag({ adminUserId, flagId: flagIdRaw }, dbClient = db) {
  const flagId = parsePositiveId(flagIdRaw, 'flagId');
  const [updated] = await dbClient
    .update(riskFlags)
    .set({
      acknowledged: true,
      acknowledgedByAdminId: adminUserId,
      acknowledgedAt: sql`now()`,
    })
    .where(eq(riskFlags.id, flagId))
    .returning();

  if (!updated) {
    throw createHandInError('Risk flag not found', 404);
  }
  return { riskFlag: updated };
}
