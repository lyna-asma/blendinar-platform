# Blendinar — Engineering & Architecture Documentation Suite

Welcome to the documentation for **Blendinar** (`project1-dtc`), our **Simulated Digital Wallet and Online Merchant Payment Platform**.

These guides explain how the backend, database, security rules, tests, and React portals work in plain English.

> **Important Simulated-Money & Regulatory Notice:**
> **All money in Blendinar is 100% fake and simulated** (Algerian Dinars, DZD). Cash collections, cash hand-ins, daily CCP payouts, and customer cash refunds exist only for educational and portfolio demonstration — never real banking or payment processing. Legal, central-bank, anti-money laundering (AML), and data-protection obligations are marked **Unverified** in [`_docs/plan.md`](../_docs/plan.md).

---

## Where to Start Reading

```mermaid
flowchart TD
    Start["Start Here: Blendinar Docs"] --> Step1["1. Product Rules & Scenarios (_docs/plan.md)"]
    Start --> Step2["2. Process & Team Rules (_docs/process.md)"]
    Start --> Step3["3. Task Backlog (_docs/tasks.md)"]
    Start --> Step4["4. Technical Guides (docs/01 through docs/07)"]
    Step1 --> TestsGuide["Testing Rules (_docs/testing-guidelines.md)"]
    Step1 --> UIGuide["UI Design Rules (_docs/design-system.md)"]
```

---

## What Each Guide Covers

| Guide | What You Will Learn |
| :--- | :--- |
| **[01 — System Architecture](./01-system-architecture.md)** | The 4-layer backend design, why `app.js` and `index.js` are separated, every active Blendinar v1 API endpoint, and the 5 retired Cohort v0 endpoints removed on `next-product`. |
| **[02 — Data Model & Ledger](./02-data-model-and-ledger.md)** | How PostgreSQL tables connect, why money is stored as integer centimes (`dinars * 100`), why transaction history is append-only, and the Two-Part Conservation math. |
| **[03 — Concurrency & Idempotency](./03-concurrency-and-idempotency.md)** | How PostgreSQL row locks (`SELECT ... FOR UPDATE`) and scoped idempotency keys stop double spending and duplicate retries. |
| **[04 — Security, Auth & RBAC](./04-security-auth-and-rbac.md)** | Email-first sign-up, simulated OTP (`DEMO_MODE`), optional backup phone recovery, 2-step ICAO MRZ passport KYC, JWT tokens, 4-role RBAC, and live Read-Only suspension. |
| **[05 — Design Patterns & ADRs](./05-design-patterns-and-adrs.md)** | Reusable patterns and Architectural Decision Records (`ADR-001` through `ADR-012`). |
| **[06 — DevOps, Testing & Workflow](./06-devops-testing-and-workflow.md)** | Real-PostgreSQL automated tests (**25 test files / 154 tests** on `next-product`), retired Cohort v0 test files, Docker startup, CI, and the 5-agent workflow. |
| **[07 — Frontend Pages & Portals](./07-frontend-portals.md)** | Every React page, URL route, tab, modal, `sessionStorage` login behavior, and a step-by-step walkthrough across all 4 roles. |

---

## How Blendinar Works (End-to-End Flow)

Blendinar helps **tourists and foreigners in Algeria** (who do not have BaridiMob or CCP accounts) pay online on external merchant websites using physical Algerian Dinars, and cash out unused funds before leaving.

```mermaid
flowchart LR
    Customer["Customer (Email Auth + Passport Check)"] -->|"1. Hands physical DZD cash"| Agent["Employee Agent (Office or Individual)"]
    Agent -->|"2. Records fixed preset -> Pending (Not Yet Spendable)"| PendingTopUp["Pending Top-Up"]
    Agent -->|"3. Hands in physical cash"| Admin["Administrator"]
    Admin -->|"4. Confirms hand-in (Option B)"| Spendable["Customer Spendable Balance"]
    MerchantSite["External Merchant Website"] -->|"5. Creates Hosted Checkout Session"| HostedCheckout["Hosted Checkout (0 Customer Fee)"]
    Spendable -->|"6. Customer confirms with password"| HostedCheckout
    HostedCheckout -->|"7. Gross minus 2% Fee"| MerchantPayable["Merchant Payable Balance"]
    HostedCheckout -->|"8. Platform Fee"| FeeAcct["Blendinar Accumulated Fees"]
    MerchantPayable -->|"9. Daily Batch + Admin Confirm"| CCPPayout["Simulated CCP Payout"]
    Spendable -->|"10. Lock Unused Balance -> Cash Pickup"| RefundCash["Pre-Departure Cash Refund (0 Fee)"]
```

---

## Current Status on `next-product` vs. Cohort Baseline v0 (`main`)

| Area | Status on `next-product` | Notes |
| :--- | :--- | :--- |
| **Backend APIs (Milestones 1–8 + M9 Audit)** | **Complete** | All 4 roles (`customer`, `agent`, `merchant`, `admin`), email OTP & recovery, 2-step ICAO MRZ KYC, live suspension, Option B top-ups & shortages, Hosted Checkout + `2%` fee, centralized limits, daily CCP payouts, hybrid cash refunds, live conservation audit, plus 4 frontend helper endpoints. |
| **Retired Cohort v0 Leftovers (`O-12`)** | **Removed from `next-product`** | The 5 old v0 endpoints (shop-float loads/top-ups & 6-char payment codes) and 4 v0-only test files were removed on `next-product` and stay preserved on branch `main` (and historical migrations `drizzle/0000`–`0003` stay immutable). |
| **Database Schema & Migrations** | **Complete (27 tables, 17 migrations)** | Forward-only SQL migrations `drizzle/0000` through `0016`. |
| **Automated Real-DB Tests** | **25 test files / 154 tests** | Run with `npm test` (`vitest run --no-file-parallelism`) against PostgreSQL 16. |
| **React Portals (`src/client/`)** | **Landing Page + All 5 Portals Built (Tasks 13 & 14)** | Public `/` landing page, `EN | FR` language switcher, Customer, Hosted Checkout, Agent, Merchant (with Test Checkout tool), and Admin dashboards built with React 19, Vite 6, Tailwind CSS 4, `react-router-dom`, and `lucide-react`. See **[07 — Frontend Pages & Portals](./07-frontend-portals.md)**. |
| **External Demo Store (Task 35)** | **Next** | Connect Lyna's existing external e-commerce website to the Merchant API and Hosted Checkout redirect flow. |
