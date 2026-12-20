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
  paymentRequests,
  idempotencyKeys,
  passportVerifications,
  accountStatusAudits,
  merchantProfiles,
  merchantSubscriptions,
  checkoutSessions,
} from '../src/db/schema.js';
import { generateToken, requireAuth } from '../src/middleware/auth.js';
import { confirmCheckoutSession } from '../src/services/checkout.js';

const PASSWORD = 'Password123!';

describe('Customer Account Status, live requireAuth & Read-Only Mode (Task 21, O-03)', () => {
  const cleanDb = async () => {
    await db.delete(accountStatusAudits);
    await db.delete(idempotencyKeys);
    await db.delete(checkoutSessions);
    await db.delete(paymentRequests);
    await db.delete(transactions);
    await db.delete(merchantSubscriptions);
    await db.delete(merchantProfiles);
    await db.delete(wallets);
    await db.delete(otpCodes);
    await db.delete(passportVerifications);
    await db.delete(users);
  };

  beforeAll(cleanDb);
  beforeEach(cleanDb);
  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  let seq = 0;
  async function createUser({ name, role = 'customer', balance = 0 }) {
    seq += 1;
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const [user] = await db
      .insert(users)
      .values({
        name,
        email: `acct${seq}-${Date.now()}@example.test`,
        phone: `06600${String(seq).padStart(5, '0')}`,
        passwordHash,
        role,
        isVerified: true,
        emailVerified: true,
      })
      .returning();
    const [wallet] = await db.insert(wallets).values({ userId: user.id, balance }).returning();
    const token = generateToken({
      id: user.id,
      email: user.email,
      phone: user.phone,
      name: user.name,
      role: user.role,
    });
    return { user, wallet, token };
  }

  const auth = (u) => ({ Authorization: `Bearer ${u.token}` });
  const getWallet = async (id) =>
    (await db.select().from(wallets).where(eq(wallets.id, id)))[0];
  const ledgerCount = async () => (await db.select().from(transactions)).length;
  const auditCount = async () => (await db.select().from(accountStatusAudits)).length;
  const suspend = (admin, target, reason = 'Suspicious checkout activity under review') =>
    request(app)
      .post(`/api/admin/users/${target.user.id}/suspend`)
      .set(auth(admin))
      .send({ reason });
  const reactivate = (admin, target, body = {}) =>
    request(app)
      .post(`/api/admin/users/${target.user.id}/reactivate`)
      .set(auth(admin))
      .send(body);

  async function seedScenario() {
    const admin = await createUser({ name: 'Admin', role: 'admin' });
    const merchant = await createUser({ name: 'Shop', role: 'merchant', balance: 1000000 });
    const karim = await createUser({ name: 'Karim', balance: 200000 });
    for (const [amount, description] of [
      [500000, 'seed top-up'],
      [180000, 'seed payment 1'],
      [120000, 'seed payment 2'],
    ]) {
      await db.insert(transactions).values({
        type: 'payment',
        fromWalletId: merchant.wallet.id,
        toWalletId: karim.wallet.id,
        amount,
        feeAmount: 0,
        status: 'completed',
        description,
      });
    }
    const [merchantProfile] = await db
      .insert(merchantProfiles)
      .values({
        userId: merchant.user.id,
        businessName: 'Shop Demo',
        websiteUrl: 'https://shop.blendinar.test',
        websiteDomain: 'shop.blendinar.test',
        category: 'Retail',
        ccpAccountDetails: '007999990000123456',
        verificationStatus: 'verified',
      })
      .returning();
    await db.insert(merchantSubscriptions).values({
      merchantId: merchant.user.id,
      monthlyFeeCentimes: 200000,
      status: 'active',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return { admin, merchant, merchantProfile, karim };
  }

  let sessionSeq = 0;
  async function newSession(merchant, amountDinars = 1000) {
    sessionSeq += 1;
    const token = `cs_acct_status_${Date.now()}_${sessionSeq}`;
    await db.insert(checkoutSessions).values({
      sessionToken: token,
      merchantId: merchant.user.id,
      orderReference: `ORD-${sessionSeq}`,
      amountCentimes: amountDinars * 100,
      returnUrl: 'https://shop.blendinar.test/return',
      cancelUrl: 'https://shop.blendinar.test/cancel',
      status: 'pending',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    return token;
  }

  describe('Scenario 10: suspend -> Read-Only Mode -> reactivate', () => {
    it('keeps balance and ledger intact, allows read-only GETs, blocks the rest, then reactivates', async () => {
      const { admin, merchant, karim } = await seedScenario();
      const sessionToken = await newSession(merchant);
      const ledgerBefore = await ledgerCount();

      const sus = await suspend(admin, karim);
      expect(sus.status).toBe(200);
      expect(sus.body.user.status).toBe('suspended');
      expect(sus.body.audit.previousStatus).toBe('active');
      expect(sus.body.audit.newStatus).toBe('suspended');
      expect(sus.body.audit.inFlightHeldForReview).toBe(true);

      const [row] = await db.select().from(users).where(eq(users.id, karim.user.id));
      expect(row.status).toBe('suspended');
      expect(row.suspendedBy).toBe(admin.user.id);
      expect(row.suspendedAt).toBeInstanceOf(Date);
      expect((await getWallet(karim.wallet.id)).balance).toBe(200000);

      // Read-only login
      const login = await request(app)
        .post('/api/auth/login')
        .send({ email: karim.user.email, password: PASSWORD });
      expect(login.status).toBe(200);
      expect(typeof login.body.token).toBe('string');
      expect(login.body.status).toBe('suspended');
      expect(login.body.readOnly).toBe(true);
      expect(login.body.user.status).toBe('suspended');
      expect(login.body.suspendedReason).toBe('Suspicious checkout activity under review');
      expect(login.body.suspensionNotice).toContain('Read-Only Mode');

      // Pre-existing JWT and fresh JWT both work for read-only GETs
      for (const token of [karim.token, login.body.token]) {
        const h = { Authorization: `Bearer ${token}` };
        const bal = await request(app).get('/api/customer/balance').set(h);
        expect(bal.status).toBe(200);
        expect(bal.body.balanceDinars).toBe(2000);
        expect(bal.body.balanceCentimes).toBe(200000);
        expect(bal.body.spendableBalanceDinars).toBe(2000);
        expect(bal.body.pendingTopUpsDinars).toBe(0);
        expect(bal.body.lockedRefundBalanceDinars).toBe(0);
        expect(bal.body.status).toBe('suspended');
        expect(bal.body.readOnly).toBe(true);

        const txs = await request(app).get('/api/customer/transactions').set(h);
        expect(txs.status).toBe(200);
        expect(txs.body).toHaveLength(3);
        expect(txs.headers['x-account-status']).toBe('suspended');
        expect(txs.headers['x-account-read-only']).toBe('true');
        expect(txs.headers['x-suspension-reason']).toBe(
          'Suspicious checkout activity under review'
        );

        const prof = await request(app).get('/api/customer/profile/?x=1').set(h);
        expect(prof.status).toBe(200);
        expect(prof.body.status).toBe('suspended');
        expect(prof.body.readOnly).toBe(true);
        expect(prof.body.suspension.reason).toBe('Suspicious checkout activity under review');
        expect(prof.body.suspension.appealNotice).toBeTruthy();
        expect(prof.body.spendableBalanceCentimes).toBe(200000);
        expect(prof.body.passwordHash).toBeUndefined();

        const kyc = await request(app).get('/api/customer/kyc/passport').set(h);
        expect(kyc.status).toBe(200);
        expect(kyc.body.topUpEligible).toBe(false);

        const topUpsRes = await request(app).get('/api/customer/top-ups').set(h);
        expect(topUpsRes.status).toBe(200);

        const refundsRes = await request(app).get('/api/customer/refunds').set(h);
        expect(refundsRes.status).toBe(200);

        const notifRes = await request(app).get('/api/customer/notifications').set(h);
        expect(notifRes.status).toBe(200);
      }

      // Everything else is 403
      const blocked = [
        request(app).get(`/api/customer/checkout/${sessionToken}`).set(auth(karim)),
        request(app)
          .post(`/api/customer/checkout/${sessionToken}/confirm`)
          .set(auth(karim))
          .send({ password: PASSWORD }),
        request(app).post('/api/customer/kyc/passport/precheck').set(auth(karim)).send({}),
        request(app).post('/api/customer/notifications/read').set(auth(karim)).send({}),
        request(app).patch('/api/customer/profile').set(auth(karim)).send({ name: 'X' }),
        request(app).post('/api/auth/phone/send-otp').set(auth(karim)).send({ phone: '0661999999' }),
        request(app).post('/api/auth/verify-phone').set(auth(karim)).send({ otp: '123456' }),
        request(app).post('/api/customer/balance').set(auth(karim)).send({}),
      ];
      for (const res of await Promise.all(blocked)) {
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Account suspended');
        expect(res.body.status).toBe('suspended');
        expect(res.body.suspendedReason).toBe('Suspicious checkout activity under review');
        expect(res.body.suspendedAt).toBeTruthy();
      }

      expect((await getWallet(karim.wallet.id)).balance).toBe(200000);
      expect(await ledgerCount()).toBe(ledgerBefore);

      // Reactivate
      const re = await reactivate(admin, karim, { reason: 'Identity verified by Admin' });
      expect(re.status).toBe(200);
      expect(re.body.user.status).toBe('active');
      expect(re.body.audit.inFlightHeldForReview).toBe(false);
      const [after] = await db.select().from(users).where(eq(users.id, karim.user.id));
      expect(after.status).toBe('active');
      expect(after.suspendedAt).toBeNull();
      expect(after.suspendedReason).toBeNull();
      expect(after.suspendedBy).toBeNull();

      const bal = await request(app).get('/api/customer/balance').set(auth(karim));
      expect(bal.status).toBe(200);
      expect(bal.body).toEqual({ balanceDinars: 2000, balanceCentimes: 200000 });

      // Existing JWT can pay again
      const pay = await request(app)
        .post(`/api/customer/checkout/${sessionToken}/confirm`)
        .set(auth(karim))
        .send({ password: PASSWORD });
      expect(pay.status).toBe(200);
      expect((await getWallet(karim.wallet.id)).balance).toBe(100000);

      const audits = await request(app)
        .get(`/api/admin/users/${karim.user.id}/status-audits`)
        .set(auth(admin));
      expect(audits.status).toBe(200);
      expect(audits.body.audits.map((a) => a.newStatus)).toEqual(['suspended', 'active']);
      expect(audits.body.audits[1].reason).toBe('Identity verified by Admin');
    });

    it('active login/balance shapes are unchanged', async () => {
      const { karim } = await seedScenario();
      const login = await request(app)
        .post('/api/auth/login')
        .send({ email: karim.user.email, password: PASSWORD });
      expect(login.status).toBe(200);
      expect(Object.keys(login.body).sort()).toEqual(['token', 'user']);
      expect(Object.keys(login.body.user).sort()).toEqual(['email', 'id', 'name', 'phone', 'role']);
      const bal = await request(app).get('/api/customer/balance').set(auth(karim));
      expect(bal.body).toEqual({ balanceDinars: 2000, balanceCentimes: 200000 });
      const prof = await request(app).get('/api/customer/profile').set(auth(karim));
      expect(prof.status).toBe(200);
      expect(prof.body.status).toBe('active');
      expect(prof.body.suspension).toBeNull();
    });
  });

  describe('Live requireAuth', () => {
    it('does not trust JWT claims for id/role (DB only supplies status fields)', async () => {
      const { karim } = await seedScenario();
      const req = { headers: { authorization: `Bearer ${karim.token}` }, method: 'GET', originalUrl: '/api/customer/balance' };
      await new Promise((resolve, reject) => {
        requireAuth(req, { status: () => ({ json: reject }) }, (err) => (err ? reject(err) : resolve()));
      });
      expect(req.user.id).toBe(karim.user.id);
      expect(req.user.role).toBe('customer');
      expect(req.user.status).toBe('active');
      expect(req.user.readOnly).toBe(false);
    });

    it('synthetic JWT with no DB row is treated as active (and decoded suspended stays suspended)', async () => {
      const ghost = generateToken({ id: 987654, role: 'customer', name: 'Ghost' });
      const ok = await request(app)
        .get('/api/customer/balance')
        .set({ Authorization: `Bearer ${ghost}` });
      expect(ok.status).toBe(200);
      const ghostSuspended = generateToken({ id: 987655, role: 'customer', name: 'Ghost', status: 'suspended' });
      const blocked = await request(app)
        .get('/api/customer/checkout/cs_ghost_1')
        .set({ Authorization: `Bearer ${ghostSuspended}` });
      expect(blocked.status).toBe(403);
      expect(blocked.body.error).toBe('Account suspended');
    });

    it('suspended non-customer roles are blocked everywhere (merchant/agent/admin routes)', async () => {
      const { admin, merchant } = await seedScenario();
      const agent = await createUser({ name: 'Agent', role: 'agent' });
      await suspend(admin, merchant);
      await suspend(admin, agent);

      const m1 = await request(app)
        .get('/api/merchant/profile')
        .set(auth(merchant));
      const m2 = await request(app)
        .post('/api/merchant/api-keys')
        .set(auth(merchant))
        .send({ label: 'Test' });
      const a1 = await request(app).get(`/api/agent/kyc/customers/${merchant.user.id}`).set(auth(agent));
      const a2 = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set(auth(agent))
        .send({});
      // suspended merchant hitting an allowlisted path is still role-rejected
      const m3 = await request(app).get('/api/customer/balance').set(auth(merchant));
      for (const r of [m1, m2, a1, a2]) {
        expect(r.status).toBe(403);
        expect(r.body.error).toBe('Account suspended');
      }
      expect(m3.status).toBe(403);
      expect(m3.body.error).toBe('Insufficient permissions');
    });

    it('DB lookup errors are forwarded to next(err)', async () => {
      const req = {
        headers: { authorization: `Bearer ${generateToken({ id: 1, role: 'customer' })}` },
        method: 'GET',
        originalUrl: '/api/customer/balance',
      };
      const origSelect = db.select;
      db.select = () => {
        throw new Error('db down');
      };
      try {
        const err = await new Promise((resolve) => {
          requireAuth(req, { status: () => ({ json: () => resolve(null) }) }, (e) => resolve(e));
        });
        expect(err).toBeInstanceOf(Error);
        expect(err.message).toBe('db down');
      } finally {
        db.select = origSelect;
      }
    });
  });

  describe('Idempotency-before-replay & defense in depth', () => {
    it('suspended customer replaying a completed Idempotency-Key gets 403, never the cached 200', async () => {
      const { admin, merchant, karim } = await seedScenario();
      const sessionToken = await newSession(merchant);
      const first = await request(app)
        .post(`/api/customer/checkout/${sessionToken}/confirm`)
        .set(auth(karim))
        .set('Idempotency-Key', 'pay-karim-1')
        .send({ password: PASSWORD });
      expect(first.status).toBe(200);
      const ledgerAfterPay = await ledgerCount();

      await suspend(admin, karim);

      const replay = await request(app)
        .post(`/api/customer/checkout/${sessionToken}/confirm`)
        .set(auth(karim))
        .set('Idempotency-Key', 'pay-karim-1')
        .send({ password: PASSWORD });
      expect(replay.status).toBe(403);
      expect(replay.body.error).toBe('Account suspended');

      // Service layer: suspended check precedes password and idempotency
      for (const password of [PASSWORD, 'WrongPassword!']) {
        await expect(
          confirmCheckoutSession({
            sessionId: sessionToken,
            customerUserId: karim.user.id,
            password,
            idempotencyKey: 'pay-karim-1',
          })
        ).rejects.toMatchObject({ statusCode: 403, message: 'Account suspended' });
      }
      expect(await ledgerCount()).toBe(ledgerAfterPay);
      expect((await getWallet(karim.wallet.id)).balance).toBe(100000);
    });

    it('confirmCheckoutSession rejects suspended merchant or customer at service level', async () => {
      const { admin, merchant, karim } = await seedScenario();
      const s1 = await newSession(merchant);
      await suspend(admin, merchant);
      await expect(
        confirmCheckoutSession({
          sessionId: s1,
          customerUserId: karim.user.id,
          password: PASSWORD,
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      await reactivate(admin, merchant);
      await suspend(admin, karim);
      await expect(
        confirmCheckoutSession({
          sessionId: s1,
          customerUserId: karim.user.id,
          password: PASSWORD,
        })
      ).rejects.toMatchObject({ statusCode: 403, message: 'Account suspended' });
      expect((await getWallet(karim.wallet.id)).balance).toBe(200000);
      expect((await getWallet(merchant.wallet.id)).balance).toBe(1000000);
    });
  });

  describe('Validation, transitions & RBAC', () => {
    it('validates reason, userId, self/admin targets, missing users and duplicate transitions', async () => {
      const { admin, karim } = await seedScenario();
      const other = await createUser({ name: 'Other Admin', role: 'admin' });

      for (const reason of [undefined, null, 123, {}, '', '   ']) {
        const r = await request(app)
          .post(`/api/admin/users/${karim.user.id}/suspend`)
          .set(auth(admin))
          .send({ reason });
        expect(r.status).toBe(400);
      }
      for (const id of ['0', '-1', '1.5', 'abc', '99999999999999999999']) {
        for (const action of ['suspend', 'reactivate']) {
          const r = await request(app)
            .post(`/api/admin/users/${id}/${action}`)
            .set(auth(admin))
            .send({ reason: 'x' });
          expect(r.status).toBe(400);
        }
        const g = await request(app).get(`/api/admin/users/${id}/status-audits`).set(auth(admin));
        expect(g.status).toBe(400);
      }
      expect((await suspend(admin, admin)).status).toBe(400);
      expect((await suspend(admin, other)).status).toBe(400);
      expect(
        (await request(app).post('/api/admin/users/999999/suspend').set(auth(admin)).send({ reason: 'x' })).status
      ).toBe(404);
      expect(
        (await request(app).post('/api/admin/users/999999/reactivate').set(auth(admin)).send({})).status
      ).toBe(404);
      expect(
        (await request(app).get('/api/admin/users/999999/status-audits').set(auth(admin))).status
      ).toBe(404);
      expect((await reactivate(admin, karim)).status).toBe(409);
      expect(
        (await reactivate(admin, karim, { reason: 42 })).status
      ).toBe(400);
      expect(await auditCount()).toBe(0);

      expect((await suspend(admin, karim)).status).toBe(200);
      expect((await suspend(admin, karim)).status).toBe(409);
      expect(await auditCount()).toBe(1);

      // blank reactivation reason defaults
      const re = await reactivate(admin, karim, { reason: '   ' });
      expect(re.status).toBe(200);
      expect(re.body.audit.reason).toBe('Reactivated by administrator after review');
      expect(await auditCount()).toBe(2);
    });

    it('enforces 4-role RBAC and authentication on admin status endpoints', async () => {
      const { admin, merchant, karim } = await seedScenario();
      const agent = await createUser({ name: 'Agent', role: 'agent' });
      const paths = [
        ['post', `/api/admin/users/${karim.user.id}/suspend`],
        ['post', `/api/admin/users/${karim.user.id}/reactivate`],
        ['get', `/api/admin/users/${karim.user.id}/status-audits`],
      ];
      for (const [method, path] of paths) {
        expect((await request(app)[method](path).send({ reason: 'x' })).status).toBe(401);
        for (const actor of [karim, agent, merchant]) {
          const r = await request(app)[method](path).set(auth(actor)).send({ reason: 'x' });
          expect(r.status).toBe(403);
          expect(r.body.error).toBe('Insufficient permissions');
        }
      }
      expect((await request(app).get('/api/customer/profile')).status).toBe(401);
      expect((await request(app).get('/api/customer/profile').set(auth(admin))).status).toBe(403);
      expect(await auditCount()).toBe(0);
      const [row] = await db.select().from(users).where(eq(users.id, karim.user.id));
      expect(row.status).toBe('active');
    });

    it('customer profile is isolated to the authenticated user', async () => {
      const { karim } = await seedScenario();
      const other = await createUser({ name: 'Other', balance: 5000 });
      const prof = await request(app).get('/api/customer/profile').set(auth(other));
      expect(prof.body.id).toBe(other.user.id);
      expect(prof.body.spendableBalanceCentimes).toBe(5000);
      expect(prof.body.id).not.toBe(karim.user.id);
    });
  });

  describe('Concurrency & conservation', () => {
    it('concurrent suspend and reactivate calls serialize to [200, 409] with one audit row each', async () => {
      const { admin, karim } = await seedScenario();
      const s = await Promise.all([suspend(admin, karim), suspend(admin, karim)]);
      expect(s.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await auditCount()).toBe(1);

      const r = await Promise.all([reactivate(admin, karim), reactivate(admin, karim)]);
      expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
      expect(await auditCount()).toBe(2);
    });

    it('suspension never touches wallets or ledger; balances stay conserved', async () => {
      const { admin, merchant, karim } = await seedScenario();
      const total = async () =>
        (await db.select().from(wallets)).reduce((sum, w) => sum + Number(w.balance), 0);
      const before = await total();
      const ledgerBefore = await ledgerCount();
      await suspend(admin, karim);
      await request(app).post('/api/customer/checkout/cs_blocked_1/confirm').set(auth(karim)).send({ password: PASSWORD });
      expect(await total()).toBe(before);
      await reactivate(admin, karim);
      expect(await total()).toBe(before);
      expect(await ledgerCount()).toBe(ledgerBefore);
      expect((await getWallet(merchant.wallet.id)).balance).toBe(1000000);
    });

    it('suspend racing a confirmation never leaves a suspended customer charged after the suspend commits', async () => {
      const { admin, merchant, karim } = await seedScenario();
      const sessionToken = await newSession(merchant);
      const [pay, sus] = await Promise.all([
        request(app)
          .post(`/api/customer/checkout/${sessionToken}/confirm`)
          .set(auth(karim))
          .send({ password: PASSWORD }),
        suspend(admin, karim),
      ]);
      expect(sus.status).toBe(200);
      expect([200, 403]).toContain(pay.status);
      const bal = (await getWallet(karim.wallet.id)).balance;
      expect(bal).toBe(pay.status === 200 ? 100000 : 200000);
    });
  });
});
