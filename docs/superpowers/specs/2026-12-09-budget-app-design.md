# Personal Budget App — Design

Date: 2026-12-09 · Status: draft for approval (builder check done)

## 1. Intent and why

A personal zero-based budgeting app built on the YNAB method, for one person in Iraq
who has never used YNAB but wants "the best" approach, and who previously used Money Lover.

- Used mainly on an Android phone (Samsung, One UI); also reachable from any browser
  through an account, with the same data.
- Must feel like a professional, high-end product, not a hobby project.
- Money is mainly in **IQD**, with **USD** (and occasionally other currencies) held and spent.
- Accounts: **Qi Card (SuperQi app), FIB, FastPay** — all prepaid — plus **physical cash**
  (in the wallet and at home) and USD cash.
- Money Lover pain points to fix: **transfers between accounts were slow and awkward**;
  **card payments did not get tracked** (they were forgotten).
- None of the banks/wallets offers an API to read personal transactions (Qi's developer gate,
  FIB's SDK and FastPay are merchant-payment APIs only). "Bank sync" is therefore done by
  reading the apps' Android notifications (stage 2). The user will move SuperQi out of
  Samsung Secure Folder, which blocks notification access.

## 2. The method (what "like YNAB" means here)

1. **Give every dinar a job** — only money that exists is assigned to categories, until
   *Ready to Assign* is 0.
2. **Embrace true expenses** — targets set money aside monthly for big/irregular costs.
3. **Roll with the punches** — overspending is covered by moving money from another category.
4. **Age your money** — reported metric (stage 3).

Because the user is new to the method: guided setup plus short plain-language tips the first
time each concept appears (dismissible, re-openable from Help).

## 3. Goals, non-goals, anti-goals

**Goals**
- YNAB's core sections and behaviour (Plan, Accounts, Reflect, targets, reconcile, scheduled
  transactions, loans), plus improvements YNAB lacks: real multi-currency, full offline use,
  forecasting, Android widgets, notification capture, personal "money owed" tracking, no
  subscription.
- Adding an expense or transfer from the home screen in a few seconds.

**Non-goals (this version)**
- Google Play distribution (notification capture is not Play-compliant; the app is a sideloaded APK).
- Kurdish/Arabic UI or right-to-left layout — UI is **English only**.
- Shared budgets / multiple users (data model allows it later; no UI now).
- Credit cards (all cards are prepaid), investments/stocks, business features.
  (Debts to people/installments: none yet but possible — stage 1 supports a simple **"I owe"
  liability account type** in the model and UI; loan payoff simulator stays in stage 3.)
- Direct bank APIs.

**Anti-goals (failure even if it "works")**
- Any data loss, or balances that silently disagree between phone and web.
- Quick add that takes more than a few taps / seconds.
- Captured or synced data changing balances without the user being able to see and fix it.
- Looking amateur (inconsistent spacing, default-looking controls, janky lists).
- Recurring cost to the user beyond free tiers.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Expo (React Native) + Supabase**, one TypeScript codebase for Android and web; native Kotlin modules for widgets, notification capture | One codebase, real Android widgets, proper web app. Native modules need a custom dev build (not Expo Go). |
| B | Native Kotlin (Compose + Glance) + separate web app | Most native feel, but two apps to build and keep in sync; web would lag. |
| C | Flutter + Supabase | Smooth on Android, but Flutter web is weak for a data-heavy app, and widgets still need native code. |

The user chose **A**.

## 5. Decided by the user

- Android first, account + sync so it works anywhere (web).
- Notification capture for SuperQi/FIB/FastPay (stage 2); SuperQi moved out of Secure Folder.
- Parser must understand **English, Arabic and Kurdish (Sorani)** money notifications, with
  Western and Eastern-Arabic digits; no sample notifications exist yet.
- Multi-currency: plan in IQD; accounts keep their own currency.
- Single user for now.
- English UI.
- Visual style **B "Paper"** (light, calm, off-white `#F6F5F1`, white surfaces, ink `#15171A`,
  muted `#5D6470`, deep-green accent `#1F7A4D`, Inter, tabular numbers, rounded 14–24px
  surfaces). Mockups: https://claude.ai/artifact/BaywYVGyjaaMPFQ5ibuYDe (Plan "B", Widgets, Quick add).
- Quick add: Expense / Income / Transfer tabs, big amount, currency chip, **"000" key**,
  payee, category, account, date, plus an optional **Name / note** (an expense can just be named).
- Categories: comprehensive starter set (below), fully user-editable, user can create any.
- Starts fresh (no import of Money Lover data).
- All cards are prepaid (no credit-card logic).
- **Stage 1 is enough to start daily use.**

## 6. Staging

### Stage 1 — daily-use core (first release)
1. **Account & sync**: Supabase Auth (email+password, Google sign-in). Data local-first on
   the phone, synced to Supabase; works fully offline.
2. **Onboarding**: create budget (base currency IQD), add accounts with starting balances
   (suggested: Qi Card, FIB, FastPay, Cash · wallet, Cash · home, USD cash), choose categories
   from the starter set, 4-rule intro.
3. **Accounts**: list with balances in native currency + IQD equivalent and a total; per-account
   register (search, filter, running balance); add/edit/delete; cleared/uncleared; **reconcile**
   (enter real balance → adjustment transaction); archive/close account.
4. **Transactions**: expense, income, transfer; split across categories; optional payee;
   optional name/note; flags; date/time; amounts in the account's currency.
5. **Quick transfers**: from/to account chips; **saved transfer shortcuts** (e.g. "ATM: Qi →
   Wallet"); optional **fee** recorded as a separate "Bank fees" expense; **currency exchange**
   as a transfer between accounts of different currencies with the actual rate.
6. **Plan**: month navigation; Ready to Assign banner; groups and categories with Available
   pills (green funded, amber underfunded, red overspent); assign by tapping a category;
   move money between categories; cover overspending; filters (All / Underfunded /
   Overspent); **targets** with progress; **Auto-assign** (underfunded, assigned last month,
   spent last month); monthly "needed this month" total.
7. **Categories**: create/rename/reorder/hide/delete/merge groups and categories, icon and
   colour, targets; "Money owed" group for personal loans.
8. **Security**: fingerprint/device-credential app lock on launch and after a configurable
   time in background.
9. **Settings**: currencies and rates, app lock, export all data (CSV + JSON), sign out.
10. **Web version**: same features in the browser (responsive layout; wider screens may show
    Plan and Accounts side by side).

11. **Inbox semantics fixed now** (my call): transactions have `approved` and
    `category_source` (manual/learned/captured). Unapproved captured transactions count in
    account balances *and* in the plan under the guessed category; uncategorised ones sit in a
    visible "Needs a category" bucket that reduces Ready to Assign until fixed.

### Stage 2 — automation
- Android home-screen widgets: Quick add (Expense/Income/Move + recent repeat chips),
  Ready to Assign, Watching (pinned categories), Accounts & wallets with Move money.
- Notification capture → **Inbox** of unapproved transactions (counted in balances but
  flagged until approved), duplicate matching with manual entries, transfers between own
  accounts detected, learned payee → category rules, "teach a new format" by highlighting
  the amount in a sample, raw notification log for later tuning.
- Scheduled / recurring transactions; bill and target reminders as push notifications.

### Stage 3 — insight
- Reflect: spending by category/payee, income vs expense, net worth, Age of Money,
  trends, upcoming-bills calendar, subscription detection, monthly review.
- Forecasting (3/6/12 months), loan payoff simulator, dark mode.

## 7. Domain rules (the builder must get these right)

**Money representation**: integers in the currency's minor unit; IQD has 0 decimals, USD 2.
Never floats.

**Currencies**
- Budget base currency: IQD. All categories, targets, Ready to Assign are IQD.
- Each account has one currency. A transaction is in its account's currency and stores the
  **IQD amount and the rate used** at the time it was entered (snapshot), so history never
  shifts when rates change.
- Rates (user decision): **live rates** fetched automatically (refreshed on app open and at
  most hourly while online), and the user can **set the rate on any individual transaction**
  (card or vendor rate) and **override the current rate** manually. Note: free FX APIs give
  the official/international IQD rate, not the Baghdad/Erbil market rate, so a manual
  override wins over the fetched rate until cleared. A currency-exchange transfer records the
  actual rate obtained.
- **Revaluation** (my call, user did not object): when the effective rate changes, foreign-
  currency account balances are revalued in IQD and the difference is recorded as one
  "Rate change" entry per currency per day into Ready to Assign (gain adds, loss subtracts).
  This keeps *plan money = account money* at all times and shows why it moved.
- Account lists and net worth show IQD totals using current rates (stage 3 adds a USD view).

**Budget math (YNAB semantics)**
- Income assigned to "Ready to Assign" (inflow category) increases RTA in the month received.
- For each category and month: `available = carried + assigned + activity`, where `carried`
  is last month's available if positive; negative available (overspending) does **not** carry
  into the category — it is subtracted from Ready to Assign in the next month (cash overspending
  behaviour).
- `Ready to Assign = all inflows to RTA up to this month − all assigned up to and including
  this month (future-month assignments also reduce it) − prior months' uncovered overspending`.
- Transfers between budget accounts have no category and don't affect the plan. Fees are
  ordinary expenses. Exchange between IQD and USD accounts: the IQD difference between the
  two sides (if any) is recorded as an "Exchange gain/loss" adjustment so the books balance.
- Reconcile creates an adjustment transaction (categorised to RTA by default) and marks
  cleared transactions as reconciled (locked from accidental edits).
- Targets: *monthly amount*, *weekly amount*, *have X by date*, *refill up to X*,
  *spending limit per month*. "Needed this month" derives from targets.

**Starter categories** (user ticks off what doesn't apply):
Bills — Rent, Generator, National electricity, Water, Internet, Mobile top-up, Subscriptions ·
Everyday — Groceries, Eating out, Fuel, Taxi & transport, Household ·
Personal — Clothing, Health & pharmacy, Personal care, Education ·
Social — Gifts & occasions, Family support, Charity & zakat ·
Car — Maintenance, Registration & insurance ·
Fun — Entertainment, Hobbies, Travel ·
Goals — Emergency fund ·
Money owed — (per-person entries created by the user) ·
System — Bank fees, Exchange gain/loss (hidden by default).

**Money owed** (personal loans): lending to a person = transfer-like move to a "Lent to X"
category/tracking balance; repayment reduces it. Exact model is the builder's call as long as
the user sees who owes what and it doesn't distort spending reports.

## 8. Architecture (my calls — correctable)

- **App**: Expo (current SDK), TypeScript, Expo Router, **development build** (custom native
  code), React Native Reanimated for motion, Inter font.
- **Local data (Android)**: SQLite via `expo-sqlite` with **Drizzle ORM**; UI reads only from
  the local DB → instant, offline.
- **Web** (my call): **online-only**, reading/writing Supabase directly through the same
  repository interface; no browser-local database.
- **Sync**: custom per-row sync: every row has `id` (UUID v7), `updated_at`, `deleted` (soft
  delete), `budget_id`. Push local changes queue, pull rows changed since last cursor,
  last-write-wins per row. Budget numbers are derived from transactions/assignments, never
  stored as totals, so sync can't drift them. (Builder may swap in PowerSync if custom sync
  proves fragile — same constraints.)
- **Backend**: Supabase (Postgres, Auth, Row Level Security). Tables carry `budget_id`;
  `budget_members(budget_id, user_id, role)` gates access via RLS (only the owner now; enables
  sharing later). Supabase project is created in the **user's own free account**.
- **Android native (stage 2)**: Kotlin modules via Expo config plugins — Glance/AppWidget
  widgets reading a shared local store, `NotificationListenerService` for capture.
- **Security**: `expo-local-authentication`; secrets in `expo-secure-store`.
- **Distribution**: signed APK installed by sideloading; web build hosted on a free static host.
- **Quality bar**: unit tests for all budget math and currency logic; sync tested for
  offline-edit/merge cases; lists virtualised; 60fps scrolling on a mid-range Android.

## 9. Left to the builder

- Exact screen layouts beyond the mockups, motion, empty states, icons set.
- FX API choice, static web host choice, sync implementation details within the constraints.
- Money-owed data model details.
- Folder structure, state management library, test tooling.

## 10. Ownership and setup (user agreed)

- The user creates free **Supabase**, **GitHub** and **Expo** accounts, guided step by step.
- The builder gets a Supabase access token via the secure credential form (never in chat)
  to run migrations and RLS.
- The APK signing keystore is backed up to the user's Google Drive; losing it would block
  updates over the installed app.
