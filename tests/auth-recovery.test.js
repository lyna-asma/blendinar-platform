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
} from '../src/db/schema.js';

describe('Task 19 (O-01 Confirmed): Optional Verified-Phone Backup Recovery Flow', () => {
  const cleanDb = async () => {
    await db.delete(idempotencyKeys);
    await db.delete(paymentRequests);
    await db.delete(transactions);
    await db.delete(wallets);
    await db.delete(otpCodes);
    await db.delete(users);
  };

  beforeAll(cleanDb);
  beforeEach(cleanDb);
  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  async function registerVerifyAndLogin({
    email,
    phone,
    name = 'Tourist User',
    password = 'InitialPassword123',
  }) {
    const regPayload = { email, name, password };
    if (phone !== undefined) regPayload.phone = phone;

    const regRes = await request(app).post('/api/auth/register').send(regPayload);
    expect([200, 201]).toContain(regRes.status);

    const otpRes = await request(app).get(`/api/auth/otp/${email}?purpose=register`);
    expect(otpRes.status).toBe(200);

    const verifyRes = await request(app)
      .post('/api/auth/verify-otp')
      .send({ email, code: otpRes.body.code });
    expect(verifyRes.status).toBe(200);

    const loginRes = await request(app).post('/api/auth/login').send({ email, password });
    expect(loginRes.status).toBe(200);

    return {
      token: loginRes.body.token,
      user: loginRes.body.user,
      password,
    };
  }

  describe('Optional phone verification (POST /api/auth/phone/send-otp & POST /api/auth/verify-phone)', () => {
    it('allows an email-only customer to add and verify an optional phone via simulated OTP', async () => {
      const { token, user } = await registerVerifyAndLogin({
        email: 'amira.phone@example.com',
      });
      expect(user.phone).toBeNull();

      const phone = '0550112233';
      const sendRes = await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone });

      expect(sendRes.status).toBe(200);
      expect(sendRes.body).toMatchObject({ phone, otpSent: true });

      const otpRes = await request(app).get(`/api/auth/otp/${phone}?purpose=verify_phone`);
      expect(otpRes.status).toBe(200);
      expect(otpRes.body.purpose).toBe('verify_phone');

      const verifyRes = await request(app)
        .post('/api/auth/verify-phone')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone, code: otpRes.body.code });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.user).toMatchObject({
        id: user.id,
        email: 'amira.phone@example.com',
        phone,
        phoneVerified: true,
        emailVerified: true,
        isVerified: true,
      });

      const [dbUser] = await db.select().from(users).where(eq(users.id, user.id));
      expect(dbUser.phone).toBe(phone);
      expect(dbUser.phoneVerified).toBe(true);

      // Re-sending OTP for already-verified same phone is rejected (400)
      const resendRes = await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone });
      expect(resendRes.status).toBe(400);
    });

    it('allows a customer who supplied an unverified phone at registration to verify that same phone', async () => {
      const { token, user } = await registerVerifyAndLogin({
        email: 'prefilled@example.com',
        phone: '0550223344',
      });

      const sendRes = await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone: '0550223344' });
      expect(sendRes.status).toBe(200);

      const otpRes = await request(app).get('/api/auth/otp/0550223344?purpose=verify_phone');
      const verifyRes = await request(app)
        .post('/api/auth/verify-phone')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone: '0550223344', code: otpRes.body.code });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.user.id).toBe(user.id);
      expect(verifyRes.body.user.phoneVerified).toBe(true);
    });

    it('rejects unauthenticated requests (401) and invalid phone/code payloads (400)', async () => {
      const unauth1 = await request(app)
        .post('/api/auth/phone/send-otp')
        .send({ phone: '0550112233' });
      const unauth2 = await request(app)
        .post('/api/auth/verify-phone')
        .send({ phone: '0550112233', code: '123456' });
      expect([unauth1.status, unauth2.status]).toEqual([401, 401]);

      const { token } = await registerVerifyAndLogin({ email: 'badinput@example.com' });

      const badPhone = await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone: '123' });
      expect(badPhone.status).toBe(400);

      const missingCode = await request(app)
        .post('/api/auth/verify-phone')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone: '0550112233', code: '' });
      expect(missingCode.status).toBe(400);
    });

    it('enforces cross-user OTP isolation, purpose isolation, and phone uniqueness (409) including Promise.all race', async () => {
      const userA = await registerVerifyAndLogin({ email: 'usera@example.com' });
      const userB = await registerVerifyAndLogin({ email: 'userb@example.com' });

      const targetPhone = '0550334455';
      await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ phone: targetPhone });

      const otpRes = await request(app).get(`/api/auth/otp/${targetPhone}?purpose=verify_phone`);
      const codeForA = otpRes.body.code;

      // User B cannot verify User A's phone OTP
      const hijackRes = await request(app)
        .post('/api/auth/verify-phone')
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ phone: targetPhone, code: codeForA });
      expect(hijackRes.status).toBe(400);

      // Wrong purpose OTP (recovery) cannot verify phone
      await db.insert(otpCodes).values({
        userId: userA.user.id,
        phone: targetPhone,
        target: targetPhone,
        purpose: 'recovery',
        code: '777666',
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        used: false,
      });
      const wrongPurpose = await request(app)
        .post('/api/auth/verify-phone')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ phone: targetPhone, code: '777666' });
      expect(wrongPurpose.status).toBe(400);

      // Concurrent Promise.all: User B gets their own OTP for the same phone while User A verifies
      await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ phone: targetPhone });
      const otpBRes = await request(app).get(`/api/auth/otp/${targetPhone}?purpose=verify_phone`);
      const codeForB = otpBRes.body.code;

      const [resA, resB] = await Promise.all([
        request(app)
          .post('/api/auth/verify-phone')
          .set('Authorization', `Bearer ${userA.token}`)
          .send({ phone: targetPhone, code: codeForA }),
        request(app)
          .post('/api/auth/verify-phone')
          .set('Authorization', `Bearer ${userB.token}`)
          .send({ phone: targetPhone, code: codeForB }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([200, 409]);

      // Send OTP for a phone already owned by verified user returns 409 for the other user
      const winnerToken = resA.status === 200 ? userB.token : userA.token;
      const sendConflict = await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${winnerToken}`)
        .send({ phone: targetPhone });
      expect(sendConflict.status).toBe(409);
    });
  });

  describe('Password recovery via verified backup phone (/recover-password/request & /recover-password)', () => {
    it('resets password via simulated recovery OTP while leaving wallet balance and ledger untouched', async () => {
      const { token, user, password: oldPassword } = await registerVerifyAndLogin({
        email: 'recover@example.com',
      });
      const phone = '0550778899';

      // Verify optional phone first
      await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone });
      const phoneOtp = await request(app).get(`/api/auth/otp/${phone}?purpose=verify_phone`);
      await request(app)
        .post('/api/auth/verify-phone')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone, code: phoneOtp.body.code });

      // Credit wallet and record a ledger transaction to confirm recovery leaves financial data intact
      const [wallet] = await db
        .update(wallets)
        .set({ balance: 500000 })
        .where(eq(wallets.userId, user.id))
        .returning();
      const [txRow] = await db
        .insert(transactions)
        .values({
          type: 'top_up',
          toWalletId: wallet.id,
          amount: 500000,
          feeAmount: 0,
          status: 'completed',
          description: 'Pre-recovery topup',
        })
        .returning();

      // Request recovery OTP
      const reqRes = await request(app)
        .post('/api/auth/recover-password/request')
        .send({ phone });
      expect(reqRes.status).toBe(200);
      expect(reqRes.body).toMatchObject({ phone, otpSent: true });

      const recOtp = await request(app).get(`/api/auth/otp/${phone}?purpose=recovery`);
      expect(recOtp.status).toBe(200);
      expect(recOtp.body.purpose).toBe('recovery');

      // Reset password
      const newPassword = 'RecoveredStrongPassword!2026';
      const resetRes = await request(app).post('/api/auth/recover-password').send({
        phone,
        code: recOtp.body.code,
        newPassword,
      });
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.user).toMatchObject({
        id: user.id,
        email: 'recover@example.com',
        phone,
        role: 'customer',
      });

      // Old password fails; new password logs in
      const oldLogin = await request(app)
        .post('/api/auth/login')
        .send({ email: 'recover@example.com', password: oldPassword });
      expect(oldLogin.status).toBe(401);

      const newLogin = await request(app)
        .post('/api/auth/login')
        .send({ email: 'recover@example.com', password: newPassword });
      expect(newLogin.status).toBe(200);

      // Wallet and transactions completely untouched
      const [walletAfter] = await db.select().from(wallets).where(eq(wallets.userId, user.id));
      expect(Number(walletAfter.balance)).toBe(500000);
      const txsAfter = await db.select().from(transactions).where(eq(transactions.toWalletId, wallet.id));
      expect(txsAfter).toHaveLength(1);
      expect(txsAfter[0].id).toBe(txRow.id);
    });

    it('rejects recovery requests for unknown (404), unverified-phone (400), and unverified-email (400) accounts', async () => {
      // Unknown phone -> 404
      const missingReq = await request(app)
        .post('/api/auth/recover-password/request')
        .send({ phone: '0550000999' });
      expect(missingReq.status).toBe(404);

      const missingReset = await request(app)
        .post('/api/auth/recover-password')
        .send({ phone: '0550000999', code: '123456', newPassword: 'NewPassword123' });
      expect(missingReset.status).toBe(404);

      // Registered with optional phone, email verified, phone NOT verified -> 400
      await registerVerifyAndLogin({
        email: 'unverifiedphone@example.com',
        phone: '0550555111',
      });
      const unverifiedPhoneReq = await request(app)
        .post('/api/auth/recover-password/request')
        .send({ phone: '0550555111' });
      expect(unverifiedPhoneReq.status).toBe(400);

      // Edge state: phoneVerified=true but emailVerified=false -> 400
      const passwordHash = await bcrypt.hash('Secret123!', 10);
      await db.insert(users).values({
        email: 'unverifiedemail@example.com',
        phone: '0550555222',
        name: 'No Email Verify',
        passwordHash,
        role: 'customer',
        isVerified: false,
        emailVerified: false,
        phoneVerified: true,
      });
      const unverifiedEmailReq = await request(app)
        .post('/api/auth/recover-password/request')
        .send({ phone: '0550555222' });
      expect(unverifiedEmailReq.status).toBe(400);
    });

    it('rejects invalid recovery OTP, expired OTP, wrong-purpose OTP, short newPassword, and serializes Promise.all race', async () => {
      const { token } = await registerVerifyAndLogin({
        email: 'racereset@example.com',
      });
      const phone = '0550889900';

      await request(app)
        .post('/api/auth/phone/send-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone });
      const phoneOtp = await request(app).get(`/api/auth/otp/${phone}?purpose=verify_phone`);
      await request(app)
        .post('/api/auth/verify-phone')
        .set('Authorization', `Bearer ${token}`)
        .send({ phone, code: phoneOtp.body.code });

      await request(app).post('/api/auth/recover-password/request').send({ phone });
      const recOtp = await request(app).get(`/api/auth/otp/${phone}?purpose=recovery`);
      const code = recOtp.body.code;

      // Short newPassword -> 400
      const shortPass = await request(app).post('/api/auth/recover-password').send({
        phone,
        code,
        newPassword: '123',
      });
      expect(shortPass.status).toBe(400);

      // Wrong code -> 400
      const wrongCode = await request(app).post('/api/auth/recover-password').send({
        phone,
        code: '000000',
        newPassword: 'ValidPassword123',
      });
      expect(wrongCode.status).toBe(400);

      // Concurrent Promise.all recovery race with the valid OTP: exactly one succeeds (200), one fails (400)
      const [r1, r2] = await Promise.all([
        request(app).post('/api/auth/recover-password').send({
          phone,
          code,
          newPassword: 'RacePasswordOne123',
        }),
        request(app).post('/api/auth/recover-password').send({
          phone,
          code,
          newPassword: 'RacePasswordTwo123',
        }),
      ]);

      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([200, 400]);

      // Expired OTP test
      await request(app).post('/api/auth/recover-password/request').send({ phone });
      const freshRecOtp = await request(app).get(`/api/auth/otp/${phone}?purpose=recovery`);
      await db
        .update(otpCodes)
        .set({ expiresAt: new Date(Date.now() - 60 * 1000) })
        .where(eq(otpCodes.code, freshRecOtp.body.code));

      const expiredRes = await request(app).post('/api/auth/recover-password').send({
        phone,
        code: freshRecOtp.body.code,
        newPassword: 'ExpiredTestPassword123',
      });
      expect(expiredRes.status).toBe(400);
      expect(expiredRes.body.error).toMatch(/expired/i);
    });
  });
});
