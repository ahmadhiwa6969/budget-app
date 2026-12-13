# Stage 3c — Forecast and loan payoff planner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Forecast card to Reports ("where will my money be in 3 / 6 / 12 months") and a loan payoff planner sheet for "I owe" accounts whose only write is a monthly target.

**Architecture:** Two new pure modules: `src/domain/forecast.ts` (pace from complete months, wallet/debt/net-worth projection, run-out month, debt facts read from the input) and `src/domain/payoff.ts` (month-by-month amortisation in integer minor units). The UI reads them through the existing `useReportInput()`: a presentational `ForecastCard` on the Reports screen (horizon persisted like `useReportPeriod`), and a connected `PayoffSheet` opened from the register header of a liability account and from the "You owe" line of Where's my money. The plan write goes through the existing `services.updateCategory(id, { target })`.

**Tech Stack:** Expo SDK 58, React Native 0.88, expo-router, TypeScript strict, Jest via jest-expo + @testing-library/react-native 14 (real SQLite repo through `testDeviceDb`), Playwright web smoke tests (`tests/e2e`, projects `phone-390` and `desktop-1280`).

**Spec:** `docs/superpowers/specs/2026-12-13-forecast-and-payoff-design.md`

## Global Constraints

- Branch `feat/stage3c-forecast` from `main` (9a8a7d3). No new dependencies; bars are plain React Native views.
- Forecast card sits on the Reports tab **after Net worth** (before Age of Money).
- Horizon chips `3 months` · `6 months` · `12 months`; default 6; device-store key `reports.forecastHorizon`.
- "Integers only, IQD, U+2212 minus, rounding half away from zero for averages." All forecast figures through `formatMoney(…, 'IQD', …)`.
- Copy, exactly: `Forecast needs one full month of history.` · `based on your last 3 months` · `based on your targets` · `In 6 months: IQD …` · `At this pace your wallets run out in <Month YYYY>.` · `Debts paid off by <Month YYYY>` · `Some debts have no payments yet.` · `A simple projection from your recent months. It doesn't know about one-off costs yet.`
- Planner copy, exactly: sheet title `Pay off <name>` · `Paid off in N months — <Month YYYY>` · `Total paid: …` · `Interest: …` (only when interest > 0) · `This payment doesn't cover the interest — the debt would grow.` · `More than 50 years` · button `Make it a plan` · `Plan saved: IQD … every month for <name>`.
- Planner math: "monthly compounding at rate/12 on the remaining balance, payment applied after interest; last payment is the remainder; integer minor units, rounding half away from zero each month; cap at 600 months".
- Interest field: "% a year", default 0, 0–100, one decimal.
- "This is the only write the planner does": a monthly target via `services.updateCategory`. The forecast writes nothing except the horizon setting.
- Every tappable element ≥ 44 px high with `accessibilityRole` and `accessibilityLabel` (house style).
- `npm run typecheck` and `npx jest` green after every task.

## Decisions on spec ambiguities

1. **Pace months** = the complete months before the current month, from `max(first budget month, current − 3)` to `current − 1` (the first budget month is what `incomeVsSpending` already uses, exported as `firstBudgetMonth`). Empty → `needsHistory`. Averages = Σ ÷ number of pace months with `divRoundHalfAway` (not `incomeVsSpending`'s `Math.round`).
2. **Projection months** are the next H months (`current + 1 … current + H`, n = 1…H); "today's wallets" = Σ `walletLines(input, current).iqd`.
3. **Target monthly need** (`monthlyNeed`): monthly → amount; weekly → amount × that weekday's count in the current month; by_date → `ceil(max(amount − carried, 0) / months left)`; refill and spending_limit → amount. Over the categories `totalNeeded` counts (not deleted, no `systemKey`, not hidden). A tie uses history.
4. **Debt payments** = rows on the liability account with `kind === 'transfer'` and `amount > 0`, dated in the pace months. Forecast uses their booked `amountIqd`; the planner uses native `amount`. **Debts** = non-deleted liability accounts that owe (`owed > 0`); owed IQD is valued like `youOwe` (current rate, booked IQD without one).
5. **Run-out month** is looked for only inside the chosen horizon (it matches the red bars).
6. **Debt line** only when net pace > 0 and there are debts: if any debt has no payments → `Some debts have no payments yet.`; else `Debts paid off by` the latest `current + ceil(owedIqd / paymentIqd)` (not limited by the horizon, no interest).
7. **Net worth line** shown as one row `Net worth in N months` with the horizon-end value.
8. **Month copy** uses full English month names (`July 2029`). Basis copy says `based on your last month` when one month is used, `based on your last N months` otherwise.
9. **Horizon chips** keep their visible labels but get accessibility labels `Forecast 3 months` / `Forecast 6 months` / `Forecast 12 months` (the period chips above already say `3 months`…); `Chip` gains an optional `accessibilityLabel`. Chips show even when history is missing.
10. **Doesn't cover** = payment ≤ the first month's interest (equal never shrinks the debt). A debt with `owed ≤ 0` opens a sheet that says `Nothing owed on <name>.` with no keypad.
11. **Interest text**: `''` = 0; 0–100 with at most one decimal; Arabic-Indic digits accepted; otherwise results hide and `Enter a rate from 0 to 100.` shows.
12. **+25%** payment = `divRoundHalfAway(payment × 5, 4)`; row copy `+25% (IQD 62,500): 4 months — April 2027` (or `: More than 50 years` / `: doesn't cover the interest`).
13. **Make it a plan** replaces whatever target the category had with `{ type: 'monthly', amount }`, amount in IQD (USD converted with `iqdValue` at the current rate; button disabled without a rate). A `Pay from category` row shows the last payment category (or `Choose`) and opens the picker; with none chosen, the button opens the picker and saves on pick.
14. **"Toast"** = the existing notice line: the register's `notice`, and a new notice line in Where's my money (`wmm-notice`). No new toast component.
15. **"You owe"** in Where's my money becomes a button only when there is at least one debt; with more than one it opens a chooser titled `Which debt?`.
16. **Default payment** = the planner's native average over the pace months; empty keypad when 0.

## Review Focus

1. **An "I owe" account at zero or in credit** — the register still shows `Payoff plan`; the sheet must say `Nothing owed on <name>.` (no keypad, no division), and the forecast leaves it out of debts. Tests: `debtLines leaves out debts at zero or in credit` (Task 1), `a debt at zero says Nothing owed` (Task 3).
2. **Payment exactly equal to the monthly interest** — must say it doesn't cover, never loop to 600 or show a month. Tests: `payment equal to the interest grows; one more is over 50 years` (Task 1), the `100` % case in `results update as you type` (Task 3).
3. **A USD "I owe" account** — math in cents, IQD shown under the balance, the target written in IQD at the current rate. Tests: `debtLines values USD debts at the current rate` (Task 1), `USD debt: IQD equivalent and the plan in IQD` (Task 3).
4. **Junk in the interest field** (`12.55`, `101`, `abc`, Arabic digits) — no NaN, results hide, the error line shows. Tests: `parseInterest` (Task 1), `12.55` step in Task 3.
5. **Two sets of `3 months` chips on one screen** — period chips must keep working and stay uniquely named. Test: `forecast chips do not clash with the period chips and are remembered` (Task 2).

---

### Task 1: Pure forecast and payoff domain

**Files:**
- Modify: `src/domain/money.ts` (export `normalise`; add `divRoundHalfAway`)
- Modify: `src/domain/targets.ts` (add `monthlyNeed`)
- Modify: `src/domain/reports.ts` (export `firstBudgetMonth`, unchanged behaviour)
- Create: `src/domain/forecast.ts`
- Create: `src/domain/payoff.ts`
- Modify: `tests/support/reportFixtures.ts` (add fixture `P`)
- Test: `tests/domain/forecast.test.ts`, `tests/domain/payoff.test.ts`; additions to `tests/domain/money.test.ts`, `tests/domain/targets.test.ts`

**Interfaces:**
- Consumes: `ReportInput`, `addMonths`, `walletLines`, `moneyPicture`, `incomeVsSpending` (for its `months[].income/spending`) from `src/domain/reports.ts`; `computeBudget` (`rows[c].carried`); `effectiveRate` (`src/domain/rates.ts`); `toIqd`.
- Produces:
  - `money.ts`: `export function normalise(text: string): string` (existing body); `export function divRoundHalfAway(num: number, den: number): number` (den > 0; never returns `-0`).
  - `targets.ts`: `export function monthlyNeed(target: Target, month: string, carried: number): number`.
  - `reports.ts`: `export function firstBudgetMonth(input: ReportInput): string | null`.
  - `forecast.ts`:
    - `export type Horizon = 3 | 6 | 12; export const HORIZONS: Horizon[] = [3, 6, 12];`
    - `export function monthLabel(month: string): string` → `'2029-07'` ⇒ `'July 2029'`
    - `export function paceMonths(input: ReportInput, currentMonth: string): string[]` (oldest first)
    - `export function targetsMonthlyNeed(input: ReportInput, currentMonth: string): number`
    - `export type DebtLine = { accountId: string; name: string; currency: CurrencyCode; owed: number /* native, > 0 */; owedIqd: number; payment: number /* native avg */; paymentIqd: number }`
    - `export function debtLines(input: ReportInput, currentMonth: string): DebtLine[]` (account `sort` order)
    - `export function lastPaymentCategory(input: ReportInput, accountId: string): string | null` — category of the newest (date, time, id) live on-budget transfer row with `transferAccountId === accountId`, `amount < 0`, whose category is live and has no `systemKey`.
    - `export type ForecastPoint = { month: string; wallets: number; netWorth: number }`
    - `export type DebtOutlook = { kind: 'paidOffBy'; month: string } | { kind: 'someUnpaid' }`
    - `export type Forecast = { kind: 'needsHistory' } | { kind: 'ready'; monthsUsed: number; income: number; spending: number; basis: 'history' | 'targets'; net: number; points: ForecastPoint[]; runOutMonth: string | null; debts: DebtOutlook | null }`
    - `export function forecast(input: ReportInput, currentMonth: string, horizon: Horizon): Forecast` — `netWorth(n) = wallets(n) + moneyPicture.peopleOweYou − Σ max(owedIqd − n × paymentIqd, 0)`.
  - `payoff.ts`:
    - `export const MAX_MONTHS = 600;`
    - `export type Payoff = { kind: 'paid'; months: number; totalPaid: number; interest: number } | { kind: 'grows' } | { kind: 'tooLong' }`
    - `export function payoff(balance: number, payment: number, aprTenths: number): Payoff` — `aprTenths` = % a year × 10 (0…1000); monthly interest = `divRoundHalfAway(balance × aprTenths, 12000)`; `balance ≤ 0` ⇒ `{ paid, 0, 0, 0 }`; `payment ≤ month-1 interest` (incl. payment ≤ 0) ⇒ `grows`; not paid after 600 months ⇒ `tooLong`.
    - `export function boostedPayment(payment: number): number` (+25%, half away)
    - `export function parseInterest(text: string): number | null` (tenths; `normalise` first; `''` ⇒ 0)

Fixture `P` (current month `2026-12`), added to `tests/support/reportFixtures.ts` with the existing helpers:

```ts
// Accounts: cash (cash, IQD, 'Cash', sort 1), loan (liability, IQD, 'Ali loan', sort 2).
// Groups: gBills 'Bills' 1, gEveryday 'Everyday' 2, gSystem 'System' 9.
// Categories: rta, fx (system), rent 'Rent' (gBills 1), loanPay 'Loan payments' (gBills 2), groceries 'Groceries' (gEveryday 1).
// 2026-08-01 loan −1,000,000 adjustment (not a budget line: first budget month is 2026-09)
// 2026-09-01 cash +1,000,000 rta   2026-09-05 cash −400,000 groceries
// 2026-10-01 cash +1,000,000 rta   2026-10-05 cash −500,000 groceries
// 2026-11-01 cash +1,300,000 rta   2026-11-05 cash −300,000 groceries
// transfer({ from: 'cash', to: 'loan', date: '2026-11-15', iqd: 90_000, cat: 'loanPay' })
// 2026-12-03 cash −50,000 groceries
// No assignments, no rates.
// ⇒ income avg 3,300,000/3 = 1,100,000; spending Sep 400,000 / Oct 500,000 / Nov 390,000 ⇒ 430,000;
//   net +670,000; wallets now 1,960,000; owed 910,000; payment 90,000/3 = 30,000.
```

- [ ] **Step 1: Write the failing tests**

`tests/domain/money.test.ts` (add):

```ts
test('divRoundHalfAway rounds halves away from zero', () => {
  expect(divRoundHalfAway(5, 2)).toBe(3);
  expect(divRoundHalfAway(-5, 2)).toBe(-3);
  expect(divRoundHalfAway(7, 3)).toBe(2);
  expect(divRoundHalfAway(-7, 3)).toBe(-2);
  expect(divRoundHalfAway(-1, 3)).toBe(0); // not -0
});
```

`tests/domain/targets.test.ts` (add `describe('monthlyNeed')`): monthly 500,000 ⇒ 500,000; weekly 25,000 weekday 4 in `2026-12` ⇒ 125,000; by_date 6,000,000 by `2027-06`, carried 2,400,000, in `2026-12` ⇒ 514,286; refill 150,000 ⇒ 150,000; spending_limit 150,000 ⇒ 150,000 (assigned/available never subtracted).

`tests/domain/payoff.test.ts`:

```ts
test('no interest: whole months, last payment is the remainder', () => {
  expect(payoff(300_000, 50_000, 0)).toEqual({ kind: 'paid', months: 6, totalPaid: 300_000, interest: 0 });
  expect(payoff(1_000_000, 300_000, 0)).toEqual({ kind: 'paid', months: 4, totalPaid: 1_000_000, interest: 0 });
  expect(payoff(42_000, 10_000, 0)).toEqual({ kind: 'paid', months: 5, totalPaid: 42_000, interest: 0 }); // $420.00 at $100.00
  expect(payoff(0, 10_000, 0)).toEqual({ kind: 'paid', months: 0, totalPaid: 0, interest: 0 });
});

test('12% a year compounds monthly, rounded half away each month', () => {
  // interest 12,000 / 9,120 / 6,211 / 3,273 / 306; last payment 30,910
  expect(payoff(1_200_000, 300_000, 120)).toEqual({ kind: 'paid', months: 5, totalPaid: 1_230_910, interest: 30_910 });
  // +25%: interest 12,000 / 8,370 / 4,704 / 1,001; last payment 101,075
  expect(payoff(1_200_000, 375_000, 120)).toEqual({ kind: 'paid', months: 4, totalPaid: 1_226_075, interest: 26_075 });
  expect(payoff(50, 100, 120)).toEqual({ kind: 'paid', months: 1, totalPaid: 51, interest: 1 }); // 0.5 → 1
});

test('payment equal to the interest grows; one more is over 50 years', () => {
  expect(payoff(1_200_000, 12_000, 120)).toEqual({ kind: 'grows' });
  expect(payoff(1_200_000, 12_001, 120)).toEqual({ kind: 'tooLong' });
  expect(payoff(1_000, 0, 0)).toEqual({ kind: 'grows' });
});

test('600-month cap', () => {
  expect(payoff(600, 1, 0)).toEqual({ kind: 'paid', months: 600, totalPaid: 600, interest: 0 });
  expect(payoff(601, 1, 0)).toEqual({ kind: 'tooLong' });
});

test('boostedPayment is +25% half away', () => {
  expect([50_000, 30_000, 2, 1].map(boostedPayment)).toEqual([62_500, 37_500, 3, 1]);
});

test('parseInterest', () => {
  expect(['', '0', '12', '12.5', '100', '١٢٫٥'].map(parseInterest)).toEqual([0, 0, 120, 125, 1000, 125]);
  expect(['12.55', '100.1', '101', 'abc', '-1'].map(parseInterest)).toEqual([null, null, null, null, null]);
});
```

`tests/domain/forecast.test.ts` (fixture `P`; variants built inline with spread):

```ts
test('pace months: the last 3 complete months, fewer for a young budget, none without history', () => {
  expect(paceMonths(P, '2026-12')).toEqual(['2026-09', '2026-10', '2026-11']);
  const young = { ...P, transactions: P.transactions.filter((t) => t.date >= '2026-11' || t.accountId === 'loan') };
  expect(paceMonths(young, '2026-12')).toEqual(['2026-11']);
  expect(paceMonths({ ...P, transactions: P.transactions.filter((t) => t.date >= '2026-12') }, '2026-12')).toEqual([]);
});

test('forecast from history: 6 months, net worth with the debt paid down', () => {
  const f = forecast(P, '2026-12', 6);
  expect(f).toMatchObject({ kind: 'ready', monthsUsed: 3, income: 1_100_000, spending: 430_000, basis: 'history', net: 670_000, runOutMonth: null });
  if (f.kind !== 'ready') throw new Error();
  expect(f.points.map((p) => p.wallets)).toEqual([2_630_000, 3_300_000, 3_970_000, 4_640_000, 5_310_000, 5_980_000]);
  expect(f.points[0]).toEqual({ month: '2027-01', wallets: 2_630_000, netWorth: 1_750_000 }); // − (910,000 − 30,000)
  expect(f.points[5]).toEqual({ month: '2027-06', wallets: 5_980_000, netWorth: 5_250_000 }); // − 730,000
  expect(f.debts).toEqual({ kind: 'paidOffBy', month: '2029-07' }); // ceil(910,000 / 30,000) = 31
  expect(forecast(P, '2026-12', 3)).toMatchObject({ points: [{ month: '2027-01' }, { month: '2027-02' }, { month: '2027-03', wallets: 3_970_000 }] });
  expect((forecast(P, '2026-12', 12) as { points: ForecastPoint[] }).points[11].wallets).toBe(10_000_000);
});

test('targets above history drive spending; wallets run out inside the horizon only', () => {
  const T = withTarget(P, 'rent', { type: 'monthly', amount: 1_500_000 }); // local helper: maps categories
  const f = forecast(T, '2026-12', 6);
  expect(f).toMatchObject({ basis: 'targets', spending: 1_500_000, net: -400_000, runOutMonth: '2027-05', debts: null });
  expect((f as { points: ForecastPoint[] }).points.map((p) => p.wallets)).toEqual([1_560_000, 1_160_000, 760_000, 360_000, -40_000, -440_000]);
  expect(forecast(T, '2026-12', 3)).toMatchObject({ runOutMonth: null });
  expect(forecast(withTarget(P, 'rent', { type: 'monthly', amount: 430_000 }), '2026-12', 6)).toMatchObject({ basis: 'history' }); // tie
  expect(forecast(withTarget(P, 'rent', { type: 'monthly', amount: 600_000 }), '2026-12', 6)).toMatchObject({ basis: 'targets', net: 500_000 });
});

test('targetsMonthlyNeed sums every target type and skips hidden categories', () => {
  let X = withTarget(P, 'rent', { type: 'weekly', amount: 25_000, weekday: 4 });         // 125,000
  X = withTarget(X, 'groceries', { type: 'by_date', amount: 700_000, date: '2027-06' });  // ceil(700,000 / 7) = 100,000
  X = withTarget(X, 'loanPay', { type: 'refill', amount: 30_000 });                       // 30,000
  X = { ...X, categories: [...X.categories, cat('secret', 'gBills', 9, { hidden: true, target: { type: 'monthly', amount: 9_999_999 } })] };
  expect(targetsMonthlyNeed(X, '2026-12')).toBe(255_000);
});

test('a debt paid off inside the horizon never goes below 0', () => {
  const small = { ...P, transactions: P.transactions.map((t) => (t.accountId === 'loan' && t.kind === 'adjustment' ? { ...t, amount: -100_000, amountIqd: -100_000 } : t)) };
  const f = forecast(small, '2026-12', 6) as Extract<Forecast, { kind: 'ready' }>;
  expect(f.points[0].netWorth).toBe(2_630_000); // owed 10,000 − 30,000 → 0
  expect(f.debts).toEqual({ kind: 'paidOffBy', month: '2027-01' });
});

test('a debt with no payments: Some debts have no payments yet', () => {
  const S = { ...P, accounts: [...P.accounts, acct('shop', 'liability', 'IQD', { name: 'Shop', sort: 3 })],
    transactions: [...P.transactions, tx({ account: 'shop', cat: null, date: '2026-10-01', iqd: -200_000, kind: 'adjustment' })] };
  const f = forecast(S, '2026-12', 6) as Extract<Forecast, { kind: 'ready' }>;
  expect(f.debts).toEqual({ kind: 'someUnpaid' });
  expect(f.points[5].netWorth).toBe(5_050_000);
});

test('needs one full month of history', () => {
  expect(forecast({ ...P, transactions: P.transactions.filter((t) => t.date >= '2026-12') }, '2026-12', 6)).toEqual({ kind: 'needsHistory' });
  expect(forecast({ ...P, transactions: [] }, '2026-12', 6)).toEqual({ kind: 'needsHistory' });
});

test('debtLines: native and IQD owed and average payment', () => {
  expect(debtLines(P, '2026-12')).toEqual([{ accountId: 'loan', name: 'Ali loan', currency: 'IQD', owed: 910_000, owedIqd: 910_000, payment: 30_000, paymentIqd: 30_000 }]);
  expect(debtLines(F, '2026-12')).toMatchObject([{ accountId: 'loan', owed: 400_000, payment: 0 }]); // Dec payment is not a complete month
});

test('debtLines leaves out debts at zero or in credit', () => {
  const Z = { ...P, accounts: [...P.accounts, acct('zero', 'liability', 'IQD', { sort: 3 }), acct('credit', 'liability', 'IQD', { sort: 4 })],
    transactions: [...P.transactions, tx({ account: 'credit', cat: null, date: '2026-10-01', iqd: 5_000, kind: 'adjustment' })] };
  expect(debtLines(Z, '2026-12').map((d) => d.accountId)).toEqual(['loan']);
});

test('debtLines values USD debts at the current rate (booked IQD without one)', () => {
  const U = { ...P, accounts: [...P.accounts, acct('usdLoan', 'liability', 'USD', { sort: 3 })],
    transactions: [...P.transactions, tx({ account: 'usdLoan', cat: null, date: '2026-10-01', iqd: -550_200, amount: -42_000, rateMilli: 1_310_000, kind: 'adjustment' })] };
  expect(debtLines({ ...U, rates: [rate('USD', 1_320_000)] }, '2026-12')[1]).toMatchObject({ owed: 42_000, owedIqd: 554_400 });
  expect(debtLines(U, '2026-12')[1]).toMatchObject({ owedIqd: 550_200 });
});

test('lastPaymentCategory is the newest payment transfer category', () => {
  expect(lastPaymentCategory(P, 'loan')).toBe('loanPay');
  expect(lastPaymentCategory(F, 'loan')).toBe('carLoan');
  const later = { ...P, transactions: [...P.transactions, ...transfer({ from: 'cash', to: 'loan', date: '2026-12-01', iqd: 10_000, cat: 'rent' })] };
  expect(lastPaymentCategory(later, 'loan')).toBe('rent');
  expect(lastPaymentCategory(P, 'cash')).toBeNull();
});

test('monthLabel', () => {
  expect(monthLabel('2029-07')).toBe('July 2029');
  expect(monthLabel('2027-01')).toBe('January 2027');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest tests/domain/forecast.test.ts tests/domain/payoff.test.ts tests/domain/money.test.ts tests/domain/targets.test.ts`
Expected: FAIL — `Cannot find module '../../src/domain/forecast'` / `payoff`, and `divRoundHalfAway` / `monthlyNeed` not exported.

- [ ] **Step 3: Implement `divRoundHalfAway` and export `normalise` in `money.ts`, `monthlyNeed` in `targets.ts`, export `firstBudgetMonth` in `reports.ts`**

`monthlyNeed` reuses the file's private `weekdaysInMonth` and `monthsLeft`. `neededThisMonth` stays as it is.

- [ ] **Step 4: Implement `src/domain/payoff.ts` with the signatures above**

The loop, per month k = 1…600: `interest = divRoundHalfAway(balance × aprTenths, 12000)`; at k = 1, `payment ≤ interest` ⇒ `grows`; `due = balance + interest`; `payment ≥ due` ⇒ paid with `totalPaid += due`; else `balance = due − payment`. `parseInterest` matches `^\d{1,3}(\.\d)?$` after `normalise`, rejects > 1000 tenths.

- [ ] **Step 5: Implement `src/domain/forecast.ts` with the signatures above**

Income/spending per pace month come from `incomeVsSpending(input, addMonths(current, −1), paceMonths.length).months`; average with `divRoundHalfAway`. `targetsMonthlyNeed` reads `carried` from one `computeBudget(input, currentMonth)`. People owe you comes from one `moneyPicture(input, currentMonth)`.

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx jest tests/domain && npm run typecheck`
Expected: PASS, no type errors (the existing `reports.test.ts` still green).

- [ ] **Step 7: Commit**

```bash
git add src/domain/money.ts src/domain/targets.ts src/domain/reports.ts src/domain/forecast.ts src/domain/payoff.ts tests/support/reportFixtures.ts tests/domain
git commit -m "Add forecast and loan payoff domain"
```

---

### Task 2: Forecast card on Reports with horizon chips

**Files:**
- Modify: `src/ui/components/Chip.tsx` (optional `accessibilityLabel?: string`, defaults to `label`)
- Create: `src/features/reports/useForecastHorizon.ts`
- Create: `src/features/reports/ForecastCard.tsx`
- Modify: `src/features/reports/ReportsScreen.tsx` (render after `NetWorthCard`)
- Test: `tests/features/reports/cards.test.tsx`, `tests/features/reports/reportsScreen.test.tsx`

**Interfaces:**
- Consumes: `forecast`, `HORIZONS`, `Horizon`, `monthLabel`, `ForecastPoint` (Task 1); `formatMoney`; `useTipStore`.
- Produces:
  - `export const FORECAST_HORIZON_KEY = 'reports.forecastHorizon';`
  - `export function useForecastHorizon(): { horizon: Horizon; setHorizon: (h: Horizon) => void }` — same shape and tap-before-load rule as `useReportPeriod`; stored as `'3' | '6' | '12'`, anything else ⇒ 6.
  - `export function ForecastCard({ input, month, horizon, onHorizon }: { input: ReportInput; month: string; horizon: Horizon; onHorizon: (h: Horizon) => void })`
  - testIDs: `forecast-card`, `forecast-end`, `fc-bar-YYYY-MM`, `forecast-basis`, `forecast-pace`, `forecast-net-worth`, `forecast-runout`, `forecast-debts`.

Card layout: title `Forecast`; chips (visible `N months`, a11y `Forecast N months`); then either `Forecast needs one full month of history.` or: `In N months: IQD …` (`formatMoney(last.wallets, 'IQD', { withCode: true })`); a bar row like `NetWorthCard` (`BAR_MAX` 64, height `round(|v| / max|v| × 64)`, `theme.color.overFg` below 0 else `theme.color.accent`, accessible label `Wallets by month, from <fm> in <monthLabel> to <fm> in <monthLabel>`); rows `Income` / `Spending` (plain `formatMoney`); the basis line; the pace `formatMoney(net, 'IQD', { signDisplay: 'always' }) + ' a month'`; row `Net worth in N months`; the run-out sentence; the debt line; the explanation line (always, under the figures).

- [ ] **Step 1: Write the failing tests**

`tests/features/reports/cards.test.tsx` (pure, fixture `P` and a local `withTarget`):

```ts
test('ForecastCard: 6 months from the last 3 months', async () => {
  await render(<ForecastCard input={P} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-end')).toHaveTextContent('In 6 months: IQD 5,980,000');
  expect(style('fc-bar-2027-01')).toMatchObject({ height: 28, backgroundColor: theme.color.accent }); // 2,630,000/5,980,000×64 = 28.1
  expect(style('fc-bar-2027-06').height).toBe(64);
  expect(screen.getByText('1,100,000')).toBeTruthy();
  expect(screen.getByText('430,000')).toBeTruthy();
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent('based on your last 3 months');
  expect(screen.getByTestId('forecast-pace')).toHaveTextContent('+670,000 a month');
  expect(screen.getByTestId('forecast-net-worth')).toHaveTextContent('5,250,000');
  expect(screen.getByTestId('forecast-debts')).toHaveTextContent('Debts paid off by July 2029');
  expect(screen.queryByTestId('forecast-runout')).toBeNull();
  expect(screen.getByText("A simple projection from your recent months. It doesn't know about one-off costs yet.")).toBeTruthy();
  expect(screen.getByLabelText('Wallets by month, from 2,630,000 in January 2027 to 5,980,000 in June 2027')).toBeTruthy();
});

test('ForecastCard: targets above history, red bars and the run-out month', async () => {
  await render(<ForecastCard input={withTarget(P, 'rent', { type: 'monthly', amount: 1_500_000 })} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent('based on your targets');
  expect(screen.getByTestId('forecast-pace')).toHaveTextContent('−400,000 a month');
  expect(screen.getByTestId('forecast-runout')).toHaveTextContent('At this pace your wallets run out in May 2027.');
  expect(style('fc-bar-2027-05')).toMatchObject({ height: 2, backgroundColor: theme.color.overFg }); // 40,000/1,560,000×64 = 1.6
  expect(screen.queryByTestId('forecast-debts')).toBeNull();
});

test('ForecastCard: horizon chips call back; a young budget says last month; no history says so', async () => {
  const onHorizon = jest.fn();
  await render(<ForecastCard input={P} month="2026-12" horizon={3} onHorizon={onHorizon} />);
  expect(screen.getByTestId('forecast-end')).toHaveTextContent('In 3 months: IQD 3,970,000');
  expect(screen.getByRole('button', { name: 'Forecast 3 months', selected: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Forecast 12 months' }));
  expect(onHorizon).toHaveBeenCalledWith(12);
  const young = { ...P, transactions: P.transactions.filter((t) => t.date >= '2026-11' || t.accountId === 'loan') };
  await render(<ForecastCard input={young} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent('based on your last month');
  await render(<ForecastCard input={{ ...P, transactions: [] }} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByText('Forecast needs one full month of history.')).toBeTruthy();
  expect(screen.queryByTestId('forecast-end')).toBeNull();
});

test('useForecastHorizon: default 6, stored 12 wins, junk falls back, a tap before load is kept', async () => {
  // renderHook with TipStoreProvider, as the useReportPeriod test:
  // store.get → '12' ⇒ horizon 12; store.get → 'x' ⇒ 6; setHorizon(3) before resolve('12') ⇒ 3 and
  // store.set called with (FORECAST_HORIZON_KEY, '3'); FORECAST_HORIZON_KEY === 'reports.forecastHorizon'.
});
```

`tests/features/reports/reportsScreen.test.tsx` (`describe('reports cards')`, existing `mount()` — all rows dated today):

```ts
test('forecast chips do not clash with the period chips and are remembered', async () => {
  const { setShow } = await mount();
  expect(await screen.findByText('Forecast needs one full month of history.')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: '3 months' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Forecast 6 months', selected: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Forecast 12 months' }));
  await act(async () => setShow(false));
  await act(async () => setShow(true));
  expect(await screen.findByRole('button', { name: 'Forecast 12 months', selected: true })).toBeTruthy();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest tests/features/reports`
Expected: FAIL — `ForecastCard` / `useForecastHorizon` modules not found.

- [ ] **Step 3: Add `accessibilityLabel` to `Chip`, implement `useForecastHorizon` and `ForecastCard`, render `<ForecastCard input={input} month={currentMonth} horizon={horizon} onHorizon={setHorizon} />` after `NetWorthCard` in `ReportsScreen`**

Card style copies `NetWorthCard`'s `card`/`title`/`chart` styles; rows copy `IncomeSpendingCard`'s `SummaryRow`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest tests/features/reports tests/ui && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/components/Chip.tsx src/features/reports tests/features/reports
git commit -m "Add Forecast card with 3/6/12-month horizon to Reports"
```

---

### Task 3: Loan payoff planner sheet

**Files:**
- Modify: `src/domain/keypad.ts` (move `digitsOf` here from `SetBalanceSheet.tsx`, exported)
- Modify: `src/features/accounts/SetBalanceSheet.tsx` (use the moved `digitsOf`)
- Create: `src/features/accounts/PayoffSheet.tsx`
- Modify: `src/features/accounts/RegisterScreen.tsx` (header `Payoff plan` button for liability accounts; `sheet` gains `'payoff'`)
- Modify: `src/features/reports/WheresMyMoneySheet.tsx` (`You owe` button, `Which debt?` chooser, notice line)
- Test: `tests/features/payoff.test.tsx`

**Interfaces:**
- Consumes: `debtLines`, `lastPaymentCategory`, `monthLabel` (Task 1); `payoff`, `boostedPayment`, `parseInterest` (Task 1); `addMonths`; `useReportInput`; `useServices().updateCategory(id, { target })`; `iqdValue`, `moneyLabel`, `isLiability` (`src/features/accounts/balances.ts`); `CategoryPicker`; `Keypad`, `Sheet`, `Button`; `keypadToMinor`; `useAction`.
- Produces:
  - `keypad.ts`: `export function digitsOf(minor: number, currency: CurrencyCode): string` (`''` for ≤ 0).
  - `export function PayoffSheet({ accountId, currentMonth, onDone, onClose }: { accountId: string; currentMonth: string; onDone: (notice: string) => void; onClose: () => void })` — connected (reads `useReportInput()`, `useServices()`), renders nothing until the input loads.
  - testIDs: `payoff-sheet`, `payoff-owed`, `payoff-owed-iqd` (non-IQD only), `payoff-entry`, `payoff-result`, `payoff-total`, `payoff-interest`, `payoff-faster`, `payoff-interest-error`, `wmm-notice`, `debt-chooser`.
  - Accessibility labels: register header `Payoff plan`; interest field `Interest, % a year`; category row `Pay from category, <name | Choose>`; Where's my money `You owe, <formatMoney(youOwe)>`; chooser rows `<name>, <moneyLabel(owed, currency)>`.

Sheet contents, top to bottom: header `Pay off <name>`; `You owe <moneyLabel(owed)>` (+ IQD line for other currencies via `iqdValue`); label `Monthly payment` and the entry (`moneyLabel(entered)`); the interest `TextInput` (`keyboardType="decimal-pad"`, placeholder `0`) with `% a year` after it; results (only when payment > 0 and interest valid): result line, `Total paid: <moneyLabel>`, `Interest: <moneyLabel>` (interest > 0), the +25% row; the category row; `Keypad`; `Make it a plan` (disabled when payment 0, interest invalid, busy, or no IQD value). `N months` is `1 month` when N = 1. Sheet `visible={!picking}` while the `CategoryPicker` is open (as `SetBalanceSheet`). The plan writes `updateCategory(id, { target: { type: 'monthly', amount: iqd } })`, then `onDone('Plan saved: ' + formatMoney(iqd, 'IQD', { withCode: true }) + ' every month for ' + name)`.

Where's my money: `You owe` row becomes a `Pressable` when `debtLines` is non-empty; one debt → `PayoffSheet` for it; more → a `Sheet` `debt-chooser` titled `Which debt?` listing debts. The main sheet is `visible` only while neither is open. `onDone` closes the planner and shows the notice under the title.

Test seed (accounts.test-style `mount(seed, ui)`, `M = today().slice(0, 7)`, `ago(n) = addMonths(M, -n) + '-10'`): `seedBudget('Home', ['Groceries', 'Fuel', 'Rent'])`; create `Loan payments` in Bills; Cash 1,000,000; liability `Ali loan` 300,000; transfers Cash → Ali loan 20,000 on `ago(2)` and 40,000 on `ago(1)` with `Loan payments` ⇒ owed 240,000, pace 2 months, default payment 30,000.

- [ ] **Step 1: Write the failing tests**

```ts
const when = (n: number) => monthLabel(addMonths(M, n));

test('register: Payoff plan only on I owe accounts; starts at the average payment', async () => {
  // Cash register: expect(screen.queryByRole('button', { name: 'Payoff plan' })).toBeNull();
  // Ali loan register → press 'Payoff plan'
  expect(within(sheet).getByRole('header', { name: 'Pay off Ali loan' })).toBeTruthy();
  expect(within(sheet).getByTestId('payoff-owed')).toHaveTextContent('You owe IQD 240,000');
  expect(within(sheet).getByTestId('payoff-entry')).toHaveTextContent('IQD 30,000');
  expect(within(sheet).getByTestId('payoff-result')).toHaveTextContent(`Paid off in 8 months — ${when(8)}`);
  expect(within(sheet).getByTestId('payoff-total')).toHaveTextContent('Total paid: IQD 240,000');
  expect(within(sheet).queryByTestId('payoff-interest')).toBeNull();
  expect(within(sheet).getByTestId('payoff-faster')).toHaveTextContent(`+25% (IQD 37,500): 7 months — ${when(7)}`);
  expect(within(sheet).getByRole('button', { name: 'Pay from category, Loan payments' })).toBeTruthy();
});

test('results update as you type: payment, interest, junk interest, payment that does not cover', async () => {
  // 5 × 'Delete digit' ⇒ entry 'IQD 0', no payoff-result, 'Make it a plan' disabled
  // keys 5, 0, 000 ⇒ `Paid off in 5 months — ${when(5)}`; faster `+25% (IQD 62,500): 4 months — ${when(4)}`
  // changeText('Interest, % a year', '12') ⇒ result `Paid off in 5 months — ${when(5)}`,
  //   'Total paid: IQD 247,192', 'Interest: IQD 7,192', faster '… 4 months …'
  // '12.55' ⇒ payoff-interest-error 'Enter a rate from 0 to 100.', no payoff-result, button disabled
  // '100' and payment 20,000 (5 × Delete digit, then 2, 0, 000) ⇒
  //   payoff-result "This payment doesn't cover the interest — the debt would grow.", no payoff-total
});

test('Make it a plan writes a monthly target on the last payment category and says so', async () => {
  // press 'Make it a plan' with the default 30,000
  expect(await screen.findByText('Plan saved: IQD 30,000 every month for Ali loan')).toBeTruthy(); // register notice
  expect((await repo.list<Category>('categories')).find((c) => c.name === 'Loan payments')!.target).toEqual({ type: 'monthly', amount: 30_000 });
  expect(screen.queryByTestId('payoff-sheet')).toBeNull();
});

test('no payments yet: empty, disabled until typed, then the picker chooses the category and replaces its target', async () => {
  // liability 'Sara' 100,000, no transfers; Rent has target { type: 'refill', amount: 5_000 }
  // entry 'IQD 0'; 'Make it a plan' disabled; row 'Pay from category, Choose'
  // keys 2, 5, 000 ⇒ `Paid off in 4 months — ${when(4)}`
  // press 'Make it a plan' ⇒ 'category-picker'; press 'Bills', then 'Rent'
  // ⇒ 'Plan saved: IQD 25,000 every month for Sara'; Rent target toEqual { type: 'monthly', amount: 25_000 }
});

test('a debt at zero says Nothing owed', async () => {
  // liability 'Done' with startingBalance 0 ⇒ 'Nothing owed on Done.'; queryByTestId('keypad') null;
  // no 'Make it a plan' button
});

test('USD debt: IQD equivalent and the plan in IQD', async () => {
  // manualRate(1_310_000); liability 'Dollar loan' USD startingBalance 42_000
  // payoff-owed 'You owe $420.00'; payoff-owed-iqd 'IQD 550,200'
  // keys 1, 0, 0 ⇒ entry '$100.00'; `Paid off in 5 months — ${when(5)}`
  // Make it a plan ⇒ picker ⇒ Bills ⇒ Rent ⇒ 'Plan saved: IQD 131,000 every month for Dollar loan'; Rent target amount 131_000
});

test("Where's my money: You owe opens the planner for the one debt and shows the notice", async () => {
  // ui: <WheresMyMoneySheet month={M} onClose={jest.fn()} />
  // press 'You owe, 240,000' ⇒ header 'Pay off Ali loan'; press 'Make it a plan'
  // ⇒ wmm-notice 'Plan saved: IQD 30,000 every month for Ali loan'
});

test("Where's my money: two debts ask which; none leaves You owe as text", async () => {
  // add liability 'Sara' 100,000 ⇒ press 'You owe, 340,000' ⇒ debt-chooser with header 'Which debt?',
  //   buttons 'Ali loan, IQD 240,000' and 'Sara, IQD 100,000'; press Sara ⇒ header 'Pay off Sara'
  // budget without liabilities ⇒ queryByRole('button', { name: /^You owe/ }) null, text 'You owe' present
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest tests/features/payoff.test.tsx`
Expected: FAIL — `PayoffSheet` not found / no `Payoff plan` button.

- [ ] **Step 3: Move `digitsOf` to `keypad.ts` and point `SetBalanceSheet` at it**

Run: `npx jest tests/features/accounts.test.tsx -t 'set balance'`
Expected: PASS (behaviour unchanged).

- [ ] **Step 4: Implement `PayoffSheet`, the register header button, and the Where's my money entry as specified above**

`Header` in `RegisterScreen.tsx` gains `onPayoff?: () => void`, rendered before the actions button only when `isLiability(account)`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS (existing `wheresMyMoney.test.tsx` and `accounts.test.tsx` still green).

- [ ] **Step 6: Commit**

```bash
git add src/domain/keypad.ts src/features/accounts src/features/reports/WheresMyMoneySheet.tsx tests/features/payoff.test.tsx
git commit -m "Add loan payoff planner from the register and Where's my money"
```

---

### Task 4: Playwright smoke for forecast and payoff (390 and 1280)

**Files:**
- Create: `tests/e2e/forecast.spec.ts`

**Interfaces:**
- Consumes: `offline`, `onboard` (`tests/e2e/helpers.ts`); the testIDs and labels from Tasks 2–3; `Add account` / `add-account-sheet` / `Account name` / chip `I owe` / `Create` from `AddAccountSheet`.
- Produces: nothing.

- [ ] **Step 1: Write the test**

```ts
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ahead = (n: number) => { const d = new Date(); const i = d.getFullYear() * 12 + d.getMonth() + n; return `${MONTHS[i % 12]} ${Math.floor(i / 12)}`; };

test('forecast card and payoff planner', async ({ page, baseURL }, info) => {
  // errors collected from 'pageerror'; offline; goto '/'; onboard
  // Accounts (side-nav tab when width ≥ 1024, else bottom tab) → 'Add account' → name 'Ali loan', chip 'I owe',
  //   keypad 3, 0, 0, 000 → 'Create'; click /^Ali loan, / → heading 'Ali loan'
  // 'Payoff plan' → payoff-sheet; heading 'Pay off Ali loan'; payoff-owed 'You owe IQD 300,000'
  // keypad 5, 0, 000 → expect(payoff-result).toHaveText(`Paid off in 6 months — ${ahead(6)}`)
  //   payoff-faster toHaveText(`+25% (IQD 62,500): 5 months — ${ahead(5)}`)
  // close the sheet; Reports nav → 'Forecast needs one full month of history.' visible;
  //   'Forecast 12 months' click → aria-selected / selected state true
  // 'Net worth, −300,000' → wheres-my-money → 'You owe, 300,000' → heading 'Pay off Ali loan'
  // screenshot info.outputPath('forecast.png'); expect(errors).toEqual([])
});
```

- [ ] **Step 2: Run it**

Run: `npx playwright test tests/e2e/forecast.spec.ts --trace off`
Expected: 2 passed (`phone-390`, `desktop-1280`).

- [ ] **Step 3: Run the whole suite**

Run: `npx jest && npm run typecheck && npx playwright test --trace off`
Expected: all green.

- [ ] **Step 4: Commit**

```bash
git add tests/e2e/forecast.spec.ts
git commit -m "Add web smoke test for forecast and payoff planner"
```
