import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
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
} from '../src/db/schema.js';
import { generateToken } from '../src/middleware/auth.js';
import {
  computeMrzCheckDigit,
  buildValidTd3Mrz,
  parseAndValidateTd3Mrz,
  checkMrzNameMatch,
  assertCustomerTopUpKycEligible,
} from '../src/services/passport-mrz.js';
import { isCustomerTopUpKycEligible } from '../src/services/kyc.js';

describe('Task 20: Pure ICAO TD3 2-Line Passport MRZ Parser Unit Tests', () => {
  it('computes ICAO 9303 check digits with [7, 3, 1] weights and rejects invalid characters', () => {
    expect(computeMrzCheckDigit('L898902C3')).toBe('6');
    expect(computeMrzCheckDigit('740812')).toBe('2');
    expect(computeMrzCheckDigit('120415')).toBe('9');
    expect(computeMrzCheckDigit('ZE184226B<<<<<')).toBe('1');
    expect(computeMrzCheckDigit('<<<<<<<<<<<<<<')).toBe('0');
    expect(computeMrzCheckDigit('L898902C3674081221204159ZE184226B<<<<<1')).toBe('0');
    expect(() => computeMrzCheckDigit('AB-12')).toThrow('Invalid MRZ character');
  });

  it('parses valid TD3 MRZ from { mrzLine1, mrzLine2 } and 2-line { mrz } with whitespace/case normalization', () => {
    const built = buildValidTd3Mrz({
      issuingCountry: 'DZA',
      surname: 'BENALI',
      givenNames: 'AMIRA ELODIE',
      passportNumber: 'A12345678',
      nationality: 'DZA',
      birthDate: '950514',
      sex: 'F',
      expiryDate: '320514',
      optionalData: '',
    });

    const parsedFromLines = parseAndValidateTd3Mrz({
      mrzLine1: `  ${built.mrzLine1.toLowerCase()}  `,
      mrzLine2: `  ${built.mrzLine2.toLowerCase()}  `,
    });

    const expectedHash = crypto
      .createHash('sha256')
      .update('DZA:A12345678')
      .digest('hex');

    expect(parsedFromLines.issuingCountry).toBe('DZA');
    expect(parsedFromLines.nationality).toBe('DZA');
    expect(parsedFromLines.passportHash).toBe(expectedHash);
    expect(parsedFromLines.maskedHint).toBe('A1*****78');
    expect(parsedFromLines.sex).toBe('F');
    expect(parsedFromLines.surname).toBe('BENALI');
    expect(parsedFromLines.givenNames).toBe('AMIRA ELODIE');
    expect(parsedFromLines.expiresAt.toISOString()).toBe('2032-05-14T23:59:59.999Z');
    expect(parsedFromLines.passportNumber).toBeUndefined();

    const parsedFromCombined = parseAndValidateTd3Mrz({
      mrz: `\n  ${built.mrzLine1}  \n  ${built.mrzLine2}  \n`,
    });
    expect(parsedFromCombined.passportHash).toBe(expectedHash);
    expect(parsedFromCombined.maskedHint).toBe('A1*****78');
  });

  it('computes maskedHint across short and standard passport numbers', () => {
    const makeHint = (passportNumber) =>
      parseAndValidateTd3Mrz(buildValidTd3Mrz({ passportNumber, expiryDate: '320101' })).maskedHint;

    expect(makeHint('A')).toBe('*');
    expect(makeHint('AB')).toBe('**');
    expect(makeHint('ABC')).toBe('*BC');
    expect(makeHint('ABCD')).toBe('**CD');
    expect(makeHint('ABCDE')).toBe('AB*DE');
    expect(makeHint('L898902C3')).toBe('L8*****C3');
  });

  it('rejects non-44-char lines, wrong line counts, and non-P document codes', () => {
    const built = buildValidTd3Mrz({ expiryDate: '320101' });

    expect(() => parseAndValidateTd3Mrz({ mrz: built.mrzLine1 })).toThrow(
      'Invalid MRZ format'
    );
    expect(() =>
      parseAndValidateTd3Mrz({ mrzLine1: built.mrzLine1.slice(0, 43), mrzLine2: built.mrzLine2 })
    ).toThrow('Invalid MRZ format');
    expect(() =>
      parseAndValidateTd3Mrz({
        mrzLine1: built.mrzLine1.replace('<', ' '),
        mrzLine2: built.mrzLine2,
      })
    ).toThrow('Invalid MRZ format');

    const nonPassportCases = ['ID', 'AC', 'P0', 'V<'];
    for (const docCode of nonPassportCases) {
      const badDoc = buildValidTd3Mrz({ documentCode: docCode, expiryDate: '320101' });
      expect(() => parseAndValidateTd3Mrz(badDoc)).toThrow(
        'Only passports are supported in v1'
      );
    }
  });

  it('rejects invalid check digits on document number, birth date, expiry date, optional field, and composite', () => {
    const built = buildValidTd3Mrz({
      optionalData: 'ZE184226B',
      expiryDate: '320101',
    });

    const flipChar = (str, index) => {
      const replacement = str[index] === '0' ? '1' : '0';
      return str.slice(0, index) + replacement + str.slice(index + 1);
    };

    // Document number check digit (index 9)
    expect(() =>
      parseAndValidateTd3Mrz({ mrzLine1: built.mrzLine1, mrzLine2: flipChar(built.mrzLine2, 9) })
    ).toThrow('Invalid MRZ check digit');

    // Birth date check digit (index 19)
    expect(() =>
      parseAndValidateTd3Mrz({ mrzLine1: built.mrzLine1, mrzLine2: flipChar(built.mrzLine2, 19) })
    ).toThrow('Invalid MRZ check digit');

    // Expiry date check digit (index 27)
    expect(() =>
      parseAndValidateTd3Mrz({ mrzLine1: built.mrzLine1, mrzLine2: flipChar(built.mrzLine2, 27) })
    ).toThrow('Invalid MRZ check digit');

    // Optional field check digit (index 42) - including '<' when optional data is non-empty
    expect(() =>
      parseAndValidateTd3Mrz({ mrzLine1: built.mrzLine1, mrzLine2: flipChar(built.mrzLine2, 42) })
    ).toThrow('Invalid MRZ check digit');
    expect(() =>
      parseAndValidateTd3Mrz({
        mrzLine1: built.mrzLine1,
        mrzLine2: built.mrzLine2.slice(0, 42) + '<' + built.mrzLine2[43],
      })
    ).toThrow('Invalid MRZ check digit');

    // Composite check digit (index 43)
    expect(() =>
      parseAndValidateTd3Mrz({ mrzLine1: built.mrzLine1, mrzLine2: flipChar(built.mrzLine2, 43) })
    ).toThrow('Invalid MRZ check digit');

    // Empty optional field accepts both '<' and '0' check digit
    const emptyOptFiller = buildValidTd3Mrz({
      optionalData: '',
      useFillerForEmptyOptionalCheck: true,
      expiryDate: '320101',
    });
    const emptyOptZero = buildValidTd3Mrz({
      optionalData: '',
      useFillerForEmptyOptionalCheck: false,
      expiryDate: '320101',
    });
    expect(parseAndValidateTd3Mrz(emptyOptFiller).issuingCountry).toBe('UTO');
    expect(parseAndValidateTd3Mrz(emptyOptZero).issuingCountry).toBe('UTO');
  });

  it('validates impossible calendar dates, century pivots, future birth dates, and expired passports', () => {
    const fixedNow = new Date('2026-06-15T12:00:00.000Z');

    // Feb 30 birth date
    const feb30Birth = buildValidTd3Mrz({ birthDate: '900230', expiryDate: '320101' });
    expect(() => parseAndValidateTd3Mrz(feb30Birth, { now: fixedNow })).toThrow(
      'Invalid passport birth date'
    );

    // Non-leap Feb 29 1900 vs leap 2000 (birth yy=00 -> 2000 <= currentYY 26)
    const leap2000 = buildValidTd3Mrz({ birthDate: '000229', expiryDate: '320101' });
    expect(parseAndValidateTd3Mrz(leap2000, { now: fixedNow }).birthDate.toISOString()).toBe(
      '2000-02-29T00:00:00.000Z'
    );

    const nonLeap2001 = buildValidTd3Mrz({ birthDate: '010229', expiryDate: '320101' });
    expect(() => parseAndValidateTd3Mrz(nonLeap2001, { now: fixedNow })).toThrow(
      'Invalid passport birth date'
    );

    // Future birth date in current century (260616 > 260615)
    const futureBirth = buildValidTd3Mrz({ birthDate: '260616', expiryDate: '320101' });
    expect(() => parseAndValidateTd3Mrz(futureBirth, { now: fixedNow })).toThrow(
      'Invalid passport birth date'
    );

    // Century pivot 27 -> 1927 (not 2027)
    const oldBirth = buildValidTd3Mrz({ birthDate: '270101', expiryDate: '320101' });
    expect(parseAndValidateTd3Mrz(oldBirth, { now: fixedNow }).birthDate.toISOString()).toBe(
      '1927-01-01T00:00:00.000Z'
    );

    // Impossible expiry date (Feb 30)
    const feb30Expiry = buildValidTd3Mrz({ birthDate: '900101', expiryDate: '300230' });
    expect(() => parseAndValidateTd3Mrz(feb30Expiry, { now: fixedNow })).toThrow(
      'Invalid passport expiry date'
    );

    // Expired passport
    const expired = buildValidTd3Mrz({ birthDate: '900101', expiryDate: '260614' });
    expect(() => parseAndValidateTd3Mrz(expired, { now: fixedNow })).toThrow(
      'Passport has expired'
    );

    // Expiry pivot 80 -> 1980 (expired)
    const pivot80 = buildValidTd3Mrz({ birthDate: '500101', expiryDate: '800101' });
    expect(() => parseAndValidateTd3Mrz(pivot80, { now: fixedNow })).toThrow(
      'Passport has expired'
    );
  });

  it('normalizes NFD accents and checks subset name token matching', () => {
    expect(checkMrzNameMatch('Amira Élodie Benali', 'BENALI<<AMIRA<ELODIE<<<<<<<<<<<<<<<<<<<')).toBe(
      true
    );
    expect(checkMrzNameMatch('Amira Benali', 'BENALI<<AMIRA<ZAHRA<<<<<<<<<<<<<<<<<<<<')).toBe(true);
    expect(checkMrzNameMatch('John Doe', 'BENALI<<AMIRA<<<<<<<<<<<<<<<<<<<<<<<<<<')).toBe(false);
    expect(checkMrzNameMatch('   ', 'BENALI<<AMIRA<<<<<<<<<<<<<<<<<<<<<<<<<<')).toBe(false);
    expect(checkMrzNameMatch('Amira Benali', '<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<')).toBe(
      false
    );
  });

  it('rejects empty or malformed issuingCountry, nationality, passportNumber, and sex even with valid check digits', () => {
    const valid = buildValidTd3Mrz({ expiryDate: '320101' });

    // Empty issuingCountry ('<<<')
    expect(() =>
      parseAndValidateTd3Mrz({
        mrzLine1: 'P<<<<' + valid.mrzLine1.slice(5),
        mrzLine2: valid.mrzLine2,
      })
    ).toThrow('Invalid passport issuing country');

    // Empty nationality ('<<<')
    expect(() =>
      parseAndValidateTd3Mrz({
        mrzLine1: valid.mrzLine1,
        mrzLine2: valid.mrzLine2.slice(0, 10) + '<<<' + valid.mrzLine2.slice(13),
      })
    ).toThrow('Invalid passport nationality');

    // Empty passportNumber ('<<<<<<<<<') with valid check digits
    const emptyDocMrz = buildValidTd3Mrz({ passportNumber: '', expiryDate: '320101' });
    expect(() => parseAndValidateTd3Mrz(emptyDocMrz)).toThrow('Invalid passport number');

    // Invalid sex code ('Z')
    const badSex = buildValidTd3Mrz({ sex: 'Z', expiryDate: '320101' });
    expect(() => parseAndValidateTd3Mrz(badSex)).toThrow('Invalid passport sex code');
  });
});

describe('Task 20: Two-Step Hybrid Passport KYC Real-DB Integration Tests', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalDemoMode = process.env.DEMO_MODE;
  const originalJwtSecret = process.env.JWT_SECRET;

  const cleanDb = async () => {
    await db.delete(idempotencyKeys);
    await db.delete(paymentRequests);
    await db.delete(transactions);
    await db.delete(wallets);
    await db.delete(otpCodes);
    await db.delete(passportVerifications);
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

  async function registerVerifiedCustomer({
    email,
    name = 'Amira Benali',
    password = 'Password123!',
    verifyEmail = true,
  }) {
    const regRes = await request(app).post('/api/auth/register').send({
      email,
      name,
      password,
      role: 'customer',
    });
    expect([200, 201]).toContain(regRes.status);
    const userId = regRes.body.user.id;

    if (!verifyEmail) {
      const token = generateToken({
        id: userId,
        email,
        phone: null,
        name,
        role: 'customer',
      });
      return { user: regRes.body.user, token, password };
    }

    const otpRes = await request(app).get(`/api/auth/otp/${email}?purpose=register`);
    expect(otpRes.status).toBe(200);

    const verifyRes = await request(app)
      .post('/api/auth/verify-otp')
      .send({ email, code: otpRes.body.code });
    expect(verifyRes.status).toBe(200);

    const loginRes = await request(app).post('/api/auth/login').send({ email, password });
    expect(loginRes.status).toBe(200);

    return {
      user: loginRes.body.user,
      token: loginRes.body.token,
      password,
    };
  }

  async function seedActor({
    email,
    phone = null,
    name,
    role,
    isVerified = true,
    emailVerified = true,
    initialBalance = 0,
  }) {
    const passwordHash = await bcrypt.hash('ActorSecret123!', 10);
    const [created] = await db
      .insert(users)
      .values({
        email,
        phone,
        name,
        passwordHash,
        role,
        isVerified,
        emailVerified,
      })
      .returning();

    await db.insert(wallets).values({
      userId: created.id,
      balance: initialBalance,
    });

    const token = generateToken({
      id: created.id,
      email: created.email,
      phone: created.phone,
      name: created.name,
      role: created.role,
    });

    return { user: created, token };
  }

  describe('Step 1: Customer ICAO MRZ Pre-Scan & Privacy Boundaries', () => {
    it('starts unverified_passport after email OTP and transitions to prechecked_pending_agent on valid matching MRZ', async () => {
      const customer = await registerVerifiedCustomer({
        email: 'amira.kyc@example.com',
        name: 'Amira Élodie Benali',
      });

      const initialGet = await request(app)
        .get('/api/customer/kyc/passport')
        .set('Authorization', `Bearer ${customer.token}`);

      expect(initialGet.status).toBe(200);
      expect(initialGet.body).toEqual({
        emailVerified: true,
        passportVerified: false,
        kycStatus: 'unverified_passport',
        topUpEligible: false,
        verification: null,
      });

      const mrzPayload = buildValidTd3Mrz({
        issuingCountry: 'FRA',
        surname: 'BENALI',
        givenNames: 'AMIRA ELODIE',
        passportNumber: 'FR9988771',
        nationality: 'FRA',
        birthDate: '940812',
        sex: 'F',
        expiryDate: '330812',
      });

      const precheckRes = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ mrzLine1: mrzPayload.mrzLine1, mrzLine2: mrzPayload.mrzLine2 });

      expect(precheckRes.status).toBe(201);
      expect(precheckRes.body).toMatchObject({
        emailVerified: true,
        passportVerified: false,
        kycStatus: 'prechecked_pending_agent',
        topUpEligible: false,
        nameMatched: true,
      });

      const ver = precheckRes.body.verification;
      expect(ver).toMatchObject({
        userId: customer.user.id,
        maskedHint: 'FR*****71',
        issuingCountry: 'FRA',
        verificationStatus: 'prechecked_pending_agent',
        anomalyReason: null,
        verifiedByAgentId: null,
        verifiedAt: null,
        rejectionReason: null,
      });
      // Never expose passportHash, raw passport number, raw MRZ, or photos
      expect(ver.passportHash).toBeUndefined();
      expect(ver.passportNumber).toBeUndefined();
      expect(ver.mrz).toBeUndefined();
      expect(JSON.stringify(precheckRes.body)).not.toContain('FR9988771');
      expect(JSON.stringify(precheckRes.body)).not.toContain(mrzPayload.mrzLine1);

      const summaryGet = await request(app)
        .get('/api/customer/kyc/passport')
        .set('Authorization', `Bearer ${customer.token}`);
      expect(summaryGet.status).toBe(200);
      expect(summaryGet.body.kycStatus).toBe('prechecked_pending_agent');
      expect(summaryGet.body.passportVerified).toBe(false);
      expect(summaryGet.body.topUpEligible).toBe(false);
      expect(summaryGet.body.verification.passportHash).toBeUndefined();

      // DB checks: stored hash matches SHA-256("FRA:FR9988771")
      const [dbVer] = await db
        .select()
        .from(passportVerifications)
        .where(eq(passportVerifications.userId, customer.user.id));
      expect(dbVer.passportHash).toBe(
        crypto.createHash('sha256').update('FRA:FR9988771').digest('hex')
      );
      expect(dbVer.maskedHint).toBe('FR*****71');
    });

    it('rejects unverified email (403), prohibited photo keys (400), and duplicate prechecks (409)', async () => {
      const unverified = await registerVerifiedCustomer({
        email: 'unverified.kyc@example.com',
        name: 'Amira Benali',
        verifyEmail: false,
      });
      const mrz = buildValidTd3Mrz({
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'UNV112233',
        expiryDate: '320101',
      });

      const unverifiedRes = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${unverified.token}`)
        .send({ mrz: mrz.mrz });
      expect(unverifiedRes.status).toBe(403);

      const verified = await registerVerifiedCustomer({
        email: 'verified.photo@example.com',
        name: 'Amira Benali',
      });

      for (const photoKey of ['photo', 'passportPhoto', 'image', 'rawImage', 'scanImage']) {
        const photoRes = await request(app)
          .post('/api/customer/kyc/passport/precheck')
          .set('Authorization', `Bearer ${verified.token}`)
          .send({
            mrzLine1: mrz.mrzLine1,
            mrzLine2: mrz.mrzLine2,
            [photoKey]: 'data:image/png;base64,iVBORw0KGgo=',
          });
        expect(photoRes.status).toBe(400);
      }

      // First valid precheck succeeds (using 2-line mrz string)
      const okRes = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${verified.token}`)
        .send({ mrz: mrz.mrz });
      expect(okRes.status).toBe(201);

      // Duplicate submission while prechecked_pending_agent -> 409
      const dupRes = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${verified.token}`)
        .send({ mrz: mrz.mrz });
      expect(dupRes.status).toBe(409);

      // Defensive suspended customer guard returns 403
      const suspendedToken = generateToken({
        id: verified.user.id,
        email: verified.user.email,
        phone: null,
        name: verified.user.name,
        role: 'customer',
        status: 'suspended',
      });
      const suspendedRes = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${suspendedToken}`)
        .send({ mrz: mrz.mrz });
      expect(suspendedRes.status).toBe(403);
    });

    it('routes name mismatch to pending_admin_review and enforces 1 account per (country, passport_number) hash', async () => {
      const customerA = await registerVerifiedCustomer({
        email: 'mismatch.a@example.com',
        name: 'Karim Mansouri',
      });
      const customerB = await registerVerifiedCustomer({
        email: 'duplicate.b@example.com',
        name: 'Amira Benali',
      });
      const customerC = await registerVerifiedCustomer({
        email: 'othercountry.c@example.com',
        name: 'Amira Benali',
      });

      // Customer A submits Amira Benali's FRA passport -> name mismatch -> pending_admin_review
      const mrzFra = buildValidTd3Mrz({
        issuingCountry: 'FRA',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'SAME12345',
        expiryDate: '320101',
      });
      const resA = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customerA.token}`)
        .send({ mrzLine1: mrzFra.mrzLine1, mrzLine2: mrzFra.mrzLine2 });

      expect(resA.status).toBe(201);
      expect(resA.body.kycStatus).toBe('pending_admin_review');
      expect(resA.body.nameMatched).toBe(false);
      expect(resA.body.passportVerified).toBe(false);
      expect(resA.body.verification.anomalyReason).toContain('Name mismatch');

      // Customer B tries to submit the same FRA passport -> 409
      const resB = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customerB.token}`)
        .send({ mrzLine1: mrzFra.mrzLine1, mrzLine2: mrzFra.mrzLine2 });
      expect(resB.status).toBe(409);
      expect(resB.body.error).toBe('Passport is already registered to another account');

      // Customer C submits same passport number under DIFFERENT issuingCountry ('ESP') -> allowed (201)
      const mrzEsp = buildValidTd3Mrz({
        issuingCountry: 'ESP',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'SAME12345',
        expiryDate: '320101',
      });
      const resC = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customerC.token}`)
        .send({ mrzLine1: mrzEsp.mrzLine1, mrzLine2: mrzEsp.mrzLine2 });
      expect(resC.status).toBe(201);
      expect(resC.body.kycStatus).toBe('prechecked_pending_agent');
    });

    it('serializes concurrent Promise.all precheck races (same-user [201, 409] and cross-user duplicate hash [201, 409])', async () => {
      const sameUser = await registerVerifiedCustomer({
        email: 'race.same@example.com',
        name: 'Amira Benali',
      });
      const mrz1 = buildValidTd3Mrz({
        issuingCountry: 'GBR',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'RACE11111',
        expiryDate: '320101',
      });

      const [r1, r2] = await Promise.all([
        request(app)
          .post('/api/customer/kyc/passport/precheck')
          .set('Authorization', `Bearer ${sameUser.token}`)
          .send({ mrzLine1: mrz1.mrzLine1, mrzLine2: mrz1.mrzLine2 }),
        request(app)
          .post('/api/customer/kyc/passport/precheck')
          .set('Authorization', `Bearer ${sameUser.token}`)
          .send({ mrzLine1: mrz1.mrzLine1, mrzLine2: mrz1.mrzLine2 }),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([201, 409]);

      const userX = await registerVerifiedCustomer({
        email: 'race.x@example.com',
        name: 'Amira Benali',
      });
      const userY = await registerVerifiedCustomer({
        email: 'race.y@example.com',
        name: 'Amira Benali',
      });
      const sharedMrz = buildValidTd3Mrz({
        issuingCountry: 'ITA',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'RACE22222',
        expiryDate: '320101',
      });

      const [rx, ry] = await Promise.all([
        request(app)
          .post('/api/customer/kyc/passport/precheck')
          .set('Authorization', `Bearer ${userX.token}`)
          .send({ mrz: sharedMrz.mrz }),
        request(app)
          .post('/api/customer/kyc/passport/precheck')
          .set('Authorization', `Bearer ${userY.token}`)
          .send({ mrz: sharedMrz.mrz }),
      ]);
      expect([rx.status, ry.status].sort()).toEqual([201, 409]);
    });
  });

  describe('Step 2: Agent Physical Double-Check, Admin Queue & Resubmission', () => {
    it('completes full Step 1 + Step 2 Agent Approve flow with zero wallet or ledger mutations', async () => {
      const customer = await registerVerifiedCustomer({
        email: 'fullflow.cust@example.com',
        name: 'Amira Benali',
      });
      const agent = await seedActor({
        email: 'agent.one@blendinar.local',
        name: 'Agent One',
        role: 'agent',
      });

      // Before Step 1, Agent sees verification: null
      const agentBefore = await request(app)
        .get(`/api/agent/kyc/customers/${customer.user.id}`)
        .set('Authorization', `Bearer ${agent.token}`);
      expect(agentBefore.status).toBe(200);
      expect(agentBefore.body.customer.kycStatus).toBe('unverified_passport');
      expect(agentBefore.body.verification).toBeNull();

      // Step 1 precheck
      const mrz = buildValidTd3Mrz({
        issuingCountry: 'TUN',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'TN7654321',
        expiryDate: '330101',
      });
      const precheck = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ mrz: mrz.mrz });
      expect(precheck.status).toBe(201);

      // Step 2 Agent reads side-by-side summary
      const agentView = await request(app)
        .get(`/api/agent/kyc/customers/${customer.user.id}`)
        .set('Authorization', `Bearer ${agent.token}`);
      expect(agentView.status).toBe(200);
      expect(agentView.body.customer.kycStatus).toBe('prechecked_pending_agent');
      expect(agentView.body.verification.maskedHint).toBe('TN*****21');
      expect(agentView.body.verification.passportHash).toBeUndefined();
      expect(JSON.stringify(agentView.body)).not.toContain('TN7654321');

      // Step 2 Agent approves
      const approveRes = await request(app)
        .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });

      expect(approveRes.status).toBe(200);
      expect(approveRes.body.customer).toMatchObject({
        id: customer.user.id,
        passportVerified: true,
        kycStatus: 'verified',
        topUpEligible: true,
      });
      expect(approveRes.body.verification).toMatchObject({
        verificationStatus: 'verified',
        verifiedByAgentId: agent.user.id,
        rejectionReason: null,
      });
      expect(approveRes.body.verification.verifiedAt).toBeTruthy();
      expect(approveRes.body.notification).toMatchObject({
        sent: true,
        exposed: true,
        status: 'verified',
      });

      // Stage 3 eligibility returns 200
      const eligById = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: customer.user.id });
      expect(eligById.status).toBe(200);
      expect(eligById.body).toEqual({
        eligible: true,
        customerId: customer.user.id,
        emailVerified: true,
        passportVerified: true,
        kycStatus: 'verified',
      });

      const eligByEmail = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerEmail: 'fullflow.cust@example.com' });
      expect(eligByEmail.status).toBe(200);

      // Zero wallet/ledger mutations
      const [custWallet] = await db
        .select()
        .from(wallets)
        .where(eq(wallets.userId, customer.user.id));
      expect(custWallet.balance).toBe(0);
      const allTxs = await db.select().from(transactions);
      expect(allTxs).toHaveLength(0);
    });

    it('rejects manual passport fields on Agent/Admin decisions, missing rejectionReason, invalid transitions, and expired passports', async () => {
      const customer = await registerVerifiedCustomer({
        email: 'guard.cust@example.com',
        name: 'Amira Benali',
      });
      const agent = await seedActor({
        email: 'agent.guard@blendinar.local',
        name: 'Agent Guard',
        role: 'agent',
      });
      const admin = await seedActor({
        email: 'admin.guard@blendinar.local',
        name: 'Admin Guard',
        role: 'admin',
      });

      // Cannot decide on unverified_passport (400)
      const unvRes = await request(app)
        .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(unvRes.status).toBe(400);

      const mrz = buildValidTd3Mrz({
        issuingCountry: 'MAR',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'MA1234567',
        expiryDate: '320101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ mrz: mrz.mrz });

      // Manual passport fields rejected with 400
      for (const manualField of ['passportNumber', 'mrz', 'mrzLine1', 'mrzLine2']) {
        const manualRes = await request(app)
          .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
          .set('Authorization', `Bearer ${agent.token}`)
          .send({ decision: 'approve', [manualField]: 'MA1234567' });
        expect(manualRes.status).toBe(400);
        expect(manualRes.body.error).toBe('Manual passport entry is not permitted for agents');
      }

      // Reject without reason -> 400
      const noReasonRes = await request(app)
        .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'reject', rejectionReason: '   ' });
      expect(noReasonRes.status).toBe(400);

      // Invalid decision -> 400
      const badDecisionRes = await request(app)
        .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'hold' });
      expect(badDecisionRes.status).toBe(400);

      // Invalid userId / missing / non-customer on GET and POST decision, plus self-decision -> 400 / 404 / 400
      expect(
        (
          await request(app)
            .get('/api/agent/kyc/customers/abc')
            .set('Authorization', `Bearer ${agent.token}`)
        ).status
      ).toBe(400);
      expect(
        (
          await request(app)
            .get('/api/agent/kyc/customers/999999')
            .set('Authorization', `Bearer ${agent.token}`)
        ).status
      ).toBe(404);
      expect(
        (
          await request(app)
            .get(`/api/agent/kyc/customers/${admin.user.id}`)
            .set('Authorization', `Bearer ${agent.token}`)
        ).status
      ).toBe(400);

      const postInvalidId = await request(app)
        .post('/api/agent/kyc/customers/abc/decision')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(postInvalidId.status).toBe(400);

      const postMissingUser = await request(app)
        .post('/api/agent/kyc/customers/999999/decision')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(postMissingUser.status).toBe(404);

      const selfDecisionAgent = await request(app)
        .post(`/api/agent/kyc/customers/${agent.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(selfDecisionAgent.status).toBe(400);
      expect(selfDecisionAgent.body.error).toBe('Cannot review your own KYC verification');

      const selfDecisionAdmin = await request(app)
        .post(`/api/agent/kyc/customers/${admin.user.id}/decision`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ decision: 'approve' });
      expect(selfDecisionAdmin.status).toBe(400);
      expect(selfDecisionAdmin.body.error).toBe('Cannot review your own KYC verification');

      const nonCustomerDecision = await request(app)
        .post(`/api/agent/kyc/customers/${admin.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(nonCustomerDecision.status).toBe(400);
      expect(nonCustomerDecision.body.error).toBe('Target user is not a customer');

      const adminTargetAgentDecision = await request(app)
        .post(`/api/agent/kyc/customers/${agent.user.id}/decision`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ decision: 'approve' });
      expect(adminTargetAgentDecision.status).toBe(400);
      expect(adminTargetAgentDecision.body.error).toBe('Target user is not a customer');

      // Concurrent Agent [Approve, Reject] race -> [200, 409]
      const [dec1, dec2] = await Promise.all([
        request(app)
          .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
          .set('Authorization', `Bearer ${agent.token}`)
          .send({ decision: 'approve' }),
        request(app)
          .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
          .set('Authorization', `Bearer ${agent.token}`)
          .send({ decision: 'reject', rejectionReason: 'Photo mismatch' }),
      ]);
      expect([dec1.status, dec2.status].sort()).toEqual([200, 409]);

      // Expired passport cannot be approved on Step 2
      const expCustomer = await registerVerifiedCustomer({
        email: 'expired.step2@example.com',
        name: 'Amira Benali',
      });
      const expMrz = buildValidTd3Mrz({
        issuingCountry: 'DEU',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'DE9876543',
        expiryDate: '320101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${expCustomer.token}`)
        .send({ mrz: expMrz.mrz });

      // Simulate passport expiring while awaiting Step 2 agent check
      await db
        .update(passportVerifications)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(passportVerifications.userId, expCustomer.user.id));

      const approveExpired = await request(app)
        .post(`/api/agent/kyc/customers/${expCustomer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(approveExpired.status).toBe(400);
      expect(approveExpired.body.error).toBe('Passport has expired');
    });

    it('handles Agent Reject -> Customer Resubmit (200 -> pending_admin_review) -> Admin Queue & Concurrent Approve [200, 409]', async () => {
      const customer = await registerVerifiedCustomer({
        email: 'resubmit.cust@example.com',
        name: 'Amira Benali',
      });
      const agent = await seedActor({
        email: 'agent.reject@blendinar.local',
        name: 'Agent Reject',
        role: 'agent',
      });
      const admin = await seedActor({
        email: 'admin.review@blendinar.local',
        name: 'Admin Review',
        role: 'admin',
      });

      const mrz1 = buildValidTd3Mrz({
        issuingCountry: 'GBR',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'GB1112223',
        expiryDate: '330101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ mrz: mrz1.mrz });

      const rejectRes = await request(app)
        .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'reject', rejectionReason: 'Passport edge damaged' });
      expect(rejectRes.status).toBe(200);
      expect(rejectRes.body.customer.kycStatus).toBe('passport_rejected');
      expect(rejectRes.body.customer.passportVerified).toBe(false);

      // Agent cannot re-decide passport_rejected (409)
      const reDecideByAgent = await request(app)
        .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(reDecideByAgent.status).toBe(409);

      // Customer resubmits -> 200 pending_admin_review, clearing previous rejection/agent metadata
      const mrz2 = buildValidTd3Mrz({
        issuingCountry: 'GBR',
        surname: 'DIFFERENT',
        givenNames: 'PERSON',
        passportNumber: 'GB4445556',
        expiryDate: '340101',
      });
      const resubRes = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ mrz: mrz2.mrz });

      expect(resubRes.status).toBe(200);
      expect(resubRes.body.kycStatus).toBe('pending_admin_review');
      expect(resubRes.body.passportVerified).toBe(false);
      expect(resubRes.body.verification).toMatchObject({
        maskedHint: 'GB*****56',
        verificationStatus: 'pending_admin_review',
        verifiedByAgentId: null,
        verifiedAt: null,
        rejectionReason: null,
        anomalyReason:
          'Resubmission after prior passport rejection; Name mismatch between account profile and passport MRZ',
      });

      // Agent cannot decide pending_admin_review (403)
      const agentPendingAdmin = await request(app)
        .post(`/api/agent/kyc/customers/${customer.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });
      expect(agentPendingAdmin.status).toBe(403);

      // Admin queue lists pending_admin_review by default and omits sensitive fields
      const adminQueue = await request(app)
        .get('/api/admin/kyc/reviews')
        .set('Authorization', `Bearer ${admin.token}`);
      expect(adminQueue.status).toBe(200);
      expect(adminQueue.body.reviews).toHaveLength(1);
      expect(adminQueue.body.reviews[0].userId).toBe(customer.user.id);
      expect(adminQueue.body.reviews[0].verification.passportHash).toBeUndefined();
      expect(JSON.stringify(adminQueue.body)).not.toContain('GB4445556');

      const badFilter = await request(app)
        .get('/api/admin/kyc/reviews?status=invalid_filter')
        .set('Authorization', `Bearer ${admin.token}`);
      expect(badFilter.status).toBe(400);

      // Concurrent Admin [Approve, Approve] race -> [200, 409]
      const [adm1, adm2] = await Promise.all([
        request(app)
          .post(`/api/admin/kyc/customers/${customer.user.id}/review`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ decision: 'approve' }),
        request(app)
          .post(`/api/admin/kyc/customers/${customer.user.id}/review`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ decision: 'approve' }),
      ]);
      expect([adm1.status, adm2.status].sort()).toEqual([200, 409]);

      const winnerBody = adm1.status === 200 ? adm1.body : adm2.body;
      expect(winnerBody.customer).toMatchObject({
        passportVerified: true,
        kycStatus: 'verified',
        topUpEligible: true,
      });
      expect(winnerBody.verification.verifiedByAgentId).toBe(admin.user.id);

      // Admin trying to re-review already-verified -> 409
      const reReview = await request(app)
        .post(`/api/admin/kyc/customers/${customer.user.id}/review`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ decision: 'reject', rejectionReason: 'Too late' });
      expect(reReview.status).toBe(409);

      // Customer already verified cannot resubmit precheck -> 409
      const resubmitVerified = await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ mrz: mrz2.mrz });
      expect(resubmitVerified.status).toBe(409);

      // Admin can query ?status=verified and ?status=all, and review prechecked_pending_agent & passport_rejected
      const verifiedQueue = await request(app)
        .get('/api/admin/kyc/reviews?status=verified')
        .set('Authorization', `Bearer ${admin.token}`);
      expect(verifiedQueue.status).toBe(200);
      expect(verifiedQueue.body.reviews.some((r) => r.userId === customer.user.id)).toBe(true);

      const unverifiedCust = await registerVerifiedCustomer({
        email: 'admin.unv@example.com',
        name: 'Unv Cust',
      });
      expect(
        (
          await request(app)
            .post(`/api/admin/kyc/customers/${unverifiedCust.user.id}/review`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ decision: 'approve' })
        ).status
      ).toBe(400);

      // Admin rejects prechecked_pending_agent without reason -> 400; manual field -> 400; then rejects with reason -> 200; then approves from passport_rejected -> 200
      const precheckCust = await registerVerifiedCustomer({
        email: 'admin.precheck@example.com',
        name: 'Amira Benali',
      });
      const precheckMrz = buildValidTd3Mrz({
        issuingCountry: 'BEL',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'BE7778889',
        expiryDate: '330101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${precheckCust.token}`)
        .send({ mrz: precheckMrz.mrz });

      expect(
        (
          await request(app)
            .post(`/api/admin/kyc/customers/${precheckCust.user.id}/review`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ decision: 'reject' })
        ).status
      ).toBe(400);
      expect(
        (
          await request(app)
            .post(`/api/admin/kyc/customers/${precheckCust.user.id}/review`)
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ decision: 'approve', passportNumber: 'BE7778889' })
        ).status
      ).toBe(400);

      const adminRejectPrecheck = await request(app)
        .post(`/api/admin/kyc/customers/${precheckCust.user.id}/review`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ decision: 'reject', rejectionReason: 'Needs clearer review' });
      expect(adminRejectPrecheck.status).toBe(200);
      expect(adminRejectPrecheck.body.customer.kycStatus).toBe('passport_rejected');

      const adminApproveRejected = await request(app)
        .post(`/api/admin/kyc/customers/${precheckCust.user.id}/review`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ decision: 'approve' });
      expect(adminApproveRejected.status).toBe(200);
      expect(adminApproveRejected.body.customer.kycStatus).toBe('verified');
      expect(adminApproveRejected.body.customer.passportVerified).toBe(true);

      // Also verify admin calling /api/agent/kyc/customers/:userId/decision on pending_admin_review works
      const adminViaAgentCust = await registerVerifiedCustomer({
        email: 'admin.via.agent@example.com',
        name: 'Some Name',
      });
      const mismatchMrz = buildValidTd3Mrz({
        issuingCountry: 'CAN',
        surname: 'OTHER',
        givenNames: 'USER',
        passportNumber: 'CA5556667',
        expiryDate: '330101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${adminViaAgentCust.token}`)
        .send({ mrz: mismatchMrz.mrz });

      const adminAgentEndpointRes = await request(app)
        .post(`/api/agent/kyc/customers/${adminViaAgentCust.user.id}/decision`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ decision: 'approve' });
      expect(adminAgentEndpointRes.status).toBe(200);
      expect(adminAgentEndpointRes.body.customer.kycStatus).toBe('verified');
    });
  });

  describe('Stage 3 Eligibility Gate, Legacy merchantTopUp Gate, 4-Role RBAC & DEMO_MODE Secrecy', () => {
    it('enforces Stage 3 top-up eligibility checks and legacy merchantTopUp passport gate', async () => {
      const agent = await seedActor({
        email: 'agent.stage3@blendinar.local',
        name: 'Agent Stage3',
        role: 'agent',
      });
      const merchant = await seedActor({
        email: 'shop.stage3@blendinar.local',
        phone: '0550998877',
        name: 'Legacy Shop',
        role: 'merchant',
        initialBalance: 500000,
      });

      const custUnverifiedEmail = await registerVerifiedCustomer({
        email: 'stage3.unvemail@example.com',
        name: 'Amira Benali',
        verifyEmail: false,
      });
      const eligUnvEmail = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: custUnverifiedEmail.user.id });
      expect(eligUnvEmail.status).toBe(403);
      expect(eligUnvEmail.body).toMatchObject({
        eligible: false,
        kycStatus: 'unverified_passport',
        passportVerified: false,
        emailVerified: false,
      });

      const custUnverifiedPassport = await registerVerifiedCustomer({
        email: 'stage3.unvpass@example.com',
        name: 'Amira Benali',
      });
      const eligUnvPass = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: custUnverifiedPassport.user.id });
      expect(eligUnvPass.status).toBe(403);
      expect(eligUnvPass.body).toMatchObject({
        eligible: false,
        kycStatus: 'unverified_passport',
        passportVerified: false,
        emailVerified: true,
      });

      const custAdminReview = await registerVerifiedCustomer({
        email: 'stage3.adminreview@example.com',
        name: 'Different Customer Name',
      });
      const mrzAdminReview = buildValidTd3Mrz({
        issuingCountry: 'DZA',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'DZ2233445',
        expiryDate: '330101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${custAdminReview.token}`)
        .send({ mrz: mrzAdminReview.mrz });
      const eligAdminReview = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: custAdminReview.user.id });
      expect(eligAdminReview.status).toBe(403);
      expect(eligAdminReview.body).toMatchObject({
        eligible: false,
        kycStatus: 'pending_admin_review',
        passportVerified: false,
        emailVerified: true,
      });

      const custRejected = await registerVerifiedCustomer({
        email: 'stage3.rejected@example.com',
        name: 'Amira Benali',
      });
      const mrzRejected = buildValidTd3Mrz({
        issuingCountry: 'DZA',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'DZ3344556',
        expiryDate: '330101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${custRejected.token}`)
        .send({ mrz: mrzRejected.mrz });
      await request(app)
        .post(`/api/agent/kyc/customers/${custRejected.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'reject', rejectionReason: 'Damaged passport corner' });
      const eligRejected = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: custRejected.user.id });
      expect(eligRejected.status).toBe(403);
      expect(eligRejected.body).toMatchObject({
        eligible: false,
        kycStatus: 'passport_rejected',
        passportVerified: false,
        emailVerified: true,
      });

      const custPrecheck = await registerVerifiedCustomer({
        email: 'stage3.precheck@example.com',
        name: 'Amira Benali',
      });
      const mrz = buildValidTd3Mrz({
        issuingCountry: 'DZA',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'DZ1122334',
        expiryDate: '330101',
      });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${custPrecheck.token}`)
        .send({ mrz: mrz.mrz });

      // Update phone on custPrecheck for legacy merchantTopUp check
      await db
        .update(users)
        .set({ phone: '0550123456', phoneVerified: true })
        .where(eq(users.id, custPrecheck.user.id));

      // check-eligibility rejects prechecked_pending_agent with 403 payload
      const eligPre = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: custPrecheck.user.id });
      expect(eligPre.status).toBe(403);
      expect(eligPre.body).toMatchObject({
        eligible: false,
        kycStatus: 'prechecked_pending_agent',
        passportVerified: false,
        emailVerified: true,
      });

      // Legacy merchantTopUp rejects prechecked_pending_agent with 403
      const legacyBlocked = await request(app)
        .post('/api/merchant/top-up')
        .set('Authorization', `Bearer ${merchant.token}`)
        .send({ customerPhone: '0550123456', amountDinars: 1000 });
      expect(legacyBlocked.status).toBe(403);
      expect(legacyBlocked.body.error).toBe('Passport verification is not approved for top-up');

      // Validate input edge cases on check-eligibility
      expect(
        (
          await request(app)
            .post('/api/agent/top-ups/check-eligibility')
            .set('Authorization', `Bearer ${agent.token}`)
            .send({})
        ).status
      ).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/agent/top-ups/check-eligibility')
            .set('Authorization', `Bearer ${agent.token}`)
            .send({ customerId: -1 })
        ).status
      ).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/agent/top-ups/check-eligibility')
            .set('Authorization', `Bearer ${agent.token}`)
            .send({ customerId: custPrecheck.user.id, customerEmail: 'other@example.com' })
        ).status
      ).toBe(400);
      expect(
        (
          await request(app)
            .post('/api/agent/top-ups/check-eligibility')
            .set('Authorization', `Bearer ${agent.token}`)
            .send({ customerEmail: 'nobody@example.com' })
        ).status
      ).toBe(404);
      expect(
        (
          await request(app)
            .post('/api/agent/top-ups/check-eligibility')
            .set('Authorization', `Bearer ${agent.token}`)
            .send({ customerId: merchant.user.id })
        ).status
      ).toBe(400);

      // Approve customer -> both check-eligibility and legacy merchantTopUp succeed
      await request(app)
        .post(`/api/agent/kyc/customers/${custPrecheck.user.id}/decision`)
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ decision: 'approve' });

      const eligOk = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: custPrecheck.user.id, customerEmail: 'stage3.precheck@example.com' });
      expect(eligOk.status).toBe(200);
      expect(eligOk.body.eligible).toBe(true);

      const legacyOk = await request(app)
        .post('/api/merchant/top-up')
        .set('Authorization', `Bearer ${merchant.token}`)
        .send({ customerPhone: '0550123456', amountDinars: 1000 });
      expect(legacyOk.status).toBe(200);

      // Active verified customer passes assertCustomerTopUpKycEligible
      await expect(
        assertCustomerTopUpKycEligible({ customerId: custPrecheck.user.id })
      ).resolves.toMatchObject({ eligible: true });

      // Defensive suspended check in isCustomerTopUpKycEligible and assertCustomerTopUpKycEligible
      const futureExpiry = new Date(Date.now() + 60_000);
      expect(
        isCustomerTopUpKycEligible(
          {
            emailVerified: true,
            isVerified: true,
            passportVerified: true,
            kycStatus: 'verified',
            status: 'active',
          },
          { verificationStatus: 'verified', expiresAt: futureExpiry }
        )
      ).toBe(true);
      expect(
        isCustomerTopUpKycEligible(
          {
            emailVerified: true,
            isVerified: true,
            passportVerified: true,
            kycStatus: 'verified',
            status: 'suspended',
          },
          { verificationStatus: 'verified', expiresAt: futureExpiry }
        )
      ).toBe(false);

      const suspendedDbClient = {
        select: () => ({
          from: (table) => ({
            where: () => ({
              limit: async () =>
                table === users
                  ? [
                      {
                        id: custPrecheck.user.id,
                        role: 'customer',
                        emailVerified: true,
                        isVerified: true,
                        passportVerified: true,
                        kycStatus: 'verified',
                        status: 'suspended',
                      },
                    ]
                  : [
                      {
                        verificationStatus: 'verified',
                        expiresAt: futureExpiry,
                      },
                    ],
            }),
          }),
        }),
      };

      await expect(
        assertCustomerTopUpKycEligible(
          { customerId: custPrecheck.user.id },
          suspendedDbClient
        )
      ).rejects.toMatchObject({
        statusCode: 403,
        message: 'Account is suspended',
        payload: {
          error: 'Account is suspended',
          eligible: false,
          kycStatus: 'verified',
          passportVerified: true,
          emailVerified: true,
        },
      });

      // Expired passport fails eligibility with 403
      await db
        .update(passportVerifications)
        .set({ expiresAt: new Date(Date.now() - 10_000) })
        .where(eq(passportVerifications.userId, custPrecheck.user.id));

      const eligExpired = await request(app)
        .post('/api/agent/top-ups/check-eligibility')
        .set('Authorization', `Bearer ${agent.token}`)
        .send({ customerId: custPrecheck.user.id });
      expect(eligExpired.status).toBe(403);
      expect(eligExpired.body.eligible).toBe(false);
    });

    it('enforces 401/403 RBAC isolation across all 4 roles (customer, agent, merchant, admin)', async () => {
      const customer = await registerVerifiedCustomer({
        email: 'rbac.cust@example.com',
        name: 'RBAC Customer',
      });
      const agent = await seedActor({
        email: 'rbac.agent@blendinar.local',
        name: 'RBAC Agent',
        role: 'agent',
      });
      const merchant = await seedActor({
        email: 'rbac.merch@blendinar.local',
        name: 'RBAC Merchant',
        role: 'merchant',
      });
      const admin = await seedActor({
        email: 'rbac.admin@blendinar.local',
        name: 'RBAC Admin',
        role: 'admin',
      });

      const endpoints = [
        { method: 'get', path: '/api/customer/kyc/passport', allowed: ['customer'] },
        { method: 'post', path: '/api/customer/kyc/passport/precheck', allowed: ['customer'] },
        {
          method: 'get',
          path: `/api/agent/kyc/customers/${customer.user.id}`,
          allowed: ['agent', 'admin'],
        },
        {
          method: 'post',
          path: `/api/agent/kyc/customers/${customer.user.id}/decision`,
          allowed: ['agent', 'admin'],
        },
        {
          method: 'post',
          path: '/api/agent/top-ups/check-eligibility',
          allowed: ['agent', 'admin'],
        },
        { method: 'get', path: '/api/admin/kyc/reviews', allowed: ['admin'] },
        {
          method: 'post',
          path: `/api/admin/kyc/customers/${customer.user.id}/review`,
          allowed: ['admin'],
        },
      ];

      const tokensByRole = {
        customer: customer.token,
        agent: agent.token,
        merchant: merchant.token,
        admin: admin.token,
      };

      for (const ep of endpoints) {
        const unauthRes = await request(app)[ep.method](ep.path).send({});
        expect(unauthRes.status).toBe(401);

        for (const [role, token] of Object.entries(tokensByRole)) {
          if (!ep.allowed.includes(role)) {
            const forbiddenRes = await request(app)
              [ep.method](ep.path)
              .set('Authorization', `Bearer ${token}`)
              .send({});
            expect(forbiddenRes.status).toBe(403);
          }
        }
      }
    });

    it('hides [KYC SIMULATOR] logs and notification PII in production unless DEMO_MODE=true', async () => {
      const custHidden = await registerVerifiedCustomer({
        email: 'demo.hidden@example.com',
        name: 'Amira Benali',
      });
      const custDemo = await registerVerifiedCustomer({
        email: 'demo.visible@example.com',
        name: 'Amira Benali',
      });
      const agent = await seedActor({
        email: 'agent.demo@blendinar.local',
        name: 'Agent Demo',
        role: 'agent',
      });

      const mrz1 = buildValidTd3Mrz({
        issuingCountry: 'ESP',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'ES1010101',
        expiryDate: '330101',
      });
      const mrz2 = buildValidTd3Mrz({
        issuingCountry: 'ESP',
        surname: 'BENALI',
        givenNames: 'AMIRA',
        passportNumber: 'ES2020202',
        expiryDate: '330101',
      });

      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${custHidden.token}`)
        .send({ mrz: mrz1.mrz });
      await request(app)
        .post('/api/customer/kyc/passport/precheck')
        .set('Authorization', `Bearer ${custDemo.token}`)
        .send({ mrz: mrz2.mrz });

      // 1. Production with DEMO_MODE unset: silent logs & non-exposed notification
      process.env.NODE_ENV = 'production';
      delete process.env.DEMO_MODE;
      process.env.JWT_SECRET = 'prod-kyc-demo-test-secret-2026';
      const prodHiddenAgentToken = generateToken({
        id: agent.user.id,
        email: agent.user.email,
        phone: null,
        name: agent.user.name,
        role: 'agent',
      });

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const hiddenDecision = await request(app)
        .post(`/api/agent/kyc/customers/${custHidden.user.id}/decision`)
        .set('Authorization', `Bearer ${prodHiddenAgentToken}`)
        .send({ decision: 'approve' });

      expect(hiddenDecision.status).toBe(200);
      expect(hiddenDecision.body.notification).toEqual({
        sent: true,
        channel: 'email',
        exposed: false,
      });
      expect(
        logSpy.mock.calls.some((c) => String(c[0]).includes('[KYC SIMULATOR]'))
      ).toBe(false);

      // 2. Production with DEMO_MODE=true: logs [KYC SIMULATOR] and exposes notification preview
      process.env.DEMO_MODE = 'true';
      const demoDecision = await request(app)
        .post(`/api/agent/kyc/customers/${custDemo.user.id}/decision`)
        .set('Authorization', `Bearer ${prodHiddenAgentToken}`)
        .send({ decision: 'reject', rejectionReason: 'Blurry physical document' });

      expect(demoDecision.status).toBe(200);
      expect(demoDecision.body.notification).toMatchObject({
        sent: true,
        channel: 'email',
        exposed: true,
        target: 'demo.visible@example.com',
        status: 'passport_rejected',
      });
      expect(
        logSpy.mock.calls.some(
          (c) =>
            String(c[0]).includes('[KYC SIMULATOR]') &&
            String(c[0]).includes('demo.visible@example.com')
        )
      ).toBe(true);
      expect(
        logSpy.mock.calls.some((c) => String(c[0]).includes('ES2020202'))
      ).toBe(false);
    });
  });
});
