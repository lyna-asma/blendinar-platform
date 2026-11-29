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
  transactions,
  accountStatusAudits,
} from '../src/db/schema.js';
import { seedAdmin } from '../src/scripts/seed-admin.js';
import { generateToken } from '../src/middleware/auth.js';

describe('Agent Cash Hand-In Submission & Admin Hand-In Confirmation (Task 25, Option B Release)', () => {
  let adminToken;
  let agentId;
  let agentToken;
  let amiraUser;
  let amiraToken;
  let karimUser;

  const cleanDb = async () => {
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

    // Part 1 (digital value = confirmed hand-ins) & Part 2 (cash custody = pending + confirmed)
    expect(cSpend).toBe(hConfirmed);
    expect(aCollectedValid).toBe(tPending + hConfirmed);
  }

  beforeAll(async () => {
    await cleanDb();
  });

  beforeEach(async () => {
    await cleanDb();

    const adminUser = await seedAdmin({
      email: 'admin.task25@blendinar.local',
      password: 'AdminPassword123!',
      name: 'Task25 Admin',
    });
    adminToken = generateToken({
      id: adminUser.id,
      email: adminUser.email,
      phone: null,
      name: adminUser.name,
      role: 'admin',
    });

    const officeRes = await request(app)
      .post('/api/admin/offices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Algiers Center Partner Point',
        address: '12 Rue Didouche Mourad',
        openingHours: '09:00-17:00',
        contactInfo: '021000111',
      });

    const agentRes = await request(app)
      .post('/api/admin/agents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'ag014.task25@blendinar.local',
        name: 'Partner Agent',
        password: 'Password123!',
        agentType: 'fixed_office',
        officeId: officeRes.body.office.id,
        verificationCode: 'AG-014',
      });
    agentId = agentRes.body.agent.id;
    agentToken = generateToken({
      id: agentId,
      email: 'ag014.task25@blendinar.local',
      phone: null,
      name: 'Partner Agent',
      role: 'agent',
    });

    [amiraUser] = await db
      .insert(users)
      .values({
        email: 'amira.t25@example.com',
        name: 'Amira',
        passwordHash: 'hash',
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    await db.insert(wallets).values({ userId: amiraUser.id, balance: 0 });
    await db.insert(passportVerifications).values({
      userId: amiraUser.id,
      passportHash: 'hash-amira-t25',
      maskedHint: 'P8*****01',
      issuingCountry: 'FRA',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: agentId,
      verifiedAt: new Date(),
    });
    amiraToken = generateToken({
      id: amiraUser.id,
      email: amiraUser.email,
      phone: null,
      name: amiraUser.name,
      role: 'customer',
    });

    [karimUser] = await db
      .insert(users)
      .values({
        email: 'karim.t25@example.com',
        name: 'Karim',
        passwordHash: 'hash',
        role: 'customer',
        emailVerified: true,
        isVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      })
      .returning();
    await db.insert(wallets).values({ userId: karimUser.id, balance: 0 });
    await db.insert(passportVerifications).values({
      userId: karimUser.id,
      passportHash: 'hash-karim-t25',
      maskedHint: 'P8*****02',
      issuingCountry: 'TUN',
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      verificationStatus: 'verified',
      verifiedByAgentId: agentId,
      verifiedAt: new Date(),
    });
  });

  afterAll(async () => {
    await cleanDb();
    await pool.end();
  });

  it('Scenario 4: releases multi-customer pending top-ups to Spendable Balance on Admin confirmation and preserves conservation', async () => {
    await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: amiraUser.id, amountDinars: 5000 });

    await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: karimUser.id, amountDinars: 10000 });

    await assertTwoPartConservation();

    // Agent submits hand-in batch
    const submitRes = await request(app)
      .post('/api/agent/hand-ins')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ notes: 'End of shift hand-in' });

    expect(submitRes.status).toBe(201);
    expect(submitRes.body.handIn).toMatchObject({
      agentId,
      expectedAmountDinars: 15000,
      expectedAmountCentimes: 1500000,
      status: 'submitted',
    });
    const handInId = submitRes.body.handIn.id;

    // Non-admin cannot confirm hand-in (403)
    const agentConfirm = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/confirm`)
      .set('Authorization', `Bearer ${agentToken}`)
      .send({});
    expect(agentConfirm.status).toBe(403);

    const custConfirm = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/confirm`)
      .set('Authorization', `Bearer ${amiraToken}`)
      .send({});
    expect(custConfirm.status).toBe(403);

    // Admin confirms hand-in
    const confirmRes = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ receivedAmountDinars: 15000 });

    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.handIn).toMatchObject({
      id: handInId,
      status: 'confirmed',
      confirmedAmountDinars: 15000,
    });
    expect(confirmRes.body.releasedTopUpsCount).toBe(2);
    expect(confirmRes.body.agentExposure.currentExposureDinars).toBe(0);

    // Amira's balance is now 5,000 DZD spendable and 0 pending
    const amiraBal = await request(app)
      .get('/api/customer/balance?detailed=true')
      .set('Authorization', `Bearer ${amiraToken}`);
    expect(amiraBal.status).toBe(200);
    expect(amiraBal.body).toMatchObject({
      balanceDinars: 5000,
      spendableBalanceDinars: 5000,
      pendingTopUpsDinars: 0,
    });

    // Karim's wallet is 10,000 DZD
    const [karimWallet] = await db
      .select()
      .from(wallets)
      .where(eq(wallets.userId, karimUser.id));
    expect(karimWallet.balance).toBe(1000000);

    // Ledger rows appended
    const ledgerRows = await db.select().from(transactions);
    expect(ledgerRows.length).toBe(2);
    expect(ledgerRows.every((r) => r.type === 'top_up' && r.status === 'completed')).toBe(true);

    await assertTwoPartConservation();
  });

  it('concurrent Promise.all double Admin confirmation credits Spendable Balance once only', async () => {
    await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: amiraUser.id, amountDinars: 5000 });

    const submitRes = await request(app)
      .post('/api/agent/hand-ins')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({});
    const handInId = submitRes.body.handIn.id;

    const results = await Promise.all([
      request(app)
        .post(`/api/admin/hand-ins/${handInId}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({}),
      request(app)
        .post(`/api/admin/hand-ins/${handInId}/confirm`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({}),
    ]);

    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const [amiraWallet] = await db
      .select()
      .from(wallets)
      .where(eq(wallets.userId, amiraUser.id));
    expect(amiraWallet.balance).toBe(500000);

    await assertTwoPartConservation();
  });

  it('rolls back completely on _testFailureAfterBalanceUpdate without crediting wallet or altering exposure', async () => {
    await request(app)
      .post('/api/agent/top-ups')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ customerId: amiraUser.id, amountDinars: 5000 });

    const submitRes = await request(app)
      .post('/api/agent/hand-ins')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({});
    const handInId = submitRes.body.handIn.id;

    const failRes = await request(app)
      .post(`/api/admin/hand-ins/${handInId}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ _testFailureAfterBalanceUpdate: true });
    expect(failRes.status).toBe(500);

    const [amiraWallet] = await db
      .select()
      .from(wallets)
      .where(eq(wallets.userId, amiraUser.id));
    expect(amiraWallet.balance).toBe(0);

    const [handInRow] = await db
      .select()
      .from(cashHandIns)
      .where(eq(cashHandIns.id, handInId));
    expect(handInRow.status).toBe('submitted');

    const [profile] = await db
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.userId, agentId));
    expect(profile.currentExposureCentimes).toBe(500000);

    const ledgerRows = await db.select().from(transactions);
    expect(ledgerRows.length).toBe(0);

    await assertTwoPartConservation();
  });
});
