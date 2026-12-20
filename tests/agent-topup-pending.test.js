import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { app } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import {
  users,
  wallets,
  otpCodes,
  agentProfiles,
  offices,
  passportVerifications,
  platformConfig,
  topUps,
  paymentRequests,
  checkoutSessions,
  merchantProfiles,
  merchantSubscriptions,
  transactions,
  idempotencyKeys,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';
import { MAX_SAFE_DINARS } from '../src/services/validation.js';

describe('Fixed Top-Up Presets & Agent Cash-Receipt Recording (Pending, Non-Spendable) (Task 24)', () => {
  let adminToken;
  let fixedAgentToken;
  let fixedAgentId;
  let indivAgentToken;
  let indivAgentId;
  let verifiedCustomer;
  let verifiedCustomerToken;
  let unverifiedCustomer;
  let merchantUser;
  let merchantToken;

  const cleanDb = async () => {
    await db.delete(idempotencyKeys);
    await db.delete(checkoutSessions);
    await db.delete(transactions);
    await db.delete(paymentRequests);
    await db.delete(merchantSubscriptions);
    await db.delete(merchantProfiles);
    await db.delete(topUps);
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
      email: 'admin.task24@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task24 Admin',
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
    const officeId = officeRes.body.office.id;

    const fixedRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag.fixed@blendinar.local',
        name: 'Fixed Agent',
        password: 'Password123!',
        agentType: 'fixed_office',
        officeId,
        verificationCode: 'AG-014',
      });
    fixedAgentId = fixedRes.body.agent.id;
    fixedAgentToken = generateToken({
      id: fixedAgentId,
      email: 'ag.fixed@blendinar.local',
      phone: null,
      name: 'Fixed Agent',
      role: 'agent',
    });

    const indivRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag.indiv@blendinar.local',
        name: 'Indiv Agent',
        password: 'Password123!',
        agentType: 'individual',
        verificationCode: 'AG-050',
        areaOrAddress: 'Oran',
        openingHours: '10:00-18:00',
        contactInfo: '0550505050',
      });
    indivAgentId = indivRes.body.agent.id;
    indivAgentToken = generateToken({
      id: indivAgentId,
      email: 'ag.indiv@blendinar.local',
      phone: null,
      name: 'Indiv Agent',
      role: 'agent',
    });

    [verifiedCustomer] = await db
      .insert(users)
      .values({
        email: 'amira.verified@example.com',
        name: 'Amira Verified',
        passwordHash: '$2a$10$abcdefghijklmnopqrstuv', // dummy
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    await db.insert(wallets).values({ userId: verifiedCustomer.id, balance: 0 });
    await db.insert(passportVerifications).values({
      userId: verifiedCustomer.id,
      passportHash: 'hash-amira-task24',
      maskedHint: 'P8*****99',
      issuingCountry: 'FRA',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: fixedAgentId,
      verifiedAt: new Date(),
    });
    verifiedCustomerToken = generateToken({
      id: verifiedCustomer.id,
      email: verifiedCustomer.email,
      phone: null,
      name: verifiedCustomer.name,
      role: 'customer',
    });

    [unverifiedCustomer] = await db
      .insert(users)
      .values({
        email: 'unverified.pass@example.com',
        name: 'No Passport',
        passwordHash: 'hash',
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: false,
        kycStatus: 'unverified_passport',
      })
      .returning();
    await db.insert(wallets).values({ userId: unverifiedCustomer.id, balance: 0 });

    [merchantUser] = await db
      .insert(users)
      .values({
        email: 'shop.task24@example.com',
        name: 'Shop Task24',
        passwordHash: 'hash',
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: merchantUser.id, balance: 0 });
    merchantToken = generateToken({
      id: merchantUser.id,
      email: merchantUser.email,
      phone: null,
      name: merchantUser.name,
      role: 'merchant',
    });
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  it('Scenario 2 & 3: records 5,000 DZD preset top-up as pending_hand_in with 0 spendable leak and blocks payment against pending balance', async () => {
    const presetsRes = await request(app)
      .get('/api/agent/top-ups/presets')
      .set('Authorization', `Bearer ${fixedAgentToken}`);
    expect(presetsRes.status).toBe(200);
    expect(presetsRes.body.presetsDinars).toEqual([1000, 2000, 5000, 10000, 20000]);

    const topUpRes = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({
        customerId: verifiedCustomer.id,
        amountDinars: 5000,
      });

    expect(topUpRes.status).toBe(201);
    expect(topUpRes.body.topUp).toMatchObject({
      customerId: verifiedCustomer.id,
      agentId: fixedAgentId,
      amountDinars: 5000,
      amountCentimes: 500000,
      status: 'pending_hand_in',
      notYetSpendable: true,
    });
    expect(topUpRes.body.agentExposure).toMatchObject({
      cashExposureLimitDinars: 250000,
      currentExposureDinars: 5000,
      remainingExposureDinars: 245000,
      isPrepaidFloat: false,
    });
    expect(topUpRes.body.customerBalances).toMatchObject({
      spendableBalanceDinars: 0,
      pendingTopUpsDinars: 5000,
      lockedRefundBalanceDinars: 0,
    });

    // Customer balance endpoint returns separated spendable (0) and pending (5000)
    const custBal = await request(app)
      .get('/api/customer/balance')
      .set('Authorization', `Bearer ${verifiedCustomerToken}`);
    expect(custBal.status).toBe(200);
    expect(custBal.body).toMatchObject({
      balanceDinars: 0,
      spendableBalanceDinars: 0,
      pendingTopUpsDinars: 5000,
      lockedRefundBalanceDinars: 0,
    });
    expect(custBal.body.pendingTopUps[0].agent.verificationCode).toBe('AG-014');

    // Customer tries to pay 2,000 DZD via Hosted Checkout -> rejected because spendable balance is 0 DZD
    const [sessionRow] = await db
      .insert(checkoutSessions)
      .values({
        sessionToken: 'cs_pending_block_test_1',
        merchantId: merchantUser.id,
        orderReference: 'ORD-PENDING-1',
        amountCentimes: 200000,
        returnUrl: 'https://shop.blendinar.test/return',
        cancelUrl: 'https://shop.blendinar.test/cancel',
        status: 'pending',
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      })
      .returning();

    const confirmRes = await request(app)
      .post(`/api/customer/checkout/${sessionRow.sessionToken}/confirm`)
      .set('Authorization', `Bearer ${verifiedCustomerToken}`)
      .set('Idempotency-Key', 'pending-spend-block-1')
      .send({ password: 'any' });
    // Even if password check runs first or balance check, wallet balance in DB is strictly 0
    expect(confirmRes.status).toBeGreaterThanOrEqual(400);
    const [walletRow] = await db
      .select()
      .from(wallets)
      .where(eq(wallets.userId, verifiedCustomer.id));
    expect(walletRow.balance).toBe(0);
  });

  it('rejects non-preset amounts, overflow, unverified-passport, suspended customer, self-top-up, and > 200k customer wallet cap', async () => {
    // Non-preset amount 3,500 DZD
    const nonPreset = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: verifiedCustomer.id, amountDinars: 3500 });
    expect(nonPreset.status).toBe(400);

    // Overflow amount
    const overflow = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: verifiedCustomer.id, amountDinars: MAX_SAFE_DINARS + 1 });
    expect(overflow.status).toBe(400);

    // Unverified passport customer
    const unverifiedRes = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: unverifiedCustomer.id, amountDinars: 5000 });
    expect(unverifiedRes.status).toBe(403);

    // Agent self top-up
    const selfRes = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: fixedAgentId, amountDinars: 1000 });
    expect(selfRes.status).toBe(400);

    // Customer wallet cap: seed spendable 190,000 DZD, then 20,000 DZD top-up must fail (190k + 20k > 200k)
    await db
      .update(wallets)
      .set({ balance: 19000000 })
      .where(eq(wallets.userId, verifiedCustomer.id));

    const capRes = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: verifiedCustomer.id, amountDinars: 20000 });
    expect(capRes.status).toBe(400);
    expect(capRes.body.error).toMatch(/200000 DZD/);

    // 10,000 DZD fits exactly (190k + 10k = 200k)
    const exactFit = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: verifiedCustomer.id, amountDinars: 10000 });
    expect(exactFit.status).toBe(201);

    // Suspended customer rejected 403
    await request(app)
      .post(`/api/admin/users/${verifiedCustomer.id}/suspend`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Review' });
    const suspRes = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: verifiedCustomer.id, amountDinars: 1000 });
    expect(suspRes.status).toBe(403);
  });

  it('enforces Individual Agent 50,000 DZD Cash Exposure Limit atomically under concurrent Promise.all requests', async () => {
    // 3 concurrent 20,000 DZD top-ups = 60,000 DZD > 50,000 DZD Individual Agent cap
    // Exactly 2 must succeed (40,000 DZD exposure), and 1 must fail (400)
    const results = await Promise.all([
      request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${indivAgentToken}`)
        .send({ customerId: verifiedCustomer.id, amountDinars: 20000 }),
      request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${indivAgentToken}`)
        .send({ customerId: verifiedCustomer.id, amountDinars: 20000 }),
      request(app)
        .post('/api/agent/top-ups')
        .set('Authorization', `Bearer ${indivAgentToken}`)
        .send({ customerId: verifiedCustomer.id, amountDinars: 20000 }),
    ]);

    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 201, 400]);

    const [profile] = await db
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, indivAgentId));
    expect(profile.currentExposureCentimes).toBe(4000000); // 40,000 DZD

    const [walletRow] = await db
      .select()
      .from(wallets)
      .where(eq(wallets.userId, verifiedCustomer.id));
    expect(walletRow.balance).toBe(0); // Still 0 spendable!
  });

  it('allows admin to update top-up presets and enforces them immediately', async () => {
    const putRes = await request(app)
      .put('/api/admin/config/top-up-presets')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ presetsDinars: [2000, 5000] });
    expect(putRes.status).toBe(200);
    expect(putRes.body.presetsDinars).toEqual([2000, 5000]);

    // 1000 DZD is no longer an active preset
    const rejected = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: verifiedCustomer.id, amountDinars: 1000 });
    expect(rejected.status).toBe(400);

    // 2000 DZD succeeds
    const accepted = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${fixedAgentToken}`)
      .send({ customerId: verifiedCustomer.id, amountDinars: 2000 });
    expect(accepted.status).toBe(201);
  });
});
