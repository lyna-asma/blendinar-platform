import { eq, or, desc, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  users,
  wallets,
  transactions,
  merchantProfiles,
  merchantSubscriptions,
  merchantAudits,
} from '../db/schema.js';
import { parseWholeDinars } from './validation.js';
import { ensureWalletInTx } from './wallet.js';
import { ensurePlatformConfigInTx } from './config.js';

export const DEFAULT_MONTHLY_SUBSCRIPTION_FEE_DINARS = 2000;
export const DEFAULT_MONTHLY_SUBSCRIPTION_FEE_CENTIMES = 200000;
export const SUBSCRIPTION_PERIOD_DAYS = 30;
export const SUBSCRIPTION_PERIOD_MS = SUBSCRIPTION_PERIOD_DAYS * 24 * 60 * 60 * 1000;

export const INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'instagr.am',
  'www.instagr.am',
]);

function createMerchantError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parsePositiveId(rawId, label = 'Invalid merchant ID') {
  const str = String(rawId ?? '');
  if (!/^[1-9]\d*$/.test(str)) {
    throw createMerchantError(label, 400);
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed)) {
    throw createMerchantError(label, 400);
  }
  return parsed;
}

/**
 * Validate and normalize external merchant website URL (R9-B):
 * - Required valid http: or https: URL
 * - Valid hostname with a dot (e.g. saharacrafts.dz)
 * - Explicitly rejects javascript:, data:, file:, and Instagram-only profile URLs
 */
export function validateMerchantWebsiteUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw createMerchantError(
      'External website URL is required (Instagram-only stores without a website are not supported in v1)',
      400
    );
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    throw createMerchantError('Website URL is too long', 400);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createMerchantError('Invalid website URL: must be a valid http:// or https:// URL', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createMerchantError(
      'Invalid website URL scheme: only http:// and https:// URLs are allowed',
      400
    );
  }

  if (parsed.username || parsed.password) {
    throw createMerchantError('Website URL must not contain embedded credentials', 400);
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    !hostname.includes('.') ||
    hostname.startsWith('.') ||
    hostname.endsWith('.')
  ) {
    throw createMerchantError('Invalid website URL domain', 400);
  }

  if (INSTAGRAM_HOSTS.has(hostname) || hostname.endsWith('.instagram.com')) {
    throw createMerchantError(
      'Instagram-only merchants without an external website are not supported in v1',
      400
    );
  }

  return {
    websiteUrl: parsed.toString(),
    websiteDomain: hostname,
  };
}

export function validateMerchantOnboardingInput({
  businessName,
  websiteUrl,
  category,
  ccpAccountDetails,
  instagramHandle,
  contactInfo,
  fallbackName = null,
}) {
  const effectiveBusinessName =
    typeof businessName === 'string' && businessName.trim() !== ''
      ? businessName.trim()
      : typeof fallbackName === 'string' && fallbackName.trim() !== ''
        ? fallbackName.trim()
        : '';

  if (!effectiveBusinessName) {
    throw createMerchantError('Business name is required', 400);
  }

  const { websiteUrl: normalizedWebsiteUrl, websiteDomain } =
    validateMerchantWebsiteUrl(websiteUrl);

  if (typeof category !== 'string' || category.trim() === '') {
    throw createMerchantError('Business category is required', 400);
  }

  if (typeof ccpAccountDetails !== 'string' || ccpAccountDetails.trim() === '') {
    throw createMerchantError('CCP payout account details are required', 400);
  }

  let normalizedInstagram = null;
  if (instagramHandle !== undefined && instagramHandle !== null) {
    if (typeof instagramHandle !== 'string') {
      throw createMerchantError('instagramHandle must be a string', 400);
    }
    const trimmedIg = instagramHandle.trim();
    if (trimmedIg !== '') {
      normalizedInstagram = trimmedIg.startsWith('@') ? trimmedIg : `@${trimmedIg}`;
    }
  }

  let normalizedContact = null;
  if (contactInfo !== undefined && contactInfo !== null) {
    if (typeof contactInfo !== 'string') {
      throw createMerchantError('contactInfo must be a string', 400);
    }
    const trimmedContact = contactInfo.trim();
    if (trimmedContact !== '') {
      normalizedContact = trimmedContact;
    }
  }

  return {
    businessName: effectiveBusinessName,
    websiteUrl: normalizedWebsiteUrl,
    websiteDomain,
    category: category.trim(),
    ccpAccountDetails: ccpAccountDetails.trim(),
    instagramHandle: normalizedInstagram,
    contactInfo: normalizedContact,
  };
}

function toIsoOrNull(val) {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export function serializeMerchantProfile(profile) {
  if (!profile) return null;
  const isVerifiedMerchant = profile.verificationStatus === 'verified';
  return {
    id: profile.id,
    userId: profile.userId,
    businessName: profile.businessName,
    websiteUrl: profile.websiteUrl,
    websiteDomain: profile.websiteDomain,
    category: profile.category,
    ccpAccountDetails: profile.ccpAccountDetails,
    instagramHandle: profile.instagramHandle ?? null,
    contactInfo: profile.contactInfo ?? null,
    verificationStatus: profile.verificationStatus,
    verificationBadge: isVerifiedMerchant
      ? 'Verified Merchant'
      : 'Unverified Merchant — Live Payments Blocked (0 DZD Limit)',
    livePaymentLimitDinars: isVerifiedMerchant ? 50000 : 0,
    livePaymentsAllowed: isVerifiedMerchant,
    verifiedByAdminId: profile.verifiedByAdminId ?? null,
    verifiedAt: toIsoOrNull(profile.verifiedAt),
    verificationNotes: profile.verificationNotes ?? null,
    createdAt: toIsoOrNull(profile.createdAt),
    updatedAt: toIsoOrNull(profile.updatedAt),
  };
}

export function serializeMerchantSubscription(subscription, verificationStatus = 'unverified') {
  if (!subscription) return null;
  const monthlyFeeCentimes = Number(subscription.monthlyFeeCentimes);
  const monthlyFeeDinars = Math.floor(monthlyFeeCentimes / 100);
  const now = new Date();
  const periodEnd = subscription.currentPeriodEnd ? new Date(subscription.currentPeriodEnd) : null;

  const isExpired =
    subscription.status === 'active' && periodEnd !== null && now.getTime() > periodEnd.getTime();
  const effectiveStatus = isExpired ? 'past_due' : subscription.status;

  const daysUntilRenewal =
    periodEnd !== null
      ? Math.max(0, Math.ceil((periodEnd.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)))
      : null;

  const nearRenewal =
    effectiveStatus === 'active' && daysUntilRenewal !== null && daysUntilRenewal <= 5;
  const renewalBannerVisible =
    effectiveStatus === 'past_due' || effectiveStatus === 'canceled' || nearRenewal;

  let renewalBannerMessage = null;
  if (effectiveStatus === 'pending_verification') {
    renewalBannerMessage =
      '30-day monthly subscription clock (2,000 DZD/month) will start only on the day Admin marks your store Verified (O-07).';
  } else if (effectiveStatus === 'past_due') {
    renewalBannerMessage =
      'Monthly B2B subscription is past due: creating new Hosted Checkout sessions is blocked (403 Merchant subscription required) until renewed. Your already-earned Merchant Payable Balance remains safe and settles normally via daily CCP payout.';
  } else if (effectiveStatus === 'canceled') {
    renewalBannerMessage =
      'Monthly B2B subscription is canceled: creating new Hosted Checkout sessions is blocked (403 Merchant subscription required). Any remaining Merchant Payable Balance settles cleanly.';
  } else if (nearRenewal) {
    renewalBannerMessage = `Monthly B2B subscription renews in ${daysUntilRenewal} day(s) (${monthlyFeeDinars} DZD/month).`;
  }

  return {
    id: subscription.id,
    merchantId: subscription.merchantId,
    monthlyFeeDinars,
    monthlyFeeCentimes,
    status: effectiveStatus,
    checkoutCreationAllowed:
      verificationStatus === 'verified' && effectiveStatus === 'active',
    clockStarted: subscription.currentPeriodStart !== null,
    currentPeriodStart: toIsoOrNull(subscription.currentPeriodStart),
    currentPeriodEnd: toIsoOrNull(subscription.currentPeriodEnd),
    daysUntilRenewal,
    renewalBannerVisible,
    renewalBannerMessage,
    separateFromPayableBalance: true,
    confirmedByAdminId: subscription.confirmedByAdminId ?? null,
    createdAt: toIsoOrNull(subscription.createdAt),
    updatedAt: toIsoOrNull(subscription.updatedAt),
  };
}

/**
 * Create or update a merchant's onboarding profile + initialize their Stream 1 B2B subscription
 * inside an existing transaction or standalone call (Task 12 / Task 27, R6-B, R9-B, O-06b, O-07).
 */
export async function upsertMerchantOnboardingInTx(
  tx,
  {
    merchantUserId,
    businessName,
    websiteUrl,
    category,
    ccpAccountDetails,
    instagramHandle,
    contactInfo,
    fallbackName = null,
  }
) {
  const validated = validateMerchantOnboardingInput({
    businessName,
    websiteUrl,
    category,
    ccpAccountDetails,
    instagramHandle,
    contactInfo,
    fallbackName,
  });

  const [existingProfile] = await tx
    .select()
    .from(merchantProfiles)
    .where(eq(merchantProfiles.userId, merchantUserId))
    .for('update')
    .limit(1);

  let profile;
  const now = new Date();

  if (existingProfile) {
    [profile] = await tx
      .update(merchantProfiles)
      .set({
        businessName: validated.businessName,
        websiteUrl: validated.websiteUrl,
        websiteDomain: validated.websiteDomain,
        category: validated.category,
        ccpAccountDetails: validated.ccpAccountDetails,
        instagramHandle: validated.instagramHandle,
        contactInfo: validated.contactInfo,
        updatedAt: now,
      })
      .where(eq(merchantProfiles.id, existingProfile.id))
      .returning();
  } else {
    [profile] = await tx
      .insert(merchantProfiles)
      .values({
        userId: merchantUserId,
        businessName: validated.businessName,
        websiteUrl: validated.websiteUrl,
        websiteDomain: validated.websiteDomain,
        category: validated.category,
        ccpAccountDetails: validated.ccpAccountDetails,
        instagramHandle: validated.instagramHandle,
        contactInfo: validated.contactInfo,
        verificationStatus: 'unverified',
      })
      .returning();
  }

  let [subscription] = await tx
    .select()
    .from(merchantSubscriptions)
    .where(eq(merchantSubscriptions.merchantId, merchantUserId))
    .for('update')
    .limit(1);

  if (!subscription) {
    // O-06b & O-07 Confirmed: Store starts Unverified and 30-day subscription clock
    // only starts on the day Admin marks the store Verified.
    const cfg = await ensurePlatformConfigInTx(tx, { forUpdate: false });
    [subscription] = await tx
      .insert(merchantSubscriptions)
      .values({
        merchantId: merchantUserId,
        monthlyFeeCentimes: Number(cfg.merchantMonthlySubscriptionCentimes),
        status: 'pending_verification',
        currentPeriodStart: null,
        currentPeriodEnd: null,
      })
      .returning();
  }

  return {
    profile: serializeMerchantProfile(profile),
    subscription: serializeMerchantSubscription(subscription, profile.verificationStatus),
  };
}

/**
 * Standalone onboarding / profile update for an authenticated merchant (`PUT /api/merchant/profile`)
 */
export async function upsertMerchantProfile(
  {
    merchantUserId,
    businessName,
    websiteUrl,
    category,
    ccpAccountDetails,
    instagramHandle,
    contactInfo,
  },
  dbClient = db
) {
  const parsedMerchantId = parsePositiveId(merchantUserId);

  return await dbClient.transaction(async (tx) => {
    const [merchantUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!merchantUser || merchantUser.role !== 'merchant') {
      throw createMerchantError('Merchant not found', 404);
    }

    if (merchantUser.status === 'suspended') {
      throw createMerchantError('Account suspended', 403);
    }

    await ensureWalletInTx(tx, merchantUser.id);

    const { profile, subscription } = await upsertMerchantOnboardingInTx(tx, {
      merchantUserId: merchantUser.id,
      businessName,
      websiteUrl,
      category,
      ccpAccountDetails,
      instagramHandle,
      contactInfo,
      fallbackName: merchantUser.name,
    });

    return {
      message: 'Merchant onboarding profile saved',
      merchant: {
        id: merchantUser.id,
        email: merchantUser.email,
        name: merchantUser.name,
        role: merchantUser.role,
        profile,
        subscription,
      },
    };
  });
}

/**
 * Retrieve merchant profile, subscription status, and payable balance (`GET /api/merchant/profile`)
 */
export async function getMerchantProfile({ merchantUserId }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantUserId);

  const [merchantUser] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, parsedMerchantId))
    .limit(1);

  if (!merchantUser || merchantUser.role !== 'merchant') {
    throw createMerchantError('Merchant not found', 404);
  }

  const [profile] = await dbClient
    .select()
    .from(merchantProfiles)
    .where(eq(merchantProfiles.userId, parsedMerchantId))
    .limit(1);

  let [subscription] = await dbClient
    .select()
    .from(merchantSubscriptions)
    .where(eq(merchantSubscriptions.merchantId, parsedMerchantId))
    .limit(1);

  // Lazy past_due synchronization if currentPeriodEnd has elapsed
  if (
    subscription &&
    subscription.status === 'active' &&
    subscription.currentPeriodEnd &&
    new Date() > new Date(subscription.currentPeriodEnd)
  ) {
    [subscription] = await dbClient
      .update(merchantSubscriptions)
      .set({ status: 'past_due', updatedAt: new Date() })
      .where(eq(merchantSubscriptions.id, subscription.id))
      .returning();
  }

  const [wallet] = await dbClient
    .select()
    .from(wallets)
    .where(eq(wallets.userId, parsedMerchantId))
    .limit(1);

  const payableBalanceCentimes = wallet ? Number(wallet.balance) : 0;
  const payableBalanceDinars = Math.floor(payableBalanceCentimes / 100);
  const verificationStatus = profile ? profile.verificationStatus : 'unverified';

  return {
    merchant: {
      id: merchantUser.id,
      email: merchantUser.email,
      phone: merchantUser.phone ?? null,
      name: merchantUser.name,
      role: merchantUser.role,
      status: merchantUser.status,
      onboarded: Boolean(profile),
      verificationStatus,
      payableBalanceDinars,
      payableBalanceCentimes,
      profile: serializeMerchantProfile(profile),
      subscription: serializeMerchantSubscription(subscription, verificationStatus),
    },
  };
}

/**
 * Retrieve merchant payable balance, verification status, and subscription renewal cues
 * (`GET /api/merchant/balance`)
 */
export async function getMerchantBalance({ merchantUserId }, dbClient = db) {
  const { merchant } = await getMerchantProfile({ merchantUserId }, dbClient);

  return {
    merchantId: merchant.id,
    businessName: merchant.profile?.businessName ?? merchant.name,
    websiteUrl: merchant.profile?.websiteUrl ?? null,
    websiteDomain: merchant.profile?.websiteDomain ?? null,
    ccpAccountDetails: merchant.profile?.ccpAccountDetails ?? null,
    onboarded: merchant.onboarded,
    verificationStatus: merchant.verificationStatus,
    verificationBadge:
      merchant.profile?.verificationBadge ??
      'Unverified Merchant — Live Payments Blocked (0 DZD Limit)',
    livePaymentsAllowed: merchant.verificationStatus === 'verified',
    livePaymentLimitDinars: merchant.verificationStatus === 'verified' ? 50000 : 0,
    payableBalanceDinars: merchant.payableBalanceDinars,
    payableBalanceCentimes: merchant.payableBalanceCentimes,
    // Keep balanceDinars / balanceCentimes aliases for uniform wallet consumers
    balanceDinars: merchant.payableBalanceDinars,
    balanceCentimes: merchant.payableBalanceCentimes,
    subscription: merchant.subscription,
  };
}

/**
 * Retrieve isolated merchant transaction history (sales with gross/fee/net breakdown & payouts)
 * (`GET /api/merchant/transactions`)
 */
export async function getMerchantTransactions({ merchantUserId }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantUserId);

  const [merchantUser] = await dbClient
    .select()
    .from(users)
    .where(eq(users.id, parsedMerchantId))
    .limit(1);

  if (!merchantUser || merchantUser.role !== 'merchant') {
    throw createMerchantError('Merchant not found', 404);
  }

  const [wallet] = await dbClient
    .select()
    .from(wallets)
    .where(eq(wallets.userId, parsedMerchantId))
    .limit(1);

  if (!wallet) {
    return {
      merchantId: parsedMerchantId,
      payableBalanceDinars: 0,
      payableBalanceCentimes: 0,
      transactions: [],
    };
  }

  const txRows = await dbClient
    .select()
    .from(transactions)
    .where(
      or(
        eq(transactions.fromWalletId, wallet.id),
        eq(transactions.toWalletId, wallet.id)
      )
    )
    .orderBy(desc(transactions.createdAt), desc(transactions.id));

  const counterpartyWalletIds = [
    ...new Set(
      txRows
        .map((tx) => (tx.toWalletId === wallet.id ? tx.fromWalletId : tx.toWalletId))
        .filter((id) => id !== null && id !== undefined)
    ),
  ];

  const counterpartyMap = new Map();
  if (counterpartyWalletIds.length > 0) {
    const rows = await dbClient
      .select({
        walletId: wallets.id,
        name: users.name,
        email: users.email,
      })
      .from(wallets)
      .innerJoin(users, eq(wallets.userId, users.id))
      .where(inArray(wallets.id, counterpartyWalletIds));

    for (const r of rows) {
      counterpartyMap.set(r.walletId, {
        name: r.name,
        email: r.email,
      });
    }
  }

  const formatted = txRows.map((tx) => {
    const direction = tx.toWalletId === wallet.id ? 'in' : 'out';
    const counterpartyWalletId = direction === 'in' ? tx.fromWalletId : tx.toWalletId;
    const counterparty = counterpartyWalletId
      ? counterpartyMap.get(counterpartyWalletId) || null
      : null;

    const amountCentimes = Number(tx.amount);
    const feeAmountCentimes = Number(tx.feeAmount || 0);
    const grossAmountCentimes = amountCentimes;
    const netAmountCentimes =
      tx.type === 'payment' && direction === 'in'
        ? amountCentimes - feeAmountCentimes
        : amountCentimes;

    return {
      id: tx.id,
      type: tx.type,
      direction,
      amountCentimes,
      amountDinars: Math.floor(amountCentimes / 100),
      grossAmountCentimes,
      grossAmountDinars: Math.floor(grossAmountCentimes / 100),
      feeAmountCentimes,
      feeAmountDinars: Math.floor(feeAmountCentimes / 100),
      netAmountCentimes,
      netAmountDinars: Math.floor(netAmountCentimes / 100),
      status: tx.status,
      referenceId: tx.referenceId ?? null,
      description: tx.description ?? null,
      counterparty,
      createdAt: toIsoOrNull(tx.createdAt),
    };
  });

  const payableBalanceCentimes = Number(wallet.balance);

  return {
    merchantId: parsedMerchantId,
    payableBalanceDinars: Math.floor(payableBalanceCentimes / 100),
    payableBalanceCentimes,
    transactions: formatted,
  };
}

/**
 * Admin: List all merchants with their profile, verification status, subscription, and payable balance
 * (`GET /api/admin/merchants`)
 */
export async function listAdminMerchants({ verificationStatus, subscriptionStatus } = {}, dbClient = db) {
  if (
    verificationStatus !== undefined &&
    verificationStatus !== 'unverified' &&
    verificationStatus !== 'verified'
  ) {
    throw createMerchantError('Invalid verificationStatus filter', 400);
  }

  if (
    subscriptionStatus !== undefined &&
    !['pending_verification', 'active', 'past_due', 'canceled'].includes(subscriptionStatus)
  ) {
    throw createMerchantError('Invalid subscriptionStatus filter', 400);
  }

  const merchantUsers = await dbClient
    .select()
    .from(users)
    .where(eq(users.role, 'merchant'))
    .orderBy(desc(users.createdAt), desc(users.id));

  if (merchantUsers.length === 0) {
    return { merchants: [] };
  }

  const merchantIds = merchantUsers.map((u) => u.id);

  const [profiles, subscriptions, merchantWallets] = await Promise.all([
    dbClient
      .select()
      .from(merchantProfiles)
      .where(inArray(merchantProfiles.userId, merchantIds)),
    dbClient
      .select()
      .from(merchantSubscriptions)
      .where(inArray(merchantSubscriptions.merchantId, merchantIds)),
    dbClient
      .select()
      .from(wallets)
      .where(inArray(wallets.userId, merchantIds)),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.userId, p]));
  const subMap = new Map(subscriptions.map((s) => [s.merchantId, s]));
  const walletMap = new Map(merchantWallets.map((w) => [w.userId, w]));

  const items = merchantUsers
    .map((u) => {
      const profile = profileMap.get(u.id) || null;
      const sub = subMap.get(u.id) || null;
      const wallet = walletMap.get(u.id) || null;
      const vStatus = profile ? profile.verificationStatus : 'unverified';
      const serializedSub = serializeMerchantSubscription(sub, vStatus);
      const payableCentimes = wallet ? Number(wallet.balance) : 0;

      return {
        id: u.id,
        email: u.email,
        phone: u.phone ?? null,
        name: u.name,
        status: u.status,
        onboarded: Boolean(profile),
        verificationStatus: vStatus,
        payableBalanceDinars: Math.floor(payableCentimes / 100),
        payableBalanceCentimes: payableCentimes,
        profile: serializeMerchantProfile(profile),
        subscription: serializedSub,
      };
    })
    .filter((m) => {
      if (verificationStatus !== undefined && m.verificationStatus !== verificationStatus) {
        return false;
      }
      if (subscriptionStatus !== undefined && m.subscription?.status !== subscriptionStatus) {
        return false;
      }
      return true;
    });

  return { merchants: items };
}

/**
 * Admin: Toggle manual verification status (`verified` / `unverified`) for an onboarded merchant.
 * Per O-07 Confirmed + O-06b:
 * - Unverified stores have a 0 DZD live-payment limit.
 * - A store's 30-day B2B subscription clock only starts on the day Admin marks the store Verified!
 * (`POST /api/admin/merchants/:merchantId/verify`)
 */
export async function verifyMerchantByAdmin(
  { adminUserId, merchantId, verified, verificationStatus, notes = null },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const parsedMerchantId = parsePositiveId(merchantId, 'Invalid merchant ID');

  let targetVerificationStatus = null;
  if (typeof verified === 'boolean') {
    targetVerificationStatus = verified ? 'verified' : 'unverified';
  } else if (verificationStatus === 'verified' || verificationStatus === 'unverified') {
    targetVerificationStatus = verificationStatus;
  } else {
    throw createMerchantError(
      'verified (boolean) or verificationStatus ("verified" | "unverified") is required',
      400
    );
  }

  const trimmedNotes =
    typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null;

  return await dbClient.transaction(async (tx) => {
    const [merchantUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!merchantUser || merchantUser.role !== 'merchant') {
      throw createMerchantError('Merchant not found', 404);
    }

    const [profile] = await tx
      .select()
      .from(merchantProfiles)
      .where(eq(merchantProfiles.userId, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!profile) {
      throw createMerchantError(
        'Merchant must complete website and CCP onboarding before verification',
        400
      );
    }

    const previousVerificationStatus = profile.verificationStatus;
    const now = new Date();

    const [updatedProfile] = await tx
      .update(merchantProfiles)
      .set({
        verificationStatus: targetVerificationStatus,
        verifiedByAdminId: targetVerificationStatus === 'verified' ? parsedAdminId : null,
        verifiedAt: targetVerificationStatus === 'verified' ? now : null,
        verificationNotes: trimmedNotes,
        updatedAt: now,
      })
      .where(eq(merchantProfiles.id, profile.id))
      .returning();

    await tx.insert(merchantAudits).values({
      merchantId: parsedMerchantId,
      adminId: parsedAdminId,
      action: targetVerificationStatus,
      previousState: previousVerificationStatus,
      newState: targetVerificationStatus,
      notes: trimmedNotes ?? `Admin set merchant verification to ${targetVerificationStatus}`,
    });

    // Ensure subscription exists and start 30-day clock when transitioning to verified (O-07 Confirmed)
    let [subscription] = await tx
      .select()
      .from(merchantSubscriptions)
      .where(eq(merchantSubscriptions.merchantId, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!subscription) {
      [subscription] = await tx
        .insert(merchantSubscriptions)
        .values({
          merchantId: parsedMerchantId,
          monthlyFeeCentimes: DEFAULT_MONTHLY_SUBSCRIPTION_FEE_CENTIMES,
          status: 'pending_verification',
          currentPeriodStart: null,
          currentPeriodEnd: null,
        })
        .returning();
    }

    let subscriptionClockStartedNow = false;
    if (
      targetVerificationStatus === 'verified' &&
      (subscription.status === 'pending_verification' || !subscription.currentPeriodStart)
    ) {
      const periodStart = now;
      const periodEnd = new Date(now.getTime() + SUBSCRIPTION_PERIOD_MS);
      const prevSubStatus = subscription.status;

      [subscription] = await tx
        .update(merchantSubscriptions)
        .set({
          status: 'active',
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          confirmedByAdminId: parsedAdminId,
          updatedAt: now,
        })
        .where(eq(merchantSubscriptions.id, subscription.id))
        .returning();

      subscriptionClockStartedNow = true;

      await tx.insert(merchantAudits).values({
        merchantId: parsedMerchantId,
        adminId: parsedAdminId,
        action: 'subscription_started',
        previousState: prevSubStatus,
        newState: 'active',
        notes:
          '30-day B2B subscription clock started automatically upon Admin merchant verification (O-07 Confirmed)',
      });
    }

    const wallet = await ensureWalletInTx(tx, parsedMerchantId);
    const payableBalanceCentimes = Number(wallet.balance);

    return {
      message:
        targetVerificationStatus === 'verified'
          ? 'Merchant marked Verified and 30-day subscription clock is active'
          : 'Merchant marked Unverified (live payments blocked)',
      subscriptionClockStartedNow,
      merchant: {
        id: merchantUser.id,
        email: merchantUser.email,
        name: merchantUser.name,
        verificationStatus: updatedProfile.verificationStatus,
        payableBalanceDinars: Math.floor(payableBalanceCentimes / 100),
        payableBalanceCentimes,
        profile: serializeMerchantProfile(updatedProfile),
        subscription: serializeMerchantSubscription(
          subscription,
          updatedProfile.verificationStatus
        ),
      },
    };
  });
}

/**
 * Admin: Confirm, renew, or update a merchant's separate Stream 1 B2B monthly subscription (`O-06b`).
 * Strictly isolated from `wallets.balance` (`Merchant Payable Balance`) and Section 5.6 customer funds.
 * (`POST /api/admin/merchants/:merchantId/subscription`)
 */
export async function updateMerchantSubscriptionByAdmin(
  { adminUserId, merchantId, status, monthlyFeeDinars, notes = null },
  dbClient = db
) {
  const parsedAdminId = parsePositiveId(adminUserId, 'Invalid admin ID');
  const parsedMerchantId = parsePositiveId(merchantId, 'Invalid merchant ID');

  const allowedStatuses = ['active', 'past_due', 'canceled', 'pending_verification'];
  if (typeof status !== 'string' || !allowedStatuses.includes(status)) {
    throw createMerchantError(
      'status must be one of: active, past_due, canceled, pending_verification',
      400
    );
  }

  let parsedMonthlyFeeCentimes = null;
  if (monthlyFeeDinars !== undefined && monthlyFeeDinars !== null) {
    const validatedDinars = parseWholeDinars(monthlyFeeDinars, {
      fieldLabel: 'monthlyFeeDinars',
      requiredMessage: 'monthlyFeeDinars must be a positive whole integer',
    });
    parsedMonthlyFeeCentimes = validatedDinars * 100;
  }

  const trimmedNotes =
    typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null;

  return await dbClient.transaction(async (tx) => {
    const [merchantUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!merchantUser || merchantUser.role !== 'merchant') {
      throw createMerchantError('Merchant not found', 404);
    }

    const [profile] = await tx
      .select()
      .from(merchantProfiles)
      .where(eq(merchantProfiles.userId, parsedMerchantId))
      .for('update')
      .limit(1);

    if (!profile) {
      throw createMerchantError(
        'Merchant must complete website and CCP onboarding before managing subscription',
        400
      );
    }

    // O-07 Confirmed: A store's 30-day active subscription clock only starts once Admin marks the store Verified.
    if (status === 'active' && profile.verificationStatus !== 'verified') {
      throw createMerchantError(
        'Cannot start active 30-day subscription while merchant is Unverified (O-07: subscription clock starts on Admin verification)',
        400
      );
    }

    // Lock wallet only to read and prove payable balance is completely untouched (O-06b)
    const wallet = await ensureWalletInTx(tx, parsedMerchantId);
    const payableBeforeCentimes = Number(wallet.balance);

    let [subscription] = await tx
      .select()
      .from(merchantSubscriptions)
      .where(eq(merchantSubscriptions.merchantId, parsedMerchantId))
      .for('update')
      .limit(1);

    const now = new Date();
    const previousState = subscription ? subscription.status : 'none';
    const nextMonthlyFeeCentimes =
      parsedMonthlyFeeCentimes ??
      (subscription ? Number(subscription.monthlyFeeCentimes) : DEFAULT_MONTHLY_SUBSCRIPTION_FEE_CENTIMES);

    let currentPeriodStart = subscription?.currentPeriodStart ?? null;
    let currentPeriodEnd = subscription?.currentPeriodEnd ?? null;

    if (status === 'active') {
      currentPeriodStart = now;
      currentPeriodEnd = new Date(now.getTime() + SUBSCRIPTION_PERIOD_MS);
    } else if (status === 'pending_verification') {
      currentPeriodStart = null;
      currentPeriodEnd = null;
    }

    if (subscription) {
      [subscription] = await tx
        .update(merchantSubscriptions)
        .set({
          status,
          monthlyFeeCentimes: nextMonthlyFeeCentimes,
          currentPeriodStart,
          currentPeriodEnd,
          confirmedByAdminId: parsedAdminId,
          updatedAt: now,
        })
        .where(eq(merchantSubscriptions.id, subscription.id))
        .returning();
    } else {
      [subscription] = await tx
        .insert(merchantSubscriptions)
        .values({
          merchantId: parsedMerchantId,
          monthlyFeeCentimes: nextMonthlyFeeCentimes,
          status,
          currentPeriodStart,
          currentPeriodEnd,
          confirmedByAdminId: parsedAdminId,
        })
        .returning();
    }

    const auditAction =
      status === 'active'
        ? previousState === 'pending_verification'
          ? 'subscription_started'
          : 'subscription_renewed'
        : 'subscription_status_updated';

    await tx.insert(merchantAudits).values({
      merchantId: parsedMerchantId,
      adminId: parsedAdminId,
      action: auditAction,
      previousState,
      newState: status,
      notes:
        trimmedNotes ??
        `Admin updated merchant B2B subscription from ${previousState} to ${status}`,
    });

    return {
      message: `Merchant B2B subscription updated to ${status}`,
      payableBalanceUntouched: true,
      payableBalanceDinars: Math.floor(payableBeforeCentimes / 100),
      payableBalanceCentimes: payableBeforeCentimes,
      subscription: serializeMerchantSubscription(
        subscription,
        profile.verificationStatus
      ),
    };
  });
}

/**
 * Admin: List merchant verification & subscription audit trail
 * (`GET /api/admin/merchants/:merchantId/audits`)
 */
export async function listMerchantAudits({ merchantId }, dbClient = db) {
  const parsedMerchantId = parsePositiveId(merchantId, 'Invalid merchant ID');

  const audits = await dbClient
    .select()
    .from(merchantAudits)
    .where(eq(merchantAudits.merchantId, parsedMerchantId))
    .orderBy(desc(merchantAudits.createdAt), desc(merchantAudits.id));

  return {
    merchantId: parsedMerchantId,
    audits: audits.map((a) => ({
      id: a.id,
      merchantId: a.merchantId,
      adminId: a.adminId,
      action: a.action,
      previousState: a.previousState,
      newState: a.newState,
      notes: a.notes,
      createdAt: toIsoOrNull(a.createdAt),
    })),
  };
}
