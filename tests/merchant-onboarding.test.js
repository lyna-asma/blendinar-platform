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
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';

describe('Task 12 / Task 27: External Merchant Onboarding, B2B Subscription Setup (O-06b), Manual Verification (O-07) & History View', () => {
  let adminUser;
  let adminToken;
  let customerUser;
  let customerToken;
  let agentUser;
  let agentToken;
  let merchantA;
  let merchantAToken;
  let merchantB;
  let merchantBToken;

  const cleanDb = async () => {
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
      email: 'admin.task27@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task27 Admin',
    });
    adminToken = generateToken({
      id: adminUser.id,
      email: adminUser.email,
      phone: null,
      name: adminUser.name,
      role: 'admin',
    });

    [customerUser] = await db
      .insert(users)
      .values({
        email: 'customer.task27@example.com',
        name: 'Task27 Customer',
        passwordHash: 'hash',
        role: 'customer',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: customerUser.id, balance: 1500000 });
    customerToken = generateToken({
      id: customerUser.id,
      email: customerUser.email,
      phone: null,
      name: customerUser.name,
      role: 'customer',
    });

    [agentUser] = await db
      .insert(users)
      .values({
        email: 'agent.task27@blendinar.local',
        name: 'Task27 Agent',
        passwordHash: 'hash',
        role: 'agent',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    agentToken = generateToken({
      id: agentUser.id,
      email: agentUser.email,
      phone: null,
      name: agentUser.name,
      role: 'agent',
    });

    [merchantA] = await db
      .insert(users)
      .values({
        email: 'sahara.crafts@example.com',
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
        email: 'atlas.tours@example.com',
        name: 'Atlas Tours',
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
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('1. Website & CCP Onboarding Validation (R9-B)', () => {
    it('allows merchant registration with valid websiteUrl, category, and CCP details -> starts Unverified with subscription pending_verification (O-06b & O-07)', async () => {
      const regRes = await request(app).post('/api/auth/register').send({
        email: 'casbah.art@example.com',
        name: 'Casbah Artisans',
        password: 'MerchantPassword123!',
        role: 'merchant',
        businessName: 'Casbah Artisans Algeria',
        websiteUrl: 'https://casbah-artisans.dz/store',
        category: 'Handicrafts & Ceramics',
        ccpAccountDetails: 'CCP 00445566 Key 88 - Casbah Artisans',
        instagramHandle: 'casbah_artisans',
        contactInfo: 'support@casbah-artisans.dz',
      });

      expect(regRes.status).toBe(201);
      expect(regRes.body.user.role).toBe('merchant');
      expect(regRes.body.merchantProfile).toMatchObject({
        businessName: 'Casbah Artisans Algeria',
        websiteUrl: 'https://casbah-artisans.dz/store',
        websiteDomain: 'casbah-artisans.dz',
        category: 'Handicrafts & Ceramics',
        ccpAccountDetails: 'CCP 00445566 Key 88 - Casbah Artisans',
        instagramHandle: '@casbah_artisans',
        contactInfo: 'support@casbah-artisans.dz',
        verificationStatus: 'unverified',
        livePaymentLimitDinars: 0,
        livePaymentsAllowed: false,
      });

      expect(regRes.body.subscription).toMatchObject({
        monthlyFeeDinars: 2000,
        monthlyFeeCentimes: 200000,
        status: 'pending_verification',
        checkoutCreationAllowed: false,
        clockStarted: false,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        separateFromPayableBalance: true,
      });
    });

    it('rejects missing website URL, Instagram-only profile URLs, javascript:/data: schemes, missing CCP details, or missing category with 400', async () => {
      const invalidPayloads = [
        // Missing websiteUrl (Instagram-only handle)
        {
          businessName: 'IG Only Shop',
          category: 'Fashion',
          ccpAccountDetails: 'CCP 112233 Key 10',
          instagramHandle: '@ig_only_shop',
        },
        // Instagram.com URL instead of external store website
        {
          businessName: 'IG URL Shop',
          websiteUrl: 'https://www.instagram.com/ig_only_shop',
          category: 'Fashion',
          ccpAccountDetails: 'CCP 112233 Key 10',
        },
        // instagr.am short link
        {
          businessName: 'IG Short URL Shop',
          websiteUrl: 'https://instagr.am/ig_only_shop',
          category: 'Fashion',
          ccpAccountDetails: 'CCP 112233 Key 10',
        },
        // XSS javascript: scheme
        {
          businessName: 'XSS Store',
          websiteUrl: 'javascript:alert(1)',
          category: 'Retail',
          ccpAccountDetails: 'CCP 112233 Key 10',
        },
        // data: scheme
        {
          businessName: 'Data URL Store',
          websiteUrl: 'data:text/html,<script>alert(1)</script>',
          category: 'Retail',
          ccpAccountDetails: 'CCP 112233 Key 10',
        },
        // Missing category
        {
          businessName: 'No Category Store',
          websiteUrl: 'https://nocategory.dz',
          category: '   ',
          ccpAccountDetails: 'CCP 112233 Key 10',
        },
        // Missing CCP details
        {
          businessName: 'No CCP Store',
          websiteUrl: 'https://noccp.dz',
          category: 'Retail',
          ccpAccountDetails: '',
        },
      ];

      for (const payload of invalidPayloads) {
        const res = await request(app)
          .put('/api/merchant/profile')
          .set('Authorization', `Bearer ${merchantAToken}`)
          .send(payload);
        expect(res.status).toBe(400);
      }
    });
  });

  describe('2. Manual Admin Verification Starts the 30-Day Subscription Clock (`O-07` + `O-06b`)', () => {
    it('starts the 30-day B2B subscription clock only on the day Admin marks the store Verified, and keeps B2B subscription strictly separate from Merchant Payable Balance', async () => {
      // Step 1: Merchant A completes onboarding via PUT /api/merchant/profile
      const onboardRes = await request(app)
        .put('/api/merchant/profile')
        .set('Authorization', `Bearer ${merchantAToken}`)
        .send({
          businessName: 'Sahara Crafts',
          websiteUrl: 'https://saharacrafts.dz',
          category: 'Retail',
          ccpAccountDetails: 'CCP 00998877 Key 55 - Sahara Crafts',
          instagramHandle: '@saharacrafts',
        });

      expect(onboardRes.status).toBe(200);
      expect(onboardRes.body.merchant.profile.verificationStatus).toBe('unverified');
      expect(onboardRes.body.merchant.subscription.status).toBe('pending_verification');
      expect(onboardRes.body.merchant.subscription.clockStarted).toBe(false);
      expect(onboardRes.body.merchant.subscription.currentPeriodStart).toBeNull();
      expect(onboardRes.body.merchant.subscription.currentPeriodEnd).toBeNull();

      // Step 2: Attempting to force subscription to "active" while still Unverified is rejected (400 per O-07)
      const prematureActiveRes = await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/subscription`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'active' });
      expect(prematureActiveRes.status).toBe(400);
      expect(prematureActiveRes.body.error).toMatch(/Unverified/i);

      // Step 3: Admin manually verifies Merchant A -> 30-day subscription clock starts immediately!
      const verifyRes = await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          verified: true,
          notes: 'Checked saharacrafts.dz domain ownership and CCP details',
        });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.subscriptionClockStartedNow).toBe(true);
      expect(verifyRes.body.merchant.verificationStatus).toBe('verified');
      expect(verifyRes.body.merchant.profile.verificationBadge).toBe('Verified Merchant');
      expect(verifyRes.body.merchant.profile.livePaymentsAllowed).toBe(true);

      const sub = verifyRes.body.merchant.subscription;
      expect(sub.status).toBe('active');
      expect(sub.clockStarted).toBe(true);
      expect(sub.checkoutCreationAllowed).toBe(true);
      expect(sub.monthlyFeeDinars).toBe(2000);
      expect(sub.monthlyFeeCentimes).toBe(200000);

      const startMs = new Date(sub.currentPeriodStart).getTime();
      const endMs = new Date(sub.currentPeriodEnd).getTime();
      const diffDays = Math.round((endMs - startMs) / (24 * 60 * 60 * 1000));
      expect(diffDays).toBe(30);

      // Step 4: Simulate Merchant A earning 4,900 DZD net payable balance (5,000 gross - 100 fee)
      const [merchantAWallet] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, merchantA.id));
      await db
        .update(wallets)
        .set({ balance: 490000 })
        .where(eq(wallets.id, merchantAWallet.id));

      // Step 5: Admin transitions Merchant A's B2B subscription to past_due -> payable balance MUST remain 4,900 DZD untouched!
      const pastDueRes = await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/subscription`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          status: 'past_due',
          notes: 'Monthly B2B subscription invoice past due',
        });

      expect(pastDueRes.status).toBe(200);
      expect(pastDueRes.body.payableBalanceUntouched).toBe(true);
      expect(pastDueRes.body.payableBalanceDinars).toBe(4900);
      expect(pastDueRes.body.payableBalanceCentimes).toBe(490000);
      expect(pastDueRes.body.subscription.status).toBe('past_due');
      expect(pastDueRes.body.subscription.checkoutCreationAllowed).toBe(false);
      expect(pastDueRes.body.subscription.renewalBannerVisible).toBe(true);
      expect(pastDueRes.body.subscription.renewalBannerMessage).toMatch(/403 Merchant subscription required/);

      // Step 6: Merchant queries GET /api/merchant/balance -> sees 4,900 DZD intact + renewal warning banner
      const balRes = await request(app)
        .get('/api/merchant/balance')
        .set('Authorization', `Bearer ${merchantAToken}`);

      expect(balRes.status).toBe(200);
      expect(balRes.body).toMatchObject({
        merchantId: merchantA.id,
        businessName: 'Sahara Crafts',
        websiteDomain: 'saharacrafts.dz',
        verificationStatus: 'verified',
        payableBalanceDinars: 4900,
        payableBalanceCentimes: 490000,
        balanceDinars: 4900,
        balanceCentimes: 490000,
      });
      expect(balRes.body.subscription.status).toBe('past_due');
      expect(balRes.body.subscription.renewalBannerVisible).toBe(true);

      // Step 7: Admin renews subscription with custom configurable rate (2,500 DZD/month) -> payable balance still 4,900 DZD
      const renewRes = await request(app)
        .post(`/api/admin/merchants/${merchantA.id}/subscription`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          status: 'active',
          monthlyFeeDinars: 2500,
          notes: 'Renewed monthly subscription',
        });

      expect(renewRes.status).toBe(200);
      expect(renewRes.body.payableBalanceCentimes).toBe(490000);
      expect(renewRes.body.subscription.status).toBe('active');
      expect(renewRes.body.subscription.monthlyFeeDinars).toBe(2500);
      expect(renewRes.body.subscription.checkoutCreationAllowed).toBe(true);

      // Step 8: Check audit trail records verification, subscription_started, subscription_status_updated, subscription_renewed
      const auditsRes = await request(app)
        .get(`/api/admin/merchants/${merchantA.id}/audits`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(auditsRes.status).toBe(200);
      const actions = auditsRes.body.audits.map((a) => a.action);
      expect(actions).toContain('verified');
      expect(actions).toContain('subscription_started');
      expect(actions).toContain('subscription_status_updated');
      expect(actions).toContain('subscription_renewed');
    });
  });

  describe('3. Isolated Merchant Transactions & 4-Role RBAC Isolation (Check 22 & Check 33)', () => {
    it('returns only the authenticated merchant’s sales (with gross/fee/net breakdown) and blocks cross-merchant or non-admin access', async () => {
      const [custWallet] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, customerUser.id));
      const [walletA] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, merchantA.id));
      const [walletB] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, merchantB.id));

      // Record a 5,000 DZD gross payment to Merchant A (500,000 gross, 10,000 2% fee -> 490,000 net credited to merchant wallet)
      await db.insert(transactions).values({
        type: 'payment',
        fromWalletId: custWallet.id,
        toWalletId: walletA.id,
        amount: 500000,
        feeAmount: 10000,
        status: 'completed',
        description: 'Order #ORD-101 at Sahara Crafts',
      });
      await db.update(wallets).set({ balance: 490000 }).where(eq(wallets.id, walletA.id));

      // Record a 3,000 DZD gross payment to Merchant B (300,000 gross, 6,000 2% fee -> 294,000 net credited to merchant wallet)
      await db.insert(transactions).values({
        type: 'payment',
        fromWalletId: custWallet.id,
        toWalletId: walletB.id,
        amount: 300000,
        feeAmount: 6000,
        status: 'completed',
        description: 'Order #ORD-202 at Atlas Tours',
      });
      await db.update(wallets).set({ balance: 294000 }).where(eq(wallets.id, walletB.id));

      // Merchant A queries GET /api/merchant/transactions -> sees ONLY Order #ORD-101
      const txARes = await request(app)
        .get('/api/merchant/transactions')
        .set('Authorization', `Bearer ${merchantAToken}`);

      expect(txARes.status).toBe(200);
      expect(txARes.body.payableBalanceDinars).toBe(4900);
      expect(txARes.body.transactions).toHaveLength(1);
      expect(txARes.body.transactions[0]).toMatchObject({
        type: 'payment',
        direction: 'in',
        grossAmountDinars: 5000,
        grossAmountCentimes: 500000,
        feeAmountDinars: 100,
        feeAmountCentimes: 10000,
        netAmountDinars: 4900,
        netAmountCentimes: 490000,
        description: 'Order #ORD-101 at Sahara Crafts',
      });

      // Merchant B queries GET /api/merchant/transactions -> sees ONLY Order #ORD-202
      const txBRes = await request(app)
        .get('/api/merchant/transactions')
        .set('Authorization', `Bearer ${merchantBToken}`);

      expect(txBRes.status).toBe(200);
      expect(txBRes.body.payableBalanceDinars).toBe(2940);
      expect(txBRes.body.transactions).toHaveLength(1);
      expect(txBRes.body.transactions[0].description).toBe('Order #ORD-202 at Atlas Tours');

      // RBAC: Customer, Agent, and Merchant cannot call Admin merchant verification or subscription endpoints (403)
      for (const token of [customerToken, agentToken, merchantAToken]) {
        const verifyAttempt = await request(app)
          .post(`/api/admin/merchants/${merchantA.id}/verify`)
          .set('Authorization', `Bearer ${token}`)
          .send({ verified: true });
        expect(verifyAttempt.status).toBe(403);

        const subAttempt = await request(app)
          .post(`/api/admin/merchants/${merchantA.id}/subscription`)
          .set('Authorization', `Bearer ${token}`)
          .send({ status: 'active' });
        expect(subAttempt.status).toBe(403);

        const listAttempt = await request(app)
          .get('/api/admin/merchants')
          .set('Authorization', `Bearer ${token}`);
        expect(listAttempt.status).toBe(403);
      }

      // RBAC: Customer and Agent cannot access /api/merchant/* (403)
      for (const token of [customerToken, agentToken]) {
        const mBal = await request(app)
          .get('/api/merchant/balance')
          .set('Authorization', `Bearer ${token}`);
        expect(mBal.status).toBe(403);

        const mTx = await request(app)
          .get('/api/merchant/transactions')
          .set('Authorization', `Bearer ${token}`);
        expect(mTx.status).toBe(403);
      }
    });
  });
});
