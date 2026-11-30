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

describe('Task 31: Pre-Departure Customer Cash Refund Request (0 Fee), Balance Lock, Self-Cancel & 72h Auto-Expiry (O-09, O-10)', () => {
  let adminToken;
  let officeId;
  let agentId;
  let agentToken;
  let saharaKey;
  let saharaSecret;
  let tariqCustomer;
  let tariqToken;
  const USER_PASSWORD = 'TariqPassword123!';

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

  beforeAll(async () => {
    await cleanDb();
  });

  beforeEach(async () => {
    await cleanDb();

    const adminUser = await seedAdmin({
      email: 'admin.task31@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task31 Admin',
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
        name: 'Algiers Airport Partner Point',
        address: 'Terminal 1 Arrivals, Algiers',
        city: 'Algiers',
        openingHours: 'Daily 08:00-22:00',
        contactInfo: '021555777',
      });
    officeId = officeRes.body.office.id;

    // Fund Fixed-Office petty-cash refund float with 10,000 DZD
    await request(app)
      .post(`/api/admin/offices/${officeId}/refund-float`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ amountDinars: 10000 });

    const agentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag031@blendinar.local',
        name: 'Airport Office Agent',
        password: USER_PASSWORD,
        agentType: 'fixed_office',
        officeId,
        verificationCode: 'AG-031',
      });
    agentId = agentRes.body.agent.id;
    agentToken = generateToken({
      id: agentId,
      email: 'ag031@blendinar.local',
      phone: null,
      name: 'Airport Office Agent',
      role: 'agent',
    });

    const pwHash = await bcrypt.hash(USER_PASSWORD, 10);
    [tariqCustomer] = await db
      .insert(users)
      .values({
        email: 'tariq.task31@example.com',
        name: 'Tariq Traveler',
        passwordHash: pwHash,
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    await db.insert(wallets).values({ userId: tariqCustomer.id, balance: 0 });
    await db.insert(passportVerifications).values({
      userId: tariqCustomer.id,
      passportHash: 'hash_tariq_task31_unique',
      maskedHint: 'T3*****31',
      issuingCountry: 'GBR',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: agentId,
      verifiedAt: new Date(),
    });
    tariqToken = generateToken({
      id: tariqCustomer.id,
      email: tariqCustomer.email,
      phone: null,
      name: tariqCustomer.name,
      role: 'customer',
    });

    // Verified Merchant for payment-vs-refund race test
    const [sahara] = await db
      .insert(users)
      .values({
        email: 'sahara.task31@example.com',
        name: 'Sahara Crafts',
        passwordHash: pwHash,
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: sahara.id, balance: 0 });
    const saharaToken = generateToken({
      id: sahara.id,
      email: sahara.email,
      phone: null,
      name: sahara.name,
      role: 'merchant',
    });
    await request(app)
      .put('/api/merchant/profile')
      .set('Authorization', `Bearer ${saharaToken}`)
      .send({
        businessName: 'Sahara Crafts',
        websiteUrl: 'https://saharacrafts.dz',
        category: 'Retail',
        ccpAccountDetails: 'CCP 00998877 Key 55',
      });
    await request(app)
      .post(`/api/admin/merchants/${sahara.id}/verify`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ verified: true });
    const kRes = await request(app)
      .post('/api/merchant/api-keys')
      .set('Authorization', `Bearer ${saharaToken}`)
      .send({});
    saharaKey = kRes.body.credentials.apiKey;
    saharaSecret = kRes.body.credentials.apiSecret;
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Immediate Atomic Lock, Walk-In vs. Next-Day Classification (`O-09`) & Payment-vs-Refund Concurrency (`Check 30`)', () => {
    it('blocks refunding Pending Top-Ups (0 Spendable), locks 3,000 DZD walk-in vs. 25,000 DZD next-day pickup, rolls back on failure, and prevents Promise.all payment-vs-refund double-spend', async () => {
      // 1. Tariq has 5,000 DZD Pending Top-Up and 0 DZD Spendable -> refund rejected 400
      const pendRes = await request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ customerId: tariqCustomer.id, amountDinars: 5000 });
      expect(pendRes.status).toBe(201);

      const pendingRefundAttempt = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 2000 });
      expect(pendingRefundAttempt.status).toBe(400);
      expect(pendingRefundAttempt.body.error).toMatch(/insufficient spendable balance/i);

      // Confirm the 5,000 DZD hand-in + add 20,000 DZD + 10,000 DZD -> 35,000 DZD Spendable
      const subH = await request(app)
        .post('/api/agent/hand-ins')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ topUpIds: [pendRes.body.topUp.id] });
      await request(app)
        .post(`/api/admin/hand-ins/${subH.body.handIn.id}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ receivedAmountDinars: 5000 });
      await fundCustomerViaOptionB(tariqCustomer.id, 20000);
      await fundCustomerViaOptionB(tariqCustomer.id, 10000); // Total Spendable = 35,000 DZD

      // 2. Rollback proof via _testFailureAfterBalanceUpdate -> zero DB changes
      const failLock = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({
          officeId,
          amountDinars: 3000,
          _testFailureAfterBalanceUpdate: true,
        });
      expect(failLock.status).toBe(500);

      // 3. Walk-in eligible refund (3,000 DZD <= 20,000 DZD & office petty float = 10,000 DZD >= 3,000 DZD) -> status 'locked_refund'
      const walkInRes = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .set('Idempotency-Key', 'ref-walkin-1')
        .send({ officeId, amountDinars: 3000 });
      expect(walkInRes.status).toBe(201);
      expect(walkInRes.body.refund).toMatchObject({
        amountDinars: 3000,
        customerFeeDinars: 0,
        status: 'locked_refund',
        cashSourceType: 'office_petty_float',
      });
      expect(walkInRes.body.spendableBalanceDinars).toBe(32000);
      expect(walkInRes.body.lockedRefundBalanceDinars).toBe(3000);
      expect(walkInRes.body.preDepartureBanner).toMatch(/20,000 DZD/);

      // 4. Large refund (25,000 DZD > 20,000 DZD) -> status 'scheduled_next_day_pickup'
      const nextDayRes = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 25000 });
      expect(nextDayRes.status).toBe(201);
      expect(nextDayRes.body.refund).toMatchObject({
        amountDinars: 25000,
        status: 'scheduled_next_day_pickup',
        cashSourceType: 'admin_scheduled_funding',
      });
      expect(nextDayRes.body.spendableBalanceDinars).toBe(7000);
      expect(nextDayRes.body.lockedRefundBalanceDinars).toBe(28000);

      // 5. Payment-vs-Refund Concurrency Race (Promise.all on remaining 7,000 DZD Spendable!):
      //    Tariq simultaneously submits a 7,000 DZD Hosted Checkout payment AND a 7,000 DZD cash refund request!
      const sRace = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', saharaKey)
        .set('X-Api-Secret', saharaSecret)
        .send({
          amountDinars: 7000,
          orderRef: 'ORD-PAY-VS-REFUND',
          returnUrl: 'https://saharacrafts.dz/return',
        });

      const [payOutcome, refundOutcome] = await Promise.all([
        request(app)
          .post(`/api/customer/checkout/${sRace.body.sessionId}/confirm`)
          .set('Authorization', `Bearer ${tariqToken}`)
          .send({ password: USER_PASSWORD }),
        request(app)
          .post('/api/customer/refunds')
          .set('Authorization', `Bearer ${tariqToken}`)
          .send({ officeId, amountDinars: 7000 }),
      ]);

      const paySucceeded = payOutcome.status === 200;
      const refundSucceeded = refundOutcome.status === 201;
      // Strictly XOR: exactly ONE succeeds and the other fails with 400 Insufficient spendable balance!
      expect(paySucceeded !== refundSucceeded).toBe(true);
      if (paySucceeded) {
        expect(refundOutcome.status).toBe(400);
      } else {
        expect(payOutcome.status).toBe(400);
      }

      const [walletAfterRace] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, tariqCustomer.id));
      expect(Number(walletAfterRace.balance)).toBe(0);
    });
  });

  describe('2. Self-Cancellation, Pre-72h Expiry Reminder & 72h Auto-Expiry (`O-10 Confirmed`)', () => {
    it('unlocks funds cleanly on self-cancel, emits pre-72h reminder within 24h of cutoff, and auto-expires past 72h returning funds to Spendable Balance', async () => {
      await fundCustomerViaOptionB(tariqCustomer.id, 10000);

      // Request two 3,000 DZD refunds -> Spendable = 4,000 DZD, Locked = 6,000 DZD
      const rCancel = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 3000 });
      const rExpire = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 3000 });

      // 1. Self-cancel first refund -> Spendable = 7,000 DZD, Locked = 3,000 DZD
      const cancelRes = await request(app)
        .post(`/api/customer/refunds/${rCancel.body.refund.id}/cancel`)
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({});
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.refund.status).toBe('cancelled');
      expect(cancelRes.body.spendableBalanceDinars).toBe(7000);
      expect(cancelRes.body.lockedRefundBalanceDinars).toBe(3000);

      // 2. Move second refund's expiresAt to +12 hours (< 24h window) -> emits pre-72h expiry reminder notification!
      await db
        .update(refundRequests)
        .set({ expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000) })
        .where(eq(refundRequests.id, rExpire.body.refund.id));

      const notifRes1 = await request(app)
        .get('/api/customer/notifications')
        .set('Authorization', `Bearer ${tariqToken}`);
      expect(notifRes1.status).toBe(200);
      expect(
        notifRes1.body.notifications.some((n) => n.category === 'refund_expiry_reminder')
      ).toBe(true);

      // 3. Move second refund's expiresAt past 72h (-5 minutes) -> auto-expires and unlocks 3,000 DZD back to Spendable (10,000 DZD)!
      await db
        .update(refundRequests)
        .set({ expiresAt: new Date(Date.now() - 5 * 60 * 1000) })
        .where(eq(refundRequests.id, rExpire.body.refund.id));

      const listRes = await request(app)
        .get('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.spendableBalanceDinars).toBe(10000);
      expect(listRes.body.lockedRefundBalanceDinars).toBe(0);

      const expiredItem = listRes.body.refunds.find(
        (r) => r.id === rExpire.body.refund.id
      );
      expect(expiredItem.status).toBe('expired');
    });
  });
});
