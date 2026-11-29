import bcrypt from 'bcryptjs';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, offices, agentProfiles } from '../db/schema.js';
import { normalizeEmail, normalizeOptionalPhone } from './auth.js';
import { parseWholeDinars } from './validation.js';
import { ensurePlatformConfigInTx } from './config.js';

export const AGENT_TYPES = ['fixed_office', 'individual'];

// O-04 Delegated: 50,000 DZD for Individual Agents, 250,000 DZD for Fixed-Location Offices
export const DEFAULT_INDIVIDUAL_AGENT_EXPOSURE_LIMIT_DINARS = 50000;
export const DEFAULT_FIXED_OFFICE_EXPOSURE_LIMIT_DINARS = 250000;
export const DEFAULT_INDIVIDUAL_AGENT_EXPOSURE_LIMIT_CENTIMES =
  DEFAULT_INDIVIDUAL_AGENT_EXPOSURE_LIMIT_DINARS * 100;
export const DEFAULT_FIXED_OFFICE_EXPOSURE_LIMIT_CENTIMES =
  DEFAULT_FIXED_OFFICE_EXPOSURE_LIMIT_DINARS * 100;

export const EXPOSURE_CAP_NOTICE =
  'Cash Exposure Limit is an unconfirmed cash safety cap, not a spendable prepaid wallet balance.';

export const ANTI_IMPERSONATION_NOTICE =
  'Physical badges, uniforms, or chat screenshots are never proof of identity. Only trust active agents verified inside your logged-in Blendinar app.';

function createAgentError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getPgError(err) {
  if (err?.code) return err;
  if (err?.cause?.code) return err.cause;
  return null;
}

function parsePositiveId(raw, label = 'ID') {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw createAgentError(`Invalid ${label}`, 400);
    }
    return raw;
  }
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw.trim())) {
    throw createAgentError(`Invalid ${label}`, 400);
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw createAgentError(`Invalid ${label}`, 400);
  }
  return parsed;
}

function requireNonEmptyString(value, fieldLabel) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw createAgentError(`${fieldLabel} is required`, 400);
  }
  return value.trim();
}

function normalizeVerificationCode(rawCode) {
  const trimmed = requireNonEmptyString(rawCode, 'verificationCode').toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(trimmed)) {
    throw createAgentError(
      'verificationCode must be 2-32 characters using A-Z, 0-9, hyphen, or underscore',
      400
    );
  }
  return trimmed;
}

function serializeOffice(office) {
  if (!office) return null;
  return {
    id: office.id,
    name: office.name,
    address: office.address,
    city: office.city ?? null,
    openingHours: office.openingHours,
    contactInfo: office.contactInfo,
    cashExposureLimitDinars: Math.trunc(office.cashExposureLimitCentimes / 100),
    cashExposureLimitCentimes: office.cashExposureLimitCentimes,
    refundPettyFloatDinars: Math.trunc(office.refundPettyFloatBalance / 100),
    refundPettyFloatCentimes: office.refundPettyFloatBalance,
    active: Boolean(office.active),
    createdAt: office.createdAt,
    updatedAt: office.updatedAt,
  };
}

function serializeAgentProfile({ user, profile, office = null }) {
  const limitCentimes = profile.cashExposureLimitCentimes;
  const currentCentimes = profile.currentExposureCentimes;
  const remainingCentimes = Math.max(0, limitCentimes - currentCentimes);

  return {
    id: user.id,
    profileId: profile.id,
    email: user.email,
    phone: user.phone ?? null,
    name: user.name,
    role: user.role,
    status: user.status,
    agentType: profile.agentType,
    officeId: profile.officeId ?? null,
    office: serializeOffice(office),
    verificationCode: profile.verificationCode,
    areaOrAddress: profile.areaOrAddress,
    openingHours: profile.openingHours,
    contactInfo: profile.contactInfo,
    cashExposureLimitDinars: Math.trunc(limitCentimes / 100),
    cashExposureLimitCentimes: limitCentimes,
    currentExposureDinars: Math.trunc(currentCentimes / 100),
    currentExposureCentimes: currentCentimes,
    remainingExposureDinars: Math.trunc(remainingCentimes / 100),
    remainingExposureCentimes: remainingCentimes,
    isPrepaidFloat: false,
    exposureNotice: EXPOSURE_CAP_NOTICE,
    active: Boolean(profile.active),
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

/**
 * Create a Fixed-Location Office ("Partner Point") with default 250,000 DZD exposure limit.
 */
export async function createOffice(
  { name, address, city, openingHours, contactInfo, cashExposureLimitDinars, active = true },
  dbClient = db
) {
  const trimmedName = requireNonEmptyString(name, 'name');
  const trimmedAddress = requireNonEmptyString(address, 'address');
  const trimmedHours = requireNonEmptyString(openingHours, 'openingHours');
  const trimmedContact = requireNonEmptyString(contactInfo, 'contactInfo');
  const trimmedCity = typeof city === 'string' && city.trim() !== '' ? city.trim() : null;

  const cfg = await ensurePlatformConfigInTx(dbClient, { forUpdate: false });
  const limitCentimes =
    cashExposureLimitDinars !== undefined
      ? parseWholeDinars(cashExposureLimitDinars, { fieldLabel: 'cashExposureLimitDinars' }) * 100
      : Number(cfg.fixedOfficeExposureLimitCentimes);

  if (typeof active !== 'boolean') {
    throw createAgentError('active must be a boolean', 400);
  }

  const [created] = await dbClient
    .insert(offices)
    .values({
      name: trimmedName,
      address: trimmedAddress,
      city: trimmedCity,
      openingHours: trimmedHours,
      contactInfo: trimmedContact,
      cashExposureLimitCentimes: limitCentimes,
      refundPettyFloatBalance: 0,
      active,
    })
    .returning();

  return { office: serializeOffice(created) };
}

/**
 * List all Fixed-Location Offices for Admin management.
 */
export async function listOffices(dbClient = db) {
  const rows = await dbClient.select().from(offices).orderBy(asc(offices.id));
  return { offices: rows.map(serializeOffice) };
}

/**
 * Update a Fixed-Location Office's details, active flag, or cash exposure limit.
 */
export async function updateOffice(
  officeIdRaw,
  { name, address, city, openingHours, contactInfo, cashExposureLimitDinars, active },
  dbClient = db
) {
  const officeId = parsePositiveId(officeIdRaw, 'officeId');

  const updates = {};
  if (name !== undefined) updates.name = requireNonEmptyString(name, 'name');
  if (address !== undefined) updates.address = requireNonEmptyString(address, 'address');
  if (city !== undefined) {
    updates.city = typeof city === 'string' && city.trim() !== '' ? city.trim() : null;
  }
  if (openingHours !== undefined) {
    updates.openingHours = requireNonEmptyString(openingHours, 'openingHours');
  }
  if (contactInfo !== undefined) {
    updates.contactInfo = requireNonEmptyString(contactInfo, 'contactInfo');
  }
  if (cashExposureLimitDinars !== undefined) {
    const limitDinars = parseWholeDinars(cashExposureLimitDinars, {
      fieldLabel: 'cashExposureLimitDinars',
    });
    updates.cashExposureLimitCentimes = limitDinars * 100;
  }
  if (active !== undefined) {
    if (typeof active !== 'boolean') {
      throw createAgentError('active must be a boolean', 400);
    }
    updates.active = active;
  }

  if (Object.keys(updates).length === 0) {
    throw createAgentError('At least one field is required to update office', 400);
  }

  updates.updatedAt = sql`now()`;

  const [updated] = await dbClient
    .update(offices)
    .set(updates)
    .where(eq(offices.id, officeId))
    .returning();

  if (!updated) {
    throw createAgentError('Office not found', 404);
  }

  return { office: serializeOffice(updated) };
}

/**
 * Admin-only onboarding of an employee Agent (fixed_office or individual).
 * Explicitly creates NO wallet row: Cash Exposure Limit is never a spendable prepaid float.
 */
export async function createAgentAccount(
  {
    email,
    name,
    password,
    phone,
    agentType,
    officeId,
    verificationCode,
    areaOrAddress,
    openingHours,
    contactInfo,
    cashExposureLimitDinars,
    active = true,
  },
  dbClient = db
) {
  if (!AGENT_TYPES.includes(agentType)) {
    throw createAgentError("agentType must be 'fixed_office' or 'individual'", 400);
  }

  const normalizedEmail = normalizeEmail(email, {
    requiredMessage: 'Email, name, and password are required',
  });
  const trimmedName = requireNonEmptyString(name, 'name');

  if (typeof password !== 'string' || password.length < 6) {
    throw createAgentError('Password must be at least 6 characters long', 400);
  }

  const normalizedPhone = normalizeOptionalPhone(phone);
  const normalizedCode = normalizeVerificationCode(verificationCode);

  if (typeof active !== 'boolean') {
    throw createAgentError('active must be a boolean', 400);
  }

  if (agentType === 'individual' && officeId !== undefined && officeId !== null) {
    throw createAgentError('Individual agents cannot be assigned to a fixed office', 400);
  }

  const parsedOfficeId =
    agentType === 'fixed_office' ? parsePositiveId(officeId, 'officeId') : null;

  let explicitLimitDinars = null;
  if (cashExposureLimitDinars !== undefined) {
    explicitLimitDinars = parseWholeDinars(cashExposureLimitDinars, {
      fieldLabel: 'cashExposureLimitDinars',
    });
  }

  const passwordHash = await bcrypt.hash(password, 10);

  try {
    return await dbClient.transaction(async (tx) => {
      let office = null;
      if (agentType === 'fixed_office') {
        [office] = await tx
          .select()
          .from(offices)
          .where(eq(offices.id, parsedOfficeId))
          .limit(1);
        if (!office) {
          throw createAgentError('Assigned office not found', 404);
        }
        if (!office.active) {
          throw createAgentError('Assigned office is inactive', 400);
        }
      }

      const resolvedAreaOrAddress =
        areaOrAddress !== undefined
          ? requireNonEmptyString(areaOrAddress, 'areaOrAddress')
          : office
            ? office.address
            : requireNonEmptyString(areaOrAddress, 'areaOrAddress');

      const resolvedOpeningHours =
        openingHours !== undefined
          ? requireNonEmptyString(openingHours, 'openingHours')
          : office
            ? office.openingHours
            : requireNonEmptyString(openingHours, 'openingHours');

      const resolvedContactInfo =
        contactInfo !== undefined
          ? requireNonEmptyString(contactInfo, 'contactInfo')
          : office
            ? office.contactInfo
            : requireNonEmptyString(contactInfo, 'contactInfo');

      const cfg = await ensurePlatformConfigInTx(tx, { forUpdate: false });
      const limitCentimes =
        explicitLimitDinars !== null
          ? explicitLimitDinars * 100
          : agentType === 'fixed_office'
            ? office.cashExposureLimitCentimes
            : Number(cfg.individualAgentExposureLimitCentimes);

      const [existingEmail] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);
      if (existingEmail) {
        throw createAgentError('Email is already registered', 409);
      }

      if (normalizedPhone !== null) {
        const [existingPhone] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.phone, normalizedPhone))
          .limit(1);
        if (existingPhone) {
          throw createAgentError('Phone number is already registered', 409);
        }
      }

      const [existingCode] = await tx
        .select({ id: agentProfiles.id })
        .from(agentProfiles)
        .where(eq(agentProfiles.verificationCode, normalizedCode))
        .limit(1);
      if (existingCode) {
        throw createAgentError('Verification code is already assigned to another agent', 409);
      }

      const [createdUser] = await tx
        .insert(users)
        .values({
          email: normalizedEmail,
          phone: normalizedPhone,
          name: trimmedName,
          passwordHash,
          role: 'agent',
          emailVerified: true,
          phoneVerified: false,
          isVerified: true,
          status: 'active',
        })
        .returning();

      const [createdProfile] = await tx
        .insert(agentProfiles)
        .values({
          userId: createdUser.id,
          agentType,
          officeId: office ? office.id : null,
          verificationCode: normalizedCode,
          areaOrAddress: resolvedAreaOrAddress,
          openingHours: resolvedOpeningHours,
          contactInfo: resolvedContactInfo,
          cashExposureLimitCentimes: limitCentimes,
          currentExposureCentimes: 0,
          active,
        })
        .returning();

      return {
        agent: serializeAgentProfile({
          user: createdUser,
          profile: createdProfile,
          office,
        }),
      };
    });
  } catch (err) {
    if (err.statusCode) throw err;
    const pgErr = getPgError(err);
    if (pgErr?.code === '23505') {
      const constraint = String(pgErr.constraint || '').toLowerCase();
      if (constraint.includes('verification_code')) {
        throw createAgentError('Verification code is already assigned to another agent', 409);
      }
      if (constraint.includes('phone')) {
        throw createAgentError('Phone number is already registered', 409);
      }
      throw createAgentError('Email is already registered', 409);
    }
    throw err;
  }
}

/**
 * List all employee agents for Admin management.
 */
export async function listAgents(dbClient = db) {
  const rows = await dbClient
    .select({
      user: users,
      profile: agentProfiles,
      office: offices,
    })
    .from(agentProfiles)
    .innerJoin(users, eq(agentProfiles.userId, users.id))
    .leftJoin(offices, eq(agentProfiles.officeId, offices.id))
    .orderBy(asc(agentProfiles.id));

  return {
    agents: rows.map((row) => serializeAgentProfile(row)),
  };
}

/**
 * Update an employee agent's active status, exposure limit, or directory metadata.
 */
export async function updateAgentAccount(
  agentUserIdRaw,
  { active, cashExposureLimitDinars, officeId, areaOrAddress, openingHours, contactInfo },
  dbClient = db
) {
  const agentUserId = parsePositiveId(agentUserIdRaw, 'agentId');

  return dbClient.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        user: users,
        profile: agentProfiles,
      })
      .from(agentProfiles)
      .innerJoin(users, eq(agentProfiles.userId, users.id))
      .where(eq(users.id, agentUserId))
      .for('update')
      .limit(1);

    if (!existing) {
      throw createAgentError('Agent not found', 404);
    }

    const updates = {};
    if (active !== undefined) {
      if (typeof active !== 'boolean') {
        throw createAgentError('active must be a boolean', 400);
      }
      updates.active = active;
    }

    if (cashExposureLimitDinars !== undefined) {
      const limitDinars = parseWholeDinars(cashExposureLimitDinars, {
        fieldLabel: 'cashExposureLimitDinars',
      });
      if (limitDinars * 100 < existing.profile.currentExposureCentimes) {
        throw createAgentError(
          'cashExposureLimitDinars cannot be lower than current unconfirmed exposure',
          400
        );
      }
      updates.cashExposureLimitCentimes = limitDinars * 100;
    }

    let office = null;
    if (officeId !== undefined) {
      if (existing.profile.agentType === 'individual') {
        if (officeId !== null) {
          throw createAgentError('Individual agents cannot be assigned to a fixed office', 400);
        }
        updates.officeId = null;
      } else {
        const parsedOfficeId = parsePositiveId(officeId, 'officeId');
        [office] = await tx
          .select()
          .from(offices)
          .where(eq(offices.id, parsedOfficeId))
          .limit(1);
        if (!office) {
          throw createAgentError('Assigned office not found', 404);
        }
        if (!office.active) {
          throw createAgentError('Assigned office is inactive', 400);
        }
        updates.officeId = office.id;
      }
    } else if (existing.profile.officeId) {
      [office] = await tx
        .select()
        .from(offices)
        .where(eq(offices.id, existing.profile.officeId))
        .limit(1);
    }

    if (areaOrAddress !== undefined) {
      updates.areaOrAddress = requireNonEmptyString(areaOrAddress, 'areaOrAddress');
    }
    if (openingHours !== undefined) {
      updates.openingHours = requireNonEmptyString(openingHours, 'openingHours');
    }
    if (contactInfo !== undefined) {
      updates.contactInfo = requireNonEmptyString(contactInfo, 'contactInfo');
    }

    if (Object.keys(updates).length === 0) {
      throw createAgentError('At least one field is required to update agent', 400);
    }

    updates.updatedAt = sql`now()`;

    const [updatedProfile] = await tx
      .update(agentProfiles)
      .set(updates)
      .where(eq(agentProfiles.id, existing.profile.id))
      .returning();

    return {
      agent: serializeAgentProfile({
        user: existing.user,
        profile: updatedProfile,
        office,
      }),
    };
  });
}

/**
 * Authenticated Agent self-profile and cash exposure cap view.
 */
export async function getAgentOwnProfile(userId, dbClient = db) {
  const [row] = await dbClient
    .select({
      user: users,
      profile: agentProfiles,
      office: offices,
    })
    .from(agentProfiles)
    .innerJoin(users, eq(agentProfiles.userId, users.id))
    .leftJoin(offices, eq(agentProfiles.officeId, offices.id))
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) {
    throw createAgentError('Agent profile not found', 404);
  }

  return {
    agent: serializeAgentProfile(row),
  };
}

function serializePublicOffice(office) {
  if (!office) return null;
  return {
    id: office.id,
    name: office.name,
    address: office.address,
    city: office.city ?? null,
    openingHours: office.openingHours,
    contactInfo: office.contactInfo,
  };
}

function serializePublicAgent({ user, profile, office = null }) {
  const roleLabel =
    profile.agentType === 'fixed_office'
      ? 'Fixed-Location Office / Partner Point'
      : 'Individual Agent';
  const displaySummary =
    profile.agentType === 'fixed_office' && office
      ? `Active Fixed-Location Office Agent — ${office.name}`
      : `Active Individual Agent — ${profile.areaOrAddress}`;

  return {
    id: user.id,
    name: user.name,
    agentType: profile.agentType,
    roleLabel,
    displaySummary,
    verificationCode: profile.verificationCode,
    office: serializePublicOffice(office),
    areaOrAddress: profile.areaOrAddress,
    openingHours: profile.openingHours,
    contactInfo: profile.contactInfo,
  };
}

/**
 * Customer-facing directory of active Fixed-Location Offices and employee Agents (Task 23).
 * Excludes inactive/suspended agents and omits internal credentials, emails, and exposure caps.
 */
export async function getCustomerAgentDirectory(dbClient = db) {
  const activeOfficeRows = await dbClient
    .select()
    .from(offices)
    .where(eq(offices.active, true))
    .orderBy(asc(offices.id));

  const activeAgentRows = await dbClient
    .select({
      user: users,
      profile: agentProfiles,
      office: offices,
    })
    .from(agentProfiles)
    .innerJoin(users, eq(agentProfiles.userId, users.id))
    .leftJoin(offices, eq(agentProfiles.officeId, offices.id))
    .where(
      and(
        eq(users.role, 'agent'),
        eq(users.status, 'active'),
        eq(agentProfiles.active, true),
        or(
          eq(agentProfiles.agentType, 'individual'),
          and(eq(agentProfiles.agentType, 'fixed_office'), eq(offices.active, true))
        )
      )
    )
    .orderBy(asc(agentProfiles.id));

  return {
    offices: activeOfficeRows.map(serializePublicOffice),
    agents: activeAgentRows.map(serializePublicAgent),
    antiImpersonationNotice: ANTI_IMPERSONATION_NOTICE,
  };
}

/**
 * Authenticated customer in-app Agent Identity Verification by verificationCode or agent userId (Task 23).
 * Flags inactive or suspended agents as invalid/unselectable.
 */
export async function verifyAgentInApp(identifierRaw, dbClient = db) {
  if (typeof identifierRaw !== 'string' || identifierRaw.trim() === '') {
    throw createAgentError('Verification code or agent ID is required', 400);
  }
  const trimmed = identifierRaw.trim();
  const isNumericId = /^[1-9]\d*$/.test(trimmed);
  const whereClause = isNumericId
    ? eq(users.id, Number(trimmed))
    : eq(agentProfiles.verificationCode, trimmed.toUpperCase());

  const [row] = await dbClient
    .select({
      user: users,
      profile: agentProfiles,
      office: offices,
    })
    .from(agentProfiles)
    .innerJoin(users, eq(agentProfiles.userId, users.id))
    .leftJoin(offices, eq(agentProfiles.officeId, offices.id))
    .where(and(eq(users.role, 'agent'), whereClause))
    .limit(1);

  if (!row) {
    throw createAgentError('Agent not found', 404);
  }

  const officeInactive =
    row.profile.agentType === 'fixed_office' && (!row.office || !row.office.active);
  const isSuspended = row.user.status === 'suspended';
  const isInactive = !row.profile.active || officeInactive;

  if (isSuspended || isInactive) {
    return {
      valid: false,
      active: false,
      selectable: false,
      status: isSuspended ? 'suspended' : 'inactive',
      verificationCode: row.profile.verificationCode,
      warning:
        'This agent is currently inactive or suspended and cannot be selected for cash transactions.',
      antiImpersonationNotice: ANTI_IMPERSONATION_NOTICE,
    };
  }

  return {
    valid: true,
    active: true,
    selectable: true,
    status: 'active',
    agent: serializePublicAgent(row),
    antiImpersonationNotice: ANTI_IMPERSONATION_NOTICE,
  };
}
