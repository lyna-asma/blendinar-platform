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
import { MAX_SAFE_DINARS } from '../src/services/validation.js';

describe('Task 8: Centralized & Admin-Configurable Limits Enforcement Across Customers, Unverified Merchants & Agents', () => {
  let adminUser;
  let adminToken;
  let agentToken;
  let verifiedMerchant;
  let verifiedMerchantToken;
  let verifiedApiKey;
  let verifiedApiSecret;
  let unverifiedMerchant;
  let unverifiedMerchantToken;
  let unverifiedApiKey;
  let unverifiedApiSecret;
  let customerUser;
  let customerToken;
  const CUSTOMER_PASSWORD = 'CustomerPass123!';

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

  beforeAll(async () => {
    await cleanDb();
  });

  beforeEach(async () => {
    await cleanDb();

    adminUser = await seedAdmin({
      email: 'admin.task8@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task8 Admin',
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
        name: 'Algiers Partner Point',
        address: '10 Rue Didouche Mourad',
        openingHours: '09:00-17:00',
        contactInfo: '021000111',
      });

    const agentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag.task8@blendinar.local',
        name: 'Task8 Agent',
        password: 'Password123!',
        agentType: 'fixed_office',
        officeId: officeRes.body.office.id,
        verificationCode: 'AG-008',
      });
    agentToken = generateToken({
      id: agentRes.body.agent.id,
      email: 'ag.task8@blendinar.local',
      phone: null,
      name: 'Task8 Agent',
      role: 'agent',
    });

    const pwHash = await bcrypt.hash(CUSTOMER_PASSWORD, 10);
    [customerUser] = await db
      .insert(users)
      .values({
        email: 'customer.task8@example.com',
        name: 'Task8 Customer',
        passwordHash: pwHash,
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    // Give customer 160,000 DZD Spendable Balance to test 50k/tx and 100k/day boundaries directly
    await db.insert(wallets).values({ userId: customerUser.id, balance: 16000000 });
    customerToken = generateToken({
      id: customerUser.id,
      email: customerUser.email,
      phone: null,
      name: customerUser.name,
      role: 'customer',
    });

    // Verified Merchant
    [verifiedMerchant] = await db
      .insert(users)
      .values({
        email: 'verified.store@example.com',
        name: 'Verified Store',
        passwordHash: pwHash,
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: verifiedMerchant.id, balance: 0 });
    verifiedMerchantToken = generateToken({
      id: verifiedMerchant.id,
      email: verifiedMerchant.email,
      phone: null,
      name: verifiedMerchant.name,
      role: 'merchant',
    });
    await request(app)
      .put('/api/merchant/profile')
      .set('Authorization', `Bearer ${verifiedMerchantToken}`)
      .send({
        businessName: 'Verified Store',
        websiteUrl: 'https://verifiedstore.dz',
        category: 'Electronics',
        ccpAccountDetails: 'CCP 00112233 Key 11',
      });
    await request(app)
      .post(`/api/admin/merchants/${verifiedMerchant.id}/verify`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ verified: true });
    const vKeyRes = await request(app)
      .post('/api/merchant/api-keys')
      .set('Authorization', `Bearer ${verifiedMerchantToken}`)
      .send({});
    verifiedApiKey = vKeyRes.body.credentials.apiKey;
    verifiedApiSecret = vKeyRes.body.credentials.apiSecret;

    // Unverified Merchant
    [unverifiedMerchant] = await db
      .insert(users)
      .values({
        email: 'unverified.store@example.com',
        name: 'Unverified Store',
        passwordHash: pwHash,
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: unverifiedMerchant.id, balance: 0 });
    unverifiedMerchantToken = generateToken({
      id: unverifiedMerchant.id,
      email: unverifiedMerchant.email,
      phone: null,
      name: unverifiedMerchant.name,
      role: 'merchant',
    });
    await request(app)
      .put('/api/merchant/profile')
      .set('Authorization', `Bearer ${unverifiedMerchantToken}`)
      .send({
        businessName: 'Unverified Store',
        websiteUrl: 'https://unverifiedstore.dz',
        category: 'Apparel',
        ccpAccountDetails: 'CCP 00445566 Key 22',
      });
    const uKeyRes = await request(app)
      .post('/api/merchant/api-keys')
      .set('Authorization', `Bearer ${unverifiedMerchantToken}`)
      .send({});
    unverifiedApiKey = uKeyRes.body.credentials.apiKey;
    unverifiedApiSecret = uKeyRes.body.credentials.apiSecret;
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Centralized Defaults, Admin RBAC & Config Audit Trail', () => {
    it('returns confirmed centralized defaults (O-04, O-06, O-07, O-08), blocks non-admins (403), rejects invalid config updates (400), and appends config_audits', async () => {
      // Non-admins blocked with 403
      for (const token of [customerToken, agentToken, verifiedMerchantToken]) {
        const getAttempt = await request(app)
          .get('/api/admin/config/limits')
          .set('Authorization', `Bearer ${token}`);
        expect(getAttempt.status).toBe(403);

        const putAttempt = await request(app)
          .put('/api/admin/config/limits')
          .set('Authorization', `Bearer ${token}`)
          .send({ customerTxLimitDinars: 40000 });
        expect(putAttempt.status).toBe(403);
      }

      // Admin reads centralized defaults
      const getRes = await request(app)
        .get('/api/admin/config/limits')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getRes.status).toBe(200);
      expect(getRes.body.config).toMatchObject({
        topUpPresetsDinars: [1000, 2000, 5000, 10000, 20000],
        customerTxLimitDinars: 50000,
        customerDailyLimitDinars: 100000,
        customerMaxBalanceDinars: 200000,
        unverifiedMerchantTxLimitDinars: 0,
        verifiedMerchantTxLimitDinars: 50000,
        individualAgentExposureLimitDinars: 50000,
        fixedOfficeExposureLimitDinars: 250000,
        merchantFeeBps: 200,
        customerFeeDinars: 0,
        merchantMonthlySubscriptionDinars: 2000,
        minPayoutDinars: 1000,
      });

      // Invalid config updates rejected with 400
      const invalidUpdates = [
        {},
        { customerTxLimitDinars: -100 },
        { customerTxLimitDinars: 0 },
        { customerTxLimitDinars: 150000 }, // > customerDailyLimitDinars (100000)
        { unverifiedMerchantTxLimitDinars: -1 },
        { unverifiedMerchantTxLimitDinars: 10.5 },
        { customerMaxBalanceDinars: MAX_SAFE_DINARS + 1 },
        { merchantFeeBps: -5 },
        { merchantFeeBps: 10000 },
        { topUpPresetsDinars: [] },
      ];
      for (const bad of invalidUpdates) {
        const badRes = await request(app)
          .put('/api/admin/config/limits')
          .set('Authorization', `Bearer ${adminToken}`)
          .send(bad);
        expect(badRes.status).toBe(400);
      }

      // Valid Admin update persists immediately and logs an immutable config_audits record
      const updateRes = await request(app)
        .put('/api/admin/config/limits')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          customerTxLimitDinars: 40000,
          merchantFeeBps: 150,
          reason: 'Holiday risk adjustment',
        });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.config.customerTxLimitDinars).toBe(40000);
      expect(updateRes.body.config.merchantFeeBps).toBe(150);

      const auditsRes = await request(app)
        .get('/api/admin/config/audits')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(auditsRes.status).toBe(200);
      expect(auditsRes.body.audits).toHaveLength(1);
      expect(auditsRes.body.audits[0].reason).toBe('Holiday risk adjustment');
      expect(auditsRes.body.audits[0].previousConfig.customerTxLimitDinars).toBe(50000);
      expect(auditsRes.body.audits[0].newConfig.customerTxLimitDinars).toBe(40000);
    });
  });

  describe('2. Per-Tx Boundary, Unverified 0 DZD Block (`O-07`) & Concurrent Daily-Limit Race (`Promise.all`)', () => {
    it('blocks Unverified merchant live payments (0 DZD, 403), enforces exact 50,000 DZD per-tx boundary (50,000 passes, 50,001 fails), and prevents concurrent Promise.all daily-limit bypass across 100,000 DZD/day', async () => {
      // 1. Unverified merchant cannot create checkout session even for 1,000 DZD (403 per O-07)
      const unverifiedAttempt = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', unverifiedApiKey)
        .set('X-Api-Secret', unverifiedApiSecret)
        .send({
          amountDinars: 1000,
          returnUrl: 'https://unverifiedstore.dz/return',
        });
      expect(unverifiedAttempt.status).toBe(403);

      // 2. Verified merchant: 50,001 DZD (limit + 1) rejected with 400
      const overTxCreate = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', verifiedApiKey)
        .set('X-Api-Secret', verifiedApiSecret)
        .send({
          amountDinars: 50001,
          returnUrl: 'https://verifiedstore.dz/return',
        });
      expect(overTxCreate.status).toBe(400);
      expect(overTxCreate.body.error).toMatch(/limit/i);

      // 3. Verified merchant: exact 50,000 DZD boundary succeeds!
      const exact50kCreate = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', verifiedApiKey)
        .set('X-Api-Secret', verifiedApiSecret)
        .send({
          amountDinars: 50000,
          orderRef: 'ORD-50K-1',
          returnUrl: 'https://verifiedstore.dz/return',
        });
      expect(exact50kCreate.status).toBe(201);

      const confirm50k = await request(app)
        .post(`/api/customer/checkout/${exact50kCreate.body.sessionId}/confirm`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ password: CUSTOMER_PASSWORD });
      expect(confirm50k.status).toBe(200);

      // Customer has now spent 50,000 DZD today (remaining daily allowance = 50,000 DZD; remaining wallet balance = 110,000 DZD).
      // 4. Create TWO 40,000 DZD checkout sessions (each <= 50k/tx and each individually fits 50k + 40k = 90k <= 100k/day,
      //    but together 50k + 40k + 40k = 130k > 100k/day!).
      const raceS1 = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', verifiedApiKey)
        .set('X-Api-Secret', verifiedApiSecret)
        .send({
          amountDinars: 40000,
          orderRef: 'ORD-DAILY-RACE-1',
          returnUrl: 'https://verifiedstore.dz/return',
        });
      const raceS2 = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', verifiedApiKey)
        .set('X-Api-Secret', verifiedApiSecret)
        .send({
          amountDinars: 40000,
          orderRef: 'ORD-DAILY-RACE-2',
          returnUrl: 'https://verifiedstore.dz/return',
        });

      const [r1, r2] = await Promise.all([
        request(app)
          .post(`/api/customer/checkout/${raceS1.body.sessionId}/confirm`)
          .set('Authorization', `Bearer ${customerToken}`)
          .send({ password: CUSTOMER_PASSWORD }),
        request(app)
          .post(`/api/customer/checkout/${raceS2.body.sessionId}/confirm`)
          .set('Authorization', `Bearer ${customerToken}`)
          .send({ password: CUSTOMER_PASSWORD }),
      ]);

      // Row lock on customer wallet guarantees at most ONE succeeds (total spent = 90,000 DZD <= 100,000 DZD)
      // and the second rejects cleanly with 400!
      expect([r1.status, r2.status].sort()).toEqual([200, 400]);
      const loser = r1.status === 400 ? r1 : r2;
      expect(loser.body.error).toMatch(/daily spending limit/i);

      // Verify exact 10,000 DZD remaining daily boundary passes (90k + 10k = 100k), then 1 DZD more fails!
      const sExact10k = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', verifiedApiKey)
        .set('X-Api-Secret', verifiedApiSecret)
        .send({
          amountDinars: 10000,
          orderRef: 'ORD-DAILY-100K-EXACT',
          returnUrl: 'https://verifiedstore.dz/return',
        });
      const cExact10k = await request(app)
        .post(`/api/customer/checkout/${sExact10k.body.sessionId}/confirm`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ password: CUSTOMER_PASSWORD });
      expect(cExact10k.status).toBe(200);

      const sOverDaily1 = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', verifiedApiKey)
        .set('X-Api-Secret', verifiedApiSecret)
        .send({
          amountDinars: 1,
          orderRef: 'ORD-DAILY-100001',
          returnUrl: 'https://verifiedstore.dz/return',
        });
      const cOverDaily1 = await request(app)
        .post(`/api/customer/checkout/${sOverDaily1.body.sessionId}/confirm`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ password: CUSTOMER_PASSWORD });
      expect(cOverDaily1.status).toBe(400);
      expect(cOverDaily1.body.error).toMatch(/daily spending limit/i);
    });
  });
});
