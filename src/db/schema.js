import crypto from 'node:crypto';
import {
  pgTable,
  serial,
  text,
  timestamp,
  boolean,
  bigint,
  integer,
  jsonb,
  check,
  unique,
} from 'drizzle-orm/pg-core';
// typesafe way is to use the sql tag to write raw SQL expressions, which can be used in check constraints and other places where you need to write raw SQL.
import { sql } from 'drizzle-orm';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email')
    .notNull()
    .unique()
    .$defaultFn(() => `legacy-${crypto.randomUUID()}@blendinar.local`),
  phone: text('phone').unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['customer', 'agent', 'merchant', 'admin'] }).notNull().default('customer'),
  isVerified: boolean('is_verified').notNull().default(false),
  emailVerified: boolean('email_verified').notNull().default(false),
  phoneVerified: boolean('phone_verified').notNull().default(false),
  passportVerified: boolean('passport_verified').notNull().default(false),
  kycStatus: text('kyc_status', {
    enum: [
      'unverified_passport',
      'prechecked_pending_agent',
      'verified',
      'passport_rejected',
      'pending_admin_review',
    ],
  })
    .notNull()
    .default('unverified_passport'),
  status: text('status', { enum: ['active', 'suspended'] }).notNull().default('active'),
  suspendedAt: timestamp('suspended_at'),
  suspendedReason: text('suspended_reason'),
  suspendedBy: integer('suspended_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const accountStatusAudits = pgTable('account_status_audits', {
  id: serial('id').primaryKey(),
  targetUserId: integer('target_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  adminUserId: integer('admin_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  previousStatus: text('previous_status', { enum: ['active', 'suspended'] }).notNull(),
  newStatus: text('new_status', { enum: ['active', 'suspended'] }).notNull(),
  reason: text('reason').notNull(),
  // inFlightHeldForReview is a boolean that indicates whether the account status change is currently being held for review by an admin. This is used to prevent multiple admins from making conflicting changes to the same user's account status at the same time.
  inFlightHeldForReview: boolean('in_flight_held_for_review').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const passportVerifications = pgTable('passport_verifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  passportHash: text('passport_hash').notNull().unique(),
  // maskedHint is a hint of the passport number, with all but the last 4 characters masked with asterisks, e.g. "********1234"
  maskedHint: text('masked_hint').notNull(),
  issuingCountry: text('issuing_country').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  verificationStatus: text('verification_status', {
    enum: [
      'prechecked_pending_agent',
      'verified',
      'passport_rejected',
      'pending_admin_review',// flagged for review by an agent
    ],
  }).notNull(),
  // anamolyReason is the reason why the passport verification was rejected or flagged for review, and is only set when verificationStatus is 'passport_rejected' or 'pending_admin_review'
  anomalyReason: text('anomaly_reason'),
  verifiedByAgentId: integer('verified_by_agent_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  verifiedAt: timestamp('verified_at'),
  rejectionReason: text('rejection_reason'),
  // updatedAt is the time when the passport verification record was last updated, which is different from verifiedAt which is the time when the passport was actually verified
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  // createdAt is the time when the passport verification record was created, which is different from verifiedAt which is the time when the passport was actually verified
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const otpCodes = pgTable('otp_codes', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id),
  email: text('email'),
  phone: text('phone'),
  target: text('target'),
  purpose: text('purpose', { enum: ['register', 'verify_phone', 'recovery'] }).notNull().default('register'),
  code: text('code').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  used: boolean('used').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const wallets = pgTable(
  'wallets',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id),
    balance: bigint('balance', { mode: 'number' }).notNull().default(0),
    lockedRefundBalance: bigint('locked_refund_balance', { mode: 'number' })
      .notNull()
      .default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('balance_non_negative', /*typesafe way of writing contraints with drizzle*/sql`${table.balance} >= 0`),
    check('locked_refund_balance_non_negative', sql`${table.lockedRefundBalance} >= 0`),
  ]
);

export const transactions = pgTable(
  'transactions',
  {
    id: serial('id').primaryKey(),
    type: text('type', {
      enum: [
        'admin_load',
        'top_up',
        'payment',
        'transfer',
        'reversal',
        'payout',
        'payout_reversal',
        'refund_lock',
        'refund_unlock',
        'refund_payout',
      ],
    }).notNull(),
    fromWalletId: integer('from_wallet_id').references(() => wallets.id),
    toWalletId: integer('to_wallet_id').references(() => wallets.id),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    // fee amount is 
    feeAmount: bigint('fee_amount', { mode: 'number' }).notNull().default(0),
    status: text('status', {
      enum: ['completed', 'reversed'],
    }).notNull().default('completed'),
    referenceId: integer('reference_id'),
    description: text('description'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('amount_positive', sql`${table.amount} > 0`),
  ]
);

export const paymentRequests = pgTable(
  'payment_requests',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    merchantId: integer('merchant_id')
      .notNull()
      .references(() => users.id),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    status: text('status', {
      enum: ['pending', 'completed', 'expired'],
    }).notNull().default('pending'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('payment_request_amount_positive', sql`${table.amount} > 0`),
  ]
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: serial('id').primaryKey(),
    key: text('key').notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
      // the request path is taken from the request object, and is used to ensure that the same request is not processed multiple times
    endpoint: text('endpoint').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code').notNull(),
    responseBody: text('response_body').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    unique('idempotency_keys_user_endpoint_key_unique').on(
      table.userId,
      table.endpoint,
      table.key
    ),
  ]
);

export const offices = pgTable(
  'offices',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    address: text('address').notNull(),
    city: text('city'),
    openingHours: text('opening_hours').notNull(),
    contactInfo: text('contact_info').notNull(),
    cashExposureLimitCentimes: bigint('cash_exposure_limit_centimes', { mode: 'number' })
      .notNull()
      .default(25000000),
    refundPettyFloatBalance: bigint('refund_petty_float_balance', { mode: 'number' })
      .notNull()
      .default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('office_exposure_limit_positive', sql`${table.cashExposureLimitCentimes} > 0`),
    check('office_refund_petty_float_non_negative', sql`${table.refundPettyFloatBalance} >= 0`),
  ]
);

export const agentProfiles = pgTable(
  'agent_profiles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    agentType: text('agent_type', { enum: ['fixed_office', 'individual'] }).notNull(),
    officeId: integer('office_id').references(() => offices.id, { onDelete: 'set null' }),
    verificationCode: text('verification_code').notNull().unique(),
    areaOrAddress: text('area_or_address').notNull(),
    openingHours: text('opening_hours').notNull(),
    contactInfo: text('contact_info').notNull(),
    cashExposureLimitCentimes: bigint('cash_exposure_limit_centimes', { mode: 'number' }).notNull(),
    currentExposureCentimes: bigint('current_exposure_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('agent_exposure_limit_positive', sql`${table.cashExposureLimitCentimes} > 0`),
    check('agent_current_exposure_non_negative', sql`${table.currentExposureCentimes} >= 0`),
  ]
);

export const platformConfig = pgTable(
  'platform_config',
  {
    id: serial('id').primaryKey(),
    configKey: text('config_key').notNull().unique().default('default'),
    topUpPresetsDinars: jsonb('top_up_presets_dinars')
      .notNull()
      .default([1000, 2000, 5000, 10000, 20000]),
    customerMaxBalanceCentimes: bigint('customer_max_balance_centimes', { mode: 'number' })
      .notNull()
      .default(20000000),
    customerTxLimitCentimes: bigint('customer_tx_limit_centimes', { mode: 'number' })
      .notNull()
      .default(5000000),
    customerDailyLimitCentimes: bigint('customer_daily_limit_centimes', { mode: 'number' })
      .notNull()
      .default(10000000),
    unverifiedMerchantTxLimitCentimes: bigint('unverified_merchant_tx_limit_centimes', {
      mode: 'number',
    })
      .notNull()
      .default(0),
    verifiedMerchantTxLimitCentimes: bigint('verified_merchant_tx_limit_centimes', {
      mode: 'number',
    })
      .notNull()
      .default(5000000),
    individualAgentExposureLimitCentimes: bigint('individual_agent_exposure_limit_centimes', {
      mode: 'number',
    })
      .notNull()
      .default(5000000),
    fixedOfficeExposureLimitCentimes: bigint('fixed_office_exposure_limit_centimes', {
      mode: 'number',
    })
      .notNull()
      .default(25000000),
    merchantFeeBps: integer('merchant_fee_bps').notNull().default(200),
    merchantMonthlySubscriptionCentimes: bigint('merchant_monthly_subscription_centimes', {
      mode: 'number',
    })
      .notNull()
      .default(200000),
    minPayoutCentimes: bigint('min_payout_centimes', { mode: 'number' })
      .notNull()
      .default(100000),
    accumulatedFeesCentimes: bigint('accumulated_fees_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('config_max_balance_positive', sql`${table.customerMaxBalanceCentimes} > 0`),
    check('config_tx_limit_positive', sql`${table.customerTxLimitCentimes} > 0`),
    check('config_daily_limit_positive', sql`${table.customerDailyLimitCentimes} > 0`),
    check(
      'config_unverified_merchant_limit_non_negative',
      sql`${table.unverifiedMerchantTxLimitCentimes} >= 0`
    ),
    check(
      'config_verified_merchant_limit_positive',
      sql`${table.verifiedMerchantTxLimitCentimes} > 0`
    ),
    check(
      'config_indiv_agent_exposure_positive',
      sql`${table.individualAgentExposureLimitCentimes} > 0`
    ),
    check(
      'config_fixed_office_exposure_positive',
      sql`${table.fixedOfficeExposureLimitCentimes} > 0`
    ),
    check(
      'config_merchant_fee_bps_bounds',
      sql`${table.merchantFeeBps} >= 0 AND ${table.merchantFeeBps} < 10000`
    ),
    check(
      'config_merchant_sub_positive',
      sql`${table.merchantMonthlySubscriptionCentimes} > 0`
    ),
    check('config_min_payout_non_negative', sql`${table.minPayoutCentimes} >= 0`),
    check(
      'config_accumulated_fees_non_negative',
      sql`${table.accumulatedFeesCentimes} >= 0`
    ),
  ]
);

export const configAudits = pgTable('config_audits', {
  id: serial('id').primaryKey(),
  adminId: integer('admin_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  previousConfig: jsonb('previous_config').notNull(),
  newConfig: jsonb('new_config').notNull(),
  reason: text('reason'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const cashHandIns = pgTable(
  'cash_hand_ins',
  {
    id: serial('id').primaryKey(),
    agentId: integer('agent_id')
      .notNull()
      .references(() => users.id),
    officeId: integer('office_id').references(() => offices.id, { onDelete: 'set null' }),
    expectedAmountCentimes: bigint('expected_amount_centimes', { mode: 'number' }).notNull(),
    confirmedAmountCentimes: bigint('confirmed_amount_centimes', { mode: 'number' }),
    shortageAmountCentimes: bigint('shortage_amount_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    status: text('status', {
      enum: ['submitted', 'confirmed', 'shortage_hold', 'reconciled'],
    })
      .notNull()
      .default('submitted'),
    confirmedByAdminId: integer('confirmed_by_admin_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    notes: text('notes'),
    submittedAt: timestamp('submitted_at').defaultNow().notNull(),
    confirmedAt: timestamp('confirmed_at'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('hand_in_expected_positive', sql`${table.expectedAmountCentimes} > 0`),
    check(
      'hand_in_confirmed_non_negative',
      sql`${table.confirmedAmountCentimes} IS NULL OR ${table.confirmedAmountCentimes} >= 0`
    ),
    check('hand_in_shortage_non_negative', sql`${table.shortageAmountCentimes} >= 0`),
  ]
);

export const topUps = pgTable(
  'top_ups',
  {
    id: serial('id').primaryKey(),
    customerId: integer('customer_id')
      .notNull()
      .references(() => users.id),
    agentId: integer('agent_id')
      .notNull()
      .references(() => users.id),
    officeId: integer('office_id').references(() => offices.id, { onDelete: 'set null' }),
    amountCentimes: bigint('amount_centimes', { mode: 'number' }).notNull(),
    status: text('status', {
      enum: ['pending_hand_in', 'confirmed', 'shortage_hold', 'disputed', 'voided'],
    })
      .notNull()
      .default('pending_hand_in'),
    handInId: integer('hand_in_id').references(() => cashHandIns.id, { onDelete: 'set null' }),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('top_up_amount_positive', sql`${table.amountCentimes} > 0`),
  ]
);

export const shortageAudits = pgTable(
  'shortage_audits',
  {
    id: serial('id').primaryKey(),
    handInId: integer('hand_in_id')
      .notNull()
      .references(() => cashHandIns.id),
    agentId: integer('agent_id')
      .notNull()
      .references(() => users.id),
    adminId: integer('admin_id')
      .notNull()
      .references(() => users.id),
    eventType: text('event_type', {
      enum: ['shortage_recorded', 'shortage_reconciled'],
    }).notNull(),
    expectedAmountCentimes: bigint('expected_amount_centimes', { mode: 'number' }).notNull(),
    receivedAmountCentimes: bigint('received_amount_centimes', { mode: 'number' }).notNull(),
    shortageAmountCentimes: bigint('shortage_amount_centimes', { mode: 'number' }).notNull(),
    confirmedTopUpIds: jsonb('confirmed_top_up_ids').notNull().default([]),
    disputedTopUpIds: jsonb('disputed_top_up_ids').notNull().default([]),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('shortage_audit_expected_positive', sql`${table.expectedAmountCentimes} > 0`),
    check('shortage_audit_received_non_negative', sql`${table.receivedAmountCentimes} >= 0`),
    check('shortage_audit_shortage_non_negative', sql`${table.shortageAmountCentimes} >= 0`),
  ]
);

export const riskFlags = pgTable('risk_flags', {
  id: serial('id').primaryKey(),
  flagType: text('flag_type', {
    enum: ['cash_shortage', 'overdue_hand_in', 'high_exposure', 'refund_dispute'],
  }).notNull(),
  severity: text('severity', { enum: ['info', 'warning', 'high'] })
    .notNull()
    .default('warning'),
  agentId: integer('agent_id').references(() => users.id, { onDelete: 'set null' }),
  handInId: integer('hand_in_id').references(() => cashHandIns.id, { onDelete: 'set null' }),
  message: text('message').notNull(),
  informationalOnly: boolean('informational_only').notNull().default(true),
  acknowledged: boolean('acknowledged').notNull().default(false),
  acknowledgedByAdminId: integer('acknowledged_by_admin_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  acknowledgedAt: timestamp('acknowledged_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const merchantProfiles = pgTable('merchant_profiles', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  businessName: text('business_name').notNull(),
  websiteUrl: text('website_url').notNull(),
  websiteDomain: text('website_domain').notNull(),
  category: text('category').notNull(),
  ccpAccountDetails: text('ccp_account_details').notNull(),
  instagramHandle: text('instagram_handle'),
  contactInfo: text('contact_info'),
  verificationStatus: text('verification_status', {
    enum: ['unverified', 'verified'],
  })
    .notNull()
    .default('unverified'),
  verifiedByAdminId: integer('verified_by_admin_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  verifiedAt: timestamp('verified_at'),
  verificationNotes: text('verification_notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const merchantSubscriptions = pgTable(
  'merchant_subscriptions',
  {
    id: serial('id').primaryKey(),
    merchantId: integer('merchant_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    monthlyFeeCentimes: bigint('monthly_fee_centimes', { mode: 'number' })
      .notNull()
      .default(200000),
    status: text('status', {
      enum: ['pending_verification', 'active', 'past_due', 'canceled'],
    })
      .notNull()
      .default('pending_verification'),
    currentPeriodStart: timestamp('current_period_start'),
    currentPeriodEnd: timestamp('current_period_end'),
    confirmedByAdminId: integer('confirmed_by_admin_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check(
      'merchant_subscription_monthly_fee_positive',
      sql`${table.monthlyFeeCentimes} > 0`
    ),
  ]
);

export const merchantAudits = pgTable('merchant_audits', {
  id: serial('id').primaryKey(),
  merchantId: integer('merchant_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  adminId: integer('admin_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  action: text('action', {
    enum: [
      'verified',
      'unverified',
      'subscription_started',
      'subscription_renewed',
      'subscription_status_updated',
    ],
  }).notNull(),
  previousState: text('previous_state'),
  newState: text('new_state').notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const merchantApiKeys = pgTable('merchant_api_keys', {
  id: serial('id').primaryKey(),
  merchantId: integer('merchant_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  label: text('label').notNull().default('Default Storefront Key'),
  apiKey: text('api_key').notNull().unique(),
  secretHash: text('secret_hash').notNull(),
  secretPrefix: text('secret_prefix').notNull(),
  status: text('status', { enum: ['active', 'revoked'] }).notNull().default('active'),
  lastUsedAt: timestamp('last_used_at'),
  revokedAt: timestamp('revoked_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const checkoutSessions = pgTable(
  'checkout_sessions',
  {
    id: serial('id').primaryKey(),
    sessionToken: text('session_token').notNull().unique(),
    merchantId: integer('merchant_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    apiKeyId: integer('api_key_id').references(() => merchantApiKeys.id, {
      onDelete: 'set null',
    }),
    amountCentimes: bigint('amount_centimes', { mode: 'number' }).notNull(),
    feeAmountCentimes: bigint('fee_amount_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    netAmountCentimes: bigint('net_amount_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    orderReference: text('order_reference'),
    description: text('description'),
    returnUrl: text('return_url').notNull(),
    cancelUrl: text('cancel_url'),
    status: text('status', {
      enum: ['pending', 'completed', 'expired', 'canceled'],
    })
      .notNull()
      .default('pending'),
    paidByCustomerId: integer('paid_by_customer_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    transactionId: integer('transaction_id').references(() => transactions.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at').notNull(),
    paidAt: timestamp('paid_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('checkout_session_amount_positive', sql`${table.amountCentimes} > 0`),
    check('checkout_session_fee_non_negative', sql`${table.feeAmountCentimes} >= 0`),
    check('checkout_session_net_non_negative', sql`${table.netAmountCentimes} >= 0`),
  ]
);

export const merchantPayoutBatches = pgTable(
  'merchant_payout_batches',
  {
    id: serial('id').primaryKey(),
    cutoffKey: text('cutoff_key').notNull().unique(),
    payoutMode: text('payout_mode', {
      enum: ['daily_min_threshold', 'smart_hybrid'],
    })
      .notNull()
      .default('daily_min_threshold'),
    minThresholdCentimes: bigint('min_threshold_centimes', { mode: 'number' })
      .notNull()
      .default(100000),
    totalMerchantsCount: integer('total_merchants_count').notNull().default(0),
    totalGrossCentimes: bigint('total_gross_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    totalFeeCentimes: bigint('total_fee_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    totalNetCentimes: bigint('total_net_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    status: text('status', {
      enum: ['prepared', 'partially_settled', 'settled'],
    })
      .notNull()
      .default('prepared'),
    preparedByAdminId: integer('prepared_by_admin_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    settledAt: timestamp('settled_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('payout_batch_min_threshold_non_negative', sql`${table.minThresholdCentimes} >= 0`),
    check('payout_batch_total_gross_non_negative', sql`${table.totalGrossCentimes} >= 0`),
    check('payout_batch_total_fee_non_negative', sql`${table.totalFeeCentimes} >= 0`),
    check('payout_batch_total_net_non_negative', sql`${table.totalNetCentimes} >= 0`),
  ]
);

export const merchantPayouts = pgTable(
  'merchant_payouts',
  {
    id: serial('id').primaryKey(),
    batchId: integer('batch_id')
      .notNull()
      .references(() => merchantPayoutBatches.id, { onDelete: 'cascade' }),
    merchantId: integer('merchant_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cutoffKey: text('cutoff_key').notNull(),
    businessNameSnapshot: text('business_name_snapshot').notNull(),
    ccpAccountSnapshot: text('ccp_account_snapshot').notNull(),
    grossAmountCentimes: bigint('gross_amount_centimes', { mode: 'number' }).notNull(),
    feeAmountCentimes: bigint('fee_amount_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    netAmountCentimes: bigint('net_amount_centimes', { mode: 'number' }).notNull(),
    isCloseoutPayout: boolean('is_closeout_payout').notNull().default(false),
    status: text('status', {
      enum: ['prepared', 'settled', 'failed', 'reversed', 'disputed', 'delayed'],
    })
      .notNull()
      .default('prepared'),
    upToTransactionId: integer('up_to_transaction_id').references(() => transactions.id, {
      onDelete: 'set null',
    }),
    settlementTransactionId: integer('settlement_transaction_id').references(
      () => transactions.id,
      { onDelete: 'set null' }
    ),
    reversalTransactionId: integer('reversal_transaction_id').references(
      () => transactions.id,
      { onDelete: 'set null' }
    ),
    settledByAdminId: integer('settled_by_admin_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    statusReason: text('status_reason'),
    settledAt: timestamp('settled_at'),
    reversedAt: timestamp('reversed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    unique('merchant_payouts_merchant_cutoff_unique').on(table.merchantId, table.cutoffKey),
    check('merchant_payout_gross_positive', sql`${table.grossAmountCentimes} > 0`),
    check('merchant_payout_fee_non_negative', sql`${table.feeAmountCentimes} >= 0`),
    check('merchant_payout_net_positive', sql`${table.netAmountCentimes} > 0`),
    check(
      'merchant_payout_gross_minus_fee_equals_net',
      sql`${table.grossAmountCentimes} - ${table.feeAmountCentimes} = ${table.netAmountCentimes}`
    ),
  ]
);

export const merchantPayoutAudits = pgTable('merchant_payout_audits', {
  id: serial('id').primaryKey(),
  payoutId: integer('payout_id')
    .notNull()
    .references(() => merchantPayouts.id, { onDelete: 'cascade' }),
  merchantId: integer('merchant_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  adminId: integer('admin_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  previousStatus: text('previous_status'),
  newStatus: text('new_status').notNull(),
  reason: text('reason'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const refundRequests = pgTable(
  'refund_requests',
  {
    id: serial('id').primaryKey(),
    customerId: integer('customer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    officeId: integer('office_id')
      .notNull()
      .references(() => offices.id, { onDelete: 'cascade' }),
    amountCentimes: bigint('amount_centimes', { mode: 'number' }).notNull(),
    feeAmountCentimes: bigint('fee_amount_centimes', { mode: 'number' })
      .notNull()
      .default(0),
    pickupCode: text('pickup_code').notNull().unique(),
    cashSourceType: text('cash_source_type', {
      enum: ['office_petty_float', 'admin_scheduled_funding'],
    }).notNull(),
    status: text('status', {
      enum: [
        'locked_refund',
        'scheduled_next_day_pickup',
        'ready_for_pickup',
        'paid',
        'cancelled',
        'expired',
        'disputed',
      ],
    }).notNull(),
    fundedByAdminId: integer('funded_by_admin_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    fundedAt: timestamp('funded_at'),
    paidByAgentId: integer('paid_by_agent_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    paidAt: timestamp('paid_at'),
    cancelledAt: timestamp('cancelled_at'),
    expiredAt: timestamp('expired_at'),
    disputedReason: text('disputed_reason'),
    expiryReminderSent: boolean('expiry_reminder_sent').notNull().default(false),
    lockTransactionId: integer('lock_transaction_id').references(
      () => transactions.id,
      { onDelete: 'set null' }
    ),
    unlockTransactionId: integer('unlock_transaction_id').references(
      () => transactions.id,
      { onDelete: 'set null' }
    ),
    payoutTransactionId: integer('payout_transaction_id').references(
      () => transactions.id,
      { onDelete: 'set null' }
    ),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    check('refund_request_amount_positive', sql`${table.amountCentimes} > 0`),
    check('refund_request_zero_customer_fee', sql`${table.feeAmountCentimes} = 0`),
  ]
);

export const officeFloatAudits = pgTable(
  'office_float_audits',
  {
    id: serial('id').primaryKey(),
    officeId: integer('office_id')
      .notNull()
      .references(() => offices.id, { onDelete: 'cascade' }),
    adminId: integer('admin_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    agentId: integer('agent_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    refundRequestId: integer('refund_request_id').references(
      () => refundRequests.id,
      { onDelete: 'set null' }
    ),
    eventType: text('event_type', {
      enum: [
        'admin_petty_float_fund',
        'admin_scheduled_refund_fund',
        'walk_in_petty_float_payout',
        'scheduled_refund_payout',
      ],
    }).notNull(),
    amountCentimes: bigint('amount_centimes', { mode: 'number' }).notNull(),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('office_float_audit_amount_positive', sql`${table.amountCentimes} > 0`),
  ]
);

export const userNotifications = pgTable('user_notifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  category: text('category').notNull(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  referenceId: integer('reference_id'),
  isRead: boolean('is_read').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});



