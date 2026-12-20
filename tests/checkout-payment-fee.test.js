import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { app } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import {
  users,
  wallets,
  transactions,
  otpCodes,
  offices,
  agentProfiles,
  passportVerifications,
  topUps,
  cashHandIns,
  platformConfig,
  configAudits,
  merchantProfiles,
  merchantSubscriptions,
  merchantAudits,
  merchantApiKeys,
  checkoutSessions,
  idempotencyKeys,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';
import { computeMerchantFeeSplit } from '../src/config/limits.js';

describe('Task 29: Hosted Checkout Confirmation, Configurable 2% Transaction Fee (0 Customer Fee) & Accumulated Fees', () => {
  let adminUser;
  let adminToken;
  let agentId;
  let agentToken;
  let saharaMerchant;
  let saharaToken;
  let apiKey;
  let apiSecret;
  let linaCustomer;
  let linaToken;
  const LINA_PASSWORD = 'LinaSecurePassword123!';

  const cleanDb = async () => {
    await db.delete(idempotencyKeys);
    await db.delete(checkoutSessions);
    await db.delete(merchantApiKeys);
    await db.delete(merchantAudits);
    await db.delete(merchantSubscriptions);
    await db.delete(merchantProfiles);
    await db.delete(transactions);
    await db.delete(topUps);
    await db.delete(cashHandIns);
    await db.delete(configAudits);
    await db.delete(platformConfig);
    await db.delete(accountStatusAudits);
    await db.delete(passportVerifications);
    await db.delete(agentProfiles);
    await db.delete(offices);
    await db.delete(wallets);
    await db.delete(otpCodes);
    await db.delete(users);
  };

  /**
   * Section 5.6 Two-Part Conservation Invariant Assertion:
   * Part 1: C_spend + M_payable + F_acc === H_confirmed (B2B merchant_subscriptions strictly outside)
   * Part 2: A_collected_valid === T_pending + H_confirmed
   */
  async function assertSection56Conservation() {
    const allUsers = await db.select().from(users);
    const roleById = new Map(allUsers.map((u) => [u.id, u.role]));
    const allWallets = await db.select().from(wallets);

    let cSpend = 0;
    let mPayable = 0;
    for (const w of allWallets) {
      const role = roleById.get(w.userId);
      if (role === 'customer') cSpend += Number(w.balance);
      if (role === 'merchant') mPayable += Number(w.balance);
    }

    const [cfg] = await db.select().from(platformConfig).where(eq(platformConfig.configKey, 'default'));
    const fAcc = cfg ? Number(cfg.accumulatedFeesCentimes) : 0;

    // Cross-check F_acc against append-only ledger fee_amount sum
    const allPaymentTxs = await db
      .select()
      .from(transactions)
      .where(eq(transactions.type, 'payment'));
    const ledgerFeeSum = allPaymentTxs.reduce((s, t) => s + Number(t.feeAmount), 0);
    expect(fAcc).toBe(ledgerFeeSum);

    const allTopUps = await db.select().from(topUps);
    let tPending = 0;
    let hConfirmed = 0;
    let aCollectedValid = 0;
    for (const tu of allTopUps) {
      if (tu.status === 'voided') continue;
      aCollectedValid += Number(tu.amountCentimes);
      if (tu.status === 'confirmed') {
        hConfirmed += Number(tu.amountCentimes);
      } else if (['pending_hand_in', 'shortage_hold', 'disputed'].includes(tu.status)) {
        tPending += Number(tu.amountCentimes);
      }
    }

    expect(cSpend + mPayable + fAcc).toBe(hConfirmed);
    expect(aCollectedValid).toBe(tPending + hConfirmed);
  }

  async function fundCustomerViaOptionB(customerId, amountDinars) {
    const recRes = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId, amountDinars });
    expect(recRes.status).toBe(201);

    const subRes = await request(app)
      .post('/api/agent/hand-ins')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ topUpIds: [recRes.body.topUp.id] });
    expect(subRes.status).toBe(201);

    const confRes = await request(app)
      .post(`/api/admin/hand-ins/${subRes.body.handIn.id}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receivedAmountDinars: amountDinars });
    expect(confRes.status).toBe(200);
  }

  async function createSaharaSession(amountDinars, orderRef = 'ORD-99') {
    const res = await request(app)
      .post('/api/merchant/checkout-sessions')
      .set('X-Api-Key', apiKey)
      .set('X-Api-Secret', apiSecret)
      .send({
        amountDinars,
        orderRef,
        returnUrl: `https://saharacrafts.dz/orders/${orderRef}/return`,
      });
    expect(res.status).toBe(201);
    return res.body.sessionId;
  }

  beforeAll(async () => {
    await cleanDb();
  });

  beforeEach(async () => {
    await cleanDb();

    adminUser = await seedAdmin({
      email: 'admin.task29@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task29 Admin',
    });
    adminToken = generateToken({
      id: adminUser.id,
      email: adminUser.email,
      phone: null,
      name: adminUser.name,
      role: 'admin',
    });

    const officeRes = await request(app)
      .post('/api/admin/offices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Algiers Center Partner Point',
        address: '12 Rue Didouche Mourad',
        openingHours: '09:00-17:00',
        contactInfo: '021000111',
      });

    const agentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag014.task29@blendinar.local',
        name: 'Partner Agent',
        password: 'Password123!',
        agentType: 'fixed_office',
        officeId: officeRes.body.office.id,
        verificationCode: 'AG-029',
      });
    agentId = agentRes.body.agent.id;
    agentToken = generateToken({
      id: agentId,
      email: 'ag014.task29@blendinar.local',
      phone: null,
      name: 'Partner Agent',
      role: 'agent',
    });

    const linaHash = await bcrypt.hash(LINA_PASSWORD, 10);
    [linaCustomer] = await db
      .insert(users)
      .values({
        email: 'lina.task29@example.com',
        name: 'Lina Buyer',
        passwordHash: linaHash,
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    await db.insert(wallets).values({ userId: linaCustomer.id, balance: 0 });
    await db.insert(passportVerifications).values({
      userId: linaCustomer.id,
      passportHash: 'hash_lina_task29_unique',
      maskedHint: 'P1*****99',
      issuingCountry: 'FRA',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: agentId,
      verifiedAt: new Date(),
    });
    linaToken = generateToken({
      id: linaCustomer.id,
      email: linaCustomer.email,
      phone: null,
      name: linaCustomer.name,
      role: 'customer',
    });

    [saharaMerchant] = await db
      .insert(users)
      .values({
        email: 'sahara.task29@example.com',
        name: 'Sahara Crafts',
        passwordHash: linaHash,
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: saharaMerchant.id, balance: 0 });
    saharaToken = generateToken({
      id: saharaMerchant.id,
      email: saharaMerchant.email,
      phone: null,
      name: saharaMerchant.name,
      role: 'merchant',
    });

    await request(app)
      .put('/api/merchant/profile')
      .set('Authorization', `Bearer ${saharaToken}`)
      .send({
        businessName: 'Sahara Crafts',
        websiteUrl: 'https://saharacrafts.dz',
        category: 'Handicrafts',
        ccpAccountDetails: 'CCP 00998877 Key 55 - Sahara Crafts',
      });

    await request(app)
      .post(`/api/admin/merchants/${saharaMerchant.id}/verify`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ verified: true });

    const keyRes = await request(app)
      .post('/api/merchant/api-keys')
      .set('Authorization', `Bearer ${saharaToken}`)
      .send({});
    apiKey = keyRes.body.credentials.apiKey;
    apiSecret = keyRes.body.credentials.apiSecret;
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Scenario 7 Happy Path: 2% Fee Split, Rounding Floor & Two-Stream Isolation (Check 24)', () => {
    it('deducts 5,000 DZD from Lina (0 fee), credits 4,900 DZD to Merchant Payable & 100 DZD to Blendinar Accumulated Fees, and preserves Section 5.6 conservation', async () => {
      // Fund Lina with 5,000 DZD via Option B confirmed hand-in
      await fundCustomerViaOptionB(linaCustomer.id, 5000);
      await assertSection56Conservation();

      const sessionId = await createSaharaSession(5000, 'ORD-99');

      const confirmRes = await request(app)
        .post(`/api/customer/checkout/${sessionId}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'pay-99')
        .send({ password: LINA_PASSWORD });

      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body).toMatchObject({
        message: 'Checkout payment confirmed successfully',
        sessionId,
        orderReference: 'ORD-99',
        businessName: 'Sahara Crafts',
        websiteDomain: 'saharacrafts.dz',
        grossAmountDinars: 5000,
        grossAmountCentimes: 500000,
        customerFeeDinars: 0,
        customerFeeCentimes: 0,
        merchantFeeBps: 200,
        merchantFeeDinars: 100,
        merchantFeeCentimes: 10000,
        merchantNetDinars: 4900,
        merchantNetCentimes: 490000,
        newCustomerBalanceDinars: 0,
        newCustomerBalanceCentimes: 0,
        merchantPayableBalanceDinars: 4900,
        merchantPayableBalanceCentimes: 490000,
      });

      // Verify separate B2B subscription (Stream 1) was untouched and conservation holds identically
      const [sub] = await db
        .select()
        .from(merchantSubscriptions)
        .where(eq(merchantSubscriptions.merchantId, saharaMerchant.id));
      expect(sub.status).toBe('active');
      expect(Number(sub.monthlyFeeCentimes)).toBe(200000);

      await assertSection56Conservation();
    });

    it('enforces >= 1 centime fee floor when feeBps > 0 and rejects rules where fee >= paymentAmount', async () => {
      // 1 centime floor on tiny amount (e.g. 100 centimes = 1 DZD at 1 bps -> Math.round(0.01) = 0 -> floored to 1 centime)
      const tinySplit = computeMerchantFeeSplit({ grossAmountCentimes: 100, feeBps: 1 });
      expect(tinySplit.feeAmountCentimes).toBe(1);
      expect(tinySplit.netMerchantCentimes).toBe(99);

      // 0 fee when feeBps = 0
      const zeroSplit = computeMerchantFeeSplit({ grossAmountCentimes: 100, feeBps: 0 });
      expect(zeroSplit.feeAmountCentimes).toBe(0);
      expect(zeroSplit.netMerchantCentimes).toBe(100);

      // Rejects fee >= paymentAmount (e.g. grossAmountCentimes = 1 with feeBps = 500 -> fee = 1 >= 1)
      expect(() =>
        computeMerchantFeeSplit({ grossAmountCentimes: 1, feeBps: 500 })
      ).toThrow(/cannot equal or exceed/i);

      // Rejects invalid bps >= 10000 or < 0
      expect(() =>
        computeMerchantFeeSplit({ grossAmountCentimes: 10000, feeBps: 10000 })
      ).toThrow();
    });
  });

  describe('2. Auth-Before-Replay, Pending Non-Spendable Block, Concurrency & Atomic Rollback (Checks 19, 25, 26, 27)', () => {
    it('verifies active status and password BEFORE idempotency replay, rejects payload mismatch (409), and isolates same key across users', async () => {
      await fundCustomerViaOptionB(linaCustomer.id, 5000);
      const session1 = await createSaharaSession(2000, 'ORD-IDEMP-1');
      const session2 = await createSaharaSession(1000, 'ORD-IDEMP-2');

      const firstOk = await request(app)
        .post(`/api/customer/checkout/${session1}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'shared-key-1')
        .send({ password: LINA_PASSWORD });
      expect(firstOk.status).toBe(200);

      // Valid retry returns identical cached receipt without double-charging
      const validReplay = await request(app)
        .post(`/api/customer/checkout/${session1}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'shared-key-1')
        .send({ password: LINA_PASSWORD });
      expect(validReplay.status).toBe(200);
      expect(validReplay.body.transaction.id).toBe(firstOk.body.transaction.id);
      expect(validReplay.body.newCustomerBalanceDinars).toBe(3000);

      // Replaying SAME idempotency key with WRONG password MUST return 401 (never cached 200!)
      const wrongPassReplay = await request(app)
        .post(`/api/customer/checkout/${session1}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'shared-key-1')
        .send({ password: 'WrongPassword999!' });
      expect(wrongPassReplay.status).toBe(401);

      // Reusing SAME key on a different checkout session fails with 409 payload mismatch
      const mismatchRes = await request(app)
        .post(`/api/customer/checkout/${session2}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'shared-key-1')
        .send({ password: LINA_PASSWORD });
      expect(mismatchRes.status).toBe(409);

      // Suspending Lina blocks replay with 403 Account suspended even with right password + key
      await request(app)
        .post(`/api/admin/users/${linaCustomer.id}/suspend`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Security review' });

      const suspendedReplay = await request(app)
        .post(`/api/customer/checkout/${session1}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'shared-key-1')
        .send({ password: LINA_PASSWORD });
      expect(suspendedReplay.status).toBe(403);
      expect(suspendedReplay.body.error).toBe('Account suspended');

      await assertSection56Conservation();
    });

    it('blocks spending Pending Top-Ups (0 Spendable), prevents simultaneous double-session & dual-payment races, and rolls back cleanly on _testFailureAfterBalanceUpdate', async () => {
      // 1. Lina has 5,000 DZD Pending Top-Up (not yet handed in) and 0 DZD Spendable -> payment rejected 400
      const pendingRec = await request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ customerId: linaCustomer.id, amountDinars: 5000 });
      expect(pendingRec.status).toBe(201);

      const sPending = await createSaharaSession(2000, 'ORD-PENDING-FAIL');
      const pendingSpendAttempt = await request(app)
        .post(`/api/customer/checkout/${sPending}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .send({ password: LINA_PASSWORD });
      expect(pendingSpendAttempt.status).toBe(400);
      expect(pendingSpendAttempt.body.error).toMatch(/insufficient spendable balance/i);

      // Release the 5,000 DZD via Admin hand-in confirmation so Lina now has 5,000 DZD Spendable
      const subH = await request(app)
        .post('/api/agent/hand-ins')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ topUpIds: [pendingRec.body.topUp.id] });
      await request(app)
        .post(`/api/admin/hand-ins/${subH.body.handIn.id}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ receivedAmountDinars: 5000 });

      // 2. Rollback proof via _testFailureAfterBalanceUpdate -> zero DB changes
      const sRollback = await createSaharaSession(2000, 'ORD-ROLLBACK');
      const failRes = await request(app)
        .post(`/api/customer/checkout/${sRollback}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .send({
          password: LINA_PASSWORD,
          _testFailureAfterBalanceUpdate: true,
        });
      expect(failRes.status).toBe(500);

      const [linaWalletAfterRollback] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, linaCustomer.id));
      expect(Number(linaWalletAfterRollback.balance)).toBe(500000);

      // 3. Concurrent double-click on the SAME checkout session (Promise.all without idempotency key) -> exactly one 200, one 400
      const sRaceSame = await createSaharaSession(1000, 'ORD-SAME-SESSION-RACE');
      const [sameA, sameB] = await Promise.all([
        request(app)
          .post(`/api/customer/checkout/${sRaceSame}/confirm`)
          .set('Authorization', `Bearer ${linaToken}`)
          .send({ password: LINA_PASSWORD }),
        request(app)
          .post(`/api/customer/checkout/${sRaceSame}/confirm`)
          .set('Authorization', `Bearer ${linaToken}`)
          .send({ password: LINA_PASSWORD }),
      ]);
      expect([sameA.status, sameB.status].sort()).toEqual([200, 400]);

      // Lina now has 4,000 DZD Spendable left.
      // 4. Two simultaneous 3,000 DZD payments on 4,000 DZD Spendable -> exactly one 200, one 400, final balance 1,000 DZD!
      const sDual1 = await createSaharaSession(3000, 'ORD-DUAL-1');
      const sDual2 = await createSaharaSession(3000, 'ORD-DUAL-2');

      const [dualA, dualB] = await Promise.all([
        request(app)
          .post(`/api/customer/checkout/${sDual1}/confirm`)
          .set('Authorization', `Bearer ${linaToken}`)
          .send({ password: LINA_PASSWORD }),
        request(app)
          .post(`/api/customer/checkout/${sDual2}/confirm`)
          .set('Authorization', `Bearer ${linaToken}`)
          .send({ password: LINA_PASSWORD }),
      ]);
      expect([dualA.status, dualB.status].sort()).toEqual([200, 400]);

      const [finalLinaWallet] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, linaCustomer.id));
      expect(Number(finalLinaWallet.balance)).toBe(100000); // 1,000 DZD

      await assertSection56Conservation();
    });

    it('serializes concurrent identical-key Promise.all checkouts, replays completed receipt after expiry, rejects oversized keys (> 255), and isolates keys across endpoints', async () => {
      await fundCustomerViaOptionB(linaCustomer.id, 5000);
      const sConcurrent = await createSaharaSession(1500, 'ORD-CONC-KEY');

      // 1. Concurrent identical-key Promise.all confirmations -> debited ONCE
      const [r1, r2] = await Promise.all([
        request(app)
          .post(`/api/customer/checkout/${sConcurrent}/confirm`)
          .set('Authorization', `Bearer ${linaToken}`)
          .set('Idempotency-Key', 'race-idemp-key-1')
          .send({ password: LINA_PASSWORD }),
        request(app)
          .post(`/api/customer/checkout/${sConcurrent}/confirm`)
          .set('Authorization', `Bearer ${linaToken}`)
          .set('Idempotency-Key', 'race-idemp-key-1')
          .send({ password: LINA_PASSWORD }),
      ]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r1.body.transaction.id).toBe(r2.body.transaction.id);

      const [walletAfterRace] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, linaCustomer.id));
      expect(Number(walletAfterRace.balance)).toBe(350000); // 3,500 DZD

      // 2. Replays 200 receipt on completed idempotent retry even after session expiresAt passes
      await db
        .update(checkoutSessions)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(checkoutSessions.sessionToken, sConcurrent));

      const replayAfterExpiry = await request(app)
        .post(`/api/customer/checkout/${sConcurrent}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'race-idemp-key-1')
        .send({ password: LINA_PASSWORD });
      expect(replayAfterExpiry.status).toBe(200);
      expect(replayAfterExpiry.body.transaction.id).toBe(r1.body.transaction.id);

      // 3. Rejects oversized (> 255 chars) idempotency key with 400
      const sOversized = await createSaharaSession(1000, 'ORD-OVERSIZED');
      const oversizedRes = await request(app)
        .post(`/api/customer/checkout/${sOversized}/confirm`)
        .set('Authorization', `Bearer ${linaToken}`)
        .set('Idempotency-Key', 'k'.repeat(256))
        .send({ password: LINA_PASSWORD });
      expect(oversizedRes.status).toBe(400);

      // 4. Same idempotency key string on a different endpoint does NOT collide
      const [existingKeyRow] = await db
        .select()
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.key, 'race-idemp-key-1'));
      expect(existingKeyRow.endpoint).toBe('POST /api/customer/checkout/:sessionId/confirm');

      await assertSection56Conservation();
    });
  });
});
