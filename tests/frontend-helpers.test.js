import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { app } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import {
  users,
  wallets,
  otpCodes,
  offices,
  agentProfiles,
  passportVerifications,
  refundRequests,
  userNotifications,
  accountStatusAudits,
} from '../src/db/schema.js';
import { generateToken } from '../src/middleware/auth.js';

describe('Frontend Helper Endpoints (Users, Pending KYC, Agent Refunds, Notification Read)', () => {
  const PASSWORD = 'Password123!';
  let admin;
  let fixedOffice;
  let otherOffice;
  let fixedAgent;
  let indivAgent;
  let customerA;
  let customerB;
  let merchant;

  const cleanDb = async () => {
    await db.delete(userNotifications);
    await db.delete(refundRequests);
    await db.delete(passportVerifications);
    await db.delete(accountStatusAudits);
    await db.delete(agentProfiles);
    await db.delete(offices);
    await db.delete(wallets);
    await db.delete(otpCodes);
    await db.delete(users);
  };

  let seq = 0;
  async function createUser({ name, role = 'customer', email, kycStatus = 'unverified_passport', passportVerified = false, status = 'active' }) {
    seq += 1;
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    const [user] = await db
      .insert(users)
      .values({
        name,
        email: email ?? `fh${seq}-${Date.now()}@example.test`,
        passwordHash,
        role,
        status,
        isVerified: true,
        emailVerified: true,
        kycStatus,
        passportVerified,
      })
      .returning();
    await db.insert(wallets).values({ userId: user.id, balance: 0, lockedRefundBalance: 0 });
    const token = generateToken({
      id: user.id,
      email: user.email,
      phone: user.phone ?? null,
      name: user.name,
      role: user.role,
    });
    return { user, token };
  }

  beforeAll(cleanDb);
  beforeEach(async () => {
    await cleanDb();
    admin = await createUser({ name: 'Admin', role: 'admin', email: 'admin.fh@example.test' });
    customerA = await createUser({
      name: 'Amira Precheck',
      email: 'amira.fh@example.test',
      kycStatus: 'prechecked_pending_agent',
      passportVerified: false,
    });
    customerB = await createUser({
      name: 'Tariq Verified',
      email: 'tariq.fh@example.test',
      kycStatus: 'verified',
      passportVerified: true,
    });
    merchant = await createUser({
      name: 'Sahara Shop',
      role: 'merchant',
      email: 'sahara.fh@example.test',
    });

    [fixedOffice] = await db
      .insert(offices)
      .values({
        name: 'Algiers Center Office',
        address: '12 Didouche Mourad',
        city: 'Algiers',
        openingHours: '09:00-17:00',
        contactInfo: '021000111',
        refundPettyFloatBalance: 5000000,
      })
      .returning();
    [otherOffice] = await db
      .insert(offices)
      .values({
        name: 'Oran West Office',
        address: '5 Front de Mer',
        city: 'Oran',
        openingHours: '09:00-17:00',
        contactInfo: '041000222',
        refundPettyFloatBalance: 5000000,
      })
      .returning();

    fixedAgent = await createUser({ name: 'Office Agent', role: 'agent', email: 'ag.office@example.test' });
    await db.insert(agentProfiles).values({
      userId: fixedAgent.user.id,
      agentType: 'fixed_office',
      officeId: fixedOffice.id,
      verificationCode: 'AG-FH1',
      areaOrAddress: fixedOffice.address,
      openingHours: fixedOffice.openingHours,
      contactInfo: fixedOffice.contactInfo,
      cashExposureLimitCentimes: 25000000,
      active: true,
    });

    indivAgent = await createUser({ name: 'Field Agent', role: 'agent', email: 'ag.field@example.test' });
    await db.insert(agentProfiles).values({
      userId: indivAgent.user.id,
      agentType: 'individual',
      officeId: null,
      verificationCode: 'AG-FH2',
      areaOrAddress: 'Algiers Downtown',
      openingHours: '10:00-18:00',
      contactInfo: '0550123456',
      cashExposureLimitCentimes: 5000000,
      active: true,
    });
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  it('GET /api/admin/users lists/filters safe user records and enforces admin RBAC', async () => {
    expect((await request(app).get('/api/admin/users')).status).toBe(401);
    expect(
      (await request(app).get('/api/admin/users').set('Authorization', `Bearer ${customerA.token}`)).status
    ).toBe(403);
    expect(
      (await request(app).get('/api/admin/users').set('Authorization', `Bearer ${fixedAgent.token}`)).status
    ).toBe(403);
    expect(
      (await request(app).get('/api/admin/users').set('Authorization', `Bearer ${merchant.token}`)).status
    ).toBe(403);

    const allRes = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(allRes.status).toBe(200);
    expect(allRes.body.users.length).toBe(6);
    for (const u of allRes.body.users) {
      expect(u).not.toHaveProperty('passwordHash');
    }

    const filtered = await request(app)
      .get('/api/admin/users?role=customer&search=amira')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.users.map((u) => u.email)).toEqual(['amira.fh@example.test']);

    const badRole = await request(app)
      .get('/api/admin/users?role=superuser')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(badRole.status).toBe(400);
  });

  it('GET /api/agent/kyc/pending lists only prechecked_pending_agent masked summaries', async () => {
    await db.insert(passportVerifications).values([
      {
        userId: customerA.user.id,
        passportHash: 'a'.repeat(64),
        maskedHint: '****334',
        issuingCountry: 'FRA',
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        verificationStatus: 'prechecked_pending_agent',
      },
      {
        userId: customerB.user.id,
        passportHash: 'b'.repeat(64),
        maskedHint: '****999',
        issuingCountry: 'GBR',
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        verificationStatus: 'verified',
      },
    ]);

    expect(
      (await request(app).get('/api/agent/kyc/pending').set('Authorization', `Bearer ${customerA.token}`)).status
    ).toBe(403);

    const res = await request(app)
      .get('/api/agent/kyc/pending')
      .set('Authorization', `Bearer ${fixedAgent.token}`);
    expect(res.status).toBe(200);
    expect(res.body.pendingCustomers).toHaveLength(1);
    expect(res.body.pendingCustomers[0].email).toBe('amira.fh@example.test');
    expect(res.body.pendingCustomers[0].verification.maskedHint).toBe('****334');
    expect(res.body.pendingCustomers[0].verification).not.toHaveProperty('passportHash');
  });

  it('GET /api/agent/refunds scopes open refunds to the fixed office and returns empty for individual agents', async () => {
    await db.insert(refundRequests).values([
      {
        customerId: customerB.user.id,
        officeId: fixedOffice.id,
        amountCentimes: 300000,
        feeAmountCentimes: 0,
        pickupCode: 'RF-ALG001',
        cashSourceType: 'office_petty_float',
        status: 'locked_refund',
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      },
      {
        customerId: customerB.user.id,
        officeId: otherOffice.id,
        amountCentimes: 400000,
        feeAmountCentimes: 0,
        pickupCode: 'RF-ORN001',
        cashSourceType: 'office_petty_float',
        status: 'locked_refund',
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      },
    ]);

    const officeRes = await request(app)
      .get('/api/agent/refunds')
      .set('Authorization', `Bearer ${fixedAgent.token}`);
    expect(officeRes.status).toBe(200);
    expect(officeRes.body.officeId).toBe(fixedOffice.id);
    expect(officeRes.body.refunds.map((r) => r.pickupCode)).toEqual(['RF-ALG001']);

    const indivRes = await request(app)
      .get('/api/agent/refunds')
      .set('Authorization', `Bearer ${indivAgent.token}`);
    expect(indivRes.status).toBe(200);
    expect(indivRes.body.refunds).toEqual([]);
  });

  it('POST /api/customer/notifications/read marks customer notifications read safely', async () => {
    const [n1, n2] = await db
      .insert(userNotifications)
      .values([
        {
          userId: customerA.user.id,
          category: 'refund_locked',
          title: 'Refund locked',
          message: 'Locked 3,000 DZD',
          isRead: false,
        },
        {
          userId: customerA.user.id,
          category: 'refund_ready',
          title: 'Ready for pickup',
          message: 'Ready at Algiers Center Office',
          isRead: false,
        },
      ])
      .returning();

    const markOne = await request(app)
      .post('/api/customer/notifications/read')
      .set('Authorization', `Bearer ${customerA.token}`)
      .send({ notificationIds: [n1.id] });
    expect(markOne.status).toBe(200);
    expect(markOne.body.markedCount).toBe(1);

    const [row1] = await db.select().from(userNotifications).where(eq(userNotifications.id, n1.id));
    const [row2] = await db.select().from(userNotifications).where(eq(userNotifications.id, n2.id));
    expect(row1.isRead).toBe(true);
    expect(row2.isRead).toBe(false);

    const markAll = await request(app)
      .post('/api/customer/notifications/read')
      .set('Authorization', `Bearer ${customerA.token}`)
      .send({});
    expect(markAll.status).toBe(200);
    expect(markAll.body.markedCount).toBe(1);
  });
});
