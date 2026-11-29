import { MAX_SAFE_DINARS } from '../services/validation.js';

/**
 * Centralized Platform Limits, Presets & Fee Defaults (`R5-B`, `R6-B`, `O-04`, `O-06`, `O-06b`, `O-07`, `O-08`)
 * All monetary defaults exist in both whole Dinars (DZD) and exact integer centimes (`dinars * 100`).
 */
export const DEFAULT_LIMITS = Object.freeze({
  topUpPresetsDinars: Object.freeze([1000, 2000, 5000, 10000, 20000]),
  customerTxLimitDinars: 50000,
  customerTxLimitCentimes: 5000000,
  customerDailyLimitDinars: 100000,
  customerDailyLimitCentimes: 10000000,
  customerMaxBalanceDinars: 200000,
  customerMaxBalanceCentimes: 20000000,
  unverifiedMerchantTxLimitDinars: 0, // O-07 Confirmed: 0 DZD live-payment block for Unverified stores
  unverifiedMerchantTxLimitCentimes: 0,
  verifiedMerchantTxLimitDinars: 50000,
  verifiedMerchantTxLimitCentimes: 5000000,
  individualAgentExposureLimitDinars: 50000,
  individualAgentExposureLimitCentimes: 5000000,
  fixedOfficeExposureLimitDinars: 250000,
  fixedOfficeExposureLimitCentimes: 25000000,
  merchantFeeBps: 200, // O-06 Confirmed: 2% (200 basis points) default per-sale merchant fee
  customerFeeDinars: 0, // R6-B Confirmed: 0 DZD customer fees in v1
  merchantMonthlySubscriptionDinars: 2000, // O-06b Delegated: 2,000 DZD/month B2B subscription
  merchantMonthlySubscriptionCentimes: 200000,
  minPayoutDinars: 1000, // O-08 Confirmed: 1,000 DZD daily CCP payout minimum threshold
  minPayoutCentimes: 100000,
});

export const ALGIERS_UTC_OFFSET_MS = 60 * 60 * 1000; // Africa/Algiers is UTC+1 year-round (no DST)

/**
 * Compute UTC start and end timestamps corresponding to `[00:00:00.000, 24:00:00.000)` in `Africa/Algiers` (`UTC+1`).
 */
export function getAlgiersDayBoundsUtc(referenceDate = new Date()) {
  const refMs = referenceDate instanceof Date ? referenceDate.getTime() : new Date(referenceDate).getTime();
  const algiersShifted = new Date(refMs + ALGIERS_UTC_OFFSET_MS);
  const startShiftedMs = Date.UTC(
    algiersShifted.getUTCFullYear(),
    algiersShifted.getUTCMonth(),
    algiersShifted.getUTCDate(),
    0,
    0,
    0,
    0
  );
  const startUtc = new Date(startShiftedMs - ALGIERS_UTC_OFFSET_MS);
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60 * 1000);
  return { startUtc, endUtc };
}

/**
 * Pure integer-centime Stream 2 merchant transaction fee calculator (`R6-B`, `O-06 Confirmed`, Check 24).
 * - Customers always pay 0 DZD fee in v1.
 * - `feeAmountCentimes = Math.round(grossAmountCentimes * feeBps / 10000)` with a minimum of `1` centime whenever `feeBps > 0`.
 * - Rejects any configuration or payment where `feeAmountCentimes < 0` or `feeAmountCentimes >= grossAmountCentimes`.
 */
export function computeMerchantFeeSplit({ grossAmountCentimes, feeBps }) {
  if (
    typeof grossAmountCentimes !== 'number' ||
    !Number.isSafeInteger(grossAmountCentimes) ||
    grossAmountCentimes <= 0
  ) {
    const err = new Error('grossAmountCentimes must be a positive safe integer');
    err.statusCode = 400;
    throw err;
  }

  if (
    typeof feeBps !== 'number' ||
    !Number.isSafeInteger(feeBps) ||
    feeBps < 0 ||
    feeBps >= 10000
  ) {
    const err = new Error('merchantFeeBps must be an integer between 0 and 9999');
    err.statusCode = 400;
    throw err;
  }

  const feeAmountCentimes =
    feeBps === 0
      ? 0
      : Math.max(1, Math.round((grossAmountCentimes * feeBps) / 10000));

  if (feeAmountCentimes < 0 || feeAmountCentimes >= grossAmountCentimes) {
    const err = new Error('Merchant transaction fee cannot equal or exceed the payment amount');
    err.statusCode = 400;
    throw err;
  }

  const netMerchantCentimes = grossAmountCentimes - feeAmountCentimes;

  return {
    grossAmountCentimes,
    feeAmountCentimes,
    netMerchantCentimes,
    customerFeeCentimes: 0,
    feeBps,
  };
}

export function validateNonNegativeWholeDinars(value, fieldName) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    const err = new Error(`${fieldName} must be a non-negative integer`);
    err.statusCode = 400;
    throw err;
  }
  if (value > MAX_SAFE_DINARS) {
    const err = new Error(`${fieldName} exceeds maximum allowed value`);
    err.statusCode = 400;
    throw err;
  }
  return value;
}
