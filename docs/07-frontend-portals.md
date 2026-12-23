# 07 — Frontend Pages & Portals Guide

This guide explains every page in the Blendinar React app, who can open it, and what you can do on each screen.

> **Simple Rule:** The frontend only shows data and sends requests to the backend. It never calculates real balances, fees, or limits on its own. PostgreSQL and the backend API are always the source of truth.

---

## 1. Tools Used in the Frontend

- **React 19** — builds the screens.
- **Vite 6** — runs the dev server and builds the final files into `dist/`.
- **Tailwind CSS 4** — styles the layout, colors, buttons, and mobile views.
- **`react-router-dom`** — handles page URLs (`/login`, `/customer`, `/checkout/:sessionId`, `/agent`, `/merchant`, `/admin`) and Back/Forward buttons.
- **`lucide-react`** — provides clean icons (bell, lock, warning triangle, check mark, copy button, and so on).

---

## 2. How Login Sessions Work (`sessionStorage`)

When you sign in, the backend gives you a JWT login token. The frontend saves that token inside **`sessionStorage`**, not `localStorage` and not tracking cookies.

- **When you close the browser tab**, the token is deleted automatically.
- **Each browser tab is separate.** You can open 4 tabs side by side at the same time — Tab 1 as Customer, Tab 2 as Agent, Tab 3 as Merchant, and Tab 4 as Admin — to test full flows without logging out and back in.
- If a logged-out user opens a private page (like `/checkout/cs_123`), the app sends them to `/login` first and brings them right back to `/checkout/cs_123` after they sign in.
- If a user types a URL for a role they do not have (for example, a Customer typing `/admin`), the app redirects them back to their own home portal.

Every page also shows:
1. A calm **Demo Prototype** simulated-money notice at the top reminding everyone that all DZD balances and payouts are 100% fake.
2. An **`EN | FR` language switcher** in the top bar (saved in `sessionStorage`, switches English and French across the Landing Page, Auth screens, headers, banners, status badges, Customer Portal & sub-sections, Hosted Checkout, and portal tabs/cards; some secondary inner Agent/Merchant/Admin form labels remain English).
3. A minimal footer saying: *"Essential session storage only — no tracking cookies."*
4. A **Refresh** button in the top bar inside logged-in portals (with a hover tooltip) that reloads the latest data from the backend without refreshing the whole browser tab.

*(Note: The **`System Online` / `System Offline`** backend health indicator is shown inside the **Admin Dashboard** header only — not in the public navbar — and internal spec codes such as `O-*` or `DEMO_MODE` are kept out of public/customer headings.)*

---

## 3. All Frontend Pages (URL Map)

| URL | Who Can Open It | Main File | What the Page Does |
| :--- | :--- | :--- | :--- |
| `/` | Anyone | `src/client/pages/LandingPage.jsx` | Public landing page introducing Blendinar in 3 steps and 4 connected portals (logged-in users redirect straight to their own portal). |
| `/login` | Public | `src/client/pages/AuthPages.jsx` | Sign in with email and password. Reads your role from PostgreSQL and opens the right portal automatically. |
| `/register` | Public | `src/client/pages/AuthPages.jsx` | Create a **Customer / Tourist** account (default) or an **Online Merchant** account (asks for website URL, category, and CCP details). Employee Agents and Admins cannot sign up here. |
| `/verify-otp` | Public | `src/client/pages/AuthPages.jsx` | Enter the 6-digit email verification code. In `DEMO_MODE`, includes a helper button to fetch the latest simulated code right inside the page. |
| `/recover-password` | Public | `src/client/pages/AuthPages.jsx` | Reset a forgotten password using an optional verified backup phone number (`DEMO_MODE` code helper included). |
| `/customer` | `customer` | `src/client/pages/CustomerPortal.jsx` | Full tourist wallet: 3 separate balances, passport pre-scan, agent directory, cash refunds, transactions, backup phone setup, and notification bell. |
| `/checkout/:sessionId` | `customer` | `src/client/pages/HostedCheckoutPage.jsx` | External store payment page showing store name, domain, Verified/Unverified badge, gross DZD, `0 DZD` customer fee, 5-minute countdown, and password confirmation modal. |
| `/agent` | `agent`, `admin` | `src/client/pages/AgentPortal.jsx` | Employee Agent work portal: cash exposure meter, passport checks, fixed-preset cash top-ups, cash hand-in batches, and office refund payouts. |
| `/merchant` | `merchant` | `src/client/pages/MerchantPortal.jsx` | Online store portal: verification and subscription status, payable balance, sales/fee history, CCP payouts, API keys, built-in test checkout generator, and store profile form. |
| `/admin` | `admin` | `src/client/pages/AdminDashboard.jsx` | Full operations dashboard: live conservation audit, risk queue, hand-in confirmation, shortages, offices/agents/float, merchant verification/subscriptions, CCP payouts, refunds, users/suspensions, limits config, and ledger search. |

---

## 4. What Each Portal Lets You Do

### A. Auth Pages (`src/client/pages/AuthPages.jsx`)
- **Login (`POST /api/auth/login`):** Email + password login. Suspended users can still log in and are shown Read-Only Mode.
- **Register (`POST /api/auth/register`):** Step 1 clearly asks you to pick **Customer / Tourist** or **Online Merchant**. Phone is optional for tourists without an Algerian SIM.
- **Verify Email OTP (`POST /api/auth/verify-otp`, `GET /api/auth/otp/:target`):** Confirms your email and creates your `0 DZD` wallet (includes the **Demo Verification Code Helper** when `DEMO_MODE=true`).
- **Forgot Password (`POST /api/auth/recover-password/request`, `POST /api/auth/recover-password`):** Works only if you previously verified a backup phone number.

### B. Customer Portal (`/customer`)
The Customer Portal keeps three balance cards **strictly separate** so you can never confuse spendable money with waiting money:
1. **Spendable Balance** — ready to spend online or request as a cash refund.
2. **Pending Top-Ups** — cash recorded by an Agent, marked *"Not yet spendable"* until Admin confirms the hand-in.
3. **Locked for Refund** — money set aside for cash pickup at a Fixed-Location Office so it cannot be spent twice.

**Tabs and Header Tools:**
- **Notification Bell (top bar):** Unread count badge, feed modal (`GET /api/customer/notifications`), and **Mark All Read** button (`POST /api/customer/notifications/read`).
- **Overview tab:** The 3 balance cards, Pre-Departure Refund Planning Notice, pending top-up items with Agent name/code, and recent transactions (`GET /api/customer/profile`, `GET /api/customer/balance?detailed=true`).
- **Passport KYC tab:** Shows masked passport info (`GET /api/customer/kyc/passport`) and Step 1 ICAO TD3 MRZ pre-scan form (`POST /api/customer/kyc/passport/precheck`). Includes a **Fill Sample Valid MRZ** helper button for fast local testing.
- **Agents & Top-Ups tab:** Shows active Fixed-Location Offices and Individual Agents (`GET /api/customer/agents/directory`), an in-app **Verify Agent** search box (`GET /api/customer/agents/verify/:identifier`) with the anti-screenshot warning, and your cash top-up history (`GET /api/customer/top-ups`).
- **Cash Refunds tab:** Request a `0 DZD`-fee pre-departure cash refund with a confirmation modal showing walk-in (`<= 20,000 DZD`) vs. next-day pickup (`> 20,000 DZD`) and the 72-hour window (`POST /api/customer/refunds`). Also lets you **Cancel** (`POST /api/customer/refunds/:refundId/cancel`) or **Dispute** (`POST /api/customer/refunds/:refundId/dispute`) a request (`GET /api/customer/refunds`).
- **Transactions tab:** Full append-only transaction history (`GET /api/customer/transactions`).
- **Security tab:** Add and verify an optional backup phone number (`POST /api/auth/phone/send-otp`, `POST /api/auth/verify-phone`).

*(Note: If the customer is **suspended**, a red Read-Only Mode banner appears at the top and all editing/money buttons are hidden, while balances, top-ups, refunds, transactions, and notifications stay readable.)*

### C. Hosted Checkout Page (`/checkout/:sessionId`)
Used when a customer clicks "Pay with Blendinar" from an external website (or from the Merchant Portal's Test Checkout tab).
- Calls `GET /api/customer/checkout/:sessionId` and `GET /api/customer/balance?detailed=true`.
- Shows the store name, website domain, **Verified Merchant** or **Unverified Merchant** badge (`Unverified` disables the pay button), simulated-money notice, order reference, 5-minute countdown timer, gross DZD, and **`0 DZD customer fee`**.
- Clicking **Confirm & Pay** opens a modal asking for your **account password** and calls `POST /api/customer/checkout/:sessionId/confirm` with an `Idempotency-Key` header.
- A wrong password shows an inline error inside the modal without logging you out or charging anything.
- On success, shows a payment receipt with transaction ID, new Spendable Balance, and safe `http`/`https` links back to the store or your wallet.

### D. Employee Agent Portal (`/agent`)
Shows your verification code (e.g. `AG-014`), office petty-cash float (if assigned to a Fixed-Location Office), and an **Unconfirmed Cash Exposure Cap meter** (`50,000 DZD` for Individual Agents, `250,000 DZD` for Fixed Offices). It is labeled clearly as an exposure cap, **not** spendable prepaid money. At `80%+`, a warning banner reminds you to hand in cash soon.

**Tabs:**
- **Passport Checks:** Lists waiting `prechecked_pending_agent` customers (`GET /api/agent/kyc/pending`), lookup by numeric user ID (`GET /api/agent/kyc/customers/:userId`), and a side-by-side modal to **Approve** or **Reject** (mandatory reason) without typing passport numbers (`POST /api/agent/kyc/customers/:userId/decision`).
- **Record Cash Top-Up:** Check customer eligibility (`POST /api/agent/top-ups/check-eligibility`), click an Admin-configured fixed preset button (`GET /api/agent/top-ups/presets`), confirm cash received in a modal (`POST /api/agent/top-ups`), and view collected top-ups (`GET /api/agent/top-ups`).
- **Cash Hand-Ins:** Check off un-submitted `pending_hand_in` receipts or click **Submit All Pending** (`POST /api/agent/hand-ins`), and view batch history (`GET /api/agent/hand-ins`).
- **Cash Refunds:** Lists open refunds for your Fixed Office (`GET /api/agent/refunds`), search by pickup code like `RF-ABC123` (`GET /api/agent/refunds/:identifier`), and confirm physical cash payout with a modal showing the customer's masked passport hint (`POST /api/agent/refunds/:refundId/pay`).

### E. Merchant Portal (`/merchant`)
Shows your store's verification badge, separate monthly B2B subscription badge (`subscription_active` vs. `subscription_past_due`), a renewal/past-due warning banner (explaining that earned payout money is never touched), and 3 summary cards (**Merchant Payable Balance**, **Settled CCP Payouts**, and **B2B Subscription**).

**Tabs:**
- **Sales & Fees:** Table of sales showing Gross DZD, `2%` fee, and Net amount (`GET /api/merchant/transactions`).
- **CCP Payouts:** History of daily simulated CCP payouts (`GET /api/merchant/payouts`).
- **API Keys:** Issue new keys (`POST /api/merchant/api-keys`), view metadata (`GET /api/merchant/api-keys`), **Rotate**, and **Revoke** keys. New secrets are shown **once** inside a copy modal.
- **Test Checkout:** Built-in form calling `POST /api/merchant/checkout-sessions` so you can generate a real 5-minute `/checkout/:sessionId` link in the browser without Postman.
- **Store Profile:** Edit business name, `http`/`https` website URL, category, CCP payout details, optional Instagram handle, and contact info (`PUT /api/merchant/profile`).

### F. Administrator Dashboard (`/admin`)
**Tabs (with live unread queue count badges):**
- **Conservation & Risk:** Live **Two-Part Financial Conservation** panel (`GET /api/admin/conservation`), clickable queue count cards (`GET /api/admin/risk-queue`), and informational risk flags with **Acknowledge** (`GET /api/admin/risk-flags`, `POST .../acknowledge`).
- **Hand-Ins:** Review Option B batches (`GET /api/admin/hand-ins`), confirm counted cash with live shortage warning (`POST .../confirm`), reconcile `shortage_hold` batches (`POST .../reconcile-shortage`), and inspect shortage audits (`GET /api/admin/shortage-audits`).
- **Offices & Agents:** Create/deactivate Fixed-Location Offices (`GET/POST /api/admin/offices`, `PATCH .../offices/:id`), fund office refund petty float (`POST .../refund-float`), and create/deactivate Employee Agents (`GET/POST /api/admin/agents`, `PATCH .../agents/:id`).
- **Merchants:** Verify/unverify stores (starts the 30-day active subscription clock on verification), update monthly B2B subscriptions without touching payable balance, and view merchant audits (`GET /api/admin/merchants`, `POST .../verify`, `POST .../subscription`, `GET .../audits`).
- **Payouts & Refunds:** Prepare daily CCP payout batches (`POST /api/admin/payout-batches/prepare`), inspect batch items, settle batches or single payouts, set exception statuses (`delayed`, `failed`, `disputed`, `reversed`), view payout audits, fund next-day refunds (`ready_for_pickup`), dispute refunds, and trigger the **72h Expiry & Reminder Sweep** (`POST /api/admin/refunds/sweep-expired`).
- **Users & KYC:** Approve/reject passport KYC queue (`GET /api/admin/kyc/reviews`, `POST .../review`), browse all users (`GET /api/admin/users`), **Suspend / Reactivate** accounts with mandatory reason on suspend, and view status audits.
- **Config & Ledger:** Edit centralized limits, merchant fee bps, subscription price, min CCP payout (`GET/PUT /api/admin/config/limits`), edit fixed top-up presets (`PUT /api/admin/config/top-up-presets`), view config audits, and search the append-only ledger (`GET /api/admin/transactions`).

---

## 5. Folder Structure Under `src/client/`

```text
src/client/
├── App.jsx                         # URL routes and role-based protection
├── main.jsx                        # React entry file
├── index.css                       # Tailwind CSS 4 import
├── context/
│   ├── AuthContext.jsx             # sessionStorage JWT state & logout helper
│   └── LanguageContext.jsx         # EN / FR language state (saved in sessionStorage)
├── lib/
│   ├── api.js                      # fetch wrapper (Authorization & Idempotency-Key headers)
│   ├── format.js                   # Whole-DZD formatting, dates & expiry countdowns
│   ├── mrzDemo.js                  # Generates valid sample TD3 MRZ lines for local testing
│   └── translations.js             # English and French text dictionary
├── components/
│   ├── Layout.jsx                  # Demo notice banner, clean navbar, EN/FR switcher, footer (exports ApiHealthBadge for Admin)
│   ├── Modal.jsx                   # Accessible popup dialog (Escape to close)
│   ├── StatusBadge.jsx             # Consistent color + icon + label badges (EN / FR)
│   └── DemoOtpHint.jsx             # Demo Verification Code Helper (used when DEMO_MODE=true)
└── pages/
    ├── LandingPage.jsx               # / public landing page (EN / FR)
    ├── AuthPages.jsx               # /login, /register, /verify-otp, /recover-password
    ├── CustomerPortal.jsx          # /customer main dashboard
    ├── HostedCheckoutPage.jsx      # /checkout/:sessionId payment page
    ├── AgentPortal.jsx             # /agent portal
    ├── MerchantPortal.jsx          # /merchant portal + Test Checkout tool
    ├── AdminDashboard.jsx          # /admin main dashboard
    ├── customer/                   # KycSection, AgentsSection, RefundsSection, SecuritySection, NotificationsDrawer
    └── admin/                      # OverviewTab, HandInsTab, AgentsOfficesTab, MerchantsTab, PayoutsRefundsTab, UsersKycTab, ConfigLedgerTab
```

---

## 6. Quick Local Walkthrough (All 4 Roles in 4 Tabs)

1. Make sure PostgreSQL is running (`docker compose up -d db`), migrations are applied (`npx drizzle-kit migrate`), and `.env` has `DEMO_MODE=true`, `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.
2. Seed the Admin account (`npm run seed:admin`) and start the app (`npm run dev`), then open `http://localhost:3000`.
3. **Tab 1 (Admin):** Sign in with your `ADMIN_EMAIL` / `ADMIN_PASSWORD` -> create a **Fixed-Location Office**, fund its **Refund Petty Float**, and create a `fixed_office` **Employee Agent**.
4. **Tab 2 (Customer):** From `/`, click **Try the Demo Wallet** to register a Customer -> verify email with the **Demo Verification Code Helper** -> sign in -> go to **Passport KYC**, click **Fill Sample MRZ**, and submit Step 1.
5. **Tab 3 (Agent):** Sign in as the new Agent -> open **Passport Checks** -> click **Approve Physical Passport** -> go to **Record Cash Top-Up**, record `5,000 DZD` -> go to **Cash Hand-Ins** and submit the batch.
6. **Tab 1 (Admin):** Go to **Hand-Ins** -> confirm `5,000 DZD` received. In Tab 2 (Customer), click **Refresh** -> `5,000 DZD` moves from **Pending Top-Ups** to **Spendable Balance**.
7. **Tab 4 (Merchant):** Register a Merchant with a website URL & CCP details -> verify email OTP -> sign in. In Tab 1 (Admin), verify the Merchant (starts its 30-day subscription clock). Back in Tab 4, issue an API key, open **Test Checkout**, generate a checkout link, and open it in Tab 2 (Customer) to pay with `0 DZD` customer fee.
8. **Tab 1 (Admin):** Check **Conservation & Risk** — it should show **Balanced (0 DZD difference)**.
