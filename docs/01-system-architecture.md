# 01 — System Architecture & Layered Design

## 1. The Big Picture: A "Layered Monolith" (`next-product`: Blendinar v1 Backend + All 5 React Portals)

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
        AgentSvc["agent.js (Offices, agents, 50k/250k exposure caps, directory & verify)"]
        TopUpSvc["topup.js & handin.js (Presets, pending top-ups, Option B hand-ins & shortages)"]
        WalletSvc["wallet.js (Balances, history, wallet init)"]
        CheckoutSvc["checkout.js (Merchant API keys, Hosted Checkout, 2% fee)"]
        ValSvc["validation.js (Whole-DZD & MAX_SAFE_DINARS checks)"]
    end

    subgraph Data_Layer ["Layer 4: Database (src/db/) — Permanent Storage"]
        Drizzle["Drizzle ORM (Translates JS to SQL)"]
        Schema["schema.js (27 tables: users, offices, agent_profiles, top_ups, cash_hand_ins, etc.)"]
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
    CustR --> CheckoutSvc
    CustR --> PassportSvc
    CustR --> AcctSvc
    AgentR --> AuthMW --> RoleMW --> PassportSvc
    MerchR --> AuthMW --> RoleMW --> WalletSvc
    MerchR --> CheckoutSvc
    AdminR --> AuthMW --> RoleMW --> WalletSvc
    AdminR --> PassportSvc
    AdminR --> AcctSvc
    AcctSvc --> WalletSvc
    AcctSvc --> Drizzle
    CheckoutSvc --> ValSvc
    WalletSvc --> ValSvc
    PassportSvc --> OtpSvc

    OtpSvc --> Drizzle
    PassportSvc --> Drizzle
    WalletSvc --> Drizzle
    CheckoutSvc --> Drizzle
    Drizzle --> Schema --> PG
```

### What Each Layer Does Today (`src/`)
1. **Routes (`src/routes/`):** Receive HTTP requests, extract parameters/headers, delegate work to Services, and map errors to clean HTTP status codes (`200`, `201`, `400`, `401`, `403`, `404`, `409`).
2. **Middleware (`src/middleware/auth.js`):** Security checkpoints verifying signed **JWTs** (*JSON Web Tokens*) and live PostgreSQL `users.status` via `requireAuth` (enforcing Read-Only `GET` allowlist vs. `403 Account suspended`) plus role permissions via `requireRole`.
3. **Services (`src/services/` & `src/config/limits.js`):** Hold all business validation, email-first auth & `O-01` phone backup recovery (`auth.js`), simulated email/phone OTP & `DEMO_MODE` guard (`otp.js`), two-step hybrid ICAO TD3 passport KYC (`passport-mrz.js`, `kyc.js`), live account suspension, reactivation, immutable status audits & Read-Only profile (`account-status.js`), Fixed-Location Offices, employee agents, `50k`/`250k` exposure caps, customer Agent Directory & in-app verification (`agent.js`), Option B fixed-preset pending top-ups, Admin hand-in release, `shortage_hold` reconciliation & informational risk flags (`topup.js`, `handin.js`), external merchant website/CCP onboarding, manual verification (`O-07` starting the 30-day subscription clock on verification), Stream 1 B2B subscriptions (`O-06b`) & isolated merchant history (`merchant.js`), Merchant API keys/hashed secrets, Hosted Checkout sessions, password-confirmed Stream 2 `2%` (`200` bps) merchant fee split (`checkout.js`), daily CCP payout batch preparation (`1,000 DZD` configurable minimum + closeout leftover), simulated settlement & `delayed`/`failed`/`disputed`/`reversed` state machine (`payout.js`), pre-departure customer cash refunds (`0` fee, immediate atomic `locked_refund_balance` lock, self-cancel, 72h auto-expiry + pre-72h reminders, and Hybrid Option 4 walk-in Fixed-Office petty float `<= 20,000 DZD` vs. Admin-funded next-day `ready_for_pickup` disbursement in `refund.js`), centralized configurable limits & `Africa/Algiers` daily spend enforcement (`config.js`, `src/config/limits.js`), Admin conservation/audit/risk-queue queries (`admin-audit.js`), whole-DZD validation (`validation.js`), integer-centime math, row locking (`SELECT ... FOR UPDATE`), and atomic transactions (`wallet.js`).
4. **Database (`src/db/`):** Uses **Drizzle ORM** (*Object-Relational Mapper*) and `pg` connection pooling (`src/db/index.js`) over PostgreSQL 16 (`src/db/schema.js`, `27` tables).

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

## 3. Currently Implemented API Endpoints (`next-product`: Baseline v0 + Tasks 16–34 & Task 8)

| URL | Method | Access Today | Current Behavior |
| :--- | :--- | :--- | :--- |
| `/health`, `/api/health` | `GET` | Public | Returns `{"status":"ok"}`. |
| `/api/auth/register` | `POST` | Public | Registers `customer` or `merchant` by email + name + password (`phone` optional, `NULL`-normalized; blocks `admin` and `agent` with `403`; optionally validates & persists `merchant` onboarding website/CCP/category + `pending_verification` B2B subscription in Task 27), sends simulated email `'register'` OTP. |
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
| `/api/customer/kyc/passport` | `GET` | `customer` | Returns customer KYC status, `topUpEligible`, and masked verification summary (no hash/MRZ/passport number/photos, Task 20; allowed in Read-Only Mode, Task 21). |
| `/api/customer/kyc/passport/precheck` | `POST` | `customer` | Step 1 ICAO TD3 2-line MRZ pre-scan: check digits, expiry, name match, unique SHA-256 `(country:number)` hash (`201` -> `prechecked_pending_agent` / `pending_admin_review`; `200` on `passport_rejected` resubmission, Task 20). |
| `/api/customer/agents/directory` | `GET` | `customer` | Returns active Fixed-Location Offices and active non-suspended employee Agents with public contact/hours/location and anti-impersonation notice (Task 23). |
| `/api/customer/agents/verify/:identifier` | `GET` | `customer` | Verifies an agent by `verificationCode` or `agentId` inside the logged-in customer app; flags inactive/suspended agents as unselectable (`valid: false`, Task 23). |
| `/api/agent/kyc/customers/:userId` | `GET` | `agent`, `admin` | Displays customer profile and masked pre-checked passport summary side-by-side (`verification: null` when unverified, Task 20). |
| `/api/agent/kyc/customers/:userId/decision` | `POST` | `agent`, `admin` | Step 2 physical passport Approve/Reject (zero manual passport entry; `403` if `agent` tries `pending_admin_review`; emits `DEMO_MODE`-safe notification, Task 20). |
| `/api/agent/top-ups/check-eligibility` | `POST` | `agent`, `admin` | Stage 3 top-up gate by `{ customerId }` or `{ customerEmail }`: returns `200 eligible: true` only when active, email-verified, `passport_verified`, and unexpired (`403` otherwise, Task 20). |
| `/api/agent/profile` | `GET` | `agent` | Returns employee agent profile, assigned Fixed-Location Office (if `fixed_office`), `verificationCode`, and unconfirmed Cash Exposure Limit (`50k`/`250k` DZD; explicitly `isPrepaidFloat: false`, Task 22). |
| `/api/agent/top-ups/presets` | `GET` | `agent`, `admin` | Returns active fixed cash top-up presets (`[1000, 2000, 5000, 10000, 20000]` DZD, Task 24). |
| `/api/agent/top-ups` | `GET`, `POST` | `agent`, `admin` | Lists agent-recorded top-ups or records a fixed-preset customer cash top-up as `pending_hand_in` (`0` spendable credit, `O-04` exposure & `200k` wallet caps enforced, Task 24). |
| `/api/agent/hand-ins` | `GET`, `POST` | `agent`, `admin` | Lists or submits `pending_hand_in` top-ups as a cash hand-in batch for Admin confirmation (Task 25). |
| `/api/admin/hand-ins` | `GET` | `admin` | Lists submitted/confirmed cash hand-in batches (optional `?status=`, Task 25). |
| `/api/admin/hand-ins/:handInId/confirm` | `POST` | `admin` | Atomically confirms Option B cash hand-in (`confirmed` when exact, or `shortage_hold` for entire batch with `0` Dinars released on any shortage, Tasks 25–26). |
| `/api/admin/hand-ins/:handInId/reconcile-shortage` | `POST` | `admin` | Explicitly reconciles a `shortage_hold` batch, releasing only cash-backed receipts (`<= received_amount`) and marking remaining items `disputed` (`O-05`, Task 26). |
| `/api/admin/shortage-audits` | `GET` | `admin` | Lists immutable cash shortage & reconciliation audit records (Task 26). |
| `/api/admin/risk-flags` | `GET` | `admin` | Lists informational-only risk flags (`cash_shortage`, `high_exposure`, `overdue_hand_in`; never auto-bans, Task 26). |
| `/api/admin/risk-flags/:flagId/acknowledge` | `POST` | `admin` | Marks an informational risk flag acknowledged by Admin (Task 26). |
| `/api/customer/top-ups` | `GET` | `customer` | Returns customer's Option B top-ups (`pending_hand_in` vs `confirmed`) with agent identity (Task 24; allowed in Read-Only Mode). |
| `/api/admin/config/top-up-presets` | `GET`, `PUT` | `admin` | Views or updates centralized active fixed cash top-up presets (Task 24). |
| `/api/admin/offices` | `GET`, `POST` | `admin` | Lists or creates Fixed-Location Offices ("Partner Points") with default `250,000 DZD` cash exposure limit (`O-04`, Task 22). |
| `/api/admin/offices/:officeId` | `PATCH` | `admin` | Updates Fixed-Location Office details, active flag, or cash exposure limit (Task 22). |
| `/api/admin/agents` | `GET`, `POST` | `admin` | Lists or onboards employee `agent` accounts (`fixed_office` or `individual`, `50k`/`250k` DZD caps, zero spendable wallet created, Task 22). |
| `/api/admin/agents/:agentId` | `PATCH` | `admin` | Updates agent active status, exposure limit (`>= currentExposure`), office assignment, or directory info (Task 22). |
| `/api/admin/kyc/reviews` | `GET` | `admin` | Lists passport KYC reviews filtered by `?status=` (defaults to `pending_admin_review`; supports `prechecked_pending_agent`, `verified`, `passport_rejected`, `all`, Task 20). |
| `/api/admin/kyc/customers/:userId/review` | `POST` | `admin` | Admin Approve/Reject across `pending_admin_review`, `prechecked_pending_agent`, and `passport_rejected` (`verified` -> `409`, `unverified_passport` -> `400`, Task 20). |
| `/api/admin/users/:userId/suspend` | `POST` | `admin` | Suspends a non-admin account with mandatory non-blank `reason` under `SELECT ... FOR UPDATE`, preserving balances/ledger and appending an `account_status_audits` row (`inFlightHeldForReview: true`, Task 21). |
| `/api/admin/users/:userId/reactivate` | `POST` | `admin` | Reactivates a suspended account (`reason` optional, defaulting if blank), clears suspension columns, and appends an `account_status_audits` row (`inFlightHeldForReview: false`, Task 21). |
| `/api/admin/users/:userId/status-audits` | `GET` | `admin` | Returns target user status summary and chronological `account_status_audits` trail (Task 21). |
| `/api/merchant/profile` | `GET`, `PUT` | `merchant` | Reads or upserts merchant onboarding profile (`businessName`, `websiteUrl` strictly `http`/`https`, `category`, `ccpAccountDetails`, optional `instagramHandle`/`contactInfo`; rejects Instagram-only & `javascript:` URLs) and initializes `merchant_subscriptions` in `pending_verification` (`2,000 DZD/month`, Task 12 / Task 27). |
| `/api/merchant/balance` | `GET` | `merchant` | Returns authenticated merchant's `payableBalanceDinars`/`Centimes`, `verificationStatus` badge (`0 DZD` live-payment block when `unverified`), and `subscription` status + renewal banner cues (Task 12 / Task 27). |
| `/api/merchant/transactions` | `GET` | `merchant` | Returns isolated merchant sales (`grossAmount`, `feeAmount`, `netAmount`) and CCP payout history (Task 12 / Task 27). |
| `/api/admin/merchants` | `GET` | `admin` | Lists all merchants with onboarding profile, verification status, subscription state, and payable balance (optional `?verificationStatus=` and `?subscriptionStatus=`, Task 12 / Task 27). |
| `/api/admin/merchants/:merchantId/verify` | `POST` | `admin` | Manually toggles merchant verification (`verified` / `unverified`) with audit trail and starts the merchant's **30-day `active` B2B subscription clock on initial verification** (`O-07 Confirmed`, Task 12 / Task 27). |
| `/api/admin/merchants/:merchantId/subscription` | `POST` | `admin` | Confirms, renews, or updates a merchant's separate Stream 1 B2B subscription (`active` \| `past_due` \| `canceled`, configurable `monthlyFeeDinars`) with audit trail without ever deducting from `Merchant Payable Balance` (`O-06b` & `O-07 Confirmed`, Task 12 / Task 27). |
| `/api/admin/merchants/:merchantId/audits` | `GET` | `admin` | Lists chronological merchant verification & B2B subscription audit trail (Task 12 / Task 27). |
| `/api/merchant/api-keys` | `GET`, `POST` | `merchant` | Lists API key metadata (never exposing `secretHash` or secret) or issues a revocable API key + hashed secret (`apiSecret` returned **once**, Task 28). |
| `/api/merchant/api-keys/:keyId/rotate` | `POST` | `merchant` | Atomically revokes an active key and issues a replacement key + secret returned **once** (Task 28). |
| `/api/merchant/api-keys/:keyId/revoke`, `/api/merchant/api-keys/:keyId` | `POST`, `DELETE` | `merchant` | Revokes a merchant API key (`401` on subsequent checkout session calls, Task 28). |
| `/api/merchant/checkout-sessions` | `POST` | Merchant API Key + Secret | Server-to-server 5-minute Hosted Checkout session creation (`X-Api-Key` + `X-Api-Secret`); enforces `merchant_subscriptions.status === 'active'` (`403 Merchant subscription required` when `past_due`/`canceled`, `O-06b`), `verification_status === 'verified'` (`403` `0 DZD` block when `unverified`, `O-07`), per-tx limits (`Task 8`), and safe origin `returnUrl`/`cancelUrl` (`Task 28`). |
| `/api/customer/checkout/:sessionId` | `GET` | `customer` | Lazily expires stale (`> 5` min) sessions and returns merchant name, domain, `verificationBadge`, gross DZD, `customerFeeDinars: 0`, and simulated-money notice (Task 28). |
| `/api/customer/checkout/:sessionId/confirm` | `POST` | `customer` | Password-confirmed Hosted Checkout payment: checks live suspension (`403`) & `bcrypt` password (`401`) **before** idempotency replay, enforces centralized `50k`/tx & `100k`/day `Africa/Algiers` limits (`Task 8`), deducts `grossAmount` (`0` customer fee), splits Stream 2 `2%` (`200` bps) fee into `Merchant Payable` (`gross - fee`) and `Blendinar Accumulated Fees` (`F_acc`), and appends immutable ledger history (Task 29). |
| `/api/admin/config/limits` | `GET`, `PUT` | `admin` | Reads or updates centralized platform limits (`50k`/`100k`/`200k` customer caps, `0 DZD` unverified merchant cap `O-07`, `50k`/`250k` agent exposure caps, `[1k..20k]` presets, `200` bps merchant fee, `2,000 DZD` monthly subscription, `1,000 DZD` min payout) with immutable `config_audits` trail (Task 8). |
| `/api/admin/config/audits` | `GET` | `admin` | Lists chronological centralized configuration change audit records (Task 8). |
| `/api/admin/payout-batches/prepare` | `POST` | `admin` | Idempotently prepares the Daily CCP Payout Batch for `cutoffKey` (`00:00 Africa/Algiers UTC+1` default), including merchants with `payable >= minPayoutCentimes` (`1,000 DZD` default) or `> 0` on account closure (`O-08 Confirmed`, Task 30). |
| `/api/admin/payout-batches`, `/api/admin/payout-batches/:batchId` | `GET` | `admin` | Lists daily CCP payout batches or inspects batch items & CCP snapshots (Task 30). |
| `/api/admin/payout-batches/:batchId/settle`, `/api/admin/payouts/:payoutId/settle` | `POST` | `admin` | Atomically settles prepared/delayed CCP payouts (`Merchant Payable -> 0`, appends `'payout'` ledger row, increments `P_settled`, Task 30). |
| `/api/admin/payouts/:payoutId/status`, `/api/admin/payouts/:payoutId/audits` | `POST`, `GET` | `admin` | Transitions payouts across `delayed`, `failed`, `disputed`, and `reversed` (append-only `'payout_reversal'` re-credit) and lists immutable payout audits (Task 30). |
| `/api/merchant/payouts` | `GET` | `merchant` | Returns authenticated merchant's isolated CCP payout history and current unpaid payable balance (Task 30). |
| `/api/customer/refunds` | `GET`, `POST` | `customer` | Lists customer cash refunds + persistent Pre-Departure Planning Banner, or requests a `0 DZD`-fee cash refund at a Fixed-Location Office — immediately locking `Spendable -> Locked Refund Balance` (`<= 20k` walk-in petty float vs `> 20k` / low-float `scheduled_next_day_pickup`, Task 31, `O-09`, `O-10`). |
| `/api/customer/refunds/:refundId/cancel`, `/api/customer/refunds/:refundId/dispute` | `POST` | `customer` | Self-cancels an uncollected refund (`< 72h`) unlocking funds back to `Spendable Balance`, or escalates a cash-handover dispute to Admin review without auto-banning (Tasks 31–32, `O-10`). |
| `/api/customer/notifications` | `GET` | `customer` | Returns customer in-app bell/feed notifications (`ready_for_pickup at [Fixed Office]`, pre-72h expiry reminder, etc., Tasks 31–32; allowed in Read-Only Mode). |
| `/api/customer/notifications/read` | `POST` | `customer` | Marks one (`notificationIds`) or all customer notifications as read so the bell unread badge resets cleanly. |
| `/api/agent/kyc/pending` | `GET` | `agent`, `admin` | Lists customers waiting in `prechecked_pending_agent` with masked passport summaries only (no hash, raw MRZ, passport number, or photos). |
| `/api/agent/refunds` | `GET` | `agent`, `admin` | Lists open cash refund requests scoped to the active Fixed-Location Office (returns empty list for individual agents). |
| `/api/admin/users` | `GET` | `admin` | Safe user directory with optional `?role=`, `?status=`, and `?search=` filters (never returns `passwordHash`). |
| `/api/agent/refunds/:identifier`, `/api/agent/refunds/:refundId/pay` | `GET`, `POST` | `agent`, `admin` | Inspects active refund + customer masked passport summary side-by-side, and disburses physical DZD cash (`status: paid`, clearing `Locked Refund Balance` and debiting Fixed-Office petty float or Admin-funded batch, Task 32). |
| `/api/admin/offices/:officeId/refund-float`, `/api/admin/refunds/:refundId/fund`, `/api/admin/refunds/sweep-expired`, `/api/admin/refunds` | `GET`, `POST` | `admin` | Replenishes Fixed-Office petty-cash refund float, funds `scheduled_next_day_pickup -> ready_for_pickup` (emitting customer notification), sweeps 72h expiry / pre-72h reminders, and lists all refunds (Tasks 31–32). |
| `/api/admin/conservation` | `GET` | `admin` | Live Two-Part Financial Conservation & Unified Reconciliation Identity diagnostic computed strictly in integer centimes (`digitalConserved`, `cashCustodyConserved`, `unifiedConserved`, `negativeBalancesCount`, Task 33). |
| `/api/admin/transactions`, `/api/admin/risk-queue` | `GET` | `admin` | Filterable platform-wide append-only ledger search (`?type=`, `?userId=`, `?minAmountDinars=`) and unified informational operational/risk queue including overdue `> 24h` hand-in flag scan (Task 33). |

### Retired Cohort Baseline v0 Endpoints (Removed on `next-product` per `O-12`)

The following 5 Cohort Baseline v0 endpoints remain preserved on branch `main` (and historical migrations `drizzle/0000`–`0003` remain immutable), and have been removed from the active `next-product` codebase because Blendinar v1 replaces them:

| Retired Endpoint | Original Cohort v0 Role | Replaced By in Blendinar v1 |
| :--- | :--- | :--- |
| `POST /api/admin/shops/:merchantId/load` | Admin loaded prepaid float into a shop wallet | Option B Cash Hand-In (`POST /api/agent/hand-ins` + `POST /api/admin/hand-ins/:handInId/confirm`) |
| `POST /api/merchant/top-up` | Merchant topped up customer from shop float | Employee Agent Pending Cash Top-Up (`POST /api/agent/top-ups`) |
| `POST /api/merchant/payment-requests` | 6-character payment code generation | Hosted Checkout Session API (`POST /api/merchant/checkout-sessions`) |
| `GET /api/customer/payment-requests/:code` | 6-character payment code lookup | Hosted Checkout Inspection (`GET /api/customer/checkout/:sessionId`) |
| `POST /api/customer/payment-requests/:code/confirm` | 6-character payment code confirmation | Hosted Checkout Confirmation (`POST /api/customer/checkout/:sessionId/confirm`) |

*(See [`docs/06-devops-testing-and-workflow.md`](./06-devops-testing-and-workflow.md) for the exact list of retired Cohort v0 test files and migrated Task 16 tests.)*

---

## 4. Clean Error Handling

Services attach `.statusCode` (`400`, `401`, `403`, `404`, `409`) to domain errors. Routes return `{ "error": "..." }` for known client/business errors and safely mask unexpected failures behind `500 Internal server error`.

---

## 5. Blendinar v1 Architecture Summary *(Tasks 16–34, Task 8, and Tasks 13–14 UI Built; Task 35 Demo Store Next)*

All Milestones 1–8 and Milestone 9 backend APIs (`Tasks 16–34` & `Task 8`) plus all 5 React portals (`Tasks 13 & 14`; see [`07-frontend-portals.md`](./07-frontend-portals.md)) are implemented on `next-product`, preserving the same 4-layer separation. Only **Task 35** (connecting an external demonstration e-commerce website) remains next:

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

    subgraph Services ["Blendinar v1 Domain Services (Implemented)"]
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

### Blendinar v1 Use-Case & System Boundary Diagram *(All 5 Portals Built — Task 35 External Store Next)*

```mermaid
flowchart LR
    subgraph ExternalWorld ["External World (Outside Blendinar)"]
        Tourist["Tourists with Physical DZD and Passports"]
        ExtSites["External Merchant Websites (Own Storefronts)"]
        SimCCP["Simulated Algérie Poste CCP Destination"]
    end

    subgraph Portals ["Blendinar 5 React Portals (Built - Task 13 and Task 14)"]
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
