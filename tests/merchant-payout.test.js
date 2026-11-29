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
  merchantPayoutBatches,
  merchantPayouts,
  merchantPayoutAudits,
  idempotencyKeys,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';

describe('Task 30: Daily Merchant CCP Payout Batch Preparation (1,000 DZD Configurable Minimum), Admin Simulated Settlement & Exception States', () => {
  let adminUser;
  let adminToken;
  let agentId;
  let agentToken;
  let saharaMerchant;
  let saharaToken;
  let saharaKey;
  let saharaSecret;
  let smallMerchant;
  let smallToken;
  let smallKey;
  let smallSecret;
  let linaCustomer;
  let linaToken;
  const USER_PASSWORD = 'SecurePassword123!';

  const cleanDb = async () => {
    await db.delete(merchantPayoutAudits);
    await db.delete(merchantPayouts);
    await db.delete(merchantPayoutBatches);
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
   * Section 5.6 Two-Part Conservation Invariant Assertion including P_settled:
   * Part 1: C_spend + M_payable + F_acc + P_settled === H_confirmed
   * Part 2: A_collected_valid === T_pending + H_confirmed
   */
  async function assertSection56ConservationWithPayouts() {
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

    const [cfg] = await db
      .select()
      .from(platformConfig)
      .where(eq(platformConfig.configKey, 'default'));
    const fAcc = cfg ? Number(cfg.accumulatedFeesCentimes) : 0;

    const allPayouts = await db.select().from(merchantPayouts);
    const pSettled = allPayouts
      .filter((p) => p.status === 'settled' || p.status === 'disputed')
      .reduce((sum, p) => sum + Number(p.netAmountCentimes), 0);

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

    expect(cSpend + mPayable + fAcc + pSettled).toBe(hConfirmed);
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

  async function payMerchantViaCheckout({ key, secret, domain, amountDinars, orderRef }) {
    const sRes = await request(app)
      .post('/api/merchant/checkout-sessions')
      .set('X-Api-Key', key)
      .set('X-Api-Secret', secret)
      .send({
        amountDinars,
        orderRef,
        returnUrl: `https://${domain}/return`,
      });
    expect(sRes.status).toBe(201);

    const cRes = await request(app)
      .post(`/api/customer/checkout/${sRes.body.sessionId}/confirm`)
      .set('Authorization', `Bearer ${linaToken}`)
      .send({ password: USER_PASSWORD });
    expect(cRes.status).toBe(200);
    return cRes.body;
  }

  beforeAll(async () => {
    await cleanDb();
  });

  beforeEach(async () => {
    await cleanDb();

    adminUser = await seedAdmin({
      email: 'admin.task30@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task30 Admin',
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
        email: 'ag030@blendinar.local',
        name: 'Partner Agent 30',
        password: USER_PASSWORD,
        agentType: 'fixed_office',
        officeId: officeRes.body.office.id,
        verificationCode: 'AG-030',
      });
    agentId = agentRes.body.agent.id;
    agentToken = generateToken({
      id: agentId,
      email: 'ag030@blendinar.local',
      phone: null,
      name: 'Partner Agent 30',
      role: 'agent',
    });

    const pwHash = await bcrypt.hash(USER_PASSWORD, 10);
    [linaCustomer] = await db
      .insert(users)
      .values({
        email: 'lina.task30@example.com',
        name: 'Lina Buyer',
        passwordHash: pwHash,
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
      passportHash: 'hash_lina_task30_unique',
      maskedHint: 'P3*****30',
      issuingCountry: 'CAN',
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

    // Onboard & Verify Sahara Crafts
    [saharaMerchant] = await db
      .insert(users)
      .values({
        email: 'sahara.task30@example.com',
        name: 'Sahara Crafts',
        passwordHash: pwHash,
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
    const k1 = await request(app)
      .post('/api/merchant/api-keys')
      .set('Authorization', `Bearer ${saharaToken}`)
      .send({});
    saharaKey = k1.body.credentials.apiKey;
    saharaSecret = k1.body.credentials.apiSecret;

    // Onboard & Verify Small Ceramic Shop
    [smallMerchant] = await db
      .insert(users)
      .values({
        email: 'small.task30@example.com',
        name: 'Small Ceramic Shop',
        passwordHash: pwHash,
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: smallMerchant.id, balance: 0 });
    smallToken = generateToken({
      id: smallMerchant.id,
      email: smallMerchant.email,
      phone: null,
      name: smallMerchant.name,
      role: 'merchant',
    });
    await request(app)
      .put('/api/merchant/profile')
      .set('Authorization', `Bearer ${smallToken}`)
      .send({
        businessName: 'Small Ceramic Shop',
        websiteUrl: 'https://smallceramic.dz',
        category: 'Ceramics',
        ccpAccountDetails: 'CCP 00112244 Key 19 - Small Ceramic Shop',
      });
    await request(app)
      .post(`/api/admin/merchants/${smallMerchant.id}/verify`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ verified: true });
    const k2 = await request(app)
      .post('/api/merchant/api-keys')
      .set('Authorization', `Bearer ${smallToken}`)
      .send({});
    smallKey = k2.body.credentials.apiKey;
    smallSecret = k2.body.credentials.apiSecret;
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Scenario 8 Happy Path, 1,000 DZD Minimum Rollover vs. Closeout Payout & past_due Isolation (Check 28)', () => {
    it('prepares and settles Scenario 8 (5,000 + 2,000 + 3,000 = 10,000 DZD gross -> 9,800 DZD net) even if subscription is past_due, holds < 1,000 DZD active balances, and pays out leftover on account cancellation', async () => {
      // Fund Lina with 20,000 DZD via Option B
      await fundCustomerViaOptionB(linaCustomer.id, 20000);

      // Scenario 8: Sahara Crafts completes 5,000 + 2,000 + 3,000 = 10,000 DZD gross (200 DZD fee -> 9,800 DZD net)
      await payMerchantViaCheckout({
        key: saharaKey,
        secret: saharaSecret,
        domain: 'saharacrafts.dz',
        amountDinars: 5000,
        orderRef: 'S8-1',
      });
      await payMerchantViaCheckout({
        key: saharaKey,
        secret: saharaSecret,
        domain: 'saharacrafts.dz',
        amountDinars: 2000,
        orderRef: 'S8-2',
      });
      await payMerchantViaCheckout({
        key: saharaKey,
        secret: saharaSecret,
        domain: 'saharacrafts.dz',
        amountDinars: 3000,
        orderRef: 'S8-3',
      });

      // Small Ceramic Shop completes a 500 DZD sale (10 DZD fee -> 490 DZD net < 1,000 DZD threshold)
      await payMerchantViaCheckout({
        key: smallKey,
        secret: smallSecret,
        domain: 'smallceramic.dz',
        amountDinars: 500,
        orderRef: 'SM-1',
      });

      // Transition Sahara Crafts subscription to past_due -> earned 9,800 DZD MUST still prepare & settle!
      await request(app)
        .post(`/api/admin/merchants/${saharaMerchant.id}/subscription`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'past_due' });

      // Concurrent Promise.all daily batch preparation for cutoff '2026-11-30' -> idempotent, prepared once!
      const [prep1, prep2] = await Promise.all([
        request(app)
          .post('/api/admin/payout-batches/prepare')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ cutoffKey: '2026-11-30' }),
        request(app)
          .post('/api/admin/payout-batches/prepare')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ cutoffKey: '2026-11-30' }),
      ]);

      expect([prep1.status, prep2.status].sort()).toEqual([200, 201]);
      const createdPrep = prep1.status === 201 ? prep1 : prep2;

      // Only Sahara Crafts (9,800 DZD >= 1,000 DZD) is in the batch; Small Ceramic Shop (490 DZD < 1,000 DZD) rolls over!
      expect(createdPrep.body.batch).toMatchObject({
        cutoffKey: '2026-11-30',
        minThresholdDinars: 1000,
        totalMerchantsCount: 1,
        totalGrossDinars: 10000,
        totalFeeDinars: 200,
        totalNetDinars: 9800,
        status: 'prepared',
      });
      expect(createdPrep.body.payouts).toHaveLength(1);
      expect(createdPrep.body.payouts[0]).toMatchObject({
        merchantId: saharaMerchant.id,
        businessName: 'Sahara Crafts',
        ccpAccountDetails: 'CCP 00998877 Key 55 - Sahara Crafts',
        grossAmountDinars: 10000,
        feeAmountDinars: 200,
        netAmountDinars: 9800,
        status: 'prepared',
      });

      const saharaPayoutId = createdPrep.body.payouts[0].id;

      // Rollback proof via _testFailureAfterBalanceUpdate -> Sahara's 9,800 DZD stays untouched
      const failSettle = await request(app)
        .post(`/api/admin/payouts/${saharaPayoutId}/settle`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ _testFailureAfterBalanceUpdate: true });
      expect(failSettle.status).toBe(500);

      // Concurrent Promise.all double-settlement on saharaPayoutId -> settled AT MOST ONCE ([200, 409])!
      const [set1, set2] = await Promise.all([
        request(app)
          .post(`/api/admin/payouts/${saharaPayoutId}/settle`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ reason: 'Daily CCP settlement confirmed' }),
        request(app)
          .post(`/api/admin/payouts/${saharaPayoutId}/settle`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ reason: 'Daily CCP settlement confirmed' }),
      ]);
      expect([set1.status, set2.status].sort()).toEqual([200, 409]);

      // Sahara Payable Balance is now 0 DZD, and Merchant Payout History shows 9,800 DZD settled!
      const saharaHist = await request(app)
        .get('/api/merchant/payouts')
        .set('Authorization', `Bearer ${saharaToken}`);
      expect(saharaHist.status).toBe(200);
      expect(saharaHist.body.payableBalanceDinars).toBe(0);
      expect(saharaHist.body.totalSettledDinars).toBe(9800);
      expect(saharaHist.body.payouts).toHaveLength(1);
      expect(saharaHist.body.payouts[0].status).toBe('settled');

      await assertSection56ConservationWithPayouts();

      // Now Small Ceramic Shop closes/cancels its account -> its 490 DZD (< 1,000 DZD) qualifies for final closeout payout!
      await request(app)
        .post(`/api/admin/merchants/${smallMerchant.id}/subscription`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'canceled', notes: 'Store closing account' });

      const closeoutPrep = await request(app)
        .post('/api/admin/payout-batches/prepare')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ cutoffKey: '2026-12-01' });
      expect(closeoutPrep.status).toBe(201);
      expect(closeoutPrep.body.payouts).toHaveLength(1);
      expect(closeoutPrep.body.payouts[0]).toMatchObject({
        merchantId: smallMerchant.id,
        netAmountDinars: 490,
        isCloseoutPayout: true,
        status: 'prepared',
      });

      const batchSettle = await request(app)
        .post(`/api/admin/payout-batches/${closeoutPrep.body.batch.id}/settle`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(batchSettle.status).toBe(200);
      expect(batchSettle.body.batch.status).toBe('settled');

      await assertSection56ConservationWithPayouts();
    });
  });

  describe('2. Exception States (`delayed`, `failed`, `disputed`, `reversed` — Check 29) & 4-Role RBAC (Check 33)', () => {
    it('preserves Merchant Payable Balance across prepared -> delayed -> failed and re-credits payable via append-only reversal on settled -> disputed -> reversed', async () => {
      await fundCustomerViaOptionB(linaCustomer.id, 10000);
      await payMerchantViaCheckout({
        key: saharaKey,
        secret: saharaSecret,
        domain: 'saharacrafts.dz',
        amountDinars: 5000,
        orderRef: 'EX-1',
      }); // 4,900 DZD net payable

      // RBAC: Customer, Agent, and Merchant blocked from Admin payout endpoints (403)
      for (const token of [linaToken, agentToken, saharaToken]) {
        const res = await request(app)
          .post('/api/admin/payout-batches/prepare')
          .set('Authorization', `Bearer ${token}`)
          .send({ cutoffKey: '2026-12-02' });
        expect(res.status).toBe(403);
      }

      // Prepare Day 1 batch
      const day1 = await request(app)
        .post('/api/admin/payout-batches/prepare')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ cutoffKey: '2026-12-02' });
      const p1Id = day1.body.payouts[0].id;

      // Transition prepared -> delayed -> failed (payable remains 4,900 DZD untouched!)
      const delayRes = await request(app)
        .post(`/api/admin/payouts/${p1Id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'delayed', reason: 'CCP weekend maintenance window' });
      expect(delayRes.status).toBe(200);
      expect(delayRes.body.payout.status).toBe('delayed');
      expect(delayRes.body.merchantPayableBalanceDinars).toBe(4900);
      await assertSection56ConservationWithPayouts();

      const failRes = await request(app)
        .post(`/api/admin/payouts/${p1Id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'failed', reason: 'CCP key typo reported by operator' });
      expect(failRes.status).toBe(200);
      expect(failRes.body.payout.status).toBe('failed');
      expect(failRes.body.merchantPayableBalanceDinars).toBe(4900);
      await assertSection56ConservationWithPayouts();

      // Failed payout cannot be directly marked settled (409)
      const invalidSettle = await request(app)
        .post(`/api/admin/payouts/${p1Id}/settle`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(invalidSettle.status).toBe(409);

      // Because p1 failed, Sahara's 4,900 DZD is automatically re-queued on the next cutoff ('2026-12-03')!
      const day2 = await request(app)
        .post('/api/admin/payout-batches/prepare')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ cutoffKey: '2026-12-03' });
      expect(day2.body.payouts).toHaveLength(1);
      const p2Id = day2.body.payouts[0].id;
      expect(day2.body.payouts[0].netAmountDinars).toBe(4900);

      // Settle p2 -> payable = 0 DZD
      const settle2 = await request(app)
        .post(`/api/admin/payouts/${p2Id}/settle`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(settle2.status).toBe(200);
      expect(settle2.body.merchantPayableBalanceDinars).toBe(0);
      await assertSection56ConservationWithPayouts();

      // Transition settled -> disputed -> reversed (append-only payout_reversal re-credits 4,900 DZD!)
      const disputeRes = await request(app)
        .post(`/api/admin/payouts/${p2Id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'disputed', reason: 'Merchant reported CCP bounce' });
      expect(disputeRes.status).toBe(200);
      expect(disputeRes.body.payout.status).toBe('disputed');
      await assertSection56ConservationWithPayouts();

      const revRes = await request(app)
        .post(`/api/admin/payouts/${p2Id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'reversed', reason: 'Confirmed CCP return; re-credited payable' });
      expect(revRes.status).toBe(200);
      expect(revRes.body.payout.status).toBe('reversed');
      expect(revRes.body.merchantPayableBalanceDinars).toBe(4900);

      // Verify original 'payout' row was NEVER deleted or edited, and a new 'payout_reversal' row was appended
      const [saharaWallet] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, saharaMerchant.id));
      const allTxs = await db.select().from(transactions);
      const payoutRows = allTxs.filter(
        (t) => t.type === 'payout' && t.fromWalletId === saharaWallet.id
      );
      const reversalRows = allTxs.filter(
        (t) => t.type === 'payout_reversal' && t.toWalletId === saharaWallet.id
      );
      expect(payoutRows).toHaveLength(1);
      expect(reversalRows).toHaveLength(1);
      expect(Number(reversalRows[0].amount)).toBe(490000);

      // Audit trail recorded prepared -> settled -> disputed -> reversed
      const auditsRes = await request(app)
        .get(`/api/admin/payouts/${p2Id}/audits`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(auditsRes.status).toBe(200);
      expect(auditsRes.body.audits.map((a) => a.newStatus)).toEqual([
        'reversed',
        'disputed',
        'settled',
        'prepared',
      ]);

      await assertSection56ConservationWithPayouts();
    });
  });
});
