import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { app } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import {
  users,
  wallets,
  transactions,
  otpCodes,
  merchantProfiles,
  merchantSubscriptions,
  merchantAudits,
  merchantApiKeys,
  checkoutSessions,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';
import { MAX_SAFE_DINARS } from '../src/services/validation.js';

describe('Task 28: Merchant API Credentials, Active-Subscription Checkout Gate & Hosted Payment Page Backend', () => {
  let adminUser;
  let adminToken;
  let merchantA;
  let merchantAToken;
  let merchantB;
  let merchantBToken;
  let linaCustomer;
  let linaToken;

  const cleanDb = async () => {
    await db.delete(checkoutSessions);
    await db.delete(merchantApiKeys);
    await db.delete(merchantAudits);
    await db.delete(merchantSubscriptions);
    await db.delete(merchantProfiles);
    await db.delete(accountStatusAudits);
    await db.delete(transactions);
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
      email: 'admin.task28@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task28 Admin',
    });
    adminToken = generateToken({
      id: adminUser.id,
      email: adminUser.email,
      phone: null,
      name: adminUser.name,
      role: 'admin',
    });

    [merchantA] = await db
      .insert(users)
      .values({
        email: 'sahara.task28@example.com',
        name: 'Sahara Crafts',
        passwordHash: 'hash',
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: merchantA.id, balance: 0 });
    merchantAToken = generateToken({
      id: merchantA.id,
      email: merchantA.email,
      phone: null,
      name: merchantA.name,
      role: 'merchant',
    });

    [merchantB] = await db
      .insert(users)
      .values({
        email: 'other.task28@example.com',
        name: 'Other Store',
        passwordHash: 'hash',
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: merchantB.id, balance: 0 });
    merchantBToken = generateToken({
      id: merchantB.id,
      email: merchantB.email,
      phone: null,
      name: merchantB.name,
      role: 'merchant',
    });

    [linaCustomer] = await db
      .insert(users)
      .values({
        email: 'lina.task28@example.com',
        name: 'Lina Buyer',
        passwordHash: 'hash',
        role: 'customer',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: linaCustomer.id, balance: 1000000 });
    linaToken = generateToken({
      id: linaCustomer.id,
      email: linaCustomer.email,
      phone: null,
      name: linaCustomer.name,
      role: 'customer',
    });

    // Complete Sahara Crafts onboarding (starts Unverified + pending_verification)
    await request(app)
      .put('/api/merchant/profile')
      .set('Authorization', `Bearer ${merchantAToken}`)
      .send({
        businessName: 'Sahara Crafts',
        websiteUrl: 'https://saharacrafts.dz',
        category: 'Handicrafts & Retail',
        ccpAccountDetails: 'CCP 00998877 Key 55 - Sahara Crafts',
      });
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Merchant API Key Issuance, Hashing at Rest, Rotation & Revocation', () => {
    it('returns apiSecret ONCE on creation/rotation, hashes secret at rest in PostgreSQL, and blocks cross-merchant or revoked keys', async () => {
      // Issue initial API key
      const issueRes = await request(app)
        .post('/api/merchant/api-keys')
        .set('Authorization', `Bearer ${merchantAToken}`)
        .send({ label: 'Production Storefront' });

      expect(issueRes.status).toBe(201);
      expect(issueRes.body.apiSecretShownOnce).toBe(true);
      const { id: keyId, apiKey, apiSecret } = issueRes.body.credentials;
      expect(apiKey).toMatch(/^bld_live_[0-9a-f]{32}$/);
      expect(apiSecret).toMatch(/^bld_sec_[0-9a-f]{64}$/);
      expect(issueRes.body.credentials).not.toHaveProperty('secretHash');

      // Check PostgreSQL stores ONLY hashed secret (never plaintext)
      const [dbKey] = await db
        .select()
        .from(merchantApiKeys)
        .where(eq(merchantApiKeys.id, keyId));
      expect(dbKey.secretHash).not.toBe(apiSecret);
      expect(dbKey.secretHash).toMatch(/^[0-9a-f]{64}$/);

      // Listing keys never returns apiSecret or secretHash
      const listRes = await request(app)
        .get('/api/merchant/api-keys')
        .set('Authorization', `Bearer ${merchantAToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.apiKeys).toHaveLength(1);
      expect(listRes.body.apiKeys[0]).not.toHaveProperty('apiSecret');
      expect(listRes.body.apiKeys[0]).not.toHaveProperty('secretHash');

      // Merchant B cannot rotate or revoke Merchant A's API key (403)
      const crossRotate = await request(app)
        .post(`/api/merchant/api-keys/${keyId}/rotate`)
        .set('Authorization', `Bearer ${merchantBToken}`)
        .send({});
      expect(crossRotate.status).toBe(403);

      const crossRevoke = await request(app)
        .delete(`/api/merchant/api-keys/${keyId}`)
        .set('Authorization', `Bearer ${merchantBToken}`);
      expect(crossRevoke.status).toBe(403);

      // Admin verifies Merchant A so checkout sessions are unlocked
      await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ verified: true });

      // Rotate key -> old key is immediately revoked (401) and new key works (201)
      const rotateRes = await request(app)
        .post(`/api/merchant/api-keys/${keyId}/rotate`)
        .set('Authorization', `Bearer ${merchantAToken}`)
        .send({ label: 'Rotated Key' });
      expect(rotateRes.status).toBe(200);
      expect(rotateRes.body.revokedKey.status).toBe('revoked');

      const newCreds = rotateRes.body.credentials;
      expect(newCreds.apiKey).not.toBe(apiKey);
      expect(newCreds.apiSecret).not.toBe(apiSecret);

      // Old key fails with 401
      const oldKeyAttempt = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 5000,
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(oldKeyAttempt.status).toBe(401);

      // Wrong secret on new key fails with 401
      const wrongSecretAttempt = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', newCreds.apiKey)
        .set('X-Api-Secret', 'bld_sec_' + '0'.repeat(64))
        .send({
          amountDinars: 5000,
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(wrongSecretAttempt.status).toBe(401);

      // Revoking new key causes 401 on subsequent checkout creation
      const revokeRes = await request(app)
        .post(`/api/merchant/api-keys/${newCreds.id}/revoke`)
        .set('Authorization', `Bearer ${merchantAToken}`);
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.body.apiKey.status).toBe('revoked');

      const afterRevokeAttempt = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', newCreds.apiKey)
        .set('X-Api-Secret', newCreds.apiSecret)
        .send({
          amountDinars: 5000,
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(afterRevokeAttempt.status).toBe(401);
    });
  });

  describe('2. Scenario 6 Happy Path, Verification & Subscription Gates (`O-06b` & `O-07`) & Redirect Safety', () => {
    it('blocks Unverified merchants (403, O-07), allows Verified + active-subscription checkout creation & Lina inspection (Scenario 6), and blocks past_due/canceled subscriptions (403 Merchant subscription required, O-06b) without touching earned payables or existing pending sessions', async () => {
      const issueRes = await request(app)
        .post('/api/merchant/api-keys')
        .set('Authorization', `Bearer ${merchantAToken}`)
        .send({});
      const { apiKey, apiSecret } = issueRes.body.credentials;

      // 1. While Unverified (subscription = pending_verification), checkout session creation fails with 403
      const unverifiedRes = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 5000,
          orderRef: 'ORD-UNVERIFIED',
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(unverifiedRes.status).toBe(403);

      // 2. Admin marks Sahara Crafts Verified -> starts 30-day active subscription clock
      await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ verified: true });

      // 3. Scenario 6: Sahara Crafts creates a 5,000 DZD checkout session
      const createRes = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 5000,
          orderRef: 'ORD-99',
          description: 'Handwoven Berber Rug',
          returnUrl: 'https://shop.saharacrafts.dz/orders/ORD-99/return',
          cancelUrl: 'https://saharacrafts.dz/cart',
        });

      expect(createRes.status).toBe(201);
      expect(createRes.body).toMatchObject({
        merchantId: merchantA.id,
        businessName: 'Sahara Crafts',
        websiteDomain: 'saharacrafts.dz',
        verificationStatus: 'verified',
        verificationBadge: 'Verified Merchant',
        amountDinars: 5000,
        amountCentimes: 500000,
        customerFeeDinars: 0,
        customerFeeCentimes: 0,
        orderReference: 'ORD-99',
        status: 'pending',
      });
      expect(createRes.body.sessionId).toMatch(/^cs_[0-9a-f]{32}$/);
      expect(createRes.body.checkoutUrl).toBe(`/checkout/${createRes.body.sessionId}`);

      const sessionId = createRes.body.sessionId;

      // 4. Customer Lina inspects GET /api/customer/checkout/:sessionId
      const inspectRes = await request(app)
        .get(`/api/customer/checkout/${sessionId}`)
        .set('Authorization', `Bearer ${linaToken}`);

      expect(inspectRes.status).toBe(200);
      expect(inspectRes.body).toMatchObject({
        sessionId,
        businessName: 'Sahara Crafts',
        websiteUrl: 'https://saharacrafts.dz/',
        websiteDomain: 'saharacrafts.dz',
        verificationStatus: 'verified',
        verificationBadge: 'Verified Merchant',
        amountDinars: 5000,
        amountCentimes: 500000,
        customerFeeDinars: 0,
        customerFeeCentimes: 0,
        totalCustomerChargeDinars: 5000,
        orderReference: 'ORD-99',
        status: 'pending',
        simulatedMoney: true,
      });

      // 5. Simulate merchant having 9,800 DZD earned payable balance, then subscription becomes past_due
      await db
        .update(wallets)
        .set({ balance: 980000 })
        .where(eq(wallets.userId, merchantA.id));

      await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/subscription`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'past_due' });

      // Creating a NEW checkout session fails with 403 Merchant subscription required
      const pastDueCreate = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 2000,
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(pastDueCreate.status).toBe(403);
      expect(pastDueCreate.body.error).toBe('Merchant subscription required');

      // Already-created pending session & 9,800 DZD payable balance remain completely intact!
      const stillInspectable = await request(app)
        .get(`/api/customer/checkout/${sessionId}`)
        .set('Authorization', `Bearer ${linaToken}`);
      expect(stillInspectable.status).toBe(200);

      const [walletAfter] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, merchantA.id));
      expect(Number(walletAfter.balance)).toBe(980000);

      // Same 403 Merchant subscription required when subscription is canceled
      await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/subscription`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'canceled' });

      const canceledCreate = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 2000,
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(canceledCreate.status).toBe(403);
      expect(canceledCreate.body.error).toBe('Merchant subscription required');
    });

    it('rejects XSS schemes, open-redirect domain mismatches, overflow amounts, expired sessions, and suspended accounts', async () => {
      await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ verified: true });

      const issueRes = await request(app)
        .post('/api/merchant/api-keys')
        .set('Authorization', `Bearer ${merchantAToken}`)
        .send({});
      const { apiKey, apiSecret } = issueRes.body.credentials;

      const badSessions = [
        // XSS javascript: returnUrl
        { amountDinars: 1000, returnUrl: 'javascript:alert(1)' },
        // Open-redirect to attacker domain
        { amountDinars: 1000, returnUrl: 'https://evil-phish.com/steal' },
        // Domain prefix trick (saharacrafts.dz.evil.com)
        { amountDinars: 1000, returnUrl: 'https://saharacrafts.dz.evil.com/return' },
        // Valid returnUrl, malicious cancelUrl
        {
          amountDinars: 1000,
          returnUrl: 'https://saharacrafts.dz/ok',
          cancelUrl: 'javascript:void(0)',
        },
        // Missing returnUrl
        { amountDinars: 1000 },
        // Zero, negative, decimal, and overflow amount
        { amountDinars: 0, returnUrl: 'https://saharacrafts.dz/ok' },
        { amountDinars: -500, returnUrl: 'https://saharacrafts.dz/ok' },
        { amountDinars: 12.5, returnUrl: 'https://saharacrafts.dz/ok' },
        { amountDinars: MAX_SAFE_DINARS + 1, returnUrl: 'https://saharacrafts.dz/ok' },
      ];

      for (const payload of badSessions) {
        const res = await request(app)
          .post('/api/merchant/checkout-sessions')
          .set('X-Api-Key', apiKey)
          .set('X-Api-Secret', apiSecret)
          .send(payload);
        expect(res.status).toBe(400);
      }

      // Create a valid session, then expire its timestamp > 5 minutes in DB -> lazy expiry returns 400
      const okRes = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 3000,
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(okRes.status).toBe(201);
      const expiredToken = okRes.body.sessionId;

      await db
        .update(checkoutSessions)
        .set({ expiresAt: new Date(Date.now() - 60 * 1000) })
        .where(eq(checkoutSessions.sessionToken, expiredToken));

      const expiredInspect = await request(app)
        .get(`/api/customer/checkout/${expiredToken}`)
        .set('Authorization', `Bearer ${linaToken}`);
      expect(expiredInspect.status).toBe(400);
      expect(expiredInspect.body.error).toMatch(/expired/i);

      const [dbExpired] = await db
        .select()
        .from(checkoutSessions)
        .where(eq(checkoutSessions.sessionToken, expiredToken));
      expect(dbExpired.status).toBe('expired');

      // Suspended merchant blocked with 403 on checkout creation
      await request(app)
        .post(`/api/admin/users/${merchantA.id}/suspend`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Suspicious merchant storefront activity' });

      const suspendedMerchantCreate = await request(app)
        .post('/api/merchant/checkout-sessions')
        .set('X-Api-Key', apiKey)
        .set('X-Api-Secret', apiSecret)
        .send({
          amountDinars: 1000,
          returnUrl: 'https://saharacrafts.dz/return',
        });
      expect(suspendedMerchantCreate.status).toBe(403);
      expect(suspendedMerchantCreate.body.error).toBe('Account suspended');
    });
  });
});
