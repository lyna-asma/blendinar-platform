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
  passportVerifications,
  platformConfig,
  topUps,
  cashHandIns,
  shortageAudits,
  riskFlags,
  transactions,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';

describe('Hand-In Cash Shortages (shortage_hold), Discrepancy Audits & Risk Flags (Task 26, O-05)', () => {
  let adminToken;
  let agentId;
  let agentToken;
  let c1;
  let c2;
  let c3;

  const cleanDb = async () => {
    await db.delete(riskFlags);
    await db.delete(shortageAudits);
    await db.delete(transactions);
    await db.delete(topUps);
    await db.delete(cashHandIns);
    await db.delete(platformConfig);
    await db.delete(accountStatusAudits);
    await db.delete(passportVerifications);
    await db.delete(agentProfiles);
    await db.delete(offices);
    await db.delete(wallets);
    await db.delete(otpCodes);
    await db.delete(users);
  };

  async function assertTwoPartConservation() {
    const allWallets = await db.select().from(wallets);
    const cSpend = allWallets.reduce((sum, w) => sum + Number(w.balance), 0);

    const allTopUps = await db.select().from(topUps);
    let tPending = 0;
    let hConfirmed = 0;
    let aCollectedValid = 0;
    for (const tu of allTopUps) {
      if (tu.status === 'voided') continue;
      aCollectedValid += Number(tu.amountCentimes);
      if (tu.status === 'confirmed') {
        hConfirmed += Number(tu.amountCentimes);
      } else if (['pending_hand_in', 'shortage_hold', 'disputed'].includes(tu.status)) {
        tPending += Number(tu.amountCentimes);
      }
    }

    expect(cSpend).toBe(hConfirmed);
    expect(aCollectedValid).toBe(tPending + hConfirmed);
  }

  async function createVerifiedCustomer(email, name, passportHash) {
    const [u] = await db
      .insert(users)
      .values({
        email,
        name,
        passwordHash: 'hash',
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    await db.insert(wallets).values({ userId: u.id, balance: 0 });
    await db.insert(passportVerifications).values({
      userId: u.id,
      passportHash,
      maskedHint: 'P8*****99',
      issuingCountry: 'FRA',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: agentId,
      verifiedAt: new Date(),
    });
    return u;
  }

  beforeAll(async () => {
    await cleanDb();
  });

  beforeEach(async () => {
    await cleanDb();

    const adminUser = await seedAdmin({
      email: 'admin.task26@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task26 Admin',
    });
    adminToken = generateToken({
      id: adminUser.id,
      email: adminUser.email,
      phone: null,
      name: adminUser.name,
      role: 'admin',
    });

    const agentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag.short@blendinar.local',
        name: 'Field Agent',
        password: 'Password123!',
        agentType: 'individual',
        verificationCode: 'AG-SHORT',
        areaOrAddress: 'Algiers',
        openingHours: '09:00-17:00',
        contactInfo: '0550112233',
      });
    agentId = agentRes.body.agent.id;
    agentToken = generateToken({
      id: agentId,
      email: 'ag.short@blendinar.local',
      phone: null,
      name: 'Field Agent',
      role: 'agent',
    });

    c1 = await createVerifiedCustomer('c1.t26@example.com', 'C1', 'hash-c1-t26');
    c2 = await createVerifiedCustomer('c2.t26@example.com', 'C2', 'hash-c2-t26');
    c3 = await createVerifiedCustomer('c3.t26@example.com', 'C3', 'hash-c3-t26');
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  it('Scenario 5: places entire 15,000 DZD short batch into shortage_hold with 0 released, creates audit + informational risk flag, and reconciles explicitly', async () => {
    const t1 = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: c1.id, amountDinars: 5000 });
    const t2 = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: c2.id, amountDinars: 5000 });
    const t3 = await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: c3.id, amountDinars: 5000 });

    const tu1 = t1.body.topUp.id;
    const tu2 = t2.body.topUp.id;
    const tu3 = t3.body.topUp.id;

    const submitRes = await request(app)
      .post('/api/agent/hand-ins')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({});
    expect(submitRes.status).toBe(201);
    const handInId = submitRes.body.handIn.id;

    // Invalid received amounts rejected 400
    const negRes = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receivedAmountDinars: -100 });
    expect(negRes.status).toBe(400);

    const overRes = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receivedAmountDinars: 16000 });
    expect(overRes.status).toBe(400);

    // Admin enters 10,000 DZD received against 15,000 DZD expected -> shortage_hold
    const shortRes = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receivedAmountDinars: 10000, notes: 'Missing 5000 DZD envelope' });

    expect(shortRes.status).toBe(200);
    expect(shortRes.body.releasedTopUpsCount).toBe(0);
    expect(shortRes.body.totalReleasedDinars).toBe(0);
    expect(shortRes.body.handIn).toMatchObject({
      id: handInId,
      status: 'shortage_hold',
      expectedAmountDinars: 15000,
      confirmedAmountDinars: 10000,
      shortageAmountDinars: 5000,
    });
    expect(shortRes.body.riskFlag).toMatchObject({
      flagType: 'cash_shortage',
      informationalOnly: true,
    });

    // Zero Dinars released to any customer; all 3 top-ups are in shortage_hold
    const allWallets = await db.select().from(wallets);
    expect(allWallets.every((w) => w.balance === 0)).toBe(true);

    const heldTopUps = await db.select().from(topUps).where(eq(topUps.handInId, handInId));
    expect(heldTopUps.every((tu) => tu.status === 'shortage_hold')).toBe(true);

    // Agent is NOT auto-suspended (informational flags only)
    const [agentUser] = await db.select().from(users).where(eq(users.id, agentId));
    expect(agentUser.status).toBe('active');

    await assertTwoPartConservation();

    // Admin cannot reconcile more than receivedAmountDinars (15,000 > 10,000 -> 400)
    const overReconcile = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/reconcile-shortage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirmedTopUpIds: [tu1, tu2, tu3] });
    expect(overReconcile.status).toBe(400);

    // Admin explicitly reconciles tu1 & tu2 (10,000 DZD) and leaves tu3 as disputed
    const reconcileRes = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/reconcile-shortage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        confirmedTopUpIds: [tu1, tu2],
        notes: 'C1 & C2 receipts verified against counted cash; C3 under investigation',
      });
    expect(reconcileRes.status).toBe(200);
    expect(reconcileRes.body).toMatchObject({
      confirmedTopUpsCount: 2,
      disputedTopUpsCount: 1,
      totalReleasedDinars: 10000,
    });
    expect(reconcileRes.body.handIn.status).toBe('reconciled');

    const [w1] = await db.select().from(wallets).where(eq(wallets.userId, c1.id));
    const [w2] = await db.select().from(wallets).where(eq(wallets.userId, c2.id));
    const [w3] = await db.select().from(wallets).where(eq(wallets.userId, c3.id));
    expect(w1.balance).toBe(500000);
    expect(w2.balance).toBe(500000);
    expect(w3.balance).toBe(0);

    const auditsRes = await request(app)
      .get(`/api/admin/shortage-audits?handInId=${handInId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditsRes.status).toBe(200);
    expect(auditsRes.body.audits.length).toBe(2);

    await assertTwoPartConservation();
  });

  it('emits informational 80% high_exposure risk flag without banning and enforces Admin-only RBAC on risk-flags', async () => {
    // Individual agent cap = 50,000 DZD. Recording 2 x 20,000 = 40,000 DZD (80%) triggers high_exposure flag
    await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: c1.id, amountDinars: 20000 });
    await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: c2.id, amountDinars: 20000 });

    const nonAdminFlags = await request(app)
      .get('/api/admin/risk-flags')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(nonAdminFlags.status).toBe(403);

    const flagsRes = await request(app)
      .get('/api/admin/risk-flags?flagType=high_exposure')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(flagsRes.status).toBe(200);
    expect(flagsRes.body.riskFlags.length).toBe(1);
    expect(flagsRes.body.riskFlags[0].informationalOnly).toBe(true);

    const ackRes = await request(app)
      .post(`/api/admin/risk-flags/${flagsRes.body.riskFlags[0].id}/acknowledge`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.riskFlag.acknowledged).toBe(true);
  });
});
