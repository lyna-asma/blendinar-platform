# Blendinar — Simulated Digital Wallet and Online Merchant Payment Platform

Blendinar is a cash-to-digital wallet and hosted online-merchant checkout prototype built for **tourists and foreigners in Algeria** who do not have BaridiMob or CCP accounts.

> **Important Simulated-Money Notice:**
> **All money in Blendinar is 100% fake and simulated (Algerian Dinars / DZD).** Cash collections, agent hand-ins, daily CCP payouts, and pre-departure cash refunds are software simulations for portfolio demonstration only. Blendinar is **not** a real bank, licensed financial institution, or payment network, and is not affiliated with BaridiMob or Algérie Poste (CCP). Legal and regulatory rules are marked **Unverified** in [`_docs/plan.md`](./_docs/plan.md).

---

## How Blendinar Works in Plain English

- **External websites stay external:** Online stores keep their own websites. When a buyer clicks "Pay with Blendinar", the store opens Blendinar's **Hosted Checkout** page.
- **No Algerian SIM needed to sign up:** Tourists register with **email + password** and verify with a simulated 6-digit email code (`DEMO_MODE`). Adding a phone number is optional and works as a backup password-recovery method.
- **Two-step passport check (`O-02`):** Step 1 validates a 2-line ICAO TD3 passport MRZ inside the app (no passport photos stored). Step 2 is an in-person check where a Blendinar employee Agent compares the masked summary to the physical passport and clicks **Approve** or **Reject**.
- **Cash top-ups stay Pending until Admin confirms (`Option B`):** When a tourist gives cash to an Agent (from fixed presets like `1,000` / `2,000` / `5,000` / `10,000` / `20,000` DZD), the money shows up as **Pending Top-Ups (*Not yet spendable*)**. It only moves into **Spendable Balance** after an Admin confirms the Agent's physical cash hand-in.
- **Three separate balances:** Customer screens never merge **Spendable Balance**, **Pending Top-Ups**, and **Locked for Refund** into one number.
- **Fees & payouts:** Customers pay **0 DZD fee** on top-ups, payments, and refunds. Merchants pay a configurable **2% transaction fee** (Stream 2) and a separate monthly **2,000 DZD B2B subscription** (Stream 1 — starts when Admin verifies the store). Daily simulated **CCP payouts** settle earned merchant balances `>= 1,000 DZD` without ever deducting B2B subscriptions from earned payouts.
- **Pre-departure cash refunds:** Tourists can lock unused Spendable Balance for a `0 DZD`-fee cash pickup at a Fixed-Location Office (`<= 20,000 DZD` walk-in petty float while available, `> 20,000 DZD` scheduled next-day pickup, 72-hour auto-expiry with self-cancel).

---

## The 4 User Roles

| Role | How the Account Is Created | What They Do |
| :--- | :--- | :--- |
| **Customer / Tourist** | Self sign-up on `/register` | Verifies email + passport MRZ, checks Agent codes in-app, tracks 3 separate balances, pays on Hosted Checkout (`0 DZD` fee), and requests pre-departure cash refunds. |
| **Agent (Employee)** | Created only by Admin | Works at a Fixed-Location Office (`250k DZD` exposure cap) or as an Individual Agent (`50k DZD` cap). Approves physical passports, records fixed-preset cash top-ups, submits cash hand-in batches, and pays out cash refunds. |
| **Merchant (Online Store)** | Self sign-up on `/register` (select **Online Merchant**) | Registers external website URL + CCP details, manages API keys, views sales/`2%` fees and daily CCP payouts, and tests checkout links via the built-in Test Checkout tool. |
| **Administrator** | Created by `npm run seed:admin` (env vars only) | Confirms cash hand-ins, reconciles shortages, manages offices/agents/petty float, verifies merchants and subscriptions, prepares/settles CCP payouts, suspends accounts (Read-Only Mode), configures limits/fees, searches the ledger, and checks Two-Part Conservation. |

---

## Current Project Status (`next-product`)

- **Backend (Milestones 1–8 + M9 Audit): Complete.** All 4 roles, 27 PostgreSQL tables, 17 forward-only Drizzle migrations (`drizzle/0000`–`0016`), and 4 frontend helper endpoints are implemented.
- **Frontend (Public Landing Page + All 5 React Portals — Tasks 13 & 14): Built.** Includes the public **`/` Landing Page**, **`EN | FR`** language switcher, Customer Portal (`/customer`), Hosted Checkout (`/checkout/:sessionId`), Agent Portal (`/agent`), Merchant Portal (`/merchant`), and Admin Dashboard (`/admin`, with the `System Online` health pill), passing `npm run build`. See **[docs/07-frontend-portals.md](./docs/07-frontend-portals.md)** for every page, tab, and button.
- **Cohort Baseline v0 Cleanup (`O-12`): Done.** The 5 old Cohort v0 endpoints (shop-float loads/top-ups and 6-char payment codes) and 4 v0-only test files were removed on `next-product` while staying untouched on branch `main` (and historical migrations `drizzle/0000`–`0003` remain unchanged). See [`docs/01-system-architecture.md`](./docs/01-system-architecture.md) and [`docs/06-devops-testing-and-workflow.md`](./docs/06-devops-testing-and-workflow.md) for the exact list.
- **Automated Tests:** **25 test files / 154 real-PostgreSQL tests** on `next-product` (plus `npm run build` green).
- **Next Up — Task 35:** Connect an external demonstration e-commerce website to Blendinar's Merchant API and Hosted Checkout redirect flow.

---

## Tech Stack

- **Backend:** Node.js (v20+), Express 4
- **Database:** PostgreSQL 16 (Docker), Drizzle ORM, `pg`, `drizzle-kit`
- **Frontend:** React 19, Vite 6, Tailwind CSS 4, `react-router-dom`, `lucide-react`
- **Testing:** Vitest 3, Supertest 7 (`--no-file-parallelism`)
- **Security & Tooling:** `bcryptjs`, `jsonwebtoken`, `cors`, `dotenv`, Docker Compose, GitHub Actions CI

---

## How to Run Locally

### 1. Create your `.env` file
```bash
cp .env.example .env
```
*(PowerShell: `Copy-Item .env.example .env`)*

Fill in your local environment values (never commit `.env` or hardcode passwords in code or docs):
- `PORT=3000`
- `DATABASE_URL` (for example `postgres://postgres:postgres@localhost:5432/wallet_db`, matching your running PostgreSQL port)
- `JWT_SECRET` (strong random secret; required in production)
- `DEMO_MODE=true` (shows simulated 6-digit OTP helper buttons inside the UI for local demos)
- `ADMIN_EMAIL` (and/or `ADMIN_PHONE`), `ADMIN_PASSWORD`, `ADMIN_NAME` (required by `npm run seed:admin`)

### 2. Start PostgreSQL and the App

**Option A — One-command Docker Compose:**
```bash
docker compose up --build
```
Starts PostgreSQL, applies migrations, seeds the Admin account from your env vars, and serves the app on `http://localhost:3000`.

**Option B — Local Node development:**
```bash
docker compose up -d db
npm install
npx drizzle-kit migrate
npm run seed:admin
npm run dev
```
Then open `http://localhost:3000`.

*(Tip: Login tokens are stored in `sessionStorage`, so closing a tab logs it out automatically and you can keep Customer, Agent, Merchant, and Admin logged in at the same time in 4 separate browser tabs. See **[docs/07-frontend-portals.md](./docs/07-frontend-portals.md)** for the full walkthrough.)*

---

## Commands

| Command | What It Does |
| :--- | :--- |
| `npm run dev` | Starts Express + Vite dev server on `http://localhost:3000` |
| `npm run build` | Builds the React frontend into `dist/` |
| `npm test` | Runs all 25 real-PostgreSQL test files (`vitest run --no-file-parallelism`) |
| `npx vitest run tests/health.test.js` | Runs a single test file |
| `npx drizzle-kit generate` | Generates a new forward-only SQL migration |
| `npx drizzle-kit migrate` | Applies migrations to PostgreSQL |
| `npm run seed:admin` | Creates the Admin account idempotently using `.env` values |

---

## Core Financial & Security Rules

1. **Integer Centimes Only:** Inputs and displays use whole Dinars (`DZD`); PostgreSQL stores `dinars * 100` in `bigint` with zero floats and rejects values above `Math.floor(Number.MAX_SAFE_INTEGER / 100)`.
2. **No Negative Balances & Row Locks:** Enforced with PostgreSQL `CHECK (balance >= 0)` and atomic transactions using deterministic ascending `SELECT ... FOR UPDATE` locks.
3. **Append-Only Ledger:** Rows in `transactions` are only ever inserted, never updated or deleted.
4. **Auth & Suspension Before Replay:** Live DB suspension checks (`403 Account suspended`) and password checks (`401`) always run before replaying cached `(user_id, endpoint, key)` idempotency responses.
5. **Essential Session Storage Only:** Uses `sessionStorage` for the active JWT token and zero third-party tracking cookies.

---

## Project Structure

```text
Project1/
├── _docs/                  # Product plan, backlog, workflow, testing & design rules
│   ├── plan.md             # Business rules (R1–R15), scenarios & checks (1–34)
│   ├── tasks.md            # Backlog & 9 milestones (Tasks 1–35)
│   ├── process.md          # 5-agent workflow & Mandatory Stop Points
│   ├── task-template.md    # 12-section grooming template
│   ├── testing-guidelines.md
│   ├── design-system.md    # UI trust rules, 3 balance states, badges & banners
│   └── team/               # Role definitions (orchestrator, pm, engineer, qa, reviewer)
├── docs/                   # Plain-English technical guides (01–07 + README)
│   └── 07-frontend-portals.md  # Guide to every React page, route, tab & modal
├── src/
│   ├── app.js              # Express app and route mounts
│   ├── index.js            # HTTP server + Vite/static serving
│   ├── config/             # Centralized limits & fee defaults (limits.js)
│   ├── db/                 # PostgreSQL pool & Drizzle schema (27 tables)
│   ├── middleware/         # JWT auth, live suspension check & 4-role RBAC
│   ├── routes/             # auth, customer, agent, merchant, admin routes
│   ├── services/           # Business logic & atomic DB transactions
│   ├── scripts/            # Env-only idempotent admin seed script
│   └── client/             # React 19 + Vite 6 + Tailwind CSS 4 portals
├── drizzle/                # 17 forward-only SQL migrations (0000–0016)
├── tests/                  # 25 real-PostgreSQL Vitest + Supertest files (154 tests)
├── .github/workflows/ci.yml
├── AGENTS.md               # Repository rules for AI coding agents
├── Dockerfile
└── docker-compose.yml
```

---

## Documentation Index

- **Frontend Pages & Walkthrough:** [`docs/07-frontend-portals.md`](./docs/07-frontend-portals.md)
- **Engineering Guides:** [`docs/README.md`](./docs/README.md) (`01` Architecture, `02` Data Model, `03` Concurrency & Idempotency, `04` Security/Auth/RBAC, `05` Patterns & ADRs, `06` DevOps & Testing, `07` Frontend Portals)
- **Product Spec & Rules:** [`_docs/plan.md`](./_docs/plan.md), [`_docs/tasks.md`](./_docs/tasks.md), [`_docs/design-system.md`](./_docs/design-system.md), [`_docs/testing-guidelines.md`](./_docs/testing-guidelines.md), [`_docs/process.md`](./_docs/process.md)

---

## CI & Hosting Status

- **CI (`.github/workflows/ci.yml`):** On pushes and pull requests to `main` and `next-product`, GitHub Actions starts PostgreSQL 16, runs `npm ci`, `npx drizzle-kit migrate`, `npm test`, and `npm run build`.
- **Hosting:** **Not deployed publicly yet.** `Dockerfile` is ready for container hosts (configure `NODE_ENV=production`, `PORT=3000`, `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`/`ADMIN_PHONE`, `ADMIN_PASSWORD`, `ADMIN_NAME`, and optional `DEMO_MODE=true` for fake-money demos only).

---

## Explicitly Out of Scope (v1)

Per [`_docs/plan.md`](./_docs/plan.md) Section 9:
- Custom cash top-up amounts outside fixed presets (**Future**)
- Automated passport OCR scanning & National ID cards (**Future**)
- Instagram-only merchants without a website & DM payment links (**Future**)
- Automated customer-to-agent matching & in-app appointments (**Future**)
- International bank card top-ups & direct bank/post cash deposits (**Future**)
- Top-up Option A (agent prepaid float) & Option C (third-party network) (**Future**)
- Agent payroll, salaries, or commissions (**Excluded**)
- Real bank, BaridiMob, or Algérie Poste CCP API integrations (**Future**)
- Multi-currency wallets, FX conversion, or international refunds (**Future**)
- P2P transfers (`R10`), Admin erroneous-transaction reversals (`R11`), Support role, and Arabic localization (**Future** — `EN | FR` UI toggle is implemented)
- AI Assistant / AI Milestone (**Dropped**)
