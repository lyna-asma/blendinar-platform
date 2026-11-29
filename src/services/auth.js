import bcrypt from 'bcryptjs';
import { and, desc, eq, ne, or } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, otpCodes } from '../db/schema.js';
import { createOtp } from './otp.js';
import { ensureWalletInTx } from './wallet.js';
import { generateToken } from '../middleware/auth.js';
import {
  validateMerchantOnboardingInput,
  upsertMerchantOnboardingInTx,
} from './merchant.js';

export const EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const PHONE_REGEX = /^0\d{8,9}$/;

function createAuthError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getPgError(err) {
  if (err?.code) return err;
  if (err?.cause?.code) return err.cause;
  return null;
}

export function normalizeEmail(rawEmail, { requiredMessage = 'Email is required' } = {}) {
  if (typeof rawEmail !== 'string') {
    throw createAuthError(requiredMessage, 400);
  }
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed) {
    throw createAuthError(requiredMessage, 400);
  }
  const atIndex = trimmed.indexOf('@');
  if (
    trimmed.length > 254 ||
    atIndex <= 0 ||
    atIndex > 64 ||
    trimmed.slice(0, atIndex).includes('..') ||
    !EMAIL_REGEX.test(trimmed)
  ) {
    throw createAuthError('Invalid email format', 400);
  }
  return trimmed;
}

export function normalizeOptionalPhone(rawPhone) {
  if (rawPhone === undefined || rawPhone === null) {
    return null;
  }
  if (typeof rawPhone !== 'string') {
    throw createAuthError('Invalid phone format', 400);
  }
  const trimmed = rawPhone.trim();
  if (trimmed === '') {
    return null;
  }
  if (!PHONE_REGEX.test(trimmed)) {
    throw createAuthError('Invalid phone format', 400);
  }
  return trimmed;
}

export function validateRequiredPhone(rawPhone) {
  if (typeof rawPhone !== 'string' || rawPhone.trim() === '') {
    throw createAuthError('Valid phone number is required', 400);
  }
  const trimmed = rawPhone.trim();
  if (!PHONE_REGEX.test(trimmed)) {
    throw createAuthError('Invalid phone format', 400);
  }
  return trimmed;
}

function serializeRegistrationUser(user) {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone ?? null,
    name: user.name,
    role: user.role,
    emailVerified: Boolean(user.emailVerified),
    phoneVerified: Boolean(user.phoneVerified),
    isVerified: Boolean(user.isVerified),
  };
}

function validateOtpRecord(latestOtp, trimmedCode, missingMessage) {
  if (!latestOtp) {
    throw createAuthError(missingMessage, 400);
  }
  if (latestOtp.used) {
    throw createAuthError('OTP code has already been used', 400);
  }
  if (new Date() > new Date(latestOtp.expiresAt)) {
    throw createAuthError('OTP code has expired', 400);
  }
  if (latestOtp.code !== trimmedCode) {
    throw createAuthError('Invalid OTP code', 400);
  }
}

export async function registerUser({
  email,
  phone,
  name,
  password,
  role = 'customer',
  businessName,
  websiteUrl,
  category,
  ccpAccountDetails,
  instagramHandle,
  contactInfo,
}) {
  if (role === 'admin' || role === 'agent') {
    throw createAuthError('Admin and agent accounts cannot be self-registered', 403);
  }
  if (role !== 'customer' && role !== 'merchant') {
    throw createAuthError('Invalid role specified', 400);
  }

  const normalizedEmail = normalizeEmail(email, {
    requiredMessage: 'Email, name, and password are required',
  });

  if (typeof name !== 'string' || name.trim() === '') {
    throw createAuthError('Email, name, and password are required', 400);
  }
  const trimmedName = name.trim();

  if (typeof password !== 'string' || password.length === 0) {
    throw createAuthError('Email, name, and password are required', 400);
  }
  if (password.length < 6) {
    throw createAuthError('Password must be at least 6 characters long', 400);
  }

  const normalizedPhone = normalizeOptionalPhone(phone);

  const hasMerchantOnboardingFields =
    role === 'merchant' &&
    (businessName !== undefined ||
      websiteUrl !== undefined ||
      category !== undefined ||
      ccpAccountDetails !== undefined ||
      instagramHandle !== undefined ||
      contactInfo !== undefined);

  if (hasMerchantOnboardingFields) {
    validateMerchantOnboardingInput({
      businessName,
      websiteUrl,
      category,
      ccpAccountDetails,
      instagramHandle,
      contactInfo,
      fallbackName: trimmedName,
    });
  }

  const passwordHash = await bcrypt.hash(password, 10);

  try {
    return await db.transaction(async (tx) => {
      const [existingUser] = await tx
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .for('update')
        .limit(1);

      if (existingUser) {
        if (existingUser.emailVerified || existingUser.isVerified) {
          throw createAuthError('Email is already registered and verified', 409);
        }

        if (normalizedPhone !== null) {
          const [phoneOwner] = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.phone, normalizedPhone), ne(users.id, existingUser.id)))
            .limit(1);
          if (phoneOwner) {
            throw createAuthError('Phone number is already registered', 409);
          }
        }

        const [updatedUser] = await tx
          .update(users)
          .set({
            name: trimmedName,
            passwordHash,
            role,
            phone: normalizedPhone,
            phoneVerified: false,
            emailVerified: false,
            isVerified: false,
          })
          .where(eq(users.id, existingUser.id))
          .returning();

        let merchantOnboarding = null;
        if (hasMerchantOnboardingFields) {
          merchantOnboarding = await upsertMerchantOnboardingInTx(tx, {
            merchantUserId: updatedUser.id,
            businessName,
            websiteUrl,
            category,
            ccpAccountDetails,
            instagramHandle,
            contactInfo,
            fallbackName: trimmedName,
          });
        }

        await createOtp(
          {
            userId: updatedUser.id,
            email: normalizedEmail,
            phone: null,
            target: normalizedEmail,
            purpose: 'register',
          },
          tx
        );

        return {
          statusCode: 200,
          body: {
            message: 'Account already exists but unverified. A new verification OTP has been sent.',
            user: serializeRegistrationUser(updatedUser),
            ...(merchantOnboarding
              ? {
                  merchantProfile: merchantOnboarding.profile,
                  subscription: merchantOnboarding.subscription,
                }
              : {}),
            otpSent: true,
          },
        };
      }

      if (normalizedPhone !== null) {
        const [phoneOwner] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.phone, normalizedPhone))
          .limit(1);
        if (phoneOwner) {
          throw createAuthError('Phone number is already registered', 409);
        }
      }

      const [newUser] = await tx
        .insert(users)
        .values({
          email: normalizedEmail,
          phone: normalizedPhone,
          name: trimmedName,
          passwordHash,
          role,
          emailVerified: false,
          phoneVerified: false,
          isVerified: false,
        })
        .returning();

      let merchantOnboarding = null;
      if (hasMerchantOnboardingFields) {
        merchantOnboarding = await upsertMerchantOnboardingInTx(tx, {
          merchantUserId: newUser.id,
          businessName,
          websiteUrl,
          category,
          ccpAccountDetails,
          instagramHandle,
          contactInfo,
          fallbackName: trimmedName,
        });
      }

      await createOtp(
        {
          userId: newUser.id,
          email: normalizedEmail,
          phone: null,
          target: normalizedEmail,
          purpose: 'register',
        },
        tx
      );

      return {
        statusCode: 201,
        body: {
          message: 'Registration successful. Please verify your email with the OTP sent.',
          user: serializeRegistrationUser(newUser),
          ...(merchantOnboarding
            ? {
                merchantProfile: merchantOnboarding.profile,
                subscription: merchantOnboarding.subscription,
              }
            : {}),
          otpSent: true,
        },
      };
    });
  } catch (err) {
    if (err.statusCode) throw err;
    const pgErr = getPgError(err);
    if (pgErr?.code === '23505') {
      const constraint = String(pgErr.constraint || '').toLowerCase();
      if (constraint.includes('phone')) {
        throw createAuthError('Phone number is already registered', 409);
      }
      throw createAuthError('Email is already registered', 409);
    }
    throw err;
  }
}

export async function verifyRegistrationOtp({ email, phone, code }) {
  if (typeof code !== 'string' || code.trim() === '') {
    throw createAuthError('Email and OTP code are required', 400);
  }
  const trimmedCode = code.trim();

  let lookupByEmail = true;
  let lookupValue = '';

  if (email !== undefined) {
    if (typeof email !== 'string' || email.trim() === '') {
      throw createAuthError('Email and OTP code are required', 400);
    }
    lookupByEmail = true;
    lookupValue = email.trim().toLowerCase();
  } else if (phone !== undefined) {
    if (typeof phone !== 'string' || phone.trim() === '') {
      throw createAuthError('Phone and OTP code are required', 400);
    }
    lookupByEmail = false;
    lookupValue = phone.trim();
  } else {
    throw createAuthError('Email and OTP code are required', 400);
  }

  return await db.transaction(async (tx) => {
    const [lockedUser] = await tx
      .select()
      .from(users)
      .where(lookupByEmail ? eq(users.email, lookupValue) : eq(users.phone, lookupValue))
      .for('update')
      .limit(1);

    if (!lockedUser) {
      throw createAuthError('No user registered with this account', 404);
    }

    if (lockedUser.emailVerified && lockedUser.isVerified) {
      await ensureWalletInTx(tx, lockedUser.id);
      return {
        message: 'Account is already verified',
        user: {
          id: lockedUser.id,
          email: lockedUser.email,
          phone: lockedUser.phone ?? null,
          emailVerified: true,
          phoneVerified: Boolean(lockedUser.phoneVerified),
          isVerified: true,
        },
      };
    }

    const otpTargetMatch = lookupByEmail
      ? or(
          eq(otpCodes.userId, lockedUser.id),
          eq(otpCodes.target, lookupValue),
          eq(otpCodes.email, lookupValue)
        )
      : or(
          eq(otpCodes.userId, lockedUser.id),
          eq(otpCodes.target, lookupValue),
          eq(otpCodes.phone, lookupValue)
        );

    const [latestOtp] = await tx
      .select()
      .from(otpCodes)
      .where(and(eq(otpCodes.purpose, 'register'), otpTargetMatch))
      .orderBy(desc(otpCodes.createdAt), desc(otpCodes.id))
      .for('update')
      .limit(1);

    validateOtpRecord(latestOtp, trimmedCode, 'No OTP code found for this account');

    await tx.update(otpCodes).set({ used: true }).where(eq(otpCodes.id, latestOtp.id));

    const [verifiedUser] = await tx
      .update(users)
      .set({ emailVerified: true, isVerified: true })
      .where(eq(users.id, lockedUser.id))
      .returning();

    await ensureWalletInTx(tx, verifiedUser.id);

    return {
      message: 'Account verified successfully',
      user: {
        id: verifiedUser.id,
        email: verifiedUser.email,
        phone: verifiedUser.phone ?? null,
        emailVerified: true,
        phoneVerified: Boolean(verifiedUser.phoneVerified),
        isVerified: true,
      },
    };
  });
}

export async function loginUser({ email, phone, password }) {
  if (typeof password !== 'string' || password.length === 0) {
    throw createAuthError('Email and password are required', 400);
  }

  let whereClause;
  if (email !== undefined) {
    if (typeof email !== 'string' || email.trim() === '') {
      throw createAuthError('Email and password are required', 400);
    }
    whereClause = eq(users.email, email.trim().toLowerCase());
  } else if (phone !== undefined) {
    if (typeof phone !== 'string' || phone.trim() === '') {
      throw createAuthError('Phone and password are required', 400);
    }
    whereClause = eq(users.phone, phone.trim());
  } else {
    throw createAuthError('Email and password are required', 400);
  }

  const [user] = await db.select().from(users).where(whereClause).limit(1);

  if (!user) {
    throw createAuthError('Invalid email or password', 401);
  }

  const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
  if (!isPasswordValid) {
    throw createAuthError('Invalid email or password', 401);
  }

  if (!user.emailVerified || !user.isVerified) {
    throw createAuthError('Account is not verified. Please verify your email address.', 403);
  }

  const userPayload = {
    id: user.id,
    email: user.email,
    phone: user.phone ?? null,
    name: user.name,
    role: user.role,
  };

  const token = generateToken(userPayload);

  if (user.status === 'suspended') {
    const suspendedAt = user.suspendedAt ? new Date(user.suspendedAt).toISOString() : null;
    const suspendedReason = user.suspendedReason ?? null;
    return {
      token,
      user: {
        ...userPayload,
        status: 'suspended',
        readOnly: true,
        suspendedAt,
        suspendedReason,
      },
      status: 'suspended',
      readOnly: true,
      suspendedAt,
      suspendedReason,
      suspensionNotice:
        'Account suspended (Read-Only Mode). Existing balances and transaction history are preserved; financial and state-changing actions are disabled pending Admin review.',
    };
  }

  return {
    token,
    user: userPayload,
  };
}

export async function sendPhoneVerificationOtp({ userId, phone }) {
  const trimmedPhone = validateRequiredPhone(phone);

  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) {
    throw createAuthError('User not found', 404);
  }

  if (user.phone === trimmedPhone && user.phoneVerified) {
    throw createAuthError('This phone number is already verified on your account', 400);
  }

  const [otherOwner] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.phone, trimmedPhone), ne(users.id, userId)))
    .limit(1);

  if (otherOwner) {
    throw createAuthError('Phone number is already registered to another account', 409);
  }

  await createOtp({
    userId,
    email: null,
    phone: trimmedPhone,
    target: trimmedPhone,
    purpose: 'verify_phone',
  });

  return {
    message: 'Phone verification OTP sent',
    phone: trimmedPhone,
    otpSent: true,
  };
}

export async function verifyPhoneOtp({ userId, phone, code }) {
  const trimmedPhone = validateRequiredPhone(phone);
  if (typeof code !== 'string' || code.trim() === '') {
    throw createAuthError('Phone and OTP code are required', 400);
  }
  const trimmedCode = code.trim();

  try {
    return await db.transaction(async (tx) => {
      const [lockedUser] = await tx
        .select()
        .from(users)
        .where(eq(users.id, userId))
        .for('update')
        .limit(1);

      if (!lockedUser) {
        throw createAuthError('User not found', 404);
      }

      const [latestOtp] = await tx
        .select()
        .from(otpCodes)
        .where(
          and(
            eq(otpCodes.userId, userId),
            eq(otpCodes.target, trimmedPhone),
            eq(otpCodes.purpose, 'verify_phone')
          )
        )
        .orderBy(desc(otpCodes.createdAt), desc(otpCodes.id))
        .for('update')
        .limit(1);

      validateOtpRecord(latestOtp, trimmedCode, 'No phone verification OTP found');

      const [otherOwner] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.phone, trimmedPhone), ne(users.id, userId)))
        .limit(1);

      if (otherOwner) {
        throw createAuthError('Phone number is already registered to another account', 409);
      }

      await tx.update(otpCodes).set({ used: true }).where(eq(otpCodes.id, latestOtp.id));

      const [updatedUser] = await tx
        .update(users)
        .set({
          phone: trimmedPhone,
          phoneVerified: true,
        })
        .where(eq(users.id, userId))
        .returning();

      return {
        message: 'Phone number verified successfully',
        user: {
          id: updatedUser.id,
          email: updatedUser.email,
          phone: updatedUser.phone,
          phoneVerified: Boolean(updatedUser.phoneVerified),
          emailVerified: Boolean(updatedUser.emailVerified),
          isVerified: Boolean(updatedUser.isVerified),
        },
      };
    });
  } catch (err) {
    if (err.statusCode) throw err;
    const pgErr = getPgError(err);
    if (pgErr?.code === '23505') {
      throw createAuthError('Phone number is already registered to another account', 409);
    }
    throw err;
  }
}

export async function requestPasswordRecovery({ phone }) {
  const trimmedPhone = validateRequiredPhone(phone);

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.phone, trimmedPhone))
    .limit(1);

  if (!user) {
    throw createAuthError('No account found with this phone number', 404);
  }

  if (!user.phoneVerified || !user.emailVerified) {
    throw createAuthError(
      'Verified phone and verified email are required for password recovery',
      400
    );
  }

  await createOtp({
    userId: user.id,
    email: null,
    phone: trimmedPhone,
    target: trimmedPhone,
    purpose: 'recovery',
  });

  return {
    message: 'Recovery OTP sent to verified phone',
    phone: trimmedPhone,
    otpSent: true,
  };
}

export async function recoverPassword({ phone, code, newPassword }) {
  const trimmedPhone = validateRequiredPhone(phone);
  if (typeof code !== 'string' || code.trim() === '') {
    throw createAuthError('Phone, OTP code, and newPassword are required', 400);
  }
  const trimmedCode = code.trim();

  if (typeof newPassword !== 'string' || newPassword.length < 6) {
    throw createAuthError('Password must be at least 6 characters long', 400);
  }

  return await db.transaction(async (tx) => {
    const [lockedUser] = await tx
      .select()
      .from(users)
      .where(eq(users.phone, trimmedPhone))
      .for('update')
      .limit(1);

    if (!lockedUser) {
      throw createAuthError('No account found with this phone number', 404);
    }

    if (!lockedUser.phoneVerified || !lockedUser.emailVerified) {
      throw createAuthError(
        'Verified phone and verified email are required for password recovery',
        400
      );
    }

    const [latestOtp] = await tx
      .select()
      .from(otpCodes)
      .where(
        and(
          eq(otpCodes.userId, lockedUser.id),
          eq(otpCodes.target, trimmedPhone),
          eq(otpCodes.purpose, 'recovery')
        )
      )
      .orderBy(desc(otpCodes.createdAt), desc(otpCodes.id))
      .for('update')
      .limit(1);

    validateOtpRecord(latestOtp, trimmedCode, 'No recovery OTP found for this phone number');

    const passwordHash = await bcrypt.hash(newPassword, 10);

    await tx.update(otpCodes).set({ used: true }).where(eq(otpCodes.id, latestOtp.id));

    const [updatedUser] = await tx
      .update(users)
      .set({ passwordHash })
      .where(eq(users.id, lockedUser.id))
      .returning();

    return {
      message: 'Password reset successfully',
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        phone: updatedUser.phone ?? null,
        name: updatedUser.name,
        role: updatedUser.role,
      },
    };
  });
}
