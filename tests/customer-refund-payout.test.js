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

describe('Task 32: Agent Passport Check, Cash Refund Disbursement, Cancel-vs-Payout Race & Hybrid Office Petty-Float / Next-Day Reconciliation (O-09)', () => {
  let adminToken;
  let officeId;
  let officeAgentId;
  let officeAgentToken;
  let indivAgentToken;
  let merchantToken;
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

  /**
   * Full Section 5.6 Two-Part Conservation Invariant Assertion:
   * Part 1: C_spend + C_locked + M_payable + F_acc + R_paid + P_settled === H_confirmed
   * Part 2: A_collected_valid === T_pending + H_confirmed
   */
  async function assertFullSection56Conservation() {
    const allUsers = await db.select().from(users);
    const roleById = new Map(allUsers.map((u) => [u.id, u.role]));
    const allWallets = await db.select().from(wallets);

    let cSpend = 0;
    let cLocked = 0;
    let mPayable = 0;
    for (const w of allWallets) {
      const role = roleById.get(w.userId);
      if (role === 'customer') {
        cSpend += Number(w.balance);
        cLocked += Number(w.lockedRefundBalance || 0);
      }
      if (role === 'merchant') {
        mPayable += Number(w.balance);
      }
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

    const allRefunds = await db.select().from(refundRequests);
    const rPaid = allRefunds
      .filter(
        (r) =>
          r.status === 'paid' ||
          (r.status === 'disputed' && r.paidAt !== null)
      )
      .reduce((sum, r) => sum + Number(r.amountCentimes), 0);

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

    expect(cSpend + cLocked + mPayable + fAcc + rPaid + pSettled).toBe(hConfirmed);
    expect(aCollectedValid).toBe(tPending + hConfirmed);
  }

  async function fundCustomerViaOptionB(customerId, amountDinars) {
    const recRes = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${officeAgentToken}`)
      .send({ customerId, amountDinars });
    expect(recRes.status).toBe(201);

    const subRes = await request(app)
      .post('/api/agent/hand-ins')
      .set('Authorization', `Bearer ${officeAgentToken}`)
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
      email: 'admin.task32@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task32 Admin',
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
        city: 'Algiers',
        openingHours: '09:00-17:00',
        contactInfo: '021000111',
      });
    officeId = officeRes.body.office.id;

    // Fund Fixed-Office petty float with 10,000 DZD
    await request(app)
      .post(`/api/admin/offices/${officeId}/refund-float`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ amountDinars: 10000 });

    const officeAgentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag.office.t32@blendinar.local',
        name: 'Fixed Office Agent',
        password: USER_PASSWORD,
        agentType: 'fixed_office',
        officeId,
        verificationCode: 'AG-032',
      });
    officeAgentId = officeAgentRes.body.agent.id;
    officeAgentToken = generateToken({
      id: officeAgentId,
      email: 'ag.office.t32@blendinar.local',
      phone: null,
      name: 'Fixed Office Agent',
      role: 'agent',
    });

    const indivAgentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag.indiv.t32@blendinar.local',
        name: 'Mobile Field Agent',
        password: USER_PASSWORD,
        agentType: 'individual',
        verificationCode: 'AG-132',
        areaOrAddress: 'Oran',
        openingHours: '10:00-18:00',
        contactInfo: '0550112233',
      });
    indivAgentToken = generateToken({
      id: indivAgentRes.body.agent.id,
      email: 'ag.indiv.t32@blendinar.local',
      phone: null,
      name: 'Mobile Field Agent',
      role: 'agent',
    });

    const pwHash = await bcrypt.hash(USER_PASSWORD, 10);
    [tariqCustomer] = await db
      .insert(users)
      .values({
        email: 'tariq.task32@example.com',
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
      passportHash: 'hash_tariq_task32_unique',
      maskedHint: 'T9*****32',
      issuingCountry: 'DEU',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: officeAgentId,
      verifiedAt: new Date(),
    });
    tariqToken = generateToken({
      id: tariqCustomer.id,
      email: tariqCustomer.email,
      phone: null,
      name: tariqCustomer.name,
      role: 'customer',
    });

    const [mUser] = await db
      .insert(users)
      .values({
        email: 'merch.task32@example.com',
        name: 'Merch 32',
        passwordHash: pwHash,
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: mUser.id, balance: 0 });
    merchantToken = generateToken({
      id: mUser.id,
      email: mUser.email,
      phone: null,
      name: mUser.name,
      role: 'merchant',
    });
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Walk-In Petty Float Payout (`<= 20,000 DZD`) & Next-Day Scheduled Pickup (`> 20,000 DZD`) (`O-09 Confirmed`)', () => {
    it('pays Scenario 9 walk-in 3,000 DZD from Fixed-Office petty float, funds & notifies next-day 35,000 DZD ready_for_pickup -> paid, and preserves full Section 5.6 conservation', async () => {
      // Fund Tariq with 20,000 + 20,000 = 40,000 DZD via Option B
      await fundCustomerViaOptionB(tariqCustomer.id, 20000);
      await fundCustomerViaOptionB(tariqCustomer.id, 20000);
      await assertFullSection56Conservation();

      // Path A: Tariq requests 3,000 DZD walk-in refund
      const walkInReq = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 3000 });
      expect(walkInReq.status).toBe(201);
      const walkInId = walkInReq.body.refund.id;
      const walkInCode = walkInReq.body.refund.pickupCode;

      // Agent inspects refund by pickupCode -> sees Tariq's masked passport summary side-by-side
      const inspectRes = await request(app)
        .get(`/api/agent/refunds/${walkInCode}`)
        .set('Authorization', `Bearer ${officeAgentToken}`);
      expect(inspectRes.status).toBe(200);
      expect(inspectRes.body.customer.passportSummary).toMatchObject({
        maskedHint: 'T9*****32',
        issuingCountry: 'DEU',
        verificationStatus: 'verified',
      });

      // RBAC: Customer, Merchant, and Mobile Individual Agent cannot pay out office cash refunds (403)
      for (const badToken of [tariqToken, merchantToken, indivAgentToken]) {
        const badPay = await request(app)
          .post(`/api/agent/refunds/${walkInId}/pay`)
          .set('Authorization', `Bearer ${badToken}`)
          .send({ pickupCode: walkInCode });
        expect(badPay.status).toBe(403);
      }

      // Rollback proof via _testFailureAfterBalanceUpdate -> petty float & locked balance stay untouched
      const rollbackPay = await request(app)
        .post(`/api/agent/refunds/${walkInId}/pay`)
        .set('Authorization', `Bearer ${officeAgentToken}`)
        .send({
          pickupCode: walkInCode,
          _testFailureAfterBalanceUpdate: true,
        });
      expect(rollbackPay.status).toBe(500);

      // Fixed-Office Agent disburses 3,000 DZD cash from petty float (10,000 -> 7,000 DZD)
      const payWalkIn = await request(app)
        .post(`/api/agent/refunds/${walkInId}/pay`)
        .set('Authorization', `Bearer ${officeAgentToken}`)
        .send({ pickupCode: walkInCode });
      expect(payWalkIn.status).toBe(200);
      expect(payWalkIn.body.refund.status).toBe('paid');
      expect(payWalkIn.body.officePettyFloatDinars).toBe(7000);
      expect(payWalkIn.body.customerLockedRefundBalanceDinars).toBe(0);
      await assertFullSection56Conservation();

      // Path B: Tariq requests 35,000 DZD (> 20,000 DZD) -> scheduled_next_day_pickup
      const nextDayReq = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 35000 });
      expect(nextDayReq.status).toBe(201);
      expect(nextDayReq.body.refund.status).toBe('scheduled_next_day_pickup');
      const nextDayId = nextDayReq.body.refund.id;

      // Agent attempting to pay BEFORE Admin funds it fails with 400!
      const prematurePay = await request(app)
        .post(`/api/agent/refunds/${nextDayId}/pay`)
        .set('Authorization', `Bearer ${officeAgentToken}`)
        .send({});
      expect(prematurePay.status).toBe(400);
      expect(prematurePay.body.error).toMatch(/not yet ready_for_pickup/i);

      // Admin funds the scheduled pickup -> transitions to ready_for_pickup & emits customer notification!
      const fundRes = await request(app)
        .post(`/api/admin/refunds/${nextDayId}/fund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ notes: 'Overnight cash batch delivered to Algiers Center Partner Point' });
      expect(fundRes.status).toBe(200);
      expect(fundRes.body.refund.status).toBe('ready_for_pickup');
      expect(fundRes.body.notification.message).toMatch(
        /ready_for_pickup at Algiers Center Partner Point/
      );

      // Verify customer sees the ready_for_pickup notification in GET /api/customer/notifications
      const notifs = await request(app)
        .get('/api/customer/notifications')
        .set('Authorization', `Bearer ${tariqToken}`);
      expect(
        notifs.body.notifications.some((n) => n.category === 'refund_ready_for_pickup')
      ).toBe(true);

      // Agent pays the 35,000 DZD ready_for_pickup refund -> Locked Refund drops to 0, R_paid rises +35,000 DZD!
      const payNextDay = await request(app)
        .post(`/api/agent/refunds/${nextDayId}/pay`)
        .set('Authorization', `Bearer ${officeAgentToken}`)
        .send({ pickupCode: nextDayReq.body.refund.pickupCode });
      expect(payNextDay.status).toBe(200);
      expect(payNextDay.body.refund.status).toBe('paid');
      expect(payNextDay.body.customerLockedRefundBalanceDinars).toBe(0);

      await assertFullSection56Conservation();
    });
  });

  describe('2. Cancel-vs-Payout Race, Double-Payout Race, Petty-Float Depletion, >72h Expiry Block & Dispute Escalation (`Check 31`)', () => {
    it('prevents Promise.all cancel-vs-payout and double-payout races, blocks >72h expired or low-float payouts, and escalates disputes without auto-banning', async () => {
      await fundCustomerViaOptionB(tariqCustomer.id, 20000);

      // 1. Cancel-vs-Payout Race (Promise.all): Tariq cancels while Agent simultaneously marks paid -> strictly ONE wins ([200, 409])!
      const rRace1 = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 4000 });
      const race1Id = rRace1.body.refund.id;

      const [cancelOut, payOut] = await Promise.all([
        request(app)
          .post(`/api/customer/refunds/${race1Id}/cancel`)
          .set('Authorization', `Bearer ${tariqToken}`)
          .send({}),
        request(app)
          .post(`/api/agent/refunds/${race1Id}/pay`)
          .set('Authorization', `Bearer ${officeAgentToken}`)
          .send({ pickupCode: rRace1.body.refund.pickupCode }),
      ]);
      expect([cancelOut.status, payOut.status].sort()).toEqual([200, 409]);
      await assertFullSection56Conservation();

      // 2. Double-Payout Race (Promise.all): Two simultaneous Agent pay calls -> strictly ONE wins ([200, 409])!
      const rRace2 = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 3000 });
      const race2Id = rRace2.body.refund.id;

      const [dbl1, dbl2] = await Promise.all([
        request(app)
          .post(`/api/agent/refunds/${race2Id}/pay`)
          .set('Authorization', `Bearer ${officeAgentToken}`)
          .send({ pickupCode: rRace2.body.refund.pickupCode }),
        request(app)
          .post(`/api/agent/refunds/${race2Id}/pay`)
          .set('Authorization', `Bearer ${officeAgentToken}`)
          .send({ pickupCode: rRace2.body.refund.pickupCode }),
      ]);
      expect([dbl1.status, dbl2.status].sort()).toEqual([200, 409]);
      await assertFullSection56Conservation();

      // 3. Petty-float depletion guard (CHECK >= 0): create a locked_refund, then drain office float to 0 -> Agent payout fails 400!
      const rLowFloat = await request(app)
        .post('/api/customer/refunds')
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ officeId, amountDinars: 2000 });
      await db
        .update(offices)
        .set({ refundPettyFloatBalance: 0 })
        .where(eq(offices.id, officeId));

      const lowFloatPay = await request(app)
        .post(`/api/agent/refunds/${rLowFloat.body.refund.id}/pay`)
        .set('Authorization', `Bearer ${officeAgentToken}`)
        .send({});
      expect(lowFloatPay.status).toBe(400);
      expect(lowFloatPay.body.error).toMatch(/petty-cash refund float/i);

      // 4. >72h expiry block: expire rLowFloat in DB -> Agent payout fails 400 AND unlocks funds back to Tariq's Spendable Balance!
      await db
        .update(refundRequests)
        .set({ expiresAt: new Date(Date.now() - 60 * 1000) })
        .where(eq(refundRequests.id, rLowFloat.body.refund.id));

      const expiredPay = await request(app)
        .post(`/api/agent/refunds/${rLowFloat.body.refund.id}/pay`)
        .set('Authorization', `Bearer ${officeAgentToken}`)
        .send({});
      expect(expiredPay.status).toBe(400);
      expect(expiredPay.body.error).toMatch(/expired/i);
      await assertFullSection56Conservation();

      // 5. Disputed cash-handover claim on paid refund race2Id -> routes to Admin review with informational flag (zero auto-ban!)
      const disputeRes = await request(app)
        .post(`/api/customer/refunds/${race2Id}/dispute`)
        .set('Authorization', `Bearer ${tariqToken}`)
        .send({ reason: 'Counted banknotes short by 500 DZD at counter' });
      expect(disputeRes.status).toBe(200);
      expect(disputeRes.body.refund.status).toBe('disputed');
      expect(disputeRes.body.riskFlag.informationalOnly).toBe(true);

      // Verify Tariq was NOT auto-banned (status remains 'active') and conservation still holds!
      const [tariqRow] = await db
        .select()
        .from(users)
        .where(eq(users.id, tariqCustomer.id));
      expect(tariqRow.status).toBe('active');
      await assertFullSection56Conservation();
    });
  });
});
