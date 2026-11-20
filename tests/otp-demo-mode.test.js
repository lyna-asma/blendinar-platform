import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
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
import { isOtpExposed } from '../src/services/otp.js';

describe('Task 19: Simulated OTP visibility (DEMO_MODE vs production) for email & recovery OTPs', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalDemoMode = process.env.DEMO_MODE;
  const originalJwtSecret = process.env.JWT_SECRET;

  const cleanDb = async () => {
    await db.delete(idempotencyKeys);
    await db.delete(paymentRequests);
    await db.delete(transactions);
    await db.delete(wallets);
    await db.delete(otpCodes);
    await db.delete(users);
  };

  const restoreEnv = () => {
    process.env.NODE_ENV = originalNodeEnv;
    if (originalDemoMode === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = originalDemoMode;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  };

  beforeAll(cleanDb);
  beforeEach(cleanDb);
  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    restoreEnv();
    await cleanDb();
    await pool.end();
  });

  const registerEmail = (email) =>
    request(app).post('/api/auth/register').send({
      email,
      name: 'Demo User',
      password: 'secret123',
      role: 'customer',
    });

  it('isOtpExposed is false in production when DEMO_MODE is unset or not "true"', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DEMO_MODE;
    expect(isOtpExposed()).toBe(false);
    process.env.DEMO_MODE = 'false';
    expect(isOtpExposed()).toBe(false);
  });

  it('isOtpExposed is true in production when DEMO_MODE=true, and outside production', () => {
    process.env.NODE_ENV = 'production';
    process.env.DEMO_MODE = 'true';
    expect(isOtpExposed()).toBe(true);
    process.env.NODE_ENV = 'test';
    delete process.env.DEMO_MODE;
    expect(isOtpExposed()).toBe(true);
  });

  it('production without DEMO_MODE: hides [OTP SIMULATOR] logs and returns 404 on GET /api/auth/otp/:target for email & recovery', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DEMO_MODE;
    process.env.JWT_SECRET = 'prod-demo-mode-test-secret-2026';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const email = 'prod.hidden@example.com';
    const regRes = await registerEmail(email);
    expect(regRes.status).toBe(201);

    expect(logSpy.mock.calls.some((c) => String(c[0]).includes('[OTP SIMULATOR]'))).toBe(false);
    const emailOtpRes = await request(app).get(`/api/auth/otp/${email}`);
    expect(emailOtpRes.status).toBe(404);

    // Seed verified user + phone to also verify recovery OTP stays hidden in production without DEMO_MODE
    await db
      .update(users)
      .set({ emailVerified: true, isVerified: true, phone: '0550444401', phoneVerified: true });

    const recReq = await request(app)
      .post('/api/auth/recover-password/request')
      .send({ phone: '0550444401' });
    expect(recReq.status).toBe(200);

    expect(logSpy.mock.calls.some((c) => String(c[0]).includes('[OTP SIMULATOR]'))).toBe(false);
    const recOtpRes = await request(app).get('/api/auth/otp/0550444401?purpose=recovery');
    expect(recOtpRes.status).toBe(404);
  });

  it('production with DEMO_MODE=true: logs [OTP SIMULATOR] and exposes GET /api/auth/otp/:target for email, verify_phone, and recovery', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DEMO_MODE = 'true';
    process.env.JWT_SECRET = 'prod-demo-mode-test-secret-2026';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const email = 'prod.demo@example.com';
    const regRes = await registerEmail(email);
    expect(regRes.status).toBe(201);

    const emailOtpRes = await request(app).get(`/api/auth/otp/${email}?purpose=register`);
    expect(emailOtpRes.status).toBe(200);
    expect(emailOtpRes.body.code).toMatch(/^\d{6}$/);
    expect(
      logSpy.mock.calls.some(
        (c) => String(c[0]).includes('[OTP SIMULATOR]') && String(c[0]).includes(emailOtpRes.body.code)
      )
    ).toBe(true);

    const verifyRes = await request(app)
      .post('/api/auth/verify-otp')
      .send({ email, code: emailOtpRes.body.code });
    expect(verifyRes.status).toBe(200);

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'secret123' });
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.token;

    // Optional phone verification under DEMO_MODE=true
    const phone = '0550444402';
    const sendPhoneRes = await request(app)
      .post('/api/auth/phone/send-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ phone });
    expect(sendPhoneRes.status).toBe(200);

    const verifyPhoneOtpRes = await request(app).get(`/api/auth/otp/${phone}?purpose=verify_phone`);
    expect(verifyPhoneOtpRes.status).toBe(200);
    expect(
      logSpy.mock.calls.some(
        (c) =>
          String(c[0]).includes('[OTP SIMULATOR]') &&
          String(c[0]).includes(verifyPhoneOtpRes.body.code)
      )
    ).toBe(true);

    const verifyPhoneDone = await request(app)
      .post('/api/auth/verify-phone')
      .set('Authorization', `Bearer ${token}`)
      .send({ phone, code: verifyPhoneOtpRes.body.code });
    expect(verifyPhoneDone.status).toBe(200);

    // Recovery OTP under DEMO_MODE=true
    const recReq = await request(app)
      .post('/api/auth/recover-password/request')
      .send({ phone });
    expect(recReq.status).toBe(200);

    const recOtpRes = await request(app).get(`/api/auth/otp/${phone}?purpose=recovery`);
    expect(recOtpRes.status).toBe(200);
    expect(
      logSpy.mock.calls.some(
        (c) => String(c[0]).includes('[OTP SIMULATOR]') && String(c[0]).includes(recOtpRes.body.code)
      )
    ).toBe(true);

    const recDone = await request(app).post('/api/auth/recover-password').send({
      phone,
      code: recOtpRes.body.code,
      newPassword: 'newsecret456',
    });
    expect(recDone.status).toBe(200);
  });
});
