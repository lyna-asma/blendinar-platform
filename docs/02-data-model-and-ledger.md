# 02 — Data Model, Ledger Design & Financial Invariants

## 1. Currently Implemented Database Tables (`next-product`: Blendinar v1 — 27 Tables, `drizzle/0000`–`0016`)

The current schema in [`src/db/schema.js`](../src/db/schema.js) defines **27 PostgreSQL tables** (`users`, `account_status_audits`, `passport_verifications`, `otp_codes`, `wallets`, `transactions`, `payment_requests`, `idempotency_keys`, `offices`, `agent_profiles`, `platform_config`, `config_audits`, `cash_hand_ins`, `top_ups`, `shortage_audits`, `risk_flags`, `merchant_profiles`, `merchant_subscriptions`, `merchant_audits`, `merchant_api_keys`, `checkout_sessions`, `merchant_payout_batches`, `merchant_payouts`, `merchant_payout_audits`, `refund_requests`, `office_float_audits`, and `user_notifications`):

* **PK (Primary Key):** Unique ID number identifying each row.
* **FK (Foreign Key):** Column pointing to a parent row in another table.
* **UK (Unique Key):** Uniqueness rule blocking duplicate values.

```mermaid
erDiagram
    users ||--o| wallets : "has 1 wallet"
    users ||--o| passport_verifications : "2-step passport KYC (user_id)"
    users ||--o{ passport_verifications : "reviews as agent or admin (verified_by_agent_id)"
    users ||--o{ account_status_audits : "target user (target_user_id)"
    users ||--o{ account_status_audits : "acting admin (admin_user_id)"
    users ||--o| users : "suspended by admin (suspended_by)"
    users ||--o{ otp_codes : "receives OTPs"
    users ||--o{ payment_requests : "shop creates"
    users ||--o{ idempotency_keys : "owns"
    wallets ||--o{ transactions : "money leaves (from_wallet_id)"
    wallets ||--o{ transactions : "money arrives (to_wallet_id)"
    payment_requests ||--o| transactions : "linked via reference_id"

    users {
        serial id PK
        text email UK "Required unique lowercase (Task 19)"
        text phone UK "Optional nullable Algerian phone (O-01)"
        text name
        text password_hash "bcrypt hash"
        text role "customer | agent | merchant | admin"
        boolean is_verified "Synchronized with email_verified"
        boolean email_verified "true after register OTP check"
        boolean phone_verified "true after verify_phone OTP (O-01)"
        boolean passport_verified "true only after Step 2 Approve (Task 20)"
        text kyc_status "unverified_passport | prechecked_pending_agent | verified | passport_rejected | pending_admin_review"
        text status "active | suspended (default active, Task 21)"
        timestamp suspended_at "Nullable timestamp (Task 21)"
        text suspended_reason "Nullable reason (Task 21)"
        integer suspended_by FK "Nullable ON DELETE SET NULL -> users.id"
        timestamp created_at
    }

    account_status_audits {
        serial id PK
        integer target_user_id FK "ON DELETE CASCADE -> users.id (Task 21)"
        integer admin_user_id FK "ON DELETE CASCADE -> users.id (Task 21)"
        text previous_status "active | suspended"
        text new_status "active | suspended"
        text reason "Required on suspend; defaulted on blank reactivate"
        boolean in_flight_held_for_review "true on suspend, false on reactivate"
        timestamp created_at
    }

    passport_verifications {
        serial id PK
        integer user_id FK,UK "ON DELETE CASCADE"
        text passport_hash UK "SHA-256 of issuingCountry:passportNumber (No raw photo/MRZ)"
        text masked_hint "Masked passport hint (e.g. L8*****C3)"
        text issuing_country "1-3 uppercase country code"
        timestamp expires_at "UTC end-of-day expiry"
        text verification_status "prechecked_pending_agent | verified | passport_rejected | pending_admin_review"
        text anomaly_reason "Name mismatch or resubmission note"
        integer verified_by_agent_id FK "ON DELETE SET NULL"
        timestamp verified_at
        text rejection_reason
        timestamp updated_at
        timestamp created_at
    }

    otp_codes {
        serial id PK
        integer user_id FK "Nullable owner user reference"
        text email "Nullable email target"
        text phone "Nullable phone target"
        text target "Normalized email or phone target"
        text purpose "register | verify_phone | recovery"
        text code "6-digit code"
        timestamp expires_at "Valid for 10 mins"
        boolean used "true once used"
        timestamp created_at
    }

    wallets {
        serial id PK
        integer user_id FK,UK
        bigint balance "Stored in centimes, CHECK >= 0"
        timestamp created_at
    }

    transactions {
        serial id PK
        text type "admin_load | top_up | payment | transfer | reversal"
        integer from_wallet_id FK "NULL when admin creates money"
        integer to_wallet_id FK
        bigint amount "Centimes, CHECK > 0"
        bigint fee_amount "0 in Cohort v0; 2% Stream 2 merchant fee in Blendinar v1"
        text status "completed | reversed"
        integer reference_id
        text description
        timestamp created_at
    }

    payment_requests {
        serial id PK
        text code UK "6-character code"
        integer merchant_id FK
        bigint amount "Centimes, CHECK > 0"
        text status "pending | completed | expired"
        timestamp expires_at "Valid for 5 mins"
        timestamp created_at
    }

    idempotency_keys {
        serial id PK
        text key "Unique within (user_id, endpoint, key)"
        integer user_id FK
        text endpoint "Target endpoint path (Task 16)"
        text request_hash "SHA-256 request parameters hash"
        integer status_code
        text response_body "Saved JSON receipt"
        timestamp created_at
    }
```

---

## 2. Three Golden Rules for Financial Data

### Rule 1: Store Money as Whole Centimes (`bigint`), Never Decimals
* **How it works:** Users enter whole Dinars (e.g., `5000` DA). The backend multiplies by `100` and persists `500000` centimes as a whole `bigint` integer.
* **Why:** Floating-point arithmetic introduces binary rounding drift (`0.1 + 0.2 !== 0.3`). Integer centimes guarantee exact totals while supporting future fee calculations.
* **Centime Overflow Guard (`MAX_SAFE_DINARS`, Task 16):** Implemented in [`src/services/validation.js`](../src/services/validation.js) and enforced across [`src/services/wallet.js`](../src/services/wallet.js), [`src/services/checkout.js`](../src/services/checkout.js), [`src/services/topup.js`](../src/services/topup.js), [`src/services/payout.js`](../src/services/payout.js), and [`src/services/refund.js`](../src/services/refund.js): rejects any `amountDinars > Math.floor(Number.MAX_SAFE_INTEGER / 100)` (`90071992547409`) with HTTP `400` before `* 100` centime conversion.

### Rule 2: Let PostgreSQL Enforce Safety (`CHECK` Constraints)
1. `wallets`: `CHECK (balance >= 0)` — Balances can never drop below zero.
2. `transactions`: `CHECK (amount > 0)` — Zero or negative money movements are impossible.
3. `payment_requests`: `CHECK (amount > 0)` — Payment requests must always be positive.

### Rule 3: Append-Only Ledger (`transactions`)
* Rows in `transactions` are **only ever inserted** (`INSERT`), never updated (`UPDATE`) or deleted (`DELETE`).
* Corrections or future reversals append a new offsetting row.

---

## 3. Baseline Conservation of Money (Cohort v0)

In Cohort Baseline v0, total wallet balances equal the total injected by Admins via `admin_load`:

$$\sum \text{All Wallet Balances} \;=\; \sum \text{Admin Shop Loads}$$

Verified historically in `tests/payment-concurrency.test.js` on branch `main` (superseded on `next-product` by the Two-Part Financial Conservation tests in [`tests/checkout-payment-fee.test.js`](../tests/checkout-payment-fee.test.js), [`tests/admin-conservation-audit.test.js`](../tests/admin-conservation-audit.test.js), and [`tests/blendinar-stress-conservation.test.js`](../tests/blendinar-stress-conservation.test.js)).

---

## 4. Fast History Lookups (Avoiding N+1 Queries)

`getCustomerTransactions` in [`src/services/wallet.js`](../src/services/wallet.js) loads the user's transactions in one query, gathers unique counterparty wallet IDs, and fetches all counterparty display data in one `inArray` batch query rather than looping N separate SQL queries.

---

## 5. Blendinar v1 Data Model & Two-Part Conservation *(Implemented in Tasks 16–34 & Task 8)*

### Forward-Only Migrations Rule
All Blendinar schema changes **must** be generated as new forward-only migration files via `npx drizzle-kit generate` and applied via `npx drizzle-kit migrate`. **Never edit or delete** previously committed files in [`drizzle/`](../drizzle/) (`0000_colossal_mother_askani.sql` through `0004_elite_titania.sql`, `0005_slimy_blur.sql` for Task 19, `0006_giant_golden_guardian.sql` for Task 20, `0007_foamy_baron_strucker.sql` for Task 21, `0008_salty_vargas.sql` for Task 22, `0009_huge_bloodscream.sql` for Task 24, `0010_overconfident_quicksilver.sql` for Task 25, `0011_lucky_venus.sql` for Task 26, `0012_nervous_shooting_star.sql` for Task 27, `0013_tense_victor_mancha.sql` for Task 28, `0014_flawless_the_initiative.sql` for Task 29, `0015_robust_risque.sql` for Task 30, and `0016_wooden_red_shift.sql` for Task 31).

### Blendinar v1 Schema Extensions (`_docs/plan.md` & `_docs/tasks.md` — All Resolved & Implemented)
*(Note: Section 5.6 and all product decisions `O-01` through `O-12` — including `O-06b`, `O-07`, and `O-08` — are resolved as `Confirmed` or `Delegated`.)*

| Table / Area | Planned Blendinar v1 Design | Resolved / Remaining Open Notes |
| :--- | :--- | :--- |
| **`users`, `account_status_audits` & `passport_verifications`** | `email` (`NOT NULL UNIQUE` lowercase), optional nullable `phone` (`NULL`-normalized, `phone_verified` for backup recovery OTP per `O-01`), `role` (`customer \| agent \| merchant \| admin`), `email_verified`, `phone_verified`, and `otp_codes` (`register \| verify_phone \| recovery`) are **Implemented in Task 19** (`drizzle/0005_slimy_blur.sql`); `passport_verified`, `kyc_status`, and `passport_verifications` (`passport_hash`, `masked_hint`, `issuing_country`, `expires_at`, `verification_status`, `anomaly_reason`, `verified_by_agent_id`, `verified_at`, `rejection_reason` — zero raw photos/MRZ/plaintext passport numbers) are **Implemented in Task 20** (`drizzle/0006_giant_golden_guardian.sql`); `users.status` (`active \| suspended`), `suspended_at`, `suspended_reason`, `suspended_by`, and `account_status_audits` (`target_user_id`, `admin_user_id`, `previous_status`, `new_status`, `reason`, `in_flight_held_for_review`, `created_at`) are **Implemented in Task 21** (`drizzle/0007_foamy_baron_strucker.sql`). | `O-01` (`Confirmed` recovery — **Implemented in Task 19**), `O-02` (`Confirmed` 2-step hybrid MRZ + Agent physical check — **Implemented in Task 20**), `O-03` (`Confirmed` Read-Only suspension — **Implemented in Task 21**). |
| **`offices` & `agent_profiles`** | **Implemented in Task 22** (`drizzle/0008_salty_vargas.sql`): `offices` (Fixed-Location Offices / "Partner Points", `cash_exposure_limit_centimes` default `250,000 DZD`, `refund_petty_float_balance` `CHECK >= 0`, `active`) and `agent_profiles` (`agent_type`: `fixed_office \| individual`, `office_id` FK, unique `verification_code`, `cash_exposure_limit_centimes` `50,000 DZD` Individual / `250,000 DZD` Fixed Office, `current_exposure_centimes` `CHECK >= 0` — **NOT** a prepaid float; zero `wallets` row created for agents). | `O-04` (`Delegated` resolved — **Implemented in Task 22**), `O-09` (`Confirmed` Fixed-Office petty float `<= 20,000 DZD` used in M8). |
| **`cash_topups` & `cash_hand_ins`** | **`top_ups`, `platform_config`, `cash_hand_ins`, `shortage_audits` & `risk_flags` Implemented in Tasks 24–26** (`drizzle/0009`–`0011`): fixed-preset top-ups (`[1k, 2k, 5k, 10k, 20k]` DZD), Option B hand-in release, `shortage_hold` batch holds (`0` ambiguous releases until explicit Admin reconciliation `<= received_amount`), and informational-only `risk_flags`. | `O-04` (`Delegated`), `O-05` (`Confirmed`) — **Implemented in Tasks 24–26**. |
| **`merchant_profiles` & `merchant_subscriptions`** | **Implemented in Task 12 / Task 27** (`drizzle/0012_nervous_shooting_star.sql`): `merchant_profiles` (required `website_url` `http`/`https`, `category`, `ccp_account_details`, optional `instagram_handle`, manual `verification_status`: `unverified \| verified`) and `merchant_subscriptions` (`Stream 1` B2B monthly subscription: `monthly_fee_centimes` defaulting to `2,000 DZD/month`, `status` [`pending_verification \| active \| past_due \| canceled`], `current_period_start`, `current_period_end`, `confirmed_by_admin_id`) sitting completely outside customer wallet funds (`Section 5.6`). If not `active`, creating new Hosted Checkout sessions is blocked (`403`) while existing `merchant_payable_balance` still settles via daily CCP payouts. | `O-06b` (`Confirmed` separation / `Delegated` `2,000 DZD/month`) & `O-07` (`Confirmed` `0 DZD` unverified block + 30-day clock starts on verification) — **Implemented in Task 27**. |
| **`checkout_sessions` & `merchant_api_keys`** | **Implemented in Task 28** (`drizzle/0013_tense_victor_mancha.sql`): revocable API keys + SHA-256 hashed secrets, external merchant checkout sessions (`amount` centimes, 5-min `expires_at`, validated `return_url` / `cancel_url`, verification badge snapshot, `pending \| completed \| expired`). Creation requires `merchant_subscriptions.status = 'active'` (`403`) and `verification_status = 'verified'` (`403`). | `O-06` (`Confirmed` `2%` / `200` bps Stream 2 fee); `O-06b` & `O-07` (`Confirmed`) — **Implemented in Tasks 28–29**. |
| **`wallets` / Account Buckets** | Explicit separation of customer **`spendable_balance`**, **`locked_refund_balance`**, merchant **`merchant_payable_balance`**, and **`platform_fee_account`** (`Blendinar Accumulated Transaction Fees` from Stream 2 `2%` fees), all `bigint` centimes with `CHECK >= 0`. | `O-06` & `O-06b` (`Confirmed` Stream 2 separation) — **Implemented in Tasks 29 & 31**. |
| **`merchant_payout_batches`, `merchant_payouts` & `merchant_payout_audits`** | **Implemented in Task 30** (`drizzle/0015_robust_risque.sql`): daily simulated CCP settlements (`prepared`, `settled`, `failed`, `reversed`, `disputed`, `delayed`) keyed cleanly by merchant + cutoff window (`00:00 Africa/Algiers UTC+1`, `1,000 DZD` configurable minimum + closeout leftover). Already-earned `merchant_payable_balance` settles normally even if `merchant_subscriptions` is `past_due`. | `O-08` (`Confirmed`) & `O-06b` (`Confirmed` payable isolation) — **Implemented in Task 30**. |
| **`refund_requests`, `office_float_audits` & `user_notifications`** | **Implemented in Tasks 31–32** (`drizzle/0016_wooden_red_shift.sql`): customer `0`-fee pre-departure cash refunds (`locked_refund \| scheduled_next_day_pickup \| ready_for_pickup \| paid \| cancelled \| expired \| disputed`) with `office_id`, `cash_source_type` (`office_petty_float \| admin_scheduled_funding`), self-cancel before payout, **72-hour auto-expiry** + pre-72h reminders, and Fixed-Office petty-float tracking (`<= 20,000 DZD` walk-in vs `> 20,000 DZD` next-day pickup). | `O-09` (`Confirmed` Hybrid Option 4) & `O-10` (`Confirmed` 72h expiry + self-cancel) — **Implemented in Tasks 31–32**. |
| **`user_notifications`** | In-app notification bell/feed rows (`type`, `title`, `message`, `reference_type`, `reference_id`, `is_read`) + `DEMO_MODE` simulated logs for top-up/shortage alerts, `O-02` KYC decisions, `O-09` pickup scheduling & **`ready_for_pickup` at `[Fixed Office]`**, **pre-72h expiry reminders**, and read/unread tracking (`POST /api/customer/notifications/read`). | **Implemented in Tasks 31–32 & frontend helper endpoints**. |
| **`idempotency_keys`** | Composite uniqueness `(user_id, endpoint, key)` + `request_hash` (`Task 16`), checked **after** live suspension (`Task 21`) and auth/password checks with in-transaction `pg_advisory_xact_lock`. | **Implemented in Task 16** (`src/db/schema.js` + `drizzle/0004_elite_titania.sql`); live suspension check ahead of replay **Implemented in Task 21**. |

### Blendinar v1 Domain Entity-Relationship Diagram *(Conceptual Overview — 27 Tables Implemented in `src/db/schema.js`)*

> **Note:** The diagram below summarizes the Blendinar v1 domain relationships implemented across the **27 tables** in `src/db/schema.js` (`drizzle/0000`–`0016`). All product decisions (`O-01`–`O-12`, including `O-06b`, `O-07`, and `O-08`) and Section 5.6 conservation are **`Confirmed`** or **`Delegated`** (note: exact Drizzle table names split payouts/audits into `merchant_payout_batches`, `merchant_payouts`, `merchant_payout_audits`, `top_ups`, `shortage_audits`, `risk_flags`, `merchant_api_keys`, `platform_config`, `config_audits`, `office_float_audits`, and `user_notifications`).

```mermaid
erDiagram
    users ||--o| wallets : "owns wallet buckets"
    users ||--o| passport_verifications : "2-step MRZ pre-scan + Agent check"
    users ||--o{ account_status_audits : "suspension and reactivation audit trail"
    users ||--o| agent_profiles : "staffed as employee agent"
    offices ||--o{ agent_profiles : "assigns fixed-office agents"
    users ||--o| merchant_profiles : "operates external website"
    users ||--o{ otp_codes : "receives email or recovery OTP"
    users ||--o{ notifications : "receives in-app alerts"
    users ||--o{ idempotency_keys : "scoped by user_id and endpoint"

    agent_profiles ||--o{ cash_topups : "collects preset cash"
    users ||--o{ cash_topups : "customer pending top-ups"
    cash_hand_ins ||--o{ cash_topups : "batches for admin confirmation"
    agent_profiles ||--o{ cash_hand_ins : "submits physical cash"

    merchant_profiles ||--o{ merchant_subscriptions : "pays monthly B2B subscription"
    merchant_profiles ||--o{ checkout_sessions : "creates hosted checkout"
    checkout_sessions ||--o| transactions : "settles via reference_id"
    merchant_profiles ||--o{ payout_batches : "receives daily simulated CCP payout"

    users ||--o{ refund_requests : "locks unused spendable balance"
    offices ||--o{ refund_requests : "fulfills walk-in or next-day pickup"
    agent_profiles ||--o{ refund_requests : "checks passport and pays cash"

    wallets ||--o{ transactions : "debits from_wallet_id"
    wallets ||--o{ transactions : "credits to_wallet_id"

    users {
        serial id PK
        text email UK "Required unique lowercase"
        text phone UK "Optional NULL-normalized"
        boolean phone_verified "Enables backup recovery OTP per O-01"
        text name
        text password_hash "bcrypt hash"
        text role "customer | agent | merchant | admin"
        text status "active | suspended (Read-Only GET, Task 21)"
        timestamp suspended_at "Nullable (Task 21)"
        text suspended_reason "Nullable (Task 21)"
        integer suspended_by FK "Nullable ON DELETE SET NULL"
        boolean email_verified
        boolean passport_verified "Stage 2 two-step MRZ + Agent check (O-02)"
        timestamp created_at
    }

    account_status_audits {
        serial id PK
        integer target_user_id FK "ON DELETE CASCADE"
        integer admin_user_id FK "ON DELETE CASCADE"
        text previous_status "active | suspended"
        text new_status "active | suspended"
        text reason
        boolean in_flight_held_for_review "true on suspend, false on reactivate"
        timestamp created_at
    }

    passport_verifications {
        serial id PK
        integer user_id FK,UK
        integer verified_by_agent_id FK "Step 2 physical double-check (O-02)"
        text passport_hash UK "SHA-256 of country + passport_number"
        text masked_hint "No raw photo stored"
        text issuing_country
        text verification_status "prechecked_pending_agent | verified | passport_rejected | pending_admin_review"
        text rejection_reason "Required on Step 2 reject"
        timestamp expires_at
        timestamp created_at
    }

    otp_codes {
        serial id PK
        integer user_id FK
        text email
        text phone
        text target "Email or verified recovery phone"
        text purpose "register | verify_phone | recovery"
        text code "6-digit simulated OTP"
        timestamp expires_at
        boolean used
        timestamp created_at
    }

    offices {
        serial id PK
        text name
        text location_address
        text opening_hours
        text contact_info
        bigint refund_petty_float_balance "Fixed-office refund float (O-09)"
        boolean is_active
        timestamp created_at
    }

    agent_profiles {
        serial id PK
        integer user_id FK,UK
        integer office_id FK "NULL for individual agent"
        text agent_type "fixed_office | individual"
        text verification_code UK
        bigint cash_exposure_limit "50k Individual / 250k Office (O-04)"
        bigint current_cash_exposure "Centimes unconfirmed"
        boolean is_active
        timestamp created_at
    }

    cash_topups {
        serial id PK
        integer customer_id FK
        integer agent_id FK
        integer hand_in_id FK
        bigint amount "Preset centimes [1k..20k]"
        text status "pending_hand_in | confirmed | shortage_hold | disputed"
        timestamp created_at
    }

    cash_hand_ins {
        serial id PK
        integer agent_id FK
        integer confirmed_by_admin_id FK
        bigint expected_amount "Centimes"
        bigint received_amount "Centimes"
        bigint shortage_amount "Centimes (O-05 batch hold)"
        text status "submitted | confirmed | shortage_hold | disputed"
        timestamp created_at
    }

    merchant_profiles {
        serial id PK
        integer user_id FK,UK
        text business_name
        text website_url "Required external URL"
        text category
        text instagram_handle "Optional"
        text ccp_account_details
        text verification_status "unverified | verified"
        text api_key UK
        text api_secret_hash "Hashed at rest"
        timestamp created_at
    }

    merchant_subscriptions {
        serial id PK
        integer merchant_id FK
        bigint monthly_fee_centimes "2,000 DZD/month configurable default (O-06b)"
        text status "active | past_due | canceled"
        timestamp current_period_start
        timestamp current_period_end
        integer confirmed_by_admin_id FK
    }

    checkout_sessions {
        serial id PK
        text session_id UK
        integer merchant_id FK
        bigint amount "Centimes"
        text return_url
        text cancel_url
        text status "pending | completed | expired"
        timestamp expires_at
        timestamp created_at
    }

    wallets {
        serial id PK
        integer user_id FK,UK
        bigint spendable_balance "Centimes, CHECK >= 0"
        bigint locked_refund_balance "Centimes, CHECK >= 0"
        bigint merchant_payable_balance "Centimes, CHECK >= 0"
        bigint platform_fee_account "Blendinar Accumulated Transaction Fees, CHECK >= 0"
        timestamp created_at
    }

    transactions {
        serial id PK
        text type "topup_release | checkout_payment | merchant_fee | ccp_payout | refund_lock | refund_payout"
        integer from_wallet_id FK
        integer to_wallet_id FK
        bigint amount "Centimes, CHECK > 0"
        bigint fee_amount "Centimes (2% default)"
        text status "completed"
        integer reference_id
        text description
        timestamp created_at
    }

    payout_batches {
        serial id PK
        integer merchant_id FK
        text cutoff_window_key UK
        bigint gross_amount "Centimes"
        bigint fee_amount "Centimes"
        bigint net_amount "Centimes"
        text ccp_snapshot
        text status "prepared | settled | failed | reversed | disputed | delayed"
        timestamp created_at
    }

    refund_requests {
        serial id PK
        integer customer_id FK
        integer office_id FK "Fixed Office location (O-09 Confirmed)"
        integer paid_by_agent_id FK
        text pickup_code UK
        bigint amount "Centimes, CHECK > 0"
        text cash_source_type "office_petty_float | admin_scheduled_funding"
        text cash_source_ref "Petty float or scheduled treasury batch (O-09)"
        text status "locked_refund | scheduled_next_day_pickup | ready_for_pickup | paid | cancelled | expired | disputed"
        timestamp expires_at "72h auto-expiry (O-10)"
        timestamp created_at
    }

    notifications {
        serial id PK
        integer user_id FK
        text type "topup | kyc | checkout | refund | expiry_reminder | cap_warning | payout | admin_queue"
        text title
        text message
        text reference_type
        integer reference_id
        boolean is_read
        timestamp created_at
    }

    idempotency_keys {
        serial id PK
        integer user_id FK
        text endpoint
        text key
        text request_hash
        integer status_code
        text response_body
        timestamp created_at
    }
```

### Two-Part Financial Conservation Invariant (`Confirmed — Approved by Lyna`)

Matches [`_docs/plan.md`](../_docs/plan.md) Section 5.6 identically (all values in integer centimes `bigint`). **Scope Boundary (`O-06b Confirmed`):** Separate **Stream 1 B2B merchant platform subscriptions (`merchant_subscriptions`)** sit completely outside these customer-funds conservation equations (`H_confirmed`), keeping Part 1 and Part 2 conservation exact (`CHECK >= 0` on all wallet buckets, and subscriptions never deduct from `merchant_payable_balance`).

1. **Part 1 — Digital Value Conservation:**
   $$C_{\text{spend}} + C_{\text{locked}} + M_{\text{payable}} + F_{\text{acc}} + R_{\text{paid}} + P_{\text{settled}} = H_{\text{confirmed}}$$
2. **Part 2 — Top-Up Cash Custody Conservation:**
   $$A_{\text{collected\_valid}} = T_{\text{pending}} + H_{\text{confirmed}}$$
3. **Unified Reconciliation Identity:**
   $$C_{\text{spend}} + C_{\text{locked}} + M_{\text{payable}} + F_{\text{acc}} + R_{\text{paid}} + P_{\text{settled}} + T_{\text{pending}} = A_{\text{collected\_valid}}$$

#### Symbol Definitions
- $C_{\text{spend}}$ = sum of all customer Spendable Balances
- $C_{\text{locked}}$ = sum of all active customer Locked Refund Balances
- $M_{\text{payable}}$ = sum of all unpaid Merchant Payable Balances
- $F_{\text{acc}}$ = total Blendinar Accumulated Fees from completed payments
- $R_{\text{paid}}$ = total physical cash refunds marked `paid` to customers
- $P_{\text{settled}}$ = total daily merchant CCP payouts marked `settled`
- $H_{\text{confirmed}}$ = total customer top-up value released via Admin-confirmed cash hand-ins
- $T_{\text{pending}}$ = total top-up amounts still `pending_hand_in` / `shortage_hold` / `disputed` awaiting confirmation
- $A_{\text{collected\_valid}}$ = total valid cash top-up amounts collected and recorded by Agents (excluding invalid/voided receipts)

#### Worked 7-Step Numerical Trace (Amounts Shown in Whole DZD; Stored as `× 100` Centimes)
*(Uses the `Confirmed` default `2%` (`200` bps) merchant fee — `120 DZD` on a `6,000 DZD` payment.)*

| Step | Event | $C_{\text{spend}}$ | $C_{\text{locked}}$ | $M_{\text{payable}}$ | $F_{\text{acc}}$ | $R_{\text{paid}}$ | $P_{\text{settled}}$ | $H_{\text{confirmed}}$ | $T_{\text{pending}}$ | $A_{\text{collected\_valid}}$ | Part 1 Check | Part 2 Check |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **0** | Initial empty system | 0 | 0 | 0 | 0 | 0 | 0 | **0** | 0 | **0** | `0 = 0` | `0 = 0 + 0` |
| **1** | Agent records `10,000` DZD cash top-up (pending) | 0 | 0 | 0 | 0 | 0 | 0 | **0** | 10,000 | **10,000** | `0 = 0` | `10,000 = 10,000 + 0` |
| **2** | Admin confirms `10,000` DZD cash hand-in | 10,000 | 0 | 0 | 0 | 0 | 0 | **10,000** | 0 | **10,000** | `10,000 = 10,000` | `10,000 = 0 + 10,000` |
| **3** | Customer pays `6,000` DZD (`0` cust fee, `120` at `2%` fee) | 4,000 | 0 | 5,880 | 120 | 0 | 0 | **10,000** | 0 | **10,000** | `10,000 = 10,000` | `10,000 = 0 + 10,000` |
| **4** | Admin settles `5,880` DZD daily CCP payout to Merchant | 4,000 | 0 | 0 | 120 | 0 | 5,880 | **10,000** | 0 | **10,000** | `10,000 = 10,000` | `10,000 = 0 + 10,000` |
| **5** | Customer locks remaining `4,000` DZD for cash refund | 0 | 4,000 | 0 | 120 | 0 | 5,880 | **10,000** | 0 | **10,000** | `10,000 = 10,000` | `10,000 = 0 + 10,000` |
| **6** | Agent verifies passport & pays `4,000` DZD cash refund | 0 | 0 | 0 | 120 | 4,000 | 5,880 | **10,000** | 0 | **10,000** | `10,000 = 10,000` | `10,000 = 0 + 10,000` |

```mermaid
flowchart LR
    Cash["Physical DZD Cash Collected (A_collected_valid)"] --> Pending["Pending Top-Ups (T_pending - Not Spendable)"]
    Pending -->|"Admin Confirms Hand-In (H_confirmed)"| Spendable["Customer Spendable (C_spend)"]
    Spendable -->|"Hosted Checkout Payment (0 Customer Fee)"| NetMerchant["Merchant Payable (M_payable)"]
    Spendable -->|"Merchant Fee Deduction"| Fees["Blendinar Accumulated Fees (F_acc)"]
    NetMerchant -->|"Daily Admin CCP Settlement"| Settled["Settled CCP Payouts (P_settled)"]
    Spendable -->|"Immediate Refund Request Lock"| Locked["Locked Refund Balance (C_locked)"]
    Locked -->|"Agent Passport Check + Cash Payout"| RefundPaid["Paid Cash Refunds (R_paid)"]
```
