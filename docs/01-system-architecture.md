# 01 — System Architecture & Layered Design

## 1. The Big Picture: A "Layered Monolith" (`next-product`: Baseline v0 + Tasks 16–21)

This codebase is structured as a **Modular Layered Monolith**:
* **Monolith** means the entire backend runs inside **one single Node.js program** rather than separate microservices.
* **Layered** means code is split cleanly into **4 stacked layers**, where each layer has one responsibility.

Keeping everything in one Express + PostgreSQL application lets money movements and identity verifications update multiple rows inside a single **ACID database transaction** (an all-or-nothing step) so digital balances and verification states never get out of sync.

```mermaid
flowchart TD
    Client["Client Browser / Automated Tests"] --> ExpressApp["Web Server Entry (src/app.js)"]

    subgraph HTTP_Layer ["Layer 1: Routes (src/routes/) — Implemented"]
        AuthR["auth.js (/api/auth)"]
        CustR["customer.js (/api/customer)"]
        AgentR["agent.js (/api/agent)"]
        MerchR["merchant.js (/api/merchant)"]
        AdminR["admin.js (/api/admin)"]
    end

    subgraph Security_Layer ["Layer 2: Middleware (src/middleware/) — Security Guards"]
        AuthMW["requireAuth (JWT + live DB users.status check)"]
        RoleMW["requireRole (Checks customer, agent, merchant, or admin)"]
    end

    subgraph Domain_Layer ["Layer 3: Services (src/services/) — Business Rules & Money Math"]
        AuthSvc["auth.js (Email registration, login & O-01 phone recovery)"]
        OtpSvc["otp.js (Simulated email/phone OTP & DEMO_MODE guard)"]
        PassportSvc["passport-mrz.js & kyc.js (ICAO TD3 MRZ pre-scan & Step 2 KYC)"]
        AcctSvc["account-status.js (Suspend, reactivate, audits & Read-Only profile)"]
        WalletSvc["wallet.js (Balances, history, wallet init, shop load/top-up)"]
        PaySvc["payment.js (6-char payment codes & confirmation)"]
        ValSvc["validation.js (Whole-DZD & MAX_SAFE_DINARS checks)"]
    end

    subgraph Data_Layer ["Layer 4: Database (src/db/) — Permanent Storage"]
        Drizzle["Drizzle ORM (Translates JS to SQL)"]
        Schema["schema.js (8 tables: users + passport_verifications + account_status_audits + CHECK constraints)"]
        PG[("PostgreSQL 16 Database")]
    end

    ExpressApp --> AuthR
    ExpressApp --> CustR
    ExpressApp --> AgentR
    ExpressApp --> MerchR
    ExpressApp --> AdminR

    AuthR --> AuthSvc
    AuthR --> OtpSvc
    AuthR --> AuthMW
    AuthMW --> Drizzle
    AuthSvc --> OtpSvc
    AuthSvc --> WalletSvc
    AuthSvc --> Drizzle

    CustR --> AuthMW --> RoleMW --> WalletSvc
    CustR --> PaySvc
    CustR --> PassportSvc
    CustR --> AcctSvc
    AgentR --> AuthMW --> RoleMW --> PassportSvc
    MerchR --> AuthMW --> RoleMW --> WalletSvc
    MerchR --> PaySvc
    AdminR --> AuthMW --> RoleMW --> WalletSvc
    AdminR --> PassportSvc
    AdminR --> AcctSvc
    AcctSvc --> WalletSvc
    AcctSvc --> Drizzle
    PaySvc --> ValSvc
    WalletSvc --> ValSvc
    PassportSvc --> OtpSvc

    OtpSvc --> Drizzle
    PassportSvc --> Drizzle
    WalletSvc --> Drizzle
    PaySvc --> Drizzle
    Drizzle --> Schema --> PG
```

### What Each Layer Does Today (`src/`)
1. **Routes (`src/routes/`):** Receive HTTP requests, extract parameters/headers, delegate work to Services, and map errors to clean HTTP status codes (`200`, `201`, `400`, `401`, `403`, `404`, `409`).
2. **Middleware (`src/middleware/auth.js`):** Security checkpoints verifying signed **JWTs** (*JSON Web Tokens*) and live PostgreSQL `users.status` via `requireAuth` (enforcing Read-Only `GET` allowlist vs. `403 Account suspended`) plus role permissions via `requireRole`.
3. **Services (`src/services/`):** Hold all business validation, email-first auth & `O-01` phone backup recovery (`auth.js`), simulated email/phone OTP & `DEMO_MODE` guard (`otp.js`), two-step hybrid ICAO TD3 passport KYC (`passport-mrz.js`, `kyc.js`), live account suspension, reactivation, immutable status audits & Read-Only profile (`account-status.js`), whole-DZD validation (`validation.js`), integer-centime math, row locking (`SELECT ... FOR UPDATE`), and atomic transactions (`wallet.js`, `payment.js`).
4. **Database (`src/db/`):** Uses **Drizzle ORM** (*Object-Relational Mapper*) and `pg` connection pooling (`src/db/index.js`) over PostgreSQL 16 (`src/db/schema.js`, `8` tables).

---

## 2. Why `src/app.js` and `src/index.js` Are Separate Files

* **[`src/app.js`](../src/app.js)** configures Express middleware (`cors`, `express.json`) and mounts `/health`, `/api/health`, `/api/auth`, `/api/customer`, `/api/agent`, `/api/merchant`, and `/api/admin` **without opening a network port**.
* **[`src/index.js`](../src/index.js)** loads `.env`, wires Vite/static frontend serving, and starts listening on `PORT` (default `3000`).

### Why Split Them?
1. **In-memory automated testing:** Vitest + Supertest import `app` directly from `src/app.js` without port conflicts or Vite startup overhead.
2. **Three frontend serving modes in `src/index.js`:**
   * **`NODE_ENV=production`:** Serves static React files built into `dist/`.
   * **`NODE_ENV=test`:** Skips frontend serving completely.
   * **Development (default):** Embeds Vite middleware for instant hot reload.

---

## 3. Currently Implemented API Endpoints (`next-product`: Baseline v0 + Tasks 16–21)

| URL | Method | Access Today | Current Behavior |
| :--- | :--- | :--- | :--- |
| `/health`, `/api/health` | `GET` | Public | Returns `{"status":"ok"}`. |
| `/api/auth/register` | `POST` | Public | Registers `customer` or `merchant` by email + name + password (`phone` optional, `NULL`-normalized; blocks `admin` and `agent` with `403`), sends simulated email `'register'` OTP. |
| `/api/auth/otp/:target` | `GET` | Public (Dev/`DEMO_MODE`) | Reads latest simulated OTP by email or phone (optional `?purpose=register\|verify_phone\|recovery`); returns `404` in production unless `DEMO_MODE=true`. |
| `/api/auth/verify-otp` | `POST` | Public | Atomically verifies 6-digit `'register'` OTP (`SELECT ... FOR UPDATE`), marks `email_verified` + `is_verified`, and initializes a `0`-centime wallet. |
| `/api/auth/login` | `POST` | Public | Authenticates by normalized email + password (`bcrypt`; legacy `phone` supported strictly when `email` omitted), ensures verified, returns 24h JWT `{ id, email, phone, name, role }`. Suspended accounts still log in in Read-Only Mode (`status: 'suspended'`, `readOnly: true`, `suspendedAt`, `suspendedReason`, `suspensionNotice`; Task 21). |
| `/api/auth/phone/send-otp` | `POST` | Authenticated (`requireAuth`) | Sends simulated `'verify_phone'` OTP to attach/verify an optional backup phone (`O-01 Confirmed`). Blocked (`403 Account suspended`) if suspended. |
| `/api/auth/verify-phone` | `POST` | Authenticated (`requireAuth`) | Atomically verifies optional backup phone using `'verify_phone'` OTP bound to `(userId, target)`. Blocked (`403 Account suspended`) if suspended. |
| `/api/auth/recover-password/request` | `POST` | Public | Sends simulated `'recovery'` OTP to a verified backup phone (`phone_verified && email_verified`). |
| `/api/auth/recover-password` | `POST` | Public | Atomically resets password using verified-phone `'recovery'` OTP without modifying wallets or ledger rows. |
| `/api/customer/balance` | `GET` | `customer` | Returns `{ balanceDinars, balanceCentimes }` when active; when suspended, returns separated balance fields (`spendableBalance*`, `pendingTopUps*`, `lockedRefundBalance*`) plus `status: 'suspended'`, `readOnly: true`, `suspendedAt`, `suspendedReason`, and `suspensionNotice` (allowed in Read-Only Mode, Task 21). |
| `/api/customer/transactions` | `GET` | `customer` | Returns customer's chronological ledger history; when suspended, stays readable in Read-Only Mode with `X-Account-Status: suspended`, `X-Account-Read-Only: true`, and `X-Suspension-Reason` headers (Task 21). |
| `/api/customer/profile` | `GET` | `customer` | Returns safe customer profile (`passwordHash` excluded), `status`, `readOnly`, `suspension` details (`reason`, `suspendedAt`, `appealNotice`, `inFlightHoldNotice` or `null`), and separated balances (allowed in Read-Only Mode, Task 21). |
| `/api/customer/payment-requests/:code` | `GET` | `customer` | Previews shop name and amount for an active 5-min code (blocked `403 Account suspended` if suspended). |
| `/api/customer/payment-requests/:code/confirm` | `POST` | `customer` | Password-confirms payment with scoped `(user_id, endpoint, key)` idempotency + `request_hash` (Task 16); rejects suspended customers `403 Account suspended` ahead of password & idempotency replay (Task 21). |
| `/api/customer/kyc/passport` | `GET` | `customer` | Returns customer KYC status, `topUpEligible`, and masked verification summary (no hash/MRZ/passport number/photos, Task 20; allowed in Read-Only Mode, Task 21). |
| `/api/customer/kyc/passport/precheck` | `POST` | `customer` | Step 1 ICAO TD3 2-line MRZ pre-scan: check digits, expiry, name match, unique SHA-256 `(country:number)` hash (`201` -> `prechecked_pending_agent` / `pending_admin_review`; `200` on `passport_rejected` resubmission, Task 20). |
| `/api/agent/kyc/customers/:userId` | `GET` | `agent`, `admin` | Displays customer profile and masked pre-checked passport summary side-by-side (`verification: null` when unverified, Task 20). |
| `/api/agent/kyc/customers/:userId/decision` | `POST` | `agent`, `admin` | Step 2 physical passport Approve/Reject (zero manual passport entry; `403` if `agent` tries `pending_admin_review`; emits `DEMO_MODE`-safe notification, Task 20). |
| `/api/agent/top-ups/check-eligibility` | `POST` | `agent`, `admin` | Stage 3 top-up gate by `{ customerId }` or `{ customerEmail }`: returns `200 eligible: true` only when active, email-verified, `passport_verified`, and unexpired (`403` otherwise, Task 20). |
| `/api/admin/kyc/reviews` | `GET` | `admin` | Lists passport KYC reviews filtered by `?status=` (defaults to `pending_admin_review`; supports `prechecked_pending_agent`, `verified`, `passport_rejected`, `all`, Task 20). |
| `/api/admin/kyc/customers/:userId/review` | `POST` | `admin` | Admin Approve/Reject across `pending_admin_review`, `prechecked_pending_agent`, and `passport_rejected` (`verified` -> `409`, `unverified_passport` -> `400`, Task 20). |
| `/api/admin/users/:userId/suspend` | `POST` | `admin` | Suspends a non-admin account with mandatory non-blank `reason` under `SELECT ... FOR UPDATE`, preserving balances/ledger and appending an `account_status_audits` row (`inFlightHeldForReview: true`, Task 21). |
| `/api/admin/users/:userId/reactivate` | `POST` | `admin` | Reactivates a suspended account (`reason` optional, defaulting if blank), clears suspension columns, and appends an `account_status_audits` row (`inFlightHeldForReview: false`, Task 21). |
| `/api/admin/users/:userId/status-audits` | `GET` | `admin` | Returns target user status summary and chronological `account_status_audits` trail (Task 21). |
| `/api/merchant/payment-requests` | `POST` | `merchant` | Creates a 6-character single-use 5-minute payment code (`403 Account suspended` if merchant suspended). |
| `/api/merchant/top-up` | `POST` | `merchant` | Credits customer wallet from shop balance (Cohort v0 model; enforces Task 20 KYC gate when `kyc_status != 'unverified_passport'` and rejects suspended merchant/customer `403 Account suspended`; replaced in M4). |
| `/api/admin/shops/:merchantId/load` | `POST` | `admin` | Loads new simulated funds into a shop wallet (Cohort v0; replaced in M4). |

*(Implemented & verified test coverage on `next-product`: **14 test files / 195 automated tests** across Cohort Baseline v0 + Tasks 16–21.)*

---

## 4. Clean Error Handling

Services attach `.statusCode` (`400`, `401`, `403`, `404`, `409`) to domain errors. Routes return `{ "error": "..." }` for known client/business errors and safely mask unexpected failures behind `500 Internal server error`.

---

## 5. Blendinar v1 Target Architecture Evolution *(Tasks 16–21 Implemented; Tasks 22–35 Planned)*

As [`_docs/tasks.md`](../_docs/tasks.md) Milestones 1–9 are implemented on the `next-product` branch (`Tasks 16–21` implemented; `Tasks 22–35` remaining), the layered monolith expands cleanly while keeping the same 4-layer separation:

### Key Architectural Additions in Blendinar v1
1. **4-Role & Live-Status Middleware (`src/middleware/`):**
   - `requireRole` expands to 4 roles: `customer`, `agent` (Blendinar employee), `merchant`, and `admin`.
   - `requireAuth` checks live `users.status` (`active` vs. `suspended`) in PostgreSQL so suspended users' existing tokens fall into Read-Only `GET` mode or `403 Account suspended` immediately (`R15`, **Implemented in Task 21**).
   - Dedicated Merchant API authentication middleware validates external merchant `API Key + Secret` for server-to-server checkout creation (Task 28).
2. **Modular Domain Services (`src/services/`):**
   - `identity` (email-first auth, optional `NULL`-normalized phone, `DEMO_MODE` email OTP, passport KYC stages)
   - `account-status` (**Implemented in Task 21**: live suspension, Read-Only Mode profile, reactivation, and immutable `account_status_audits`)
   - `agents` (Fixed-Location Offices / "Partner Points" vs. Individual Agents, directory, cash exposure limits)
   - `topups-handin` (fixed presets, Option B pending top-ups, Admin hand-in confirmation, shortage audit & risk review flags)
   - `merchants-checkout` (website/CCP onboarding, manual `Verified` vs. `Unverified` status, checkout session creation, Hosted Checkout payment + configurable merchant fee split)
   - `payouts` (daily simulated CCP payout batch preparation, Admin settlement confirmation, exception states)
   - `refunds` (immediate `0`-fee spendable-to-locked balance lock and Agent physical cash disbursement)
   - `admin-config` (centralized configurable limits/presets/fees and Two-Part Conservation audit queries)
3. **External Merchant Integration Boundary:**
   - External merchant websites run completely outside Blendinar (`_docs/plan.md` Section 1). When a buyer clicks "Pay with Blendinar", the merchant server authenticates to Blendinar to create a 5-minute `checkout_session` (with validated `return_url` / `cancel_url`) and redirects the customer to Blendinar's Hosted Checkout UI.

```mermaid
flowchart TD
    ExtSite["External Merchant Website (Server-to-Server API)"] -->|"API Key + Secret -> Create Session"| MerchAPI["Merchant Checkout API (/api/merchant/checkout-sessions)"]
    Browser["Blendinar React SPA (Customer / Agent / Merchant / Admin / Hosted Checkout)"] --> Express["Express App (src/app.js)"]
    MerchAPI --> Express

    subgraph Guards ["Security & Auth Middleware"]
        LiveAuth["requireAuth (JWT + Live DB Status Check)"]
        Role4["requireRole (customer | agent | merchant | admin)"]
        ApiKeyAuth["requireMerchantApiKey (Hashed Secret Check)"]
    end

    subgraph Services ["Blendinar v1 Domain Services (Planned)"]
        IdentitySvc["identity (Email OTP + Passport KYC)"]
        AgentSvc["agents (Offices, Directory, Exposure Caps)"]
        TopUpSvc["topups-handin (Option B Pending & Hand-In)"]
        PaySvc["merchants-checkout (Hosted Checkout + Fee Split)"]
        PayoutSvc["payouts (Daily Simulated CCP Batches)"]
        RefundSvc["refunds (Atomic Lock & Cash Payout)"]
        ConfigSvc["admin-config (Centralized Limits, Suspension & Conservation)"]
    end

    PG[("PostgreSQL 16 + Drizzle Forward-Only Migrations")]

    Express --> LiveAuth
    LiveAuth --> Role4
    Express --> ApiKeyAuth
    Role4 --> Services
    ApiKeyAuth --> PaySvc
    Services --> PG
```

### Blendinar v1 Use-Case & System Boundary Diagram *(Planned)*

```mermaid
flowchart LR
    subgraph ExternalWorld ["External World (Outside Blendinar)"]
        Tourist["Tourists with Physical DZD and Passports"]
        ExtSites["External Merchant Websites (Own Storefronts)"]
        SimCCP["Simulated Algérie Poste CCP Destination"]
    end

    subgraph Portals ["Blendinar 5 React Portals (Planned - Task 13 and Task 14)"]
        CustUI["Customer Portal (3-State Wallet + Agent Directory)"]
        CheckoutUI["Hosted Checkout Page (Merchant Badge + 0 Customer Fee)"]
        AgentUI["Agent Portal (Passport Check, Top-Ups, Cash Refunds)"]
        MerchUI["Merchant Portal (API Keys, Sales, Daily Payout History)"]
        AdminUI["Admin Dashboard (Hand-Ins, Verify, Limits/Fees, Payouts, Audit)"]
    end

    subgraph Backend ["Blendinar Monolith Backend (Express + PostgreSQL)"]
        CustRoutes["/api/customer/* (Customer Actor)"]
        AgentRoutes["/api/agent/* (Employee Agent Actor)"]
        MerchRoutes["/api/merchant/* (External Merchant Actor)"]
        AdminRoutes["/api/admin/* (Administrator Actor)"]
        CoreSvc["Domain Services + Row-Locked Ledger (src/services/ and src/db/)"]
    end

    Tourist -->|"In-person cash and passport"| AgentUI
    Tourist --> CustUI
    ExtSites -->|"API Key + Secret creates session and redirects buyer"| MerchRoutes
    ExtSites -->|"Redirects buyer"| CheckoutUI
    CustUI --> CustRoutes
    CheckoutUI --> CustRoutes
    AgentUI --> AgentRoutes
    MerchUI --> MerchRoutes
    AdminUI --> AdminRoutes
    CustRoutes --> CoreSvc
    AgentRoutes --> CoreSvc
    MerchRoutes --> CoreSvc
    AdminRoutes --> CoreSvc
    CoreSvc -->|"Daily Admin-confirmed settlement"| SimCCP
```
