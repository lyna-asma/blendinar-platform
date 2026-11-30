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
  refundRequests,
  officeFloatAudits,
  userNotifications,
  riskFlags,
  idempotencyKeys,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';

describe('Task 33: Administrator Config Management, Risk Review Queue & Two-Part Conservation Audit Endpoint', () => {
  let adminToken;
  let officeId;
  let agentId;
  let agentToken;
  let merchantId;
  let merchantToken;
  let apiKey;
  let apiSecret;
  let customerUser;
  let customerToken;
  const USER_PASSWORD = 'AuditPassword123!';

  const cleanDb = async () => {
    await db.delete(userNotifications);
    await db.delete(officeFloatAudits);
    await db.delete(refundRequests);
    await db.delete(merchantPayoutAudits);
    await db.delete(merchantPayouts);
    await db.delete(merchantPayoutBatches);
    await db.delete(idempotencyKeys);
    await db.delete(checkoutSessions);
    await db.delete(merchantApiKeys);
    await db.delete(merchantAudits);
    await db.delete(merchantSubscriptions);
    await db.delete(merchantProfiles);
    await db.delete(riskFlags);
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

  beforeAll(async () => {
    await cleanDb();
  });

  beforeEach(async () => {
    await cleanDb();

    const adminUser = await seedAdmin({
      email: 'admin.task33@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task33 Admin',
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
        name: 'Algiers Main Office',
        address: '15 Rue Didouche Mourad',
        openingHours: '09:00-17:00',
        contactInfo: '021000333',
      });
    officeId = officeRes.body.office.id;

    await request(app)
      .post(`/api/admin/offices/${officeId}/refund-float`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ amountDinars: 10000 });

    const agentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag033@blendinar.local',
        name: 'Agent 33',
        password: USER_PASSWORD,
        agentType: 'fixed_office',
        officeId,
        verificationCode: 'AG-033',
      });
    agentId = agentRes.body.agent.id;
    agentToken = generateToken({
      id: agentId,
      email: 'ag033@blendinar.local',
      phone: null,
      name: 'Agent 33',
      role: 'agent',
    });

    const pwHash = await bcrypt.hash(USER_PASSWORD, 10);
    [customerUser] = await db
      .insert(users)
      .values({
        email: 'amira.task33@example.com',
        name: 'Amira Audit',
        passwordHash: pwHash,
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    await db.insert(wallets).values({ userId: customerUser.id, balance: 0 });
    await db.insert(passportVerifications).values({
      userId: customerUser.id,
      passportHash: 'hash_amira_task33_unique',
      maskedHint: 'A3*****33',
      issuingCountry: 'FRA',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: agentId,
      verifiedAt: new Date(),
    });
    customerToken = generateToken({
      id: customerUser.id,
      email: customerUser.email,
      phone: null,
      name: customerUser.name,
      role: 'customer',
    });

    const [merch] = await db
      .insert(users)
      .values({
        email: 'sahara.task33@example.com',
        name: 'Sahara Crafts',
        passwordHash: pwHash,
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    merchantId = merch.id;
    await db.insert(wallets).values({ userId: merchantId, balance: 0 });
    merchantToken = generateToken({
      id: merchantId,
      email: merch.email,
      phone: null,
      name: merch.name,
      role: 'merchant',
    });

    await request(app)
      .put('/api/merchant/profile')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({
        businessName: 'Sahara Crafts',
        websiteUrl: 'https://saharacrafts.dz',
        category: 'Handicrafts',
        ccpAccountDetails: 'CCP 00998877 Key 55',
      });
    await request(app)
      .post(`/api/admin/merchants/${merchantId}/verify`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ verified: true });

    const kRes = await request(app)
      .post('/api/merchant/api-keys')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({});
    apiKey = kRes.body.credentials.apiKey;
    apiSecret = kRes.body.credentials.apiSecret;
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Section 5.6 7-Step Worked Numerical Trace on Live GET /api/admin/conservation (Check 34)', () => {
    it('proves exact centime conservation across all 7 lifecycle steps (0 -> pending -> hand-in -> 2% fee split -> CCP payout -> refund lock -> refund paid)', async () => {
      const checkBuckets = async (expectedDinars) => {
        const res = await request(app)
          .get('/api/admin/conservation')
          .set('Authorization', `Bearer ${adminToken}`);
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('balanced');
        expect(res.body.digitalConserved).toBe(true);
        expect(res.body.cashCustodyConserved).toBe(true);
        expect(res.body.unifiedConserved).toBe(true);
        expect(res.body.feeLedgerMatchesConfig).toBe(true);
        expect(res.body.negativeBalancesCount).toBe(0);
        expect(res.body.b2bSubscriptionsOutsideConservation.includedInCustomerConservation).toBe(
          false
        );

        expect({
          cSpend: res.body.buckets.cSpend.dinars,
          cLocked: res.body.buckets.cLocked.dinars,
          mPayable: res.body.buckets.mPayable.dinars,
          fAcc: res.body.buckets.fAcc.dinars,
          rPaid: res.body.buckets.rPaid.dinars,
          pSettled: res.body.buckets.pSettled.dinars,
          hConfirmed: res.body.buckets.hConfirmed.dinars,
          tPending: res.body.buckets.tPending.dinars,
          aCollectedValid: res.body.buckets.aCollectedValid.dinars,
        }).toEqual(expectedDinars);
      };

      // Step 0: Initial empty system
      await checkBuckets({
        cSpend: 0,
        cLocked: 0,
        mPayable: 0,
        fAcc: 0,
        rPaid: 0,
        pSettled: 0,
        hConfirmed: 0,
        tPending: 0,
        aCollectedValid: 0,
      });

      // Step 1: Agent records 10,000 DZD cash top-up (pending)
      const tuRes = await request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ customerId: customerUser.id, amountDinars: 10000 });
      expect(tuRes.status).toBe(201);

      await checkBuckets({
        cSpend: 0,
        cLocked: 0,
        mPayable: 0,
        fAcc: 0,
        rPaid: 0,
        pSettled: 0,
        hConfirmed: 0,
        tPending: 10000,
        aCollectedValid: 10000,
      });

      // Step 2: Admin confirms 10,000 DZD cash hand-in
      const hiSub = await request(app)
        .post('/api/agent/hand-ins')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ topUpIds: [tuRes.body.topUp.id] });
      await request(app)
        .post(`/api/admin/hand-ins/${hiSub.body.handIn.id}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ receivedAmountDinars: 10000 });

      await checkBuckets({
        cSpend: 10000,
        cLocked: 0,
        mPayable: 0,
        fAcc: 0,
        rPaid: 0,
        pSettled: 0,
        hConfirmed: 10000,
        tPending: 0,
        aCollectedValid: 10000,
      });

      // Step 3: Customer pays 6,000 DZD (0 cust fee, 120 DZD 2% fee -> 5,880 DZD merchant payable)
      const sRes = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 6000,
          orderRef: 'TRACE-6K',
          returnUrl: 'https://saharacrafts.dz/return',
        });
      await request(app)
        .post(`/api/customer/checkout/${sRes.body.sessionId}/confirm`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ password: USER_PASSWORD });

      await checkBuckets({
        cSpend: 4000,
        cLocked: 0,
        mPayable: 5880,
        fAcc: 120,
        rPaid: 0,
        pSettled: 0,
        hConfirmed: 10000,
        tPending: 0,
        aCollectedValid: 10000,
      });

      // Step 4: Admin settles 5,880 DZD daily CCP payout to Merchant
      const prepRes = await request(app)
        .post('/api/admin/payout-batches/prepare')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ cutoffKey: '2026-11-30' });
      await request(app)
        .post(`/api/admin/payouts/${prepRes.body.payouts[0].id}/settle`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      await checkBuckets({
        cSpend: 4000,
        cLocked: 0,
        mPayable: 0,
        fAcc: 120,
        rPaid: 0,
        pSettled: 5880,
        hConfirmed: 10000,
        tPending: 0,
        aCollectedValid: 10000,
      });

      // Step 5: Customer locks remaining 4,000 DZD for cash refund
      const refRes = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ officeId, amountDinars: 4000 });
      expect(refRes.status).toBe(201);

      await checkBuckets({
        cSpend: 0,
        cLocked: 4000,
        mPayable: 0,
        fAcc: 120,
        rPaid: 0,
        pSettled: 5880,
        hConfirmed: 10000,
        tPending: 0,
        aCollectedValid: 10000,
      });

      // Step 6: Agent verifies passport & pays 4,000 DZD cash refund
      await request(app)
        .post(`/api/agent/refunds/${refRes.body.refund.id}/pay`)
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ pickupCode: refRes.body.refund.pickupCode });

      await checkBuckets({
        cSpend: 0,
        cLocked: 0,
        mPayable: 0,
        fAcc: 120,
        rPaid: 4000,
        pSettled: 5880,
        hConfirmed: 10000,
        tPending: 0,
        aCollectedValid: 10000,
      });
    });
  });

  describe('2. Future-Only Config Updates, Filterable Ledger, Overdue Flag Queue & 4-Role RBAC (Checks 14 & 33)', () => {
    it('applies merchant fee updates only to future transactions, rejects fee >= min 1 DZD payment (400), surfaces overdue >24h flags, and blocks non-admins (403)', async () => {
      // Non-admin RBAC (403)
      for (const token of [customerToken, agentToken, merchantToken]) {
        for (const path of [
          '/api/admin/conservation',
          '/api/admin/transactions',
          '/api/admin/risk-queue',
        ]) {
          const r = await request(app)
            .get(path)
            .set('Authorization', `Bearer ${token}`);
          expect(r.status).toBe(403);
        }
      }

      // Rejects fee >= minimum 1 DZD payment (9950 bps on 100 centimes rounds to 100 centimes >= 100)
      const badFee = await request(app)
        .put('/api/admin/config/limits')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ merchantFeeBps: 9950 });
      expect(badFee.status).toBe(400);

      // Fund Amira 10,000 DZD & make 1st payment of 1,000 DZD at default 2% (20 DZD fee)
      const tu1 = await request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ customerId: customerUser.id, amountDinars: 10000 });
      const hi1 = await request(app)
        .post('/api/agent/hand-ins')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ topUpIds: [tu1.body.topUp.id] });
      await request(app)
        .post(`/api/admin/hand-ins/${hi1.body.handIn.id}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ receivedAmountDinars: 10000 });

      const s1 = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({ amountDinars: 1000, returnUrl: 'https://saharacrafts.dz/return' });
      const p1 = await request(app)
        .post(`/api/customer/checkout/${s1.body.sessionId}/confirm`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ password: USER_PASSWORD });
      expect(p1.body.merchantFeeDinars).toBe(20);

      // Admin updates fee to 3% (300 bps) -> applies ONLY to 2nd payment (30 DZD fee); 1st payment stays 20 DZD!
      const upd = await request(app)
        .put('/api/admin/config/limits')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ merchantFeeBps: 300, reason: 'Updated fee to 3%' });
      expect(upd.status).toBe(200);

      const s2 = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({ amountDinars: 1000, returnUrl: 'https://saharacrafts.dz/return' });
      const p2 = await request(app)
        .post(`/api/customer/checkout/${s2.body.sessionId}/confirm`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ password: USER_PASSWORD });
      expect(p2.body.merchantFeeDinars).toBe(30);

      // Search Admin Ledger filtered by type=payment -> returns both immutable rows (30 DZD newest, 20 DZD older)
      const ledgerRes = await request(app)
        .get(`/api/admin/transactions?type=payment&userId=${customerUser.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(ledgerRes.status).toBe(200);
      expect(ledgerRes.body.appendOnlyLedger).toBe(true);
      expect(ledgerRes.body.transactions).toHaveLength(2);
      expect(ledgerRes.body.transactions.map((t) => t.feeAmountDinars)).toEqual([30, 20]);

      // Simulate an un-submitted pending_hand_in top-up > 24h old -> GET /api/admin/risk-queue emits overdue_hand_in flag (no auto-ban)
      const overdueTu = await request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ customerId: customerUser.id, amountDinars: 2000 });
      await db
        .update(topUps)
        .set({ createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000) })
        .where(eq(topUps.id, overdueTu.body.topUp.id));

      const queueRes = await request(app)
        .get('/api/admin/risk-queue')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(queueRes.status).toBe(200);
      expect(queueRes.body.informationalFlagsOnlyNoAutoBan).toBe(true);
      expect(
        queueRes.body.unacknowledgedFlags.some((f) => f.flagType === 'overdue_hand_in')
      ).toBe(true);

      const [agentRow] = await db.select().from(users).where(eq(users.id, agentId));
      expect(agentRow.status).toBe('active');
    });
  });
});
