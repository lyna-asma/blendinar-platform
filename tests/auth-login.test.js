import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { app } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import {
  users,
  wallets,
  otpCodes,
  transactions,
  paymentRequests,
  idempotencyKeys,
} from '../src/db/schema.js';
import { getJwtSecret } from '../src/middleware/auth.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';

describe('Task 19: Email-First Login, JWT Claims & Email Admin Seed', () => {
  const originalEnv = {
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PHONE: process.env.ADMIN_PHONE,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
    ADMIN_NAME: process.env.ADMIN_NAME,
  };

  const restoreEnv = () => {
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };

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

  afterEach(() => {
    restoreEnv();
  });

  afterAll(async () => {
    restoreEnv();
    await cleanDb();
    await pool.end();
  });

  describe('POST /api/auth/login', () => {
    it('returns 200 with token and user info (including email, phone: null) for valid verified email credentials', async () => {
      const password = 'Password123!';
      const passwordHash = await bcrypt.hash(password, 10);
      const [user] = await db
        .insert(users)
        .values({
          email: 'amira@example.com',
          phone: null,
          name: 'Amira Tourist',
          passwordHash,
          role: 'customer',
          isVerified: true,
          emailVerified: true,
          phoneVerified: false,
        })
        .returning();

      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: '  AMIRA@Example.COM ', password });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('token');
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user).toEqual({
        id: user.id,
        email: 'amira@example.com',
        phone: null,
        name: 'Amira Tourist',
        role: 'customer',
      });
      expect(res.body.user).not.toHaveProperty('passwordHash');
      expect(res.body.user).not.toHaveProperty('password');

      const decoded = jwt.verify(res.body.token, getJwtSecret());
      expect(decoded.id).toBe(user.id);
      expect(decoded.email).toBe('amira@example.com');
      expect(decoded.phone).toBeNull();
      expect(decoded.name).toBe('Amira Tourist');
      expect(decoded.role).toBe('customer');
      expect(decoded.exp).toBeDefined();
    });

    it('returns 400 when email is missing/blank/non-string or password is missing/empty, and does NOT fall back to phone when email is supplied', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      await db.insert(users).values({
        email: 'existing@example.com',
        phone: '0551234567',
        name: 'Existing User',
        passwordHash,
        role: 'customer',
        isVerified: true,
        emailVerified: true,
      });

      const r1 = await request(app).post('/api/auth/login').send({ email: 'existing@example.com' });
      const r2 = await request(app).post('/api/auth/login').send({ password: 'Password123!' });
      const r3 = await request(app).post('/api/auth/login').send({ email: '   ', password: 'Password123!' });
      const r4 = await request(app).post('/api/auth/login').send({ email: 123, password: 'Password123!' });
      const r5 = await request(app)
        .post('/api/auth/login')
        .send({ email: '', phone: '0551234567', password: 'Password123!' });

      expect([r1.status, r2.status, r3.status, r4.status, r5.status]).toEqual([
        400, 400, 400, 400, 400,
      ]);

      // Supplied wrong email must NOT fall back to matching phone
      const noFallback = await request(app)
        .post('/api/auth/login')
        .send({ email: 'wrong@example.com', phone: '0551234567', password: 'Password123!' });
      expect(noFallback.status).toBe(401);
    });

    it('preserves legacy phone login strictly when email === undefined', async () => {
      const password = 'Password123!';
      const passwordHash = await bcrypt.hash(password, 10);
      await db.insert(users).values({
        email: 'legacy@blendinar.local',
        phone: '0551234567',
        name: 'Legacy User',
        passwordHash,
        role: 'customer',
        isVerified: true,
        emailVerified: true,
      });

      const res = await request(app)
        .post('/api/auth/login')
        .send({ phone: '0551234567', password });
      expect(res.status).toBe(200);
      expect(res.body.user.email).toBe('legacy@blendinar.local');
      expect(res.body.user.phone).toBe('0551234567');
    });

    it('returns 401 with identical generic message for unknown email and wrong password', async () => {
      const passwordHash = await bcrypt.hash('CorrectPassword123!', 10);
      await db.insert(users).values({
        email: 'user@example.com',
        name: 'Existing User',
        passwordHash,
        role: 'customer',
        isVerified: true,
        emailVerified: true,
      });

      const unknownRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'nobody@example.com', password: 'AnyPassword123!' });
      const wrongPassRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'user@example.com', password: 'WrongPassword!' });

      expect(unknownRes.status).toBe(401);
      expect(wrongPassRes.status).toBe(401);
      expect(unknownRes.body).toEqual(wrongPassRes.body);
    });

    it('returns 403 Forbidden when emailVerified or isVerified is false', async () => {
      const password = 'Password123!';
      const passwordHash = await bcrypt.hash(password, 10);
      await db.insert(users).values({
        email: 'unverified@example.com',
        name: 'Unverified User',
        passwordHash,
        role: 'customer',
        isVerified: false,
        emailVerified: false,
      });

      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'unverified@example.com', password });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/not verified/i);
    });

    it('allows verified merchant, agent, and admin accounts to log in via email', async () => {
      const password = 'Password123!';
      const passwordHash = await bcrypt.hash(password, 10);

      for (const role of ['merchant', 'agent', 'admin']) {
        const email = `${role}@example.com`;
        await db.insert(users).values({
          email,
          name: `${role} Account`,
          passwordHash,
          role,
          isVerified: true,
          emailVerified: true,
        });

        const res = await request(app).post('/api/auth/login').send({ email, password });
        expect(res.status).toBe(200);
        expect(res.body.user.role).toBe(role);
        expect(res.body.user.email).toBe(email);
        const decoded = jwt.verify(res.body.token, getJwtSecret());
        expect(decoded.role).toBe(role);
        expect(decoded.email).toBe(email);
      }
    });

    it('supports email-first seedAdmin() idempotently and allows admin login without phone', async () => {
      process.env.ADMIN_EMAIL = '  Admin.Ops@Blendinar.Local ';
      delete process.env.ADMIN_PHONE;
      process.env.ADMIN_PASSWORD = 'StrongAdminPassword!123';
      process.env.ADMIN_NAME = 'Ops Admin';

      const first = await seedAdmin();
      expect(first.email).toBe('admin.ops@blendinar.local');
      expect(first.phone).toBeNull();
      expect(first.role).toBe('admin');
      expect(first.emailVerified).toBe(true);
      expect(first.isVerified).toBe(true);
      expect(first.phoneVerified).toBe(false);

      const second = await seedAdmin();
      expect(second.id).toBe(first.id);

      const loginRes = await request(app).post('/api/auth/login').send({
        email: 'admin.ops@blendinar.local',
        password: 'StrongAdminPassword!123',
      });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.user).toMatchObject({
        id: first.id,
        email: 'admin.ops@blendinar.local',
        phone: null,
        role: 'admin',
      });
    });
  });
});
