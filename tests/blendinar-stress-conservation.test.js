import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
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

describe('Task 34: End-to-End Blendinar Two-Part Conservation & 50-Request Concurrency Stress Test Suite', () => {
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
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  it(
    'executes >= 50 simultaneous mixed operations (payments, fees, idempotency replays, refund locks/payouts/cancels, top-ups, hand-ins, payouts & suspended blocks) with ZERO 500 deadlocks, ZERO negative balances, and exact Section 5.6 Two-Part Conservation',
    async () => {
      const PASSWORD = 'StressPassword123!';
      // Cost factor 6 keeps 50+ concurrent bcrypt checks fast while exercising real bcrypt verification
      const pwHash = await bcrypt.hash(PASSWORD, 6);

      const adminUser = await seedAdmin({
        email: 'admin.stress34@blendinar.local',
        password: 'AdminPassword123!',
        name: 'Stress Admin',
      });
      const adminToken = generateToken({
        id: adminUser.id,
        email: adminUser.email,
        phone: null,
        name: adminUser.name,
        role: 'admin',
      });

      // Create Fixed-Location Office + 50,000 DZD petty-cash refund float
      const officeRes = await request(app)
        .post('/api/admin/offices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Algiers Stress Partner Point',
          address: '1 Rue Didouche Mourad',
          openingHours: '08:00-22:00',
          contactInfo: '021999888',
        });
      const officeId = officeRes.body.office.id;

      await request(app)
        .post(`/api/admin/offices/${officeId}/refund-float`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amountDinars: 50000 });

      const agentRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'ag.stress@blendinar.local',
          name: 'Stress Office Agent',
          password: PASSWORD,
          agentType: 'fixed_office',
          officeId,
          verificationCode: 'AG-STRESS',
        });
      const agentId = agentRes.body.agent.id;
      const agentToken = generateToken({
        id: agentId,
        email: 'ag.stress@blendinar.local',
        phone: null,
        name: 'Stress Office Agent',
        role: 'agent',
      });

      // Helper to onboard & verify a merchant (interleaved with customers so wallet IDs cross in both directions!)
      async function setupMerchant(idx, domain) {
        const [m] = await db
          .insert(users)
          .values({
            email: `merchant${idx}.stress@example.com`,
            name: `Merchant ${idx}`,
            passwordHash: pwHash,
            role: 'merchant',
            emailVerified: true,
            isVerified: true,
          })
          .returning();
        await db.insert(wallets).values({ userId: m.id, balance: 0 });
        const token = generateToken({
          id: m.id,
          email: m.email,
          phone: null,
          name: m.name,
          role: 'merchant',
        });
        await request(app)
          .put('/api/merchant/profile')
          .set('Authorization', `Bearer ${token}`)
          .send({
            businessName: `Merchant Store ${idx}`,
            websiteUrl: `https://${domain}`,
            category: 'Retail',
            ccpAccountDetails: `CCP 000000${idx} Key ${10 + idx}`,
          });
        await request(app)
          .post(`/api/admin/merchants/${m.id}/verify`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ verified: true });
        const k = await request(app)
          .post('/api/merchant/api-keys')
          .set('Authorization', `Bearer ${token}`)
          .send({});
        return {
          id: m.id,
          token,
          domain,
          apiKey: k.body.credentials.apiKey,
          apiSecret: k.body.credentials.apiSecret,
        };
      }

      async function setupCustomer(idx) {
        const [c] = await db
          .insert(users)
          .values({
            email: `cust${idx}.stress@example.com`,
            name: `Tourist ${idx}`,
            passwordHash: pwHash,
            role: 'customer',
            emailVerified: true,
            isVerified: true,
            passportVerified: true,
            kycStatus: 'verified',
          })
          .returning();
        await db.insert(wallets).values({ userId: c.id, balance: 0 });
        await db.insert(passportVerifications).values({
          userId: c.id,
          passportHash: `stress_passport_hash_${idx}`,
          maskedHint: `S0*****0${idx}`,
          issuingCountry: 'FRA',
          expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
          verificationStatus: 'verified',
          verifiedByAgentId: agentId,
          verifiedAt: new Date(),
        });
        const token = generateToken({
          id: c.id,
          email: c.email,
          phone: null,
          name: c.name,
          role: 'customer',
        });
        return { id: c.id, token };
      }

      // Interleave customers and merchants so wallet IDs have both customerId < merchantId AND merchantId < customerId
      const c1 = await setupCustomer(1);
      const m1 = await setupMerchant(1, 'sahara-stress.dz');
      const c2 = await setupCustomer(2);
      const c3 = await setupCustomer(3);
      const m2 = await setupMerchant(2, 'atlas-stress.dz');
      const c4 = await setupCustomer(4);
      const c5Suspended = await setupCustomer(5);

      // Fund c1 (20k + 20k = 40k), c2 (20k), c3 (10k), c4 (20k), c5 (10k) via Option B confirmed hand-in
      const seedTopUpIds = [];
      for (const [cust, amt] of [
        [c1, 20000],
        [c1, 20000],
        [c2, 20000],
        [c3, 10000],
        [c4, 20000],
        [c5Suspended, 10000],
      ]) {
        const tr = await request(app)
          .post('/api/agent/top-ups')
          .set('Authorization', `Bearer ${agentToken}`)
          .send({ customerId: cust.id, amountDinars: amt });
        seedTopUpIds.push(tr.body.topUp.id);
      }
      const seedHandIn = await request(app)
        .post('/api/agent/hand-ins')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ topUpIds: seedTopUpIds });
      await request(app)
        .post(`/api/admin/hand-ins/${seedHandIn.body.handIn.id}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ receivedAmountDinars: 100000 });

      // Pre-create one completed sale on m1 (5,000 DZD -> 4,900 net) so payout preparation has >= 1,000 DZD ready
      const initSess = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', m1.apiKey)
        .set('X-Api-Secret', m1.apiSecret)
        .send({ amountDinars: 5000, returnUrl: `https://${m1.domain}/return` });
      await request(app)
        .post(`/api/customer/checkout/${initSess.body.sessionId}/confirm`)
        .set('Authorization', `Bearer ${c1.token}`)
        .send({ password: PASSWORD });

      // Pre-create a submitted cash hand-in batch (for double-confirm race inside the 50-req burst)
      const raceTu = await request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ customerId: c2.id, amountDinars: 5000 });
      const raceHandIn = await request(app)
        .post('/api/agent/hand-ins')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ topUpIds: [raceTu.body.topUp.id] });
      const raceHandInId = raceHandIn.body.handIn.id;

      // Pre-create two locked refunds on c4 (for cancel-vs-payout and double-payout races inside the 50-req burst)
      const refRaceCancelVsPay = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${c4.token}`)
        .send({ officeId, amountDinars: 3000 });
      const refRaceDoublePay = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${c4.token}`)
        .send({ officeId, amountDinars: 2000 });

      // Suspend c5 so concurrent mutation attempts from c5 hit live suspension enforcement
      await request(app)
        .post(`/api/admin/users/${c5Suspended.id}/suspend`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Stress test live suspension check' });

      // Pre-create 18 checkout sessions across m1 and m2 for the concurrent storm
      const sessions = [];
      for (let i = 0; i < 18; i++) {
        const merch = i % 2 === 0 ? m1 : m2;
        const amt = (i % 3 === 0 ? 3000 : 2000);
        const s = await request(app)
          .post('/api/merchant/checkout-sessions')
          .set('X-Api-Key', merch.apiKey)
          .set('X-Api-Secret', merch.apiSecret)
          .send({
            amountDinars: amt,
            orderRef: `STRESS-ORD-${i}`,
            returnUrl: `https://${merch.domain}/return`,
          });
        sessions.push(s.body.sessionId);
      }

      // Build a single >= 54-request concurrent Promise.all wave!
      const operations = [];

      // (1..12) 12 concurrent payments from c1 (35,000 DZD left) & c2 (20,000 DZD) across m1 & m2
      for (let i = 0; i < 12; i++) {
        const cust = i % 2 === 0 ? c1 : c2;
        operations.push(
          request(app)
            .post(`/api/customer/checkout/${sessions[i]}/confirm`)
            .set('Authorization', `Bearer ${cust.token}`)
            .send({ password: PASSWORD })
        );
      }

      // (13..18) 6 concurrent identical Idempotency-Key retries on sessions[12] by c1 (4 right password + 2 wrong password)
      for (let i = 0; i < 4; i++) {
        operations.push(
          request(app)
            .post(`/api/customer/checkout/${sessions[12]}/confirm`)
            .set('Authorization', `Bearer ${c1.token}`)
            .set('Idempotency-Key', 'stress-idem-c1')
            .send({ password: PASSWORD })
        );
      }
      for (let i = 0; i < 2; i++) {
        operations.push(
          request(app)
            .post(`/api/customer/checkout/${sessions[12]}/confirm`)
            .set('Authorization', `Bearer ${c1.token}`)
            .set('Idempotency-Key', 'stress-idem-c1')
            .send({ password: 'WrongPassword000!' })
        );
      }

      // (19..24) 6 over-balance & payment-vs-refund race requests on c3 (has 10,000 DZD Spendable!)
      operations.push(
        request(app)
          .post(`/api/customer/checkout/${sessions[13]}/confirm`)
          .set('Authorization', `Bearer ${c3.token}`)
          .send({ password: PASSWORD }),
        request(app)
          .post(`/api/customer/checkout/${sessions[14]}/confirm`)
          .set('Authorization', `Bearer ${c3.token}`)
          .send({ password: PASSWORD }),
        request(app)
          .post('/api/customer/refunds')
          .set('Authorization', `Bearer ${c3.token}`)
          .send({ officeId, amountDinars: 6000 }),
        request(app)
          .post('/api/customer/refunds')
          .set('Authorization', `Bearer ${c3.token}`)
          .send({ officeId, amountDinars: 6000 }),
        request(app)
          .post(`/api/customer/checkout/${sessions[15]}/confirm`)
          .set('Authorization', `Bearer ${c3.token}`)
          .send({ password: PASSWORD }),
        request(app)
          .post('/api/customer/refunds')
          .set('Authorization', `Bearer ${c3.token}`)
          .send({ officeId, amountDinars: 5000 })
      );

      // (25..30) 6 double-click confirmations on the SAME checkout session sessions[16] by c2 & c4
      for (let i = 0; i < 6; i++) {
        const cust = i % 2 === 0 ? c2 : c4;
        operations.push(
          request(app)
            .post(`/api/customer/checkout/${sessions[16]}/confirm`)
            .set('Authorization', `Bearer ${cust.token}`)
            .send({ password: PASSWORD })
        );
      }

      // (31..36) 6 concurrent Agent fixed-preset cash top-ups (pending_hand_in)
      for (let i = 0; i < 6; i++) {
        const cust = [c1, c2, c3, c4][i % 4];
        operations.push(
          request(app)
            .post('/api/agent/top-ups')
            .set('Authorization', `Bearer ${agentToken}`)
            .send({ customerId: cust.id, amountDinars: 1000 })
        );
      }

      // (37..40) 4 concurrent Admin hand-in confirmations on raceHandInId (at most 1 confirms!)
      for (let i = 0; i < 4; i++) {
        operations.push(
          request(app)
            .post(`/api/admin/hand-ins/${raceHandInId}/confirm`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ receivedAmountDinars: 5000 })
        );
      }

      // (41..44) 4 concurrent Daily CCP Payout batch preparations for cutoff '2026-11-30'
      for (let i = 0; i < 4; i++) {
        operations.push(
          request(app)
            .post('/api/admin/payout-batches/prepare')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ cutoffKey: '2026-11-30' })
        );
      }

      // (45..48) Cancel-vs-payout race (2) + Double-payout race (2) on c4's locked refunds
      operations.push(
        request(app)
          .post(`/api/customer/refunds/${refRaceCancelVsPay.body.refund.id}/cancel`)
          .set('Authorization', `Bearer ${c4.token}`)
          .send({}),
        request(app)
          .post(`/api/agent/refunds/${refRaceCancelVsPay.body.refund.id}/pay`)
          .set('Authorization', `Bearer ${agentToken}`)
          .send({ pickupCode: refRaceCancelVsPay.body.refund.pickupCode }),
        request(app)
          .post(`/api/agent/refunds/${refRaceDoublePay.body.refund.id}/pay`)
          .set('Authorization', `Bearer ${agentToken}`)
          .send({ pickupCode: refRaceDoublePay.body.refund.pickupCode }),
        request(app)
          .post(`/api/agent/refunds/${refRaceDoublePay.body.refund.id}/pay`)
          .set('Authorization', `Bearer ${agentToken}`)
          .send({ pickupCode: refRaceDoublePay.body.refund.pickupCode })
      );

      // (49..54) 6 concurrent requests from suspended c5 (4 blocked mutations -> 403 + 2 Read-Only GETs -> 200)
      operations.push(
        request(app)
          .post(`/api/customer/checkout/${sessions[17]}/confirm`)
          .set('Authorization', `Bearer ${c5Suspended.token}`)
          .send({ password: PASSWORD }),
        request(app)
          .post('/api/customer/refunds')
          .set('Authorization', `Bearer ${c5Suspended.token}`)
          .send({ officeId, amountDinars: 1000 }),
        request(app)
          .get(`/api/customer/checkout/${sessions[17]}`)
          .set('Authorization', `Bearer ${c5Suspended.token}`),
        request(app)
          .post(`/api/customer/checkout/${sessions[17]}/confirm`)
          .set('Authorization', `Bearer ${c5Suspended.token}`)
          .send({ password: PASSWORD }),
        request(app)
          .get('/api/customer/balance')
          .set('Authorization', `Bearer ${c5Suspended.token}`),
        request(app)
          .get('/api/customer/profile')
          .set('Authorization', `Bearer ${c5Suspended.token}`)
      );

      expect(operations.length).toBeGreaterThanOrEqual(50);

      // Fire all 54 operations simultaneously!
      const results = await Promise.all(operations);

      // 1. ZERO 500 server/deadlock failures across all 54 concurrent requests!
      const status500s = results.filter((r) => r.status >= 500);
      expect(status500s).toHaveLength(0);

      // Now also concurrently settle the prepared payout batch to exercise P_settled under race
      const batchesList = await request(app)
        .get('/api/admin/payout-batches')
        .set('Authorization', `Bearer ${adminToken}`);
      const batchId = batchesList.body.batches[0].id;

      const [bs1, bs2, bs3] = await Promise.all([
        request(app)
          .post(`/api/admin/payout-batches/${batchId}/settle`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({}),
        request(app)
          .post(`/api/admin/payout-batches/${batchId}/settle`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({}),
        request(app)
          .post(`/api/admin/payout-batches/${batchId}/settle`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({}),
      ]);
      expect([bs1.status, bs2.status, bs3.status].sort()).toEqual([200, 409, 409]);

      // 2. Verify every wallet, office petty float, and agent exposure in raw PostgreSQL is >= 0
      const allWallets = await db.select().from(wallets);
      for (const w of allWallets) {
        expect(Number(w.balance)).toBeGreaterThanOrEqual(0);
        expect(Number(w.lockedRefundBalance)).toBeGreaterThanOrEqual(0);
      }

      const allOffices = await db.select().from(offices);
      for (const o of allOffices) {
        expect(Number(o.refundPettyFloatBalance)).toBeGreaterThanOrEqual(0);
      }

      const allAgents = await db.select().from(agentProfiles);
      for (const a of allAgents) {
        expect(Number(a.currentExposureCentimes)).toBeGreaterThanOrEqual(0);
      }

      // 3. Verify exact Section 5.6 Two-Part Conservation & Unified Reconciliation Identity in centimes!
      const consRes = await request(app)
        .get('/api/admin/conservation')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(consRes.status).toBe(200);
      expect(consRes.body.status).toBe('balanced');
      expect(consRes.body.digitalConserved).toBe(true);
      expect(consRes.body.cashCustodyConserved).toBe(true);
      expect(consRes.body.unifiedConserved).toBe(true);
      expect(consRes.body.feeLedgerMatchesConfig).toBe(true);
      expect(consRes.body.negativeBalancesCount).toBe(0);
      expect(consRes.body.part1Digital.differenceCentimes).toBe(0);
      expect(consRes.body.part2CashCustody.differenceCentimes).toBe(0);
      expect(consRes.body.unifiedIdentity.differenceCentimes).toBe(0);
    },
    30000
  );
});
