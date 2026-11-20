import crypto from 'node:crypto';
import { pgTable, serial, text, timestamp, boolean, bigint, integer, check, unique } from 'drizzle-orm/pg-core';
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
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const passportVerifications = pgTable('passport_verifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  passportHash: text('passport_hash').notNull().unique(),
  maskedHint: text('masked_hint').notNull(),
  issuingCountry: text('issuing_country').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  verificationStatus: text('verification_status', {
    enum: [
      'prechecked_pending_agent',
      'verified',
      'passport_rejected',
      'pending_admin_review',
    ],
  }).notNull(),
  anomalyReason: text('anomaly_reason'),
  verifiedByAgentId: integer('verified_by_agent_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  verifiedAt: timestamp('verified_at'),
  rejectionReason: text('rejection_reason'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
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
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    check('balance_non_negative', sql`${table.balance} >= 0`),
  ]
);

export const transactions = pgTable(
  'transactions',
  {
    id: serial('id').primaryKey(),
    type: text('type', {
      enum: ['admin_load', 'top_up', 'payment', 'transfer', 'reversal'],
    }).notNull(),
    fromWalletId: integer('from_wallet_id').references(() => wallets.id),
    toWalletId: integer('to_wallet_id').references(() => wallets.id),
    amount: bigint('amount', { mode: 'number' }).notNull(),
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



