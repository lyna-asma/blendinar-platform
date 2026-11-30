# 06 — DevOps, Testing Strategy & Agentic Engineering Workflow

## 1. Automated Testing: Proving Everything Against Real PostgreSQL

Rather than mocking the database, Blendinar runs all **28 test files** in [`tests/`](../tests/) (**236 automated tests** covering Cohort Baseline v0 + all Blendinar v1 backend tasks `Tasks 16–34` & `Task 8` on `next-product`; **10 test files, 137 tests** in Cohort Baseline v0 on `main`) against a **real PostgreSQL 16 database** via **Vitest** and **Supertest** (`npm test` -> `vitest run --no-file-parallelism`).

| Test File | Cohort v0 (`main`) | Active (`next-product`) | What It Proves Today |
| :--- | :---: | :---: | :--- |
| `tests/health.test.js` | 2 | 2 | Server boots cleanly and `/health` + `/api/health` respond `{"status":"ok"}`. |
| `tests/auth-register.test.js` | 16 | 16 | Email-first registration, `NULL`-normalized optional phone, `admin`/`agent` `403`, simulated email OTP & concurrent `verify-otp` race (Task 19). |
| `tests/otp-demo-mode.test.js` | 4 | 4 | `isOtpExposed()` hides simulated OTP logs and `GET /api/auth/otp/:target` in production unless `DEMO_MODE=true` (email + recovery, Task 19). |
| `tests/auth-login.test.js` | 6 | 7 | Email-first `bcrypt` login, unverified blocking, JWT `{ id, email, phone, name, role }`, strict legacy phone fallback, and email-first `seedAdmin` (Task 19). |
| `tests/auth-recovery.test.js` | 0 | 7 | `O-01` optional verified-phone OTP (`send-otp`, `verify-phone`), `recover-password/request`, `recover-password`, cross-user isolation, `Promise.all` races & wallet preservation (Task 19). |
| `tests/passport-kyc.test.js` | 0 | 18 | Pure ICAO TD3 MRZ check-digit/date/name unit checks (`8` unit tests) + Step 1/Step 2/Admin KYC flows, `Promise.all` races, Stage 3 eligibility, 4-role RBAC & `DEMO_MODE` secrecy (`10` real-DB tests, Task 20). |
| `tests/account-status.test.js` | 0 | 14 | Task 21 (`O-03`) live `requireAuth` DB status check, Read-Only `GET` allowlist & headers, `403 Account suspended` pre-password/idempotency-replay block, Admin suspend/reactivate/audits, concurrency & balance conservation. |
| `tests/agent-office.test.js` | 0 | 6 | Task 22 (`O-04`) Fixed-Location Offices (`250k` cap), Individual Agents (`50k` cap), `0` exposure init (`isPrepaidFloat: false`, zero wallet row), status toggles, and 4-role RBAC (`401`/`403`). |
| `tests/agent-directory.test.js` | 0 | 4 | Task 23 customer Agent & Office Directory (`GET /api/customer/agents/directory`) and in-app verification (`GET /api/customer/agents/verify/:identifier`) with inactive/suspended exclusion and anti-impersonation notice. |
| `tests/agent-topup-pending.test.js` | 0 | 4 | Task 24 (`O-04`) fixed top-up presets (`[1k..20k]` DZD), `pending_hand_in` recording (`0` spendable credit), payment block against pending funds, `200k` customer wallet cap, and `Promise.all` `50k` agent exposure race. |
| `tests/handin-release.test.js` | 0 | 3 | Task 25 Option B agent hand-in submission, Admin atomic confirmation releasing Spendable Balance, `Promise.all` double-confirm race, `_testFailureAfterBalanceUpdate` rollback, and Two-Part Conservation. |
| `tests/handin-shortage.test.js` | 0 | 2 | Task 26 (`O-05`) Scenario 5 (`15,000` vs `10,000` DZD) `shortage_hold` batch hold (`0` ambiguous release), explicit Admin reconciliation (`<= received_amount`), `shortage_audits`, informational `risk_flags` (`80%` exposure & shortage), and Two-Part Conservation. |
| `tests/rbac.test.js` | 15 | 15 | Missing/invalid token `401`, role/resource isolation `403`, and env-explicit admin seeding (`seedAdmin`). |
| `tests/wallet-ledger.test.js` | 18 | 18 | Zero-balance initialization, centime math, and private chronological customer ledger. |
| `tests/admin-load.test.js` | 23 | 24 | Admin loading funds into a shop, input boundaries, `MAX_SAFE_DINARS` overflow guard (Task 16), and crash-rollback proof. |
| `tests/merchant-topup.test.js` | 27 | 28 | Shop crediting customer wallet, insufficient shop funds rejection, `MAX_SAFE_DINARS` overflow guard (Task 16), and rollback proof. |
| `tests/payment.test.js` | 23 | 24 | 5-min payment codes, password checks, expiration, `MAX_SAFE_DINARS` overflow guard (Task 16), and rollback proof. |
| `tests/payment-concurrency.test.js` | 3 | 11 | Dual simultaneous `800 DA` race, conservation, and Task 16 scoped `(user_id, endpoint, key)` idempotency, password-before-replay, `409` mismatch & advisory-lock race proofs. |
| `tests/security-hardening.test.js` | 0 | 7 | Task 18 fail-fast production `JWT_SECRET` enforcement (`getJwtSecret`, `requireAuth`, `startServer`) and env-only `seedAdmin` hardening. |
| `tests/merchant-onboarding.test.js` | 0 | 4 | Task 12 / Task 27 external website/CCP onboarding, Instagram-only/`javascript:` rejection, `O-07` 30-day subscription clock start on verification, `O-06b` payable isolation, and 4-role RBAC. |
| `tests/merchant-checkout-session.test.js` | 0 | 3 | Task 28 revocable API keys + SHA-256 hashed secrets, `POST /api/merchant/checkout-sessions` gates (`O-06b` & `O-07`), safe origin callbacks, and 5-min Hosted Checkout inspection. |
| `tests/checkout-payment-fee.test.js` | 0 | 4 | Task 29 password-confirmed Hosted Checkout, Stream 2 `2%` (`200` bps) fee split (`0` customer fee), auth-before-idempotency-replay, concurrency races, rollback & Section 5.6 conservation. |
| `tests/limits-enforcement.test.js` | 0 | 2 | Task 8 centralized configurable limits (`50k`/`100k`/`200k`, `0 DZD` unverified merchant cap `O-07`), `config_audits`, and `Promise.all` daily-limit race protection. |
| `tests/merchant-payout.test.js` | 0 | 2 | Task 30 (`O-08`) daily CCP payout batches (`1,000 DZD` configurable min + closeout leftover), simulated settlement, `delayed`/`failed`/`disputed`/`reversed` state machine & conservation. |
| `tests/customer-refund-lock.test.js` | 0 | 2 | Task 31 (`O-09`, `O-10`) `0`-fee pre-departure refund lock, walk-in `<= 20k` vs next-day `> 20k`, `Promise.all` payment-vs-refund race, self-cancel, pre-72h reminder & 72h auto-expiry. |
| `tests/customer-refund-payout.test.js` | 0 | 2 | Task 32 (`O-09`, `O-10`) Fixed-Office petty-float replenishment, `ready_for_pickup` notification, Agent passport check & cash disbursement, cancel-vs-payout race & dispute escalation. |
| `tests/admin-conservation-audit.test.js` | 0 | 2 | Task 33 Section 5.6 7-step worked numerical conservation trace on `GET /api/admin/conservation`, future-only fee config updates, filterable ledger search & overdue `> 24h` risk queue. |
| `tests/blendinar-stress-conservation.test.js` | 0 | 1 | Task 34 `>= 50`-simultaneous-request mixed concurrency storm proving zero `500` deadlocks, zero negative balances, and exact Part 1 + Part 2 + Unified centime conservation. |
| **Total Tests** | **137 (10 files)** | **236 (28 files)** | **All suites configured with `--no-file-parallelism` (`_docs/testing-guidelines.md`)** |

### Crash-Simulation Testing (**Fault Injection**)
To prove mid-transaction failures never leave half-finished money movements:
* Non-production routes pass `_testFailureAfterBalanceUpdate` into [`src/services/wallet.js`](../src/services/wallet.js) and [`src/services/payment.js`](../src/services/payment.js).
* In production (`NODE_ENV === 'production'`), routes force `_testFailureAfterBalanceUpdate` to `false`.
* When triggered in tests, PostgreSQL automatically rolls back balance updates so balances and ledger rows remain untouched.

---

## 2. One-Command Startup with Docker (`docker-compose.yml` & `Dockerfile`)

**Docker** packages Node.js, built React assets, and PostgreSQL 16 into reproducible containers started via `docker compose up --build`:

```mermaid
flowchart LR
    DB["PostgreSQL 16 Container"] -->|"Healthy DB ready"| AppStart["App Container (Node 20)"]
    subgraph Build_Time ["Step 1: Image Build (Dockerfile)"]
        NPM["npm install"] --> ViteBuild["npm run build (Compiles React to dist/)"]
    end
    subgraph Startup_CMD ["Step 2: Container Entrypoint"]
        Migrate["drizzle-kit migrate (Forward-only SQL tables)"] --> Seed["seed-admin.js (Env-configured admin seed)"] --> Serve["node src/index.js (Port 3000)"]
    end
    AppStart --> Migrate
```

* **Idempotent Admin Seeding ([`src/scripts/seed-admin.js`](../src/scripts/seed-admin.js)):** Safe to run repeatedly on container boot without duplicating the admin account.
* **Credential & Production Secret Hardening (`Tasks 18–19` Implemented):** `seed-admin.js` requires explicit non-empty `ADMIN_EMAIL` and/or `ADMIN_PHONE` alongside `ADMIN_PASSWORD` (no hardcoded fallbacks in code, `docker-compose.yml`, `.env.example`, or docs). In `NODE_ENV === 'production'`, `getJwtSecret()` (`src/middleware/auth.js`) and `startServer()` (`src/index.js`) fail loudly before listening if `JWT_SECRET` is missing, blank, or matches a legacy placeholder. Configure credentials via `.env` or your host secret manager (`ADMIN_EMAIL`, `ADMIN_PHONE`, `ADMIN_PASSWORD`, `ADMIN_NAME`, `JWT_SECRET`).

---

## 3. Continuous Integration (`.github/workflows/ci.yml`)

GitHub Actions runs on pushes and pull requests to both **`main`** and **`next-product`**:
1. Starts PostgreSQL 16 with healthchecks.
2. Runs `npm ci`.
3. Applies migrations (`npx drizzle-kit migrate`).
4. Runs the full real-DB suite (`npm test` — **19 test files / 214 automated tests** on `next-product`; **10 files / 137 tests** in Cohort Baseline v0 on `main`).
5. Verifies the Vite production frontend build (`npm run build`).

---

## 4. Blendinar 5-Agent Engineering Workflow ([`_docs/process.md`](../_docs/process.md))

Blendinar uses a structured **5-agent team** with strict role boundaries, pre/post review gates, Lyna approval gates, a **3-failure QA escalation rule**, and **Milestone Stop Points**:

```mermaid
flowchart LR
    Backlog["1. Orchestrator picks task (_docs/tasks.md)"] --> PM["2. PM grooms 12-section spec (_docs/task-template.md)"]
    PM --> PreRev["3. Reviewer pre-check (Sensitive tasks)"]
    PreRev --> Gate["4. Lyna Approval Gate (Open O-* or Milestone)"]
    Gate --> Eng["5. Software Engineer codes, tests & updates docs"]
    Eng --> QA["6. QA Engineer verifies via npm test (No edits)"]
    QA -->|"FAIL (< 3 rounds)"| Eng
    QA -->|"FAIL (3 rounds)"| Escalate["Escalate to Lyna"]
    QA -->|"PASS"| PostRev["7. Reviewer post-QA gate"]
    PostRev -->|"CHANGES REQUESTED"| Eng
    PostRev -->|"APPROVE"| Close["8. Orchestrator closes task & checks Stop Points"]
```

---

## 5. Current Baseline vs. Blendinar v1 Roadmap

The Cohort Baseline v0 backend, concurrency proof, Docker packaging, and CI pipeline on `main` are verified (**10 test files, 137 tests**). On **`next-product`**, **Milestones 1–4 (`Tasks 16–26`)** are complete and verified (**19 test files, 214 passing automated tests**), while remaining Blendinar v1 work continues across **Milestones 5–9** documented in [`_docs/plan.md`](../_docs/plan.md) and [`_docs/tasks.md`](../_docs/tasks.md):
1. **M1 (`Complete`):** Scoped idempotency `(user_id, endpoint, key)` + auth-before-replay + overflow guard (`Task 16`, **Completed**), `next-product` CI (`Task 17`, **Completed**), and fail-fast secret/seed hardening & simulated-money branding (`Task 18`, **Completed**).
2. **M2 (`Complete`):** Email-first auth + simulated email OTP + optional verified-phone backup recovery (`Task 19`, **Completed**), two-step hybrid passport verification (`Task 20`, **Completed**), and live account suspension preserving balances & Read-Only Mode (`Task 21`, **Completed**).
3. **M3 (`Complete`):** Employee `agent` role, Fixed-Location Offices vs. Individual Agents, Cash Exposure Limits (`Task 22`, **Completed**), and customer Agent Directory + in-app verification (`Task 23`, **Completed**).
4. **M4 (`Complete — [Stop Point]`):** Option B fixed-preset pending top-ups (`Task 24`, **Completed**), Admin hand-in release (`Task 25`, **Completed**), and shortage/discrepancy audit flags (`Task 26`, **Completed**).
5. **M5:** External merchant website/CCP onboarding & manual verification (`Task 12 / Task 27`), API keys & Hosted Checkout session backend (`Task 28`).
6. **M6 (`[Stop Point]`):** Hosted Checkout payment with configurable merchant fee & `0` customer fee (`Task 29`) and centralized limits (`Task 8`).
7. **M7 (`[Stop Point]`):** Daily Merchant CCP Payout batches, Admin simulated settlement & exception states (`Task 30`).
8. **M8 (`[Stop Point]`):** Pre-departure customer cash refund locks (`Task 31`) and Agent passport check & cash disbursement (`Task 32`).
9. **M9 (`[Stop Points per Frontend Area]`):** Admin config/conservation APIs (`Task 33`), 50-request stress & two-part conservation suite (`Task 34`), Customer/Hosted Checkout UI (`Task 13`), Agent/Merchant/Admin portals (`Task 14`), and demonstration external store integration (`Task 35`).

*(Deferred to **Future**: P2P transfers `R10` subject to `O-11`, Admin reversals `R11`, public URL deployment, real bank/CCP/SMS/email/OCR APIs, Arabic/French UI. The **AI Milestone** is explicitly **Dropped**.)*
