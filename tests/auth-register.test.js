import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { app } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import {
  users,
  otpCodes,
  wallets,
  transactions,
  paymentRequests,
  idempotencyKeys,
} from '../src/db/schema.js';

describe('Task 19: Email-First Registration & Simulated Email OTP Verification', () => {
  const cleanDb = async () => {
    await db.delete(idempotencyKeys);
    await db.delete(paymentRequests);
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
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('POST /api/auth/register', () => {
    it('creates an unverified customer with email only (phone omitted -> NULL) and dispatches register OTP', async () => {
      const res = await request(app).post('/api/auth/register').send({
        email: '  Amira.Tourist@Example.COM  ',
        name: '  Amira Tourist  ',
        password: 'secret123',
      });

      expect(res.status).toBe(201);
      expect(res.body.message).toMatch(/successful/i);
      expect(res.body.otpSent).toBe(true);
      expect(res.body.user).toMatchObject({
        email: 'amira.tourist@example.com',
        phone: null,
        name: 'Amira Tourist',
        role: 'customer',
        emailVerified: false,
        phoneVerified: false,
        isVerified: false,
      });
      expect(res.body.user).not.toHaveProperty('password');
      expect(res.body.user).not.toHaveProperty('passwordHash');

      const [dbUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, 'amira.tourist@example.com'));
      expect(dbUser).toBeDefined();
      expect(dbUser.phone).toBeNull();
      expect(dbUser.emailVerified).toBe(false);
      expect(dbUser.phoneVerified).toBe(false);
      expect(dbUser.isVerified).toBe(false);
      expect(dbUser.passwordHash).not.toBe('secret123');
      expect(await bcrypt.compare('secret123', dbUser.passwordHash)).toBe(true);

      const [otp] = await db
        .select()
        .from(otpCodes)
        .where(eq(otpCodes.target, 'amira.tourist@example.com'));
      expect(otp).toBeDefined();
      expect(otp.userId).toBe(dbUser.id);
      expect(otp.email).toBe('amira.tourist@example.com');
      expect(otp.phone).toBeNull();
      expect(otp.purpose).toBe('register');
      expect(otp.code).toMatch(/^\d{6}$/);
      expect(otp.used).toBe(false);
    });

    it('normalizes omitted, null, empty, and whitespace phones to NULL without UNIQUE conflict across tourists', async () => {
      const res1 = await request(app).post('/api/auth/register').send({
        email: 'tourist1@example.com',
        name: 'Tourist One',
        password: 'secret123',
      });
      const res2 = await request(app).post('/api/auth/register').send({
        email: 'tourist2@example.com',
        phone: '',
        name: 'Tourist Two',
        password: 'secret123',
      });
      const res3 = await request(app).post('/api/auth/register').send({
        email: 'tourist3@example.com',
        phone: '   ',
        name: 'Tourist Three',
        password: 'secret123',
      });
      const res4 = await request(app).post('/api/auth/register').send({
        email: 'tourist4@example.com',
        phone: null,
        name: 'Tourist Four',
        password: 'secret123',
      });

      expect(res1.status).toBe(201);
      expect(res2.status).toBe(201);
      expect(res3.status).toBe(201);
      expect(res4.status).toBe(201);

      expect(res1.body.user.phone).toBeNull();
      expect(res2.body.user.phone).toBeNull();
      expect(res3.body.user.phone).toBeNull();
      expect(res4.body.user.phone).toBeNull();
    });

    it('accepts optional valid phone at registration with phoneVerified=false while sending OTP to email', async () => {
      const res = await request(app).post('/api/auth/register').send({
        email: 'optionalphone@example.com',
        phone: ' 0550123456 ',
        name: 'Phone Optional User',
        password: 'secret123',
        role: 'merchant',
      });

      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({
        email: 'optionalphone@example.com',
        phone: '0550123456',
        role: 'merchant',
        emailVerified: false,
        phoneVerified: false,
        isVerified: false,
      });

      const [otp] = await db
        .select()
        .from(otpCodes)
        .where(eq(otpCodes.email, 'optionalphone@example.com'));
      expect(otp.target).toBe('optionalphone@example.com');
      expect(otp.phone).toBeNull();
      expect(otp.purpose).toBe('register');
    });

    it('rejects self-registration with role "admin" or "agent" (403) and unknown roles (400)', async () => {
      const adminRes = await request(app).post('/api/auth/register').send({
        email: 'adminattempt@example.com',
        name: 'Admin Attempt',
        password: 'secret123',
        role: 'admin',
      });
      expect(adminRes.status).toBe(403);

      const agentRes = await request(app).post('/api/auth/register').send({
        email: 'agentattempt@example.com',
        name: 'Agent Attempt',
        password: 'secret123',
        role: 'agent',
      });
      expect(agentRes.status).toBe(403);

      const badRoleRes = await request(app).post('/api/auth/register').send({
        email: 'badrole@example.com',
        name: 'Bad Role',
        password: 'secret123',
        role: 'superuser',
      });
      expect(badRoleRes.status).toBe(400);
    });

    it('rejects missing/blank/invalid email, missing/blank name, and short/missing password', async () => {
      const tooLongEmail = `${'a'.repeat(245)}@example.com`;
      const badPayloads = [
        { name: 'No Email', password: 'secret123' },
        { email: '   ', name: 'Blank Email', password: 'secret123' },
        { email: 'not-an-email', name: 'Invalid Email', password: 'secret123' },
        { email: 'user@nodot', name: 'Invalid Domain', password: 'secret123' },
        { email: tooLongEmail, name: 'Long Email', password: 'secret123' },
        { email: 12345, name: 'Numeric Email', password: 'secret123' },
        { email: 'valid@example.com', name: '   ', password: 'secret123' },
        { email: 'valid@example.com', password: 'secret123' },
        { email: 'valid@example.com', name: 'No Pass' },
        { email: 'valid@example.com', name: 'Short Pass', password: '12345' },
        { email: 'valid@example.com', name: 'NonString Pass', password: 123456 },
      ];

      for (const payload of badPayloads) {
        const res = await request(app).post('/api/auth/register').send(payload);
        expect(res.status).toBe(400);
      }
    });

    it('rejects invalid optional phone formats', async () => {
      const badPhones = ['invalid-phone', '123456789', '05501234567', 550123456, { num: '0550' }];
      for (const phone of badPhones) {
        const res = await request(app).post('/api/auth/register').send({
          email: 'badphone@example.com',
          phone,
          name: 'Bad Phone',
          password: 'secret123',
        });
        expect(res.status).toBe(400);
      }
    });

    it('rejects duplicate optional phone with 409 including concurrent same-phone registration', async () => {
      const first = await request(app).post('/api/auth/register').send({
        email: 'phoneowner@example.com',
        phone: '0550111222',
        name: 'First Owner',
        password: 'secret123',
      });
      expect(first.status).toBe(201);

      const dup = await request(app).post('/api/auth/register').send({
        email: 'seconduser@example.com',
        phone: '0550111222',
        name: 'Second User',
        password: 'secret123',
      });
      expect(dup.status).toBe(409);

      const [r1, r2] = await Promise.all([
        request(app).post('/api/auth/register').send({
          email: 'race1@example.com',
          phone: '0550999111',
          name: 'Race 1',
          password: 'secret123',
        }),
        request(app).post('/api/auth/register').send({
          email: 'race2@example.com',
          phone: '0550999111',
          name: 'Race 2',
          password: 'secret123',
        }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([201, 409]);
    });

    it('rejects duplicate registration for an already verified email (case-insensitive) with 409', async () => {
      const passwordHash = await bcrypt.hash('secret123', 10);
      await db.insert(users).values({
        email: 'verified@example.com',
        name: 'Already Verified',
        passwordHash,
        role: 'customer',
        isVerified: true,
        emailVerified: true,
      });

      const res = await request(app).post('/api/auth/register').send({
        email: 'Verified@Example.com',
        name: 'Duplicate Attempt',
        password: 'secret123',
      });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/already registered/i);
    });

    it('allows re-registering an unverified email by updating user info and sending a fresh OTP', async () => {
      const email = 'reregister@example.com';

      const res1 = await request(app).post('/api/auth/register').send({
        email,
        phone: '0550666666',
        name: 'First Attempt',
        password: 'secret123',
      });
      expect(res1.status).toBe(201);

      const res2 = await request(app).post('/api/auth/register').send({
        email: 'ReRegister@Example.com',
        phone: '',
        name: 'Second Updated Attempt',
        password: 'newsecret123',
        role: 'merchant',
      });

      expect(res2.status).toBe(200);
      expect(res2.body.otpSent).toBe(true);
      expect(res2.body.user).toMatchObject({
        email,
        phone: null,
        name: 'Second Updated Attempt',
        role: 'merchant',
        emailVerified: false,
        phoneVerified: false,
        isVerified: false,
      });

      const [updatedUser] = await db.select().from(users).where(eq(users.email, email));
      expect(updatedUser.name).toBe('Second Updated Attempt');
      expect(updatedUser.phone).toBeNull();
      expect(updatedUser.emailVerified).toBe(false);
      expect(updatedUser.isVerified).toBe(false);
      expect(await bcrypt.compare('newsecret123', updatedUser.passwordHash)).toBe(true);

      const otps = await db.select().from(otpCodes).where(eq(otpCodes.target, email));
      expect(otps.length).toBe(2);
    });
  });

  describe('Simulated OTP inspection endpoint GET /api/auth/otp/:target', () => {
    it('returns the latest generated OTP for an email target (case-insensitive) and supports ?purpose=', async () => {
      const email = 'inspector@example.com';
      await request(app).post('/api/auth/register').send({
        email,
        name: 'OTP Inspector',
        password: 'secret123',
      });

      const res = await request(app).get(`/api/auth/otp/Inspector@Example.com?purpose=register`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        target: email,
        email,
        phone: null,
        purpose: 'register',
        used: false,
      });
      expect(res.body.code).toMatch(/^\d{6}$/);
      expect(res.body.expiresAt).toBeDefined();
    });

    it('returns 400 on invalid ?purpose and 404 when no OTP exists', async () => {
      const badPurpose = await request(app).get('/api/auth/otp/unknown@example.com?purpose=hack');
      expect(badPurpose.status).toBe(400);

      const missing = await request(app).get('/api/auth/otp/unknown@example.com');
      expect(missing.status).toBe(404);
    });
  });

  describe('POST /api/auth/verify-otp', () => {
    it('verifies email with valid register OTP, marks code used, syncs emailVerified/isVerified, and initializes 0-centime wallet', async () => {
      const email = 'verifyme@example.com';
      await request(app).post('/api/auth/register').send({
        email,
        name: 'Verify User',
        password: 'secret123',
      });

      const otpRes = await request(app).get(`/api/auth/otp/${email}`);
      const code = otpRes.body.code;

      const verifyRes = await request(app).post('/api/auth/verify-otp').send({
        email: 'VerifyMe@Example.com',
        code,
      });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.user).toMatchObject({
        email,
        phone: null,
        emailVerified: true,
        phoneVerified: false,
        isVerified: true,
      });

      const [user] = await db.select().from(users).where(eq(users.email, email));
      expect(user.emailVerified).toBe(true);
      expect(user.isVerified).toBe(true);

      const [otp] = await db.select().from(otpCodes).where(eq(otpCodes.target, email));
      expect(otp.used).toBe(true);

      const [wallet] = await db.select().from(wallets).where(eq(wallets.userId, user.id));
      expect(wallet).toBeDefined();
      expect(Number(wallet.balance)).toBe(0);
    });

    it('rejects missing/blank email or code with 400', async () => {
      const r1 = await request(app).post('/api/auth/verify-otp').send({ code: '123456' });
      const r2 = await request(app).post('/api/auth/verify-otp').send({ email: '   ', code: '123456' });
      const r3 = await request(app).post('/api/auth/verify-otp').send({ email: 'a@b.com' });
      const r4 = await request(app).post('/api/auth/verify-otp').send({ email: 'a@b.com', code: '   ' });
      expect([r1.status, r2.status, r3.status, r4.status]).toEqual([400, 400, 400, 400]);
    });

    it('rejects incorrect, already-used, expired, and non-register OTPs leaving user unverified with zero wallets', async () => {
      const email = 'rejectcases@example.com';
      await request(app).post('/api/auth/register').send({
        email,
        name: 'Reject Cases',
        password: 'secret123',
      });
      const [user] = await db.select().from(users).where(eq(users.email, email));

      // Wrong code
      const wrongRes = await request(app).post('/api/auth/verify-otp').send({
        email,
        code: '000000',
      });
      expect(wrongRes.status).toBe(400);

      // Non-register OTP should not verify registration
      await db.insert(otpCodes).values({
        userId: user.id,
        email,
        target: email,
        purpose: 'recovery',
        code: '999888',
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        used: false,
      });
      const wrongPurposeRes = await request(app).post('/api/auth/verify-otp').send({
        email,
        code: '999888',
      });
      expect(wrongPurposeRes.status).toBe(400);

      // Expired register OTP
      await db
        .update(otpCodes)
        .set({ expiresAt: new Date(Date.now() - 60 * 1000) })
        .where(eq(otpCodes.purpose, 'register'));
      const otpRes = await request(app).get(`/api/auth/otp/${email}?purpose=register`);
      const expiredRes = await request(app).post('/api/auth/verify-otp').send({
        email,
        code: otpRes.body.code,
      });
      expect(expiredRes.status).toBe(400);
      expect(expiredRes.body.error).toMatch(/expired/i);

      // Still unverified and zero wallets
      const [stillUnverified] = await db.select().from(users).where(eq(users.id, user.id));
      expect(stillUnverified.emailVerified).toBe(false);
      expect(stillUnverified.isVerified).toBe(false);
      expect(await db.select().from(wallets).where(eq(wallets.userId, user.id))).toHaveLength(0);

      // Used OTP rejection
      await request(app).post('/api/auth/register').send({
        email,
        name: 'Reject Cases',
        password: 'secret123',
      });
      const freshOtp = await request(app).get(`/api/auth/otp/${email}?purpose=register`);
      await db.update(otpCodes).set({ used: true }).where(eq(otpCodes.code, freshOtp.body.code));
      const usedRes = await request(app).post('/api/auth/verify-otp').send({
        email,
        code: freshOtp.body.code,
      });
      expect(usedRes.status).toBe(400);
      expect(usedRes.body.error).toMatch(/already been used/i);
    });

    it('returns 404 when verifying a non-existent email', async () => {
      const res = await request(app).post('/api/auth/verify-otp').send({
        email: 'missing@example.com',
        code: '123456',
      });
      expect(res.status).toBe(404);
    });

    it('is idempotent and concurrency-safe under Promise.all without creating duplicate wallets', async () => {
      const email = 'raceverify@example.com';
      await request(app).post('/api/auth/register').send({
        email,
        name: 'Race Verify User',
        password: 'secret123',
      });

      const otpRes = await request(app).get(`/api/auth/otp/${email}`);
      const code = otpRes.body.code;

      const [res1, res2] = await Promise.all([
        request(app).post('/api/auth/verify-otp').send({ email, code }),
        request(app).post('/api/auth/verify-otp').send({ email, code }),
      ]);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);

      const [user] = await db.select().from(users).where(eq(users.email, email));
      const walletsList = await db.select().from(wallets).where(eq(wallets.userId, user.id));
      expect(walletsList.length).toBe(1);
      expect(Number(walletsList[0].balance)).toBe(0);
    });
  });
});
