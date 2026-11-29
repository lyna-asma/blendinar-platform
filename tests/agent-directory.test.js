import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { db, pool } from '../src/db/index.js';
import {
  users,
  wallets,
  otpCodes,
  agentProfiles,
  offices,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';

describe('Customer-Facing Agent & Office Directory and In-App Trust Verification (Task 23)', () => {
  let adminToken;
  let customerToken;
  let merchantToken;
  let activeOfficeId;
  let activeOfficeAgentId;
  let inactiveAgentId;
  let suspendedAgentId;

  const cleanDb = async () => {
    await db.delete(accountStatusAudits);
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
      email: 'admin.task23@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task23 Admin',
    });
    adminToken = generateToken({
      id: adminUser.id,
      email: adminUser.email,
      phone: null,
      name: adminUser.name,
      role: 'admin',
    });

    const [customerUser] = await db
      .insert(users)
      .values({
        email: 'amira.task23@example.com',
        name: 'Amira Tourist',
        passwordHash: 'hash',
        role: 'customer',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: customerUser.id, balance: 0 });
    customerToken = generateToken({
      id: customerUser.id,
      email: customerUser.email,
      phone: null,
      name: customerUser.name,
      role: 'customer',
    });

    const [merchantUser] = await db
      .insert(users)
      .values({
        email: 'merchant.task23@example.com',
        name: 'Task23 Merchant',
        passwordHash: 'hash',
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    merchantToken = generateToken({
      id: merchantUser.id,
      email: merchantUser.email,
      phone: null,
      name: merchantUser.name,
      role: 'merchant',
    });

    // Seed 1 active office + 1 active fixed_office agent + 1 active individual agent
    const officeRes = await request(app)
      .post('/api/admin/offices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Algiers Center Partner Point',
        address: '12 Rue Didouche Mourad',
        city: 'Algiers',
        openingHours: 'Sun-Thu 09:00-17:00',
        contactInfo: '021000111',
      });
    activeOfficeId = officeRes.body.office.id;

    const officeAgentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag014@blendinar.local',
        name: 'Yasmine Partner',
        password: 'Password123!',
        agentType: 'fixed_office',
        officeId: activeOfficeId,
        verificationCode: 'AG-014',
      });
    activeOfficeAgentId = officeAgentRes.body.agent.id;

    await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag020@blendinar.local',
        name: 'Karim Field',
        password: 'Password123!',
        agentType: 'individual',
        verificationCode: 'AG-020',
        areaOrAddress: 'Oran Downtown',
        openingHours: '10:00-18:00',
        contactInfo: '0550202020',
      });

    // Seed 1 deactivated agent and 1 suspended agent
    const inactiveRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'inactive.ag@blendinar.local',
        name: 'Inactive Agent',
        password: 'Password123!',
        agentType: 'individual',
        verificationCode: 'AG-INACT',
        areaOrAddress: 'Blida',
        openingHours: '09:00-17:00',
        contactInfo: '0550000001',
        active: false,
      });
    inactiveAgentId = inactiveRes.body.agent.id;

    const suspRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'susp.ag@blendinar.local',
        name: 'Suspended Agent',
        password: 'Password123!',
        agentType: 'individual',
        verificationCode: 'AG-SUSP',
        areaOrAddress: 'Annaba',
        openingHours: '09:00-17:00',
        contactInfo: '0550000002',
      });
    suspendedAgentId = suspRes.body.agent.id;

    await request(app)
      .post(`/api/admin/users/${suspendedAgentId}/suspend`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Compliance hold' });
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  it('requires authenticated customer role (401 unauthenticated, 403 non-customer)', async () => {
    const unauthDir = await request(app).get('/api/customer/agents/directory');
    expect(unauthDir.status).toBe(401);

    const unauthVerify = await request(app).get('/api/customer/agents/verify/AG-014');
    expect(unauthVerify.status).toBe(401);

    const merchDir = await request(app)
      .get('/api/customer/agents/directory')
      .set('Authorization', `Bearer ${merchantToken}`);
    expect(merchDir.status).toBe(403);
  });

  it('returns only active offices and active non-suspended agents without sensitive credentials or exposure limits', async () => {
    const res = await request(app)
      .get('/api/customer/agents/directory')
      .set('Authorization', `Bearer ${customerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.antiImpersonationNotice).toMatch(/screenshots/i);
    expect(res.body.offices.length).toBe(1);
    expect(res.body.offices[0].name).toBe('Algiers Center Partner Point');

    expect(res.body.agents.length).toBe(2);
    const codes = res.body.agents.map((a) => a.verificationCode);
    expect(codes).toEqual(['AG-014', 'AG-020']);
    expect(codes).not.toContain('AG-INACT');
    expect(codes).not.toContain('AG-SUSP');

    // Ensure PII/internal fields are never exposed
    for (const agent of res.body.agents) {
      expect(agent).not.toHaveProperty('email');
      expect(agent).not.toHaveProperty('passwordHash');
      expect(agent).not.toHaveProperty('cashExposureLimitCentimes');
      expect(agent).not.toHaveProperty('currentExposureCentimes');
    }
  });

  it('verifies active agent by code (case-insensitive) or ID and returns anti-screenshot notice', async () => {
    const byCode = await request(app)
      .get('/api/customer/agents/verify/ag-014')
      .set('Authorization', `Bearer ${customerToken}`);

    expect(byCode.status).toBe(200);
    expect(byCode.body).toMatchObject({
      valid: true,
      active: true,
      selectable: true,
      status: 'active',
    });
    expect(byCode.body.agent.displaySummary).toBe(
      'Active Fixed-Location Office Agent — Algiers Center Partner Point'
    );
    expect(byCode.body.antiImpersonationNotice).toMatch(/screenshots/i);

    const byId = await request(app)
      .get(`/api/customer/agents/verify/${activeOfficeAgentId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(byId.status).toBe(200);
    expect(byId.body.agent.verificationCode).toBe('AG-014');
  });

  it('flags deactivated, suspended, or inactive-office agents as invalid/unselectable and returns 404 for unknown codes', async () => {
    const inactiveRes = await request(app)
      .get('/api/customer/agents/verify/AG-INACT')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(inactiveRes.status).toBe(200);
    expect(inactiveRes.body).toMatchObject({
      valid: false,
      active: false,
      selectable: false,
      status: 'inactive',
    });

    const suspendedRes = await request(app)
      .get(`/api/customer/agents/verify/${suspendedAgentId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(suspendedRes.status).toBe(200);
    expect(suspendedRes.body).toMatchObject({
      valid: false,
      active: false,
      selectable: false,
      status: 'suspended',
    });

    // Deactivate the office -> its fixed_office agent becomes unselectable and excluded from directory
    await request(app)
      .patch(`/api/admin/offices/${activeOfficeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ active: false });

    const dirAfterOfficeOff = await request(app)
      .get('/api/customer/agents/directory')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(dirAfterOfficeOff.body.offices.length).toBe(0);
    expect(dirAfterOfficeOff.body.agents.map((a) => a.verificationCode)).toEqual(['AG-020']);

    const verifyAfterOfficeOff = await request(app)
      .get('/api/customer/agents/verify/AG-014')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(verifyAfterOfficeOff.status).toBe(200);
    expect(verifyAfterOfficeOff.body.valid).toBe(false);

    const unknownRes = await request(app)
      .get('/api/customer/agents/verify/AG-UNKNOWN')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(unknownRes.status).toBe(404);
  });
});
