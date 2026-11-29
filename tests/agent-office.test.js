import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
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
import { MAX_SAFE_DINARS } from '../src/services/validation.js';
import {
  DEFAULT_FIXED_OFFICE_EXPOSURE_LIMIT_DINARS,
  DEFAULT_INDIVIDUAL_AGENT_EXPOSURE_LIMIT_DINARS,
} from '../src/services/agent.js';

describe('Employee Agent Role, Fixed Offices vs. Individual Agents & Exposure Limits (Task 22, O-04)', () => {
  let adminUser;
  let adminToken;
  let customerUser;
  let customerToken;
  let merchantUser;
  let merchantToken;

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

    adminUser = await seedAdmin({
      email: 'admin.task22@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task22 Admin',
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
        email: 'customer.task22@example.com',
        name: 'Task22 Customer',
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

    [merchantUser] = await db
      .insert(users)
      .values({
        email: 'merchant.task22@example.com',
        name: 'Task22 Merchant',
        passwordHash: 'hash',
        role: 'merchant',
        emailVerified: true,
        isVerified: true,
      })
      .returning();
    await db.insert(wallets).values({ userId: merchantUser.id, balance: 0 });
    merchantToken = generateToken({
      id: merchantUser.id,
      email: merchantUser.email,
      phone: null,
      name: merchantUser.name,
      role: 'merchant',
    });
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  describe('4-Role RBAC & Self-Registration Guard', () => {
    it('rejects self-registration with role=agent or role=admin with 403', async () => {
      const agentRes = await request(app).post('/api/auth/register').send({
        email: 'rogue.agent@example.com',
        name: 'Rogue Agent',
        password: 'Password123!',
        role: 'agent',
      });
      expect(agentRes.status).toBe(403);
      expect(agentRes.body.error).toMatch(/cannot be self-registered/i);

      const adminRes = await request(app).post('/api/auth/register').send({
        email: 'rogue.admin@example.com',
        name: 'Rogue Admin',
        password: 'Password123!',
        role: 'admin',
      });
      expect(adminRes.status).toBe(403);
    });

    it('enforces 401/403 across /api/admin/offices, /api/admin/agents, and /api/agent/profile', async () => {
      const unauthOffice = await request(app).post('/api/admin/offices').send({});
      expect(unauthOffice.status).toBe(401);

      const custOffice = await request(app)
        .post('/api/admin/offices')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({});
      expect(custOffice.status).toBe(403);

      const merchAgent = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${merchantToken}`)
        .send({});
      expect(merchAgent.status).toBe(403);

      const custAgentProfile = await request(app)
        .get('/api/agent/profile')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(custAgentProfile.status).toBe(403);

      const merchAgentProfile = await request(app)
        .get('/api/agent/profile')
        .set('Authorization', `Bearer ${merchantToken}`);
      expect(merchAgentProfile.status).toBe(403);
    });
  });

  describe('Fixed-Location Offices & Employee Agent Onboarding (O-04)', () => {
    it('creates a Fixed-Location Office (250k cap) and onboards a fixed_office agent with 0 exposure and no wallet', async () => {
      const officeRes = await request(app)
        .post('/api/admin/offices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Algiers Center Partner Point',
          address: '12 Rue Didouche Mourad, Algiers',
          city: 'Algiers',
          openingHours: 'Sun-Thu 09:00-17:00',
          contactInfo: '021000111',
        });

      expect(officeRes.status).toBe(201);
      expect(officeRes.body.office).toMatchObject({
        name: 'Algiers Center Partner Point',
        cashExposureLimitDinars: DEFAULT_FIXED_OFFICE_EXPOSURE_LIMIT_DINARS,
        cashExposureLimitCentimes: 25000000,
        refundPettyFloatDinars: 0,
        active: true,
      });

      const officeId = officeRes.body.office.id;

      const agentRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'agent.office@blendinar.local',
          name: 'Yasmine Office Agent',
          password: 'AgentPassword123!',
          agentType: 'fixed_office',
          officeId,
          verificationCode: 'ag-014',
        });

      expect(agentRes.status).toBe(201);
      expect(agentRes.body.agent).toMatchObject({
        email: 'agent.office@blendinar.local',
        role: 'agent',
        agentType: 'fixed_office',
        officeId,
        verificationCode: 'AG-014',
        cashExposureLimitDinars: 250000,
        cashExposureLimitCentimes: 25000000,
        currentExposureDinars: 0,
        currentExposureCentimes: 0,
        remainingExposureDinars: 250000,
        isPrepaidFloat: false,
        active: true,
      });

      const agentId = agentRes.body.agent.id;

      // Verify NO spendable wallet row was created for the agent
      const agentWallets = await db.select().from(wallets).where(eq(wallets.userId, agentId));
      expect(agentWallets.length).toBe(0);

      // Verify agent can log in via email + password and view their profile
      const loginRes = await request(app).post('/api/auth/login').send({
        email: 'agent.office@blendinar.local',
        password: 'AgentPassword123!',
      });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.user.role).toBe('agent');

      const agentToken = loginRes.body.token;

      // Agent can access /api/agent/profile, but is blocked from customer, merchant, and admin routes
      const profileRes = await request(app)
        .get('/api/agent/profile')
        .set('Authorization', `Bearer ${agentToken}`);
      expect(profileRes.status).toBe(200);
      expect(profileRes.body.agent.verificationCode).toBe('AG-014');
      expect(profileRes.body.agent.isPrepaidFloat).toBe(false);
      expect(profileRes.body.agent.office.name).toBe('Algiers Center Partner Point');

      const custRoute = await request(app)
        .get('/api/customer/balance')
        .set('Authorization', `Bearer ${agentToken}`);
      expect(custRoute.status).toBe(403);

      const merchRoute = await request(app)
        .post('/api/merchant/payment-requests')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({ amountDinars: 1000 });
      expect(merchRoute.status).toBe(403);

      const adminRoute = await request(app)
        .get('/api/admin/agents')
        .set('Authorization', `Bearer ${agentToken}`);
      expect(adminRoute.status).toBe(403);
    });

    it('onboards an individual agent with default 50,000 DZD exposure limit and no office', async () => {
      const agentRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'agent.field@blendinar.local',
          name: 'Karim Field Agent',
          password: 'FieldPassword123!',
          agentType: 'individual',
          verificationCode: 'AG-099',
          areaOrAddress: 'Oran Downtown',
          openingHours: 'By appointment 10:00-18:00',
          contactInfo: '0550998877',
        });

      expect(agentRes.status).toBe(201);
      expect(agentRes.body.agent).toMatchObject({
        role: 'agent',
        agentType: 'individual',
        officeId: null,
        office: null,
        verificationCode: 'AG-099',
        cashExposureLimitDinars: DEFAULT_INDIVIDUAL_AGENT_EXPOSURE_LIMIT_DINARS,
        cashExposureLimitCentimes: 5000000,
        currentExposureDinars: 0,
        isPrepaidFloat: false,
      });

      const listRes = await request(app)
        .get('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.agents.length).toBe(1);
    });

    it('rejects duplicate verificationCode, invalid office assignment, and invalid exposure limits', async () => {
      const officeRes = await request(app)
        .post('/api/admin/offices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Inactive Office',
          address: '10 Rue Test',
          openingHours: '09:00-17:00',
          contactInfo: '021000222',
          active: false,
        });
      const inactiveOfficeId = officeRes.body.office.id;

      // Inactive office rejected
      const inactiveRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'a1@blendinar.local',
          name: 'Agent 1',
          password: 'Password123!',
          agentType: 'fixed_office',
          officeId: inactiveOfficeId,
          verificationCode: 'AG-100',
        });
      expect(inactiveRes.status).toBe(400);

      // Individual with officeId rejected
      const indivWithOffice = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'a2@blendinar.local',
          name: 'Agent 2',
          password: 'Password123!',
          agentType: 'individual',
          officeId: inactiveOfficeId,
          verificationCode: 'AG-101',
          areaOrAddress: 'Oran',
          openingHours: '09:00-17:00',
          contactInfo: '0550112233',
        });
      expect(indivWithOffice.status).toBe(400);

      // Overflow exposure limit rejected
      const overflowRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'a3@blendinar.local',
          name: 'Agent 3',
          password: 'Password123!',
          agentType: 'individual',
          verificationCode: 'AG-102',
          areaOrAddress: 'Oran',
          openingHours: '09:00-17:00',
          contactInfo: '0550112233',
          cashExposureLimitDinars: MAX_SAFE_DINARS + 1,
        });
      expect(overflowRes.status).toBe(400);

      // Create valid agent then test duplicate verificationCode
      const validRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'a4@blendinar.local',
          name: 'Agent 4',
          password: 'Password123!',
          agentType: 'individual',
          verificationCode: 'AG-DUP',
          areaOrAddress: 'Algiers',
          openingHours: '09:00-17:00',
          contactInfo: '0550112244',
        });
      expect(validRes.status).toBe(201);

      const dupCodeRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'a5@blendinar.local',
          name: 'Agent 5',
          password: 'Password123!',
          agentType: 'individual',
          verificationCode: 'ag-dup',
          areaOrAddress: 'Algiers',
          openingHours: '09:00-17:00',
          contactInfo: '0550112255',
        });
      expect(dupCodeRes.status).toBe(409);
    });
  });

  describe('Status Toggle & Live Suspension Enforcement', () => {
    it('allows admin to update office/agent active status and exposure limits, and blocks suspended agents', async () => {
      const agentRes = await request(app)
        .post('/api/admin/agents')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email: 'toggle.agent@blendinar.local',
          name: 'Toggle Agent',
          password: 'Password123!',
          agentType: 'individual',
          verificationCode: 'AG-TOGGLE',
          areaOrAddress: 'Constantine',
          openingHours: '09:00-17:00',
          contactInfo: '0550334455',
        });
      const agentId = agentRes.body.agent.id;

      const patchRes = await request(app)
        .patch(`/api/admin/agents/${agentId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ active: false, cashExposureLimitDinars: 75000 });
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.agent.active).toBe(false);
      expect(patchRes.body.agent.cashExposureLimitDinars).toBe(75000);

      // Login as agent then suspend via Admin
      const loginRes = await request(app).post('/api/auth/login').send({
        email: 'toggle.agent@blendinar.local',
        password: 'Password123!',
      });
      const agentToken = loginRes.body.token;

      const suspendRes = await request(app)
        .post(`/api/admin/users/${agentId}/suspend`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Audit review' });
      expect(suspendRes.status).toBe(200);

      const blockedProfile = await request(app)
        .get('/api/agent/profile')
        .set('Authorization', `Bearer ${agentToken}`);
      expect(blockedProfile.status).toBe(403);
      expect(blockedProfile.body.error).toBe('Account suspended');
    });
  });
});
