# 04 — Security, Authentication, Simulated OTP & RBAC

This guide explains how the platform verifies **who you are** (**Authentication**) and **what you are allowed to do** (**Authorization / RBAC**) across `src/` on `next-product` (`Tasks 16–34` & `Task 8` implemented).

---

## 1. Current Sign-Up, Email OTP Verification, Login & Backup Recovery (`Task 19` Implemented)

```mermaid
sequenceDiagram
    autonumber
    actor User as Tourist Customer or Merchant
    participant Auth as /api/auth (auth.js)
    participant OTP as otp.js Simulated OTP
    participant DB as PostgreSQL

    User->>Auth: POST /register (email, name, password, role, optional phone)
    Auth->>Auth: Block admin & agent (403), normalize email lowercase & blank phone to NULL
    Auth->>Auth: Hash password with bcrypt cost 10
    Auth->>DB: Save user (email_verified = false, phone_verified = false)
    Auth->>OTP: createOtp(userId, email, target, purpose = register)
    OTP->>DB: Save 6-digit code (10-min expiry)
    OTP->>OTP: Log [OTP SIMULATOR] only if isOtpExposed()
    Auth-->>User: 201 Created (or 200 if unverified re-register)

    opt Dev, Test, or DEMO_MODE=true
        User->>Auth: GET /api/auth/otp/:target?purpose=register
        Auth-->>User: Returns 6-digit code
    end

    User->>Auth: POST /verify-otp (email, code)
    Auth->>DB: FOR UPDATE lock user + register OTP -> verify & mark used, ensure 0 DA wallet
    Auth-->>User: 200 Verified

    User->>Auth: POST /login (email, password)
    Auth->>DB: Find user by email (or legacy phone if email omitted), verify bcrypt & email_verified
    Auth->>Auth: Sign 24h JWT { id, email, phone, name, role }
    Auth-->>User: 200 token and user

    opt Optional Verified-Phone Backup Recovery (O-01 Confirmed)
        User->>Auth: POST /phone/send-otp (JWT + phone)
        Auth->>OTP: createOtp(userId, phone, target, purpose = verify_phone)
        User->>Auth: POST /verify-phone (JWT + phone, code)
        Auth->>DB: FOR UPDATE lock user + verify_phone OTP (userId & target) -> phone_verified = true
        User->>Auth: POST /recover-password/request (phone)
        Auth->>OTP: createOtp(userId, phone, target, purpose = recovery)
        User->>Auth: POST /recover-password (phone, code, newPassword)
        Auth->>DB: FOR UPDATE lock user + recovery OTP -> update password_hash (wallets untouched)
    end
```

---

## 2. Simulated OTP & `DEMO_MODE` Safety Switch (Implemented Today)

An **OTP** (*One-Time Password*) is a 6-digit verification code. Sending real emails or SMS costs money, leaks PII in public tests, and breaks deterministic automated tests.

In [`src/services/otp.js`](../src/services/otp.js):
* **Single Replaceable Function (`sendOtp`):** All email (`register`) and optional phone (`verify_phone`, `recovery`) OTP dispatch runs behind one function so real providers can replace it cleanly later.
* **Exposure Guard (`isOtpExposed`):**
  ```javascript
  export const isOtpExposed = () =>
    process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === 'true';
  ```
  * In local development, Vitest runs, or `DEMO_MODE=true`, `[OTP SIMULATOR]` codes are printed to server logs and readable via `GET /api/auth/otp/:target` (with optional `?purpose=register|verify_phone|recovery`, verified by [`tests/otp-demo-mode.test.js`](../tests/otp-demo-mode.test.js)).
  * In production without `DEMO_MODE=true`, `GET /api/auth/otp/:target` returns `404 Not found` and logs nothing for both email and phone/recovery OTPs.

---

## 3. Password Protection & JWTs (Implemented Today + Task 18 & Task 21 Hardening)

* **Password Hashing (`bcryptjs`):** Stored hashed (cost factor `10`), never plaintext.
* **Re-Confirmation & Live Suspension on Payments:** Even with a valid JWT, `confirmCheckoutSession` ([`src/services/checkout.js`](../src/services/checkout.js)) checks live `customerUser.status === 'suspended'` (`403 Account suspended`) **before** verifying the customer's password (`bcrypt.compare`) or looking up/replaying an idempotency key (**Task 21**), re-checks `users.status` inside the transaction (`for('share')`), and verifies the password (`401`) ahead of idempotency replay (**Task 16**).
* **JWTs (`src/middleware/auth.js`):** `generateToken` issues 24-hour tokens signed with `getJwtSecret()`.
  * **Fail-Fast Production Secret Guard (`Task 18` Implemented):** [`src/middleware/auth.js`](../src/middleware/auth.js) keeps `DEFAULT_JWT_SECRET` strictly for non-production local development, while throwing `JWT_SECRET must be explicitly configured in production` whenever `NODE_ENV === 'production'` and `JWT_SECRET` is missing, blank, or matches any legacy placeholder — checked lazily in `getJwtSecret()`, propagated cleanly ahead of `try/catch` in `requireAuth`, and enforced before port binding in `startServer()` ([`src/index.js`](../src/index.js)).

---

## 4. Permissions & Role Checks (Implemented Today + Tasks 18–21)

**RBAC** (*Role-Based Access Control*) restricts routes by user role and live account status in [`src/middleware/auth.js`](../src/middleware/auth.js):
1. **`requireAuth` (Synchronous JWT + Live DB `users.status` Check, `Task 21` Implemented):**
   - Outer function stays synchronous to load `getJwtSecret()` and run `jwt.verify()` on `Authorization: Bearer <token>`, returning `401` if missing, malformed, tampered, or expired (and throwing synchronously on misconfigured production `JWT_SECRET`).
   - Queries PostgreSQL `users` (`status`, `suspendedAt`, `suspendedReason`) using numeric `decoded.id`, preserving JWT `decoded.id` / `decoded.role` (synthetic test/ghost tokens without a DB row fall back safely while honoring `decoded.status === 'suspended'`).
   - When suspended (`status === 'suspended'`), only `GET` requests matching `SUSPENDED_GET_ALLOWLIST` (`/api/customer/balance`, `/api/customer/transactions`, `/api/customer/profile`, `/api/customer/kyc/passport`, `/api/customer/top-ups`, `/api/customer/refunds`, `/api/customer/notifications` after query/hash/trailing-slash normalization) pass through (`req.user.readOnly = true`); all other endpoints return `403 { error: 'Account suspended', status: 'suspended', suspendedReason, suspendedAt }` immediately (and non-customers hitting allowlisted customer routes still receive `403 Insufficient permissions` from `requireRole('customer')`).
2. **`requireRole(...roles)`**: Checks `req.user.role` against allowed roles (`customer`, `agent`, `merchant`, `admin` in `schema.js` from Task 19; active routes guard `customer` `/api/customer/*`, `agent`/`admin` `/api/agent/*`, `merchant` `/api/merchant/*`, and `admin` `/api/admin/*`), returning `403` on mismatch.
3. **`requireSelfOrAdmin`**: Defined in `src/middleware/auth.js` as a reusable guard for parameterized `:userId` routes (currently routes read `req.user.id` directly from the verified JWT rather than trusting client-supplied IDs).
4. **No Self-Registered Admins/Agents & Hardened Admin Seeding (`Tasks 18–19`):** `POST /api/auth/register` rejects `role: 'admin'` and `role: 'agent'` with `403`. Admins are created solely by [`src/scripts/seed-admin.js`](../src/scripts/seed-admin.js), which supports `ADMIN_EMAIL` and/or `ADMIN_PHONE` with explicit non-empty `ADMIN_PASSWORD` (zero hardcoded fallbacks).
5. **Production Fault-Injection Lock-Off:** `_testFailureAfterBalanceUpdate` is forced `false` whenever `NODE_ENV === 'production'`.

---

## 5. Two-Step Hybrid Passport KYC (`Task 20` Implemented, `O-02 Confirmed`)

Blendinar v1 accepts **passports only** (real third-party camera OCR APIs and national IDs remain **Future**, and real-world legal sufficiency remains **Unverified**). Implemented across [`src/services/passport-mrz.js`](../src/services/passport-mrz.js), [`src/services/kyc.js`](../src/services/kyc.js), [`src/routes/customer.js`](../src/routes/customer.js), [`src/routes/agent.js`](../src/routes/agent.js), [`src/routes/admin.js`](../src/routes/admin.js), and [`src/services/wallet.js`](../src/services/wallet.js):

1. **Stage 1 — Email OTP Separation:** Email verification (`email_verified = true`) starts `passport_verified = false`, `kyc_status = 'unverified_passport'`, and `topUpEligible = false`.
2. **Stage 2 Step 1 — Customer In-App ICAO TD3 MRZ Pre-Scan (`POST /api/customer/kyc/passport/precheck`):**
   - Rejects unverified-email or defensively suspended accounts (`403`) and rejects any prohibited photo/image fields (`photo`, `passportPhoto`, `image`, `rawImage`, `scanImage` -> `400`).
   - Parses 2-line 44-character ICAO TD3 MRZ (`{ mrzLine1, mrzLine2 }` or 2-line `{ mrz }`), rejects non-`P` documents (`400 Only passports are supported in v1`), verifies all 5 ICAO 9303 mod-10 `[7, 3, 1]` check digits, validates calendar dates & century pivots (`birthDate <= todayUtc`, `expiresAt > now`), and stores only `passport_hash` (`SHA-256("${issuingCountry}:${passportNumber}")`), `masked_hint`, `issuing_country`, and `expires_at` (**zero raw photo, MRZ, or plaintext passport number persisted or returned**).
   - NFD-normalized name matching routes matches to `prechecked_pending_agent` (`201`), name mismatches to `pending_admin_review` (`201`), and `passport_rejected` resubmissions to `pending_admin_review` (`200`, clearing prior agent/rejection fields). Uniqueness on `passport_hash` enforces 1 account per `(issuingCountry, passportNumber)`.
3. **Stage 2 Step 2 — Agent Physical Double-Check (`GET /api/agent/kyc/customers/:userId`, `POST /api/agent/kyc/customers/:userId/decision`):**
   - Displays pre-checked masked metadata side-by-side (`verification: null` when unverified).
   - Rejects manual passport typing (`passportNumber`, `mrz`, `mrzLine1`, `mrzLine2` -> `400`).
   - Approves (`passport_verified = true`, `kyc_status = 'verified'`) or rejects (mandatory `rejectionReason` -> `passport_rejected`) inside a deterministic row lock (`users` then `passport_verifications`), returning `403` if an `agent` attempts to decide a `pending_admin_review` record (while allowing `admin`), and emitting a `DEMO_MODE`-safe `[KYC SIMULATOR]` notification via `isOtpExposed()`.
4. **Admin Escalation Queue (`GET /api/admin/kyc/reviews`, `POST /api/admin/kyc/customers/:userId/review`):** Allows Admin review across `pending_admin_review`, `prechecked_pending_agent`, and `passport_rejected` (`verified` -> `409`, `unverified_passport` -> `400`).
5. **Stage 3 — Top-Up Eligibility Gate (`POST /api/agent/top-ups/check-eligibility` & `recordAgentCashTopUp`):** Requires active account, `email_verified`, `passport_verified = true`, `kyc_status = 'verified'`, and `expires_at > now` (`403` otherwise; legacy `merchantTopUp` was retired on `next-product` per `O-12`).

```mermaid
stateDiagram-v2
    [*] --> unverified_passport : Email OTP verified (passport_verified=false)
    unverified_passport --> prechecked_pending_agent : Step 1 valid TD3 MRZ + name match (201)
    unverified_passport --> pending_admin_review : Step 1 name mismatch / anomaly (201)
    prechecked_pending_agent --> verified : Step 2 Agent/Admin Approve (passport_verified=true)
    prechecked_pending_agent --> passport_rejected : Step 2 Agent/Admin Reject + reason
    passport_rejected --> pending_admin_review : Customer MRZ resubmission (200)
    pending_admin_review --> verified : Admin Approve (passport_verified=true)
    pending_admin_review --> passport_rejected : Admin Reject + reason
```

---

## 6. Blendinar v1 Security, Authentication & Trust Model *(Tasks 16–34 & Task 8 Implemented)*

### 6.1 Email-Required Registration + Simulated Email OTP; Optional Phone Backup Recovery (`R7-B`, `O-01 Confirmed`, **Implemented in Task 19**)
- Tourists and foreigners without an Algerian SIM card register and verify using **email + password** alone (**Confirmed**).
- **Phone is strictly optional:** Empty phone inputs (`undefined`, `null`, `""`, whitespace) normalize to `NULL` so multiple phone-less tourists never trigger unique-constraint conflicts. Email is used for account access and communication (Blendinar makes no claim that email is inherently more secure than SMS).
- **Backup Account Recovery (`O-01 Confirmed`):** Customers who optionally add and verify a phone number (`POST /api/auth/phone/send-otp`, `POST /api/auth/verify-phone`) can request a 6-digit simulated recovery OTP (`POST /api/auth/recover-password/request`) and reset their password (`POST /api/auth/recover-password`) without touching wallets or ledger rows.

### 6.2 4-Stage Two-Step Hybrid Passport-Only Verification (`R7-C`, `O-02 Confirmed`, **Implemented in Task 20**)
Blendinar v1 accepts **passports only** (real third-party camera OCR APIs and national IDs are **Future**, and real-world legal sufficiency remains **Unverified**). Security and privacy boundaries separate 4 distinct stages while keeping physical verification genuine without turning employee Agents into manual KYC data-entry guards:
1. **Stage 1 — Email OTP Verification:** Establishes verified login (`email_verified = true`, `0` Spendable Balance).
2. **Stage 2 — Two-Step Hybrid Passport Verification (`O-02 Confirmed`):**
   - **Step 1 (Customer In-App ICAO MRZ Pre-Scan):** Customer submits simulated 2-line **ICAO MRZ** in-app before their first top-up. The verifier parses MRZ, checks mathematical check digits, validates expiry and name match, enforces `1` account per passport via a unique **SHA-256 hash of `(issuing_country, passport_number)`**, stores masked hint/country/expiry (**never storing raw passport scan photos, MRZ, or plaintext passport numbers**), and sets status to **`prechecked_pending_agent`** (anomalies/resubmissions route to `pending_admin_review`).
   - **Step 2 (Agent Physical Double-Check at First Top-Up):** When the customer arrives for their first cash top-up, the Agent Portal displays the pre-checked passport details side-by-side (**zero manual passport typing by the Agent**). The Agent checks the physical passport against the traveler and clicks **Approve** (`passport_verified = true`) or **Reject** (`passport_rejected`, with mandatory reason).
3. **Stage 3 — Cash Top-Up Authorization:** Only customers approved in Step 2 (`passport_verified = true`, unexpired passport) pass `POST /api/agent/top-ups/check-eligibility`.
4. **Stage 4 — Real Camera OCR APIs:** Explicitly **Future**.

### 6.3 Customer-Facing In-App Agent Verification (`R8-B`, **Implemented in Task 23**)
Physical badges, uniforms, or chat screenshots are **never** treated as security proof against impersonation. Inside their **own logged-in Blendinar account**, customers verify via `GET /api/customer/agents/directory` and `GET /api/customer/agents/verify/:identifier`:
- Registered Agent's name, role type (`Fixed-Location Office / Partner Point` vs. `Individual Agent`), and verification code (inactive/suspended agents are excluded from the directory and flagged `valid: false` if looked up directly).
- Any `pending_hand_in` top-up recorded under that verified agent (Milestone 4).

### 6.4 4-Role RBAC & Live Account Suspension with Read-Only Mode (`R2-B`, `R15`, `O-03 Confirmed`, **Implemented in Task 21 & Task 22**)
- `requireRole` supports 4 roles (`customer`, `agent`, `merchant`, `admin`). Public `/api/auth/register` blocks self-registration of both `agent` and `admin` (`403`). Employee `agent` accounts (`fixed_office` with `250,000 DZD` cap or `individual` with `50,000 DZD` cap per `O-04`) are onboarded exclusively by `admin` via `POST /api/admin/agents` (**Implemented in Task 22**, zero `wallets` row created).
- **`requireAuth` Live DB Check & Read-Only Mode (`src/middleware/auth.js`, `O-03 Confirmed`, Implemented in Task 21):**
  - Every authenticated request checks live `users.status` (`active` vs. `suspended`) in PostgreSQL while preserving JWT `decoded.id`/`decoded.role` (synthetic JWTs without DB rows default active unless `decoded.status === 'suspended'`).
  - Suspended customers **can log in (`POST /api/auth/login`) in Read-Only Mode** (`status: 'suspended'`, `readOnly: true`, `suspendedAt`, `suspendedReason`, `suspensionNotice`) and inspect the 7 read-only `GET` allowlist endpoints:
    1. `GET /api/customer/balance` — returns separated balances (`spendableBalance*`, `pendingTopUps*`, `lockedRefundBalance*`) plus `status: 'suspended'`, `readOnly: true`, `suspendedAt`, `suspendedReason`, and `suspensionNotice` (active customers keep the unchanged `{ balanceDinars, balanceCentimes }` shape).
    2. `GET /api/customer/transactions` — preserves full chronological ledger history and sets `X-Account-Status: suspended`, `X-Account-Read-Only: true`, and `X-Suspension-Reason` headers.
    3. `GET /api/customer/profile` — returns safe profile (`passwordHash` omitted), `status`, `readOnly`, `suspension` (`reason`, `suspendedAt`, `appealNotice`, `inFlightHoldNotice` or `null`), and separated balances.
    4. `GET /api/customer/kyc/passport` — returns KYC summary (`topUpEligible: false` when suspended).
    5. `GET /api/customer/top-ups` — returns customer top-up records (`pending_hand_in` vs `confirmed`) for transparency.
    6. `GET /api/customer/refunds` — returns customer refund request history and statuses.
    7. `GET /api/customer/notifications` — returns customer in-app notification feed.
  - All other requests (all mutations, payment inspections/confirmations, MRZ pre-check, phone OTP endpoints, and all routes for suspended `merchant`/`agent` accounts) fail immediately with **`403 Account suspended`**.
- **Service-Layer Defense in Depth (`403 Account suspended`):**
  - `confirmCheckoutSession` (`src/services/checkout.js`) rejects suspended customers **before** `bcrypt.compare` password checking and idempotency lookup/replay, and re-checks live `users.status` (`for('share')`) inside `db.transaction` ahead of idempotency replay and debit.
  - `createCheckoutSession` (`src/services/checkout.js`) and `recordAgentCashTopUp` (`src/services/topup.js`) reject suspended actors at the service layer (`403 Account suspended`).
- **Admin Suspend / Reactivate & Audit Flow (`src/services/account-status.js`, `src/routes/admin.js`):**
  - `POST /api/admin/users/:userId/suspend` requires Admin role and non-blank `reason`, rejects self-suspension and suspending other admins (`400`), rejects duplicate suspension (`409`), updates `users` under `SELECT ... FOR UPDATE`, preserves all `wallets` balances and append-only `transactions` rows, and inserts an immutable `account_status_audits` row (`in_flight_held_for_review: true`).
  - `POST /api/admin/users/:userId/reactivate` (optional `reason`, defaulting to `'Reactivated by administrator after review'`) rejects non-suspended users (`409`), clears suspension fields, and appends an `account_status_audits` row (`in_flight_held_for_review: false`).
  - `GET /api/admin/users/:userId/status-audits` returns `{ user, audits }` chronologically.

### 6.5 External Merchant Website Validation, Manual Verification & API Keys (`R6-B`, `R9-B`, `O-06b`, `O-07 Confirmed`, **Tasks 12/27, 28, 29 & Task 8 Implemented**)
- **Website & CCP Onboarding Validation (`Task 12 / Task 27` Implemented):** Merchants must supply a valid external website URL (`http:` or `https:` via `new URL(...)`), category, and CCP payout details. Missing website URLs, Instagram-only URLs (`instagram.com`, `instagr.am`), and XSS schemes (`javascript:`, `data:`) are rejected (`400`).
- **Manual Admin Verification & 30-Day Subscription Clock Start (`O-07 Confirmed`, `O-06b` Implemented):** Newly onboarded merchants start `verification_status = 'unverified'` (`0 DZD` live-payment block) with their separate Stream 1 B2B subscription (`merchant_subscriptions`, default `2,000 DZD/month`) in `pending_verification` (`current_period_start = null`). The store's **30-day `active` subscription countdown starts only on the day Admin marks the store `Verified`** (`POST /api/admin/merchants/:merchantId/verify`), and B2B subscription status changes (`past_due`, `canceled`) **never** deduct from `wallets.balance` (`Merchant Payable Balance`).
- **API Keys, Redirect Safety & Hosted Checkout Fee Split (`Task 28`, `Task 29`, `Task 8` Implemented):** Registered merchants receive an API key (`bld_live_...`) and a 256-bit secret (`bld_sec_...`) stored **SHA-256 hashed at rest** (shown **once** on creation/rotation, compared via `crypto.timingSafeEqual`). Checkout session creation (`POST /api/merchant/checkout-sessions`) requires an `active` B2B subscription (`403 Merchant subscription required` if `past_due`/`canceled`), `verified` merchant status (`403` `0 DZD` cap if `unverified`), centralized per-tx bounds (`Task 8`), and strict domain-matched `http:`/`https:` `returnUrl`/`cancelUrl` (blocking `javascript:` XSS and open-redirect phishing). Confirmation (`POST /api/customer/checkout/:sessionId/confirm`) verifies live suspension (`403`) and `bcrypt` password (`401`) **before** idempotency replay, locks wallets in ascending ID order, enforces the `100,000 DZD/day` `Africa/Algiers` daily cap inside the row lock, and splits `grossAmount` (`0` customer fee) into `Merchant Payable` (`gross - 2%`) and `Blendinar Accumulated Fees` (`F_acc`).

### 6.6 Blendinar v1 Email Auth, Two-Step Passport KYC & Live Suspension Flow *(Tasks 19–21 Implemented)*

```mermaid
sequenceDiagram
    autonumber
    actor Tourist as Tourist Customer
    participant AuthAPI as Blendinar Auth API
    participant OTP as Simulated OTP (DEMO_MODE)
    participant KYC as In-App ICAO MRZ Verifier
    actor Agent as Employee Agent
    actor Admin as Platform Admin
    participant AuthMW as requireAuth (Live DB Check)
    participant DB as PostgreSQL

    Tourist->>AuthAPI: POST /register (email, name, password, phone optional)
    AuthAPI->>DB: Normalize blank phone to NULL -> Save user (email_verified = false)
    AuthAPI->>OTP: sendOtp(email, 6-digit code)
    Tourist->>AuthAPI: POST /verify-otp (email, code)
    AuthAPI->>DB: Mark email_verified = true and create 0 DZD wallet
    opt Optional verified phone backup recovery (O-01 Confirmed)
        Tourist->>AuthAPI: Request recovery OTP on verified phone via sendOtp
    end

    Note over Tourist,KYC: Stage 2 Step 1 - Customer in-app ICAO MRZ pre-scan (O-02 Confirmed)
    Tourist->>KYC: Submit 2-line ICAO MRZ in-app (no raw photo stored)
    KYC->>DB: Check digits, expiry, name match + unique SHA-256(country, number) -> prechecked_pending_agent

    Note over Tourist,Agent: Stage 2 Step 2 - Agent physical passport double-check at first top-up
    Agent->>DB: View pre-checked summary side-by-side (zero manual Agent typing)
    alt Physical passport matches traveler
        Agent->>DB: Click Approve -> passport_verified = true (Stage 3 top-up enabled)
    else Mismatch, expired, or suspected fraud
        Agent->>DB: Click Reject with mandatory reason -> passport_rejected (Admin review)
    end

    opt Admin Suspension & Reactivation (O-03 Confirmed - Task 21)
        Admin->>DB: POST /api/admin/users/:userId/suspend -> users.status = suspended + account_status_audits (wallets untouched)
    end

    Tourist->>AuthMW: Authenticated Request with existing or fresh JWT
    AuthMW->>DB: Check live users.status (active vs suspended)
    alt users.status == active
        AuthMW-->>Tourist: Full read and financial mutation access
    else users.status == suspended (Read-Only Mode)
        AuthMW-->>Tourist: GET allowlist (balance, transactions, profile, kyc/passport) allowed; all else 403 Account suspended
    end
```

```mermaid
flowchart TD
    G1["Gate 1: Email OTP Verification (Optional Phone Backup Recovery - O-01)"] --> G2["Gate 2: Two-Step Passport KYC - Customer MRZ Pre-Scan + Agent Physical Approve/Reject (O-02)"]
    G2 --> G3["Gate 3: Customer In-App Agent Verification (No Badges or Screenshots)"]
    G3 --> G4["Gate 4: Live requireAuth Status Check (Read-Only GET vs 403 Mutations - O-03) + 4-Role RBAC + Password Before Replay"]
    G5["Merchant Gate: API Key + Hashed Secret + Validated return_url / cancel_url"] --> G4
```
