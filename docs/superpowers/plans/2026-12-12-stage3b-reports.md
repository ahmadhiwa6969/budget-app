# Stage 3b — Reports and "Where's my money" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Explain Ready to Assign with a "Where's my money" sheet (wallets − given a job = Ready to Assign, then net worth) and add a Reports tab with Spending, Income vs spending, Net worth and Age of Money cards.

**Architecture:** All figures come from one pure module, `src/domain/reports.ts`, which walks the same budget lines as `computeBudget` (a small extraction, `forEachBudgetLine`, shared by both) so the sheet reconciles with the banner by construction. A `useReportInput()` hook loads the live rows; the sheet and the cards are plain React Native views (hand-made bars). The Reports tab is a new `app/(tabs)/reports.tsx` route between Accounts and More, also in `SideNav`.

**Tech Stack:** Expo SDK 58, React Native 0.88, expo-router (`expo-router/js-tabs`), TypeScript strict, Jest via jest-expo + @testing-library/react-native 14 (real SQLite repo through `testDeviceDb`), Playwright web smoke tests (`tests/e2e`, projects `phone-390` and `desktop-1280`).

**Spec:** `docs/superpowers/specs/2026-12-12-reports-design.md`

## Global Constraints

- Branch `feat/stage3b-reports` (already checked out, based on `feat/stage3a-categories`).
- No new dependencies. "Charts are plain React Native views (bars), no chart library."
- All amounts in IQD through `formatMoney(minor, 'IQD', …)` from `src/domain/money.ts` (U+2212 minus `−`, thousands commas).
- "Hidden categories still count. Deleted rows never count." (rows, subtransactions, categories, assignments with `deleted: true`).
- Reports is a bottom tab **between Accounts and More**, and in `SideNav` in the same position.
- Period selector labels exactly: `This month` · `Last month` · `3 months` · `6 months` · `12 months`; default `This month`; remembered in the device store key `reports.period`.
- Empty spending copy exactly: `No spending in this period.`
- Sheet sentence exactly: `Ready to Assign is the money in your wallets that you haven't given a job yet. Money in categories is still yours — it's waiting for its job.`
- Age of Money copy exactly: `N days` (e.g. `19 days`), `Not enough history yet`, `How long money sits before you spend it. Higher is calmer.`
- Income vs spending is always the last 6 months (ignores the period selector); income bars `theme.color.accent`, spending bars `theme.color.ink`; summary words `Saved` / `Overspent`.
- Net worth history uses stored `amountIqd` (no revaluation of history).
- Money owed is never shown red (use `theme.color.ink2`, as `PlanScreen` does for the folded Money owed total).
- Every tappable element ≥ 44 px high with an `accessibilityRole` and `accessibilityLabel` (house style).
- `npm run typecheck` and `npx jest` stay green after every task.

## The reconciliation rule (resolves the spec's open question)

Derived from `computeBudget` (`src/domain/budget.ts`). For month `m`, over row categories (non-deleted, `systemKey` not `rta`/`fx_rate_change`):

- `available_c(m) = Σ_{k≤m}(assigned + activity) − Σ_{k<m} min(available_c(k), 0)` because `carried = max(prev, 0)`.
- `readyToAssign(m) = inflow(≤m) − Σ ALL assignments (any month) + Σ_{k<m} Σ_c min(available_c(k), 0)`.
- Every non-deleted transaction on a non-liability account dated ≤ end of `m` reaches exactly one of `inflow` or `activity` (on-budget transfers net to 0; split remainders and deleted/unknown categories go to inflow as "needs a category"; revaluations go to inflow via `fx_rate_change`).

Therefore, exactly and for every budget:

**walletsBooked(m) − Σ_c [available_c(m) + assignedAfter_c(m)] = readyToAssign(m)**

So the plan fixes the lines as:

1. **In your wallets** = Σ `amountIqd` of non-deleted transactions on non-liability accounts (open **and closed**, as the Accounts total) dated ≤ last day of `m`. After revaluation (run on every app load, `src/features/data.tsx`) this equals the Accounts screen total.
2. **Given a job** = Σ over **every** row category — hidden ones, categories in hidden groups, **and Money owed categories** — of `available(m) + Σ assignments to months after m`. Money owed categories are **included at their Available** (not their "owed" figure): lending is an outflow in that category, so excluding them breaks the identity. Negative Available reduces the total.
3. **Ready to Assign** = `computeBudget(input, m).readyToAssign` (the banner value). The domain test asserts 1 − 2 = 3.

Net worth: **People owe you** = Σ over Money owed group categories (hidden included) of `−view.lifetimeActivity[c]` (the Plan's Money owed figure; signed — negative means you owe them). **You owe** = `−Σ` liability account balances valued like the Accounts "I owe" total (`iqdValue` at the current rate; booked `Σ amountIqd` when there is no rate). **Net worth = wallets + people owe you − you owe.**

## Review Focus

1. **Rows dated after the viewed month** (a future-dated expense, or assignments to next month) — the sheet must still reconcile with the banner; wallets leave out rows after month end, and assignments-ahead sit in "Given a job". Test: `reconcile holds with future-dated rows and future assignments` (Task 1).
2. **A USD account with no exchange rate, or stale revaluation** — the sheet must not show NaN or disagree with the banner. Wallets use booked `amountIqd`; a USD "I owe" account without a rate falls back to booked IQD. Test: `you owe falls back to booked IQD without a rate` (Task 1).
3. **A brand-new budget (no transactions)** — every report shows zeros or its empty copy, no division by zero (averages, %, bar sizes). Tests: `empty input gives zeros and null age` (Task 1), `empty period shows No spending in this period.` (Task 3), bars with max 0 render width/height 0 (Task 3 `BarRow` test).
4. **Deleted category still on old transactions, hidden categories, splits with a remainder** — budget treats them as "needs a category"; they stay in wallets and RTA, never in Given a job or Spending; hidden categories count. Test: `reconcile holds with a deleted category, hidden category and split remainder` (Task 1) and the spending-rules test.
5. **Net worth below zero in some months** (loan bigger than wallets) — bars must not invert or overflow; negative bars use `theme.color.overFg` and size by `|value| / max|value|`. Test: `NetWorthCard draws a negative month in overFg` (Task 4).

---

### Task 1: Pure report functions (`src/domain/reports.ts`)

**Files:**
- Modify: `src/domain/budget.ts` (extract the line walk; `computeBudget` uses it, behaviour unchanged)
- Create: `src/domain/reports.ts`
- Test: `tests/domain/reports.test.ts` (existing `tests/domain/budget.test.ts` guards the extraction)

**Interfaces:**
- Consumes: `computeBudget`, `BudgetInput`, `MonthView` (`src/domain/budget.ts`); `Account`, `Category`, `CategoryGroup`, `RateEntry`, `Transaction` (`src/domain/types.ts`); `effectiveRate` (`src/domain/rates.ts`); `toIqd` (`src/domain/money.ts`); `defaultLook` (`src/domain/categoryLooks.ts`); `MONEY_OWED_GROUP` (`src/domain/starterCategories.ts`).
- Produces (all exported from `src/domain/reports.ts`):
  - In `budget.ts`: `export type BudgetLine = { date: string; categoryId: string | null; amountIqd: number; kind: Transaction['kind']; accountId: string }` and `export function forEachBudgetLine(input: BudgetInput, visit: (l: BudgetLine) => void): void` — exactly the lines `computeBudget` books today: liability-side rows skipped; on-budget transfers skipped unless the peer is a liability (then `kind: 'transfer'`); split parents emit each live sub (`kind: 'normal'`) plus a non-zero remainder (`categoryId: null`, `kind: 'normal'`).
  - `export type ReportInput = BudgetInput & { groups: CategoryGroup[]; rates: RateEntry[] }`
  - `export type Period = 'this_month' | 'last_month' | '3m' | '6m' | '12m'`
  - `export const PERIODS: { key: Period; label: string }[]` (labels per Global Constraints, in that order)
  - `export function addMonths(month: string, n: number): string`
  - `export function periodRange(period: Period, currentMonth: string): { from: string; to: string }`
  - `export type WalletLine = { accountId: string; name: string; currency: CurrencyCode; balance: number /* native minor, rows ≤ month end */; iqd: number /* booked */ }`
  - `export function walletLines(input: ReportInput, month: string): WalletLine[]` (non-liability, non-deleted accounts in `sort` order; closed accounts only when `balance !== 0 || iqd !== 0`)
  - `export type JobCategory = { categoryId: string; name: string; icon: string | null; color: string | null; groupName: string; amount: number }`
  - `export type JobGroup = { groupId: string; name: string; amount: number; categories: JobCategory[] }`
  - `export function givenAJob(input: ReportInput, view: MonthView, month: string): JobGroup[]` (groups in `sort` order, categories in `sort` order; categories with `amount === 0` omitted; groups with no categories left omitted)
  - `export function peopleOweYou(input: ReportInput, view: MonthView): number`
  - `export function youOwe(input: ReportInput): number`
  - `export type MoneyPicture = { month: string; wallets: WalletLine[]; walletsTotal: number; jobGroups: JobGroup[]; givenAJob: number; readyToAssign: number; peopleOweYou: number; youOwe: number; netWorth: number }`
  - `export function moneyPicture(input: ReportInput, month: string): MoneyPicture` (calls `computeBudget` once)
  - `export function netWorthSeries(input: ReportInput, endMonth: string, n: number): { month: string; value: number }[]` (oldest first; month-end Σ stored `amountIqd` over all non-deleted accounts' rows dated ≤ month end, plus Money owed `−Σ` lines ≤ month end)
  - `export type SpendingCategory = { categoryId: string; name: string; icon: string | null; color: string; groupName: string; amount: number }`
  - `export type SpendingGroup = { groupId: string; name: string; color: string; amount: number; categories: SpendingCategory[] }`
  - `export function spendingReport(input: ReportInput, from: string, to: string): { total: number; groups: SpendingGroup[] }` (`color` = own colour ?? `defaultLook(name, groupName).color`; group colour = its first category by `sort` among all its live categories; groups and categories sorted by amount desc, ties by `sort`)
  - `export type IncomeSpendingMonth = { month: string; income: number; spending: number }`
  - `export function incomeVsSpending(input: ReportInput, endMonth: string, n: number): { months: IncomeSpendingMonth[]; avgIncome: number; avgSpending: number; difference: number }`
  - `export function ageOfMoney(input: ReportInput, today: string): number | null`

Rules the tests pin (decisions):
- **Spending lines:** `forEachBudgetLine` lines whose category is a row category not in the Money owed group, with `kind` `normal` (incl. split subs), `adjustment`, or `transfer` (only liability transfers reach the walker, e.g. a loan repayment). Category net = `−Σ amountIqd` in `[from, to]`; categories with net ≤ 0 are omitted; **group amount = Σ of its kept categories**; groups with none kept omitted; `total = Σ groups`.
- **Income lines:** category with `systemKey === 'rta'` and `kind === 'normal'` (subs included). Not adjustments (starting balances), not revaluations, not liability transfers (borrowing), not uncategorised.
- **Averages:** divide by the number of months in the window from the first month that has any budget line or assignment (min 1); `Math.round`. `difference = avgIncome − avgSpending`.
- **Age of Money:** candidate rows = non-deleted transactions on non-liability accounts, `date ≤ today`, `kind !== 'revaluation'`, excluding transfers whose `transferAccountId` is non-liability; split parents count once by their own `amountIqd`; order by `date`, `time ?? ''`, `id`. Positive rows push `{date, left}` onto a FIFO queue; each negative row consumes from the front. An outflow's age = IQD-weighted mean of `(outflowDate − inflowDate)` in whole UTC days over the portions it matched; unmatched portions are ignored and an outflow with nothing matched is not counted. Result = `Math.round(mean of the last 10 counted outflow ages)`; `null` if fewer than 10.

- [ ] **Step 1: Write the failing tests**

`tests/domain/reports.test.ts`, with local helpers in the style of `tests/domain/budget.test.ts` (`base`, `cat`, `tx`, `sub`, `asg`, plus `acct(id, type, currency, extra?)`, `grp(id, name, sort)`). Shared fixture `F` (current month `2026-12`):

```ts
// Accounts: cash (cash, IQD, sort 1), usd (wallet, USD, sort 2), loan (liability, IQD, sort 3).
// Groups: gBills 'Bills' 1, gEveryday 'Everyday' 2, gOwed 'Money owed' 3, gSystem 'System' 9.
// Categories: rta (rta, gSystem), fx (fx_rate_change, gSystem), rent 'Rent' (gBills, sort 1),
//   carLoan 'Car loan' (gBills, sort 2), groceries 'Groceries' (gEveryday, 1),
//   eatingOut 'Eating out' (gEveryday, 2), ali 'Lent to Ali' (gOwed, 1).
// Transactions:
//   2026-11-01 cash +2,000,000 rta normal          2026-11-03 cash −350,000 groceries
//   2026-11-10 cash −200,000 ali                   2026-11-01 loan −500,000 adjustment (null cat)
//   2026-12-02 usd amount 10000 ($100.00) amountIqd 131,000 rateMilli 1,310,000 rta normal
//   2026-12-03 transfer cash −131,000 ⇄ usd amount 10000 / amountIqd 131,000
//   2026-12-05 cash +50,000 ali                    2026-12-06 cash −20,000 eatingOut
//   2026-12-07 cash −400,000 rent
//   2026-12-10 transfer cash −100,000 (categoryId carLoan, transferAccountId loan) ⇄ loan +100,000 (null cat)
// Assignments: groceries 2026-11 300,000; rent 2026-12 400,000; carLoan 2026-12 100,000; rent 2027-01 400,000.
// Rates: USD live rateMilli 1,310,000.
```

Tests and assertions:

```ts
test('budget lines refactor leaves computeBudget unchanged', () => {
  expect(computeBudget(F, '2026-12').readyToAssign).toBe(681_000);
});

test('money picture reconciles: lent person, overspent category, USD wallet, I-owe account', () => {
  const p = moneyPicture(F, '2026-12');
  expect(p.wallets.map((w) => [w.name, w.balance, w.iqd])).toEqual([['Cash', 849_000, 849_000], ['USD', 20_000, 262_000]]);
  expect(p.walletsTotal).toBe(1_111_000);
  expect(p.jobGroups.map((g) => [g.name, g.amount, g.categories.map((c) => [c.name, c.amount])])).toEqual([
    ['Bills', 400_000, [['Rent', 400_000]]],               // Dec 0 available + 400,000 assigned to 2027-01
    ['Everyday', -20_000, [['Eating out', -20_000]]],      // overspent; Groceries 0 omitted
    ['Money owed', 50_000, [['Lent to Ali', 50_000]]],     // repayment sits in the category
  ]);
  expect(p.givenAJob).toBe(430_000);
  expect(p.readyToAssign).toBe(681_000);
  expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
  expect(p.peopleOweYou).toBe(150_000);
  expect(p.youOwe).toBe(400_000);
  expect(p.netWorth).toBe(861_000);
});

test('reconcile holds in every month', () => {
  for (const m of ['2026-10', '2026-11', '2026-12', '2027-01']) {
    const p = moneyPicture(F, m);
    expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
  }
  expect(moneyPicture(F, '2026-11')).toMatchObject({ walletsTotal: 1_450_000, givenAJob: 650_000, readyToAssign: 800_000 });
});

test('reconcile holds with future-dated rows and future assignments', () => {
  const G = { ...F, transactions: [...F.transactions, tx({ account: 'cash', cat: 'groceries', date: '2027-02-01', iqd: -5_000 })] };
  const p = moneyPicture(G, '2026-12');
  expect(p.walletsTotal).toBe(1_111_000);
  expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
});

test('reconcile holds with a deleted category, hidden category and split remainder', () => {
  // + cat 'old' deleted, with cash −7,000 on 2026-12-08; + groceries hidden: true;
  // + split cash −9,000 on 2026-12-09 with one sub eatingOut −6,000 (remainder −3,000).
  const p = moneyPicture(H, '2026-12');
  expect(p.walletsTotal).toBe(1_095_000);
  expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
  expect(p.jobGroups.find((g) => g.name === 'Everyday')!.amount).toBe(-26_000);
});

test('you owe falls back to booked IQD without a rate', () => {
  // + account usdLoan (liability, USD) with an adjustment amount −5000 ($50) amountIqd −65,500; rates: []
  expect(youOwe({ ...withUsdLoan, rates: [] })).toBe(400_000 + 65_500);
  expect(youOwe(withUsdLoan)).toBe(400_000 + 65_500); // 5000 × 1,310,000 / 100,000 = 65,500 at the rate too
});

test('people owe you is 0 without a Money owed group and signed when over-repaid', () => {
  expect(peopleOweYou({ ...F, groups: F.groups.filter((g) => g.id !== 'gOwed') }, computeBudget(F, '2026-12'))).toBe(0);
  // + 2026-12-11 cash +300,000 ali → owed −150,000
  expect(moneyPicture(overRepaid, '2026-12').peopleOweYou).toBe(-150_000);
});

test('month-end net worth series uses stored IQD', () => {
  const s = netWorthSeries(F, '2026-12', 12);
  expect(s.map((x) => x.month)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  expect(s.map((x) => x.value)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1_150_000, 861_000]);
  expect(s[11].value).toBe(moneyPicture(F, '2026-12').netWorth);
});

test('periods', () => {
  expect(periodRange('this_month', '2026-12')).toEqual({ from: '2026-12', to: '2026-12' });
  expect(periodRange('last_month', '2026-01')).toEqual({ from: '2025-12', to: '2025-12' });
  expect(periodRange('3m', '2026-12')).toEqual({ from: '2026-10', to: '2026-12' });
  expect(periodRange('6m', '2026-02')).toEqual({ from: '2025-09', to: '2026-02' });
  expect(periodRange('12m', '2026-12')).toEqual({ from: '2026-01', to: '2026-12' });
  expect(PERIODS.map((p) => p.label)).toEqual(['This month', 'Last month', '3 months', '6 months', '12 months']);
});

test('spending by group and category: this month and 3 months; lending excluded; liability repayment counts', () => {
  const dec = spendingReport(F, '2026-12', '2026-12');
  expect(dec.total).toBe(520_000);
  expect(dec.groups.map((g) => [g.name, g.amount, g.categories.map((c) => [c.name, c.amount])])).toEqual([
    ['Bills', 500_000, [['Rent', 400_000], ['Car loan', 100_000]]],
    ['Everyday', 20_000, [['Eating out', 20_000]]],
  ]);
  expect(dec.groups[0].color).toBe(defaultLook('Rent', 'Bills').color); // first category's colour
  const q = spendingReport(F, '2026-10', '2026-12');
  expect(q.total).toBe(870_000);
  expect(q.groups.map((g) => [g.name, g.amount])).toEqual([['Bills', 500_000], ['Everyday', 370_000]]);
});

test('spending rules: refunds net, ≤ 0 omitted, hidden counts, deleted / transfers / revaluation / RTA ignored', () => {
  // Groups gFun 'Fun' (hobbies, travel, entertainment hidden), gSocial 'Social' (gifts). Month 2026-12, all on cash:
  // hobbies −10,000 and +15,000; travel −8,000 and adjustment −1,000; entertainment −2,000;
  // gifts +3,000; travel −99,999 deleted; on-budget transfer cash→card 40,000; revaluation fx 7,000; rta +500,000.
  const r = spendingReport(S, '2026-12', '2026-12');
  expect(r.groups.map((g) => [g.name, g.amount, g.categories.map((c) => c.name)])).toEqual([['Fun', 11_000, ['Travel', 'Entertainment']]]);
  expect(r.total).toBe(11_000);
});

test('income vs spending: last 6 months, averages from the first active month', () => {
  const r = incomeVsSpending(F, '2026-12', 6);
  expect(r.months.map((m) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  expect(r.months.slice(4)).toEqual([
    { month: '2026-11', income: 2_000_000, spending: 350_000 },
    { month: '2026-12', income: 131_000, spending: 520_000 },
  ]);
  expect(r).toMatchObject({ avgIncome: 1_065_500, avgSpending: 435_000, difference: 630_500 });
});

test('income counts only normal RTA inflows', () => {
  // 2026-12 on cash: adjustment rta +500,000 (starting balance); normal rta +300,000;
  // liability transfer into cash categorised rta +100,000; revaluation fx +7,000;
  // split +20,000 with sub rta +20,000; uncategorised normal +9,000.
  expect(incomeVsSpending(I, '2026-12', 6).months[5].income).toBe(320_000);
});

test('age of money: FIFO, weighted, last 10 outflows', () => {
  // cash: +30,000 2026-03-01; +100,000 2026-03-11; −60,000 2026-03-21 (30k@20d + 30k@10d = 15);
  // nine × −5,000 on 2026-03-30 (from the 03-11 inflow, 19 days each). Mean (15 + 9×19)/10 = 18.6.
  expect(ageOfMoney(A, '2026-12-12')).toBe(19);
  // + an on-budget transfer and a revaluation change nothing
  expect(ageOfMoney(withTransferAndRevaluation(A), '2026-12-12')).toBe(19);
});

test('age of money uses only the last 10 outflows', () => {
  // +1,000,000 2026-01-01; −1,000 2026-01-02 (1 day); ten × −1,000 2026-01-31 (30 days)
  expect(ageOfMoney(B, '2026-12-12')).toBe(30);
});

test('age of money: fewer than 10 outflows, or no inflows → null', () => {
  expect(ageOfMoney(nineOutflows, '2026-12-12')).toBeNull();
  expect(ageOfMoney(tenOutflowsNoInflow, '2026-12-12')).toBeNull();
});

test('empty input gives zeros and null age', () => {
  const E = { accounts: [], groups: [], categories: [], transactions: [], subtransactions: [], assignments: [], rates: [] };
  expect(moneyPicture(E, '2026-12')).toMatchObject({ walletsTotal: 0, givenAJob: 0, readyToAssign: 0, netWorth: 0 });
  expect(spendingReport(E, '2026-12', '2026-12')).toEqual({ total: 0, groups: [] });
  expect(incomeVsSpending(E, '2026-12', 6)).toMatchObject({ avgIncome: 0, avgSpending: 0, difference: 0 });
  expect(ageOfMoney(E, '2026-12-12')).toBeNull();
});
```

`H`'s wallets: 1,111,000 − 7,000 − 9,000 = 1,095,000; Everyday = −20,000 − 6,000 = −26,000 (hidden Groceries is 0 so still omitted from the categories list).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest tests/domain/reports.test.ts`
Expected: FAIL — `Cannot find module '../../src/domain/reports'`.

- [ ] **Step 3: Extract `forEachBudgetLine(input: BudgetInput, visit: (l: BudgetLine) => void): void` in `src/domain/budget.ts`**

Move the transaction / subtransaction / split-remainder loop out of `computeBudget`; `computeBudget` calls it and keeps its classification (`line` / `uncategorised`) unchanged. Run `npx jest tests/domain/budget.test.ts` — Expected: PASS.

- [ ] **Step 4: Implement `src/domain/reports.ts`** with the signatures in Interfaces and the rules above. Money owed group = non-deleted group named `MONEY_OWED_GROUP`. Day difference via `Date.UTC` on `YYYY-MM-DD`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx jest tests/domain && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/domain/budget.ts src/domain/reports.ts tests/domain/reports.test.ts
git commit -m "Add report domain functions and Where's my money reconciliation"
```

---

### Task 2: "Where's my money" sheet, opened from the Ready to Assign banner

**Files:**
- Create: `src/features/reports/useReportInput.ts`
- Create: `src/features/reports/WheresMyMoneySheet.tsx`
- Modify: `src/features/plan/RtaBanner.tsx`, `src/features/plan/PlanScreen.tsx`
- Test: `tests/features/reports/wheresMyMoney.test.tsx`

**Interfaces:**
- Consumes: `ReportInput`, `moneyPicture`, `MoneyPicture` (Task 1); `useRows` (`src/features/shared/useRows.ts`); `Sheet`, `CategoryBadge` (`src/ui/components`); `formatMoney`.
- Produces:
  - `export function useReportInput(): ReportInput | null` — `useRows` over `accounts`, `category_groups`, `categories`, `transactions`, `subtransactions`, `assignments`, `rates`; `null` until all loaded; memoised.
  - `export function WheresMyMoneySheet({ month, onClose }: { month: string; onClose: () => void }): React.JSX.Element | null` — loads with `useReportInput()`, computes `moneyPicture(input, month)` (memoised), renders in `<Sheet visible>` with `testID="wheres-my-money"`; renders nothing until loaded.
  - `RtaBanner` gains `onExplain: () => void`: the text column becomes a `Pressable` (`accessibilityRole="button"`, `accessibilityLabel="Where's my money"`); `testID="rta-amount"` and the Assign button stay as they are.

Sheet layout (top to bottom; every amount `formatMoney(x, 'IQD')` unless noted):
- Title `Where's my money`.
- Row `In your wallets` + `walletsTotal`; a `Pressable` (`accessibilityLabel="In your wallets"`, `accessibilityState={{ expanded }}`) toggles the wallet list: each wallet's name, its native amount (`moneyLabel(balance, currency)` from `src/features/accounts/balances.ts`), and for non-IQD its IQD amount.
- Row `Given a job` + `formatMoney(−givenAJob, 'IQD', { signDisplay: 'always' })` (so 472,500 shows `−472,500`). Under it one `Pressable` per `JobGroup` (`accessibilityLabel={`${name}, ${formatMoney(amount,'IQD')}`}`, `accessibilityState={{ expanded }}`) that expands inline to its categories (`CategoryBadge` 32, name, amount); negative amounts in `theme.color.overFg`, except the Money owed group (`theme.color.ink2`).
- Row `Ready to Assign` + `readyToAssign` (`testID="wmm-rta"`), then the sheet sentence (Global Constraints).
- Divider, then `People owe you` (ink2), `You owe` (`youOwe`, positive), `Net worth` (`testID="wmm-net-worth"`, `formatMoney(netWorth, 'IQD', { withCode: true })`).

- [ ] **Step 1: Write the failing tests** in `tests/features/reports/wheresMyMoney.test.tsx`, mounting `PlanScreen` with the same `mount()` seed as `tests/features/plan.test.tsx` (copy the helper: Cash 850,000; Groceries 200,000 assigned / 17,500 spent; Rent 300,000 assigned; Fuel 10,000 spent; RTA 350,000). Mock `expo-router` `useRouter` as there.

```ts
test('tapping the banner text opens the sheet and it reconciles with the banner', async () => {
  await mount();
  await screen.findByText('IQD 350,000');
  await fireEvent.press(screen.getByRole('button', { name: "Where's my money" }));
  const sheet = await screen.findByTestId('wheres-my-money');
  expect(within(sheet).getByText('822,500')).toBeTruthy();      // In your wallets
  expect(within(sheet).getByText('−472,500')).toBeTruthy();     // Given a job (182,500 + 300,000 − 10,000)
  expect(within(sheet).getByTestId('wmm-rta')).toHaveTextContent('350,000');
  expect(within(sheet).getByTestId('wmm-net-worth')).toHaveTextContent('IQD 822,500');
  expect(within(sheet).getByText("Ready to Assign is the money in your wallets that you haven't given a job yet. Money in categories is still yours — it's waiting for its job.")).toBeTruthy();
});

test('groups expand to their categories; wallets expand to accounts', async () => {
  await mount();
  await fireEvent.press(await screen.findByRole('button', { name: "Where's my money" }));
  const sheet = await screen.findByTestId('wheres-my-money');
  expect(within(sheet).queryByText('Groceries')).toBeNull();
  await fireEvent.press(within(sheet).getByRole('button', { name: 'Everyday, 172,500' }));
  expect(within(sheet).getByText('Groceries')).toBeTruthy();
  expect(within(sheet).getByText('−10,000')).toBeTruthy();       // Fuel, red
  await fireEvent.press(within(sheet).getByRole('button', { name: 'In your wallets' }));
  expect(within(sheet).getByText('Cash')).toBeTruthy();
});

test('Assign still opens the auto-assign sheet, not the explainer', async () => {
  await mount();
  await fireEvent.press(await screen.findByRole('button', { name: 'Assign' }));
  expect(screen.queryByTestId('wheres-my-money')).toBeNull();
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx jest tests/features/reports/wheresMyMoney.test.tsx`
Expected: FAIL — no button named "Where's my money".

- [ ] **Step 3: Implement `useReportInput`, `WheresMyMoneySheet`, the `RtaBanner` `onExplain` prop, and in `PlanScreen` a `explain` boolean state that renders `<WheresMyMoneySheet month={month} onClose={…} />`** (the Plan's selected month, so line 3 equals the banner).

- [ ] **Step 4: Run to verify pass**

Run: `npx jest tests/features/reports tests/features/plan.test.tsx tests/features/categories.test.tsx && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/reports src/features/plan/RtaBanner.tsx src/features/plan/PlanScreen.tsx tests/features/reports/wheresMyMoney.test.tsx
git commit -m "Add Where's my money sheet from the Ready to Assign banner"
```

---

### Task 3: Reports tab, period selector, Spending card

**Files:**
- Create: `app/(tabs)/reports.tsx` (`export { ReportsScreen as default } from '../../src/features/reports/ReportsScreen';`)
- Create: `src/features/reports/ReportsScreen.tsx`, `src/features/reports/useReportPeriod.ts`, `src/features/reports/BarRow.tsx`, `src/features/reports/SpendingCard.tsx`
- Modify: `app/(tabs)/_layout.tsx` (add `<Tabs.Screen name="reports" options={{ title: 'Reports' }} />` between `accounts` and `more`), `src/features/shell/SideNav.tsx` (`{ label: 'Reports', icon: 'bar-chart-2', route: 'reports' }` between Accounts and More)
- Test: `tests/features/reports/reportsScreen.test.tsx`, `tests/features/shell.test.tsx` (add `'(tabs)/reports'` to `routes()` and assert the tab)

**Interfaces:**
- Consumes: `useReportInput` (Task 2); `Period`, `PERIODS`, `periodRange`, `spendingReport`, `SpendingGroup` (Task 1); `Chip`, `CategoryBadge`, `useTipStore` (`src/ui/components`); `today` (`src/data/serviceUtils.ts`).
- Produces:
  - `export const REPORTS_PERIOD_KEY = 'reports.period'`; `export function useReportPeriod(): { period: Period; setPeriod: (p: Period) => void }` — same store pattern as `src/features/plan/useFoldedGroups.ts`; unknown stored values fall back to `'this_month'`.
  - `export function BarRow({ fraction, color, testID }: { fraction: number; color: string; testID?: string })` — horizontal track (`theme.color.chip`) with a fill whose `width` is `${Math.round(clamp(fraction,0,1)*100)}%` and `backgroundColor: color`; `fraction` of `NaN`/`Infinity` renders 0%.
  - `export function SpendingCard({ input, period }: { input: ReportInput; period: Period })`
  - `export function ReportsScreen()` — `ScrollView` with header `Reports` (`accessibilityRole="header"`), a row of `Chip`s for `PERIODS` (selected = current period), then cards in order Spending, Income vs spending, Net worth, Age of Money (Task 4 adds the last three; leave the slots). Content `maxWidth: 720`, centred, for 1280 px.

SpendingCard: title `Spending`; total `testID="spending-total"` `formatMoney(total, 'IQD', { withCode: true })`; groups view: per group a `Pressable` `accessibilityLabel={`${name}, ${formatMoney(amount,'IQD')}, ${pct}%`}` where `pct = Math.round(amount * 100 / total)`, showing name, `BarRow` (`fraction = amount / maxGroupAmount`, `color` = group colour, `testID={`spending-bar-${groupId}`}`), amount and `pct%`. Tapping a group replaces the list with a `Pressable` `‹ All groups` (`accessibilityLabel="All groups"`) and that group's categories: `CategoryBadge` 32, name, `BarRow` (fraction vs biggest category, category colour), amount; `accessibilityLabel={`${name}, ${formatMoney(amount,'IQD')}`}`. Changing the period returns to the groups view. Empty: `No spending in this period.`

- [ ] **Step 1: Write the failing tests**

`tests/features/reports/reportsScreen.test.tsx` mounts `ReportsScreen` inside `SessionProvider`/`DataProvider` with `testDeviceDb({ 'budget.id': 'b1' })` (pattern from `tests/features/plan.test.tsx`; mock `src/platform/fx` as `tests/features/shell.test.tsx` does). Seed (date `today()`): `seedBudget('Home', ['Groceries', 'Eating out', 'Rent'])`; Cash IQD starting 1,000,000; `createCategory({ groupId: <Money owed group id>, name: 'Lent to Ali' })`; expenses Groceries −120,000, Eating out −30,000, Rent −400,000, Lent to Ali −50,000; income +200,000 with the `rta` category.

```ts
test('spending this month: groups biggest first with % of total, coloured by first category', async () => {
  const { ids, repo } = await mount();
  expect(await screen.findByTestId('spending-total')).toHaveTextContent('IQD 550,000');
  const rows = screen.getAllByRole('button', { name: /^(Bills|Everyday), / });
  expect(rows.map((r) => r.props.accessibilityLabel)).toEqual(['Bills, 400,000, 73%', 'Everyday, 150,000, 27%']);
  const rent = (await repo.list<Category>('categories')).find((c) => c.name === 'Rent')!;
  expect(StyleSheet.flatten(within(screen.getByTestId(`spending-bar-${rent.groupId}`)).getByTestId('bar-fill').props.style))
    .toMatchObject({ width: '100%', backgroundColor: rent.color ?? defaultLook('Rent', 'Bills').color });
  expect(screen.queryByRole('button', { name: /^Money owed/ })).toBeNull(); // lending is not spending
});

test('tapping a group shows its categories and All groups returns', async () => {
  await mount();
  await fireEvent.press(await screen.findByRole('button', { name: 'Everyday, 150,000, 27%' }));
  expect(screen.getByRole('button', { name: 'Groceries, 120,000' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Eating out, 30,000' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'All groups' }));
  expect(screen.getByRole('button', { name: 'Bills, 400,000, 73%' })).toBeTruthy();
});

test('empty period shows No spending in this period. and the period is remembered', async () => {
  const { setShow } = await mount();
  await fireEvent.press(await screen.findByRole('button', { name: 'Last month' }));
  expect(await screen.findByText('No spending in this period.')).toBeTruthy();
  await act(async () => setShow(false));
  await act(async () => setShow(true));
  expect(await screen.findByRole('button', { name: 'Last month', selected: true })).toBeTruthy();
});
```

`BarRow` (same file): `await render(<BarRow fraction={0 / 0} color="#000" />)` → fill width `'0%'`; `fraction={1.7}` → `'100%'`. (Give the fill `testID="bar-fill"`.)

`tests/features/shell.test.tsx`: in the ≥1024 px test assert `within(nav).getAllByRole('tab').map((t) => t.props.accessibilityLabel)` equals `['Plan', 'Accounts', 'Reports', 'More']`; in the phone test assert the bottom bar has a `Reports` tab after `Accounts` and pressing it reaches pathname `/reports`.

- [ ] **Step 2: Run to verify failure**

Run: `npx jest tests/features/reports/reportsScreen.test.tsx tests/features/shell.test.tsx`
Expected: FAIL — module `ReportsScreen` not found / no Reports tab.

- [ ] **Step 3: Implement `useReportPeriod`, `BarRow`, `SpendingCard`, `ReportsScreen`, the route file, the `_layout.tsx` tab and the `SideNav` item.** Current month = `today().slice(0, 7)`.

- [ ] **Step 4: Run to verify pass**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add 'app/(tabs)/reports.tsx' 'app/(tabs)/_layout.tsx' src/features/shell/SideNav.tsx src/features/reports tests/features/reports tests/features/shell.test.tsx
git commit -m "Add Reports tab with period selector and two-level Spending card"
```

---

### Task 4: Income vs spending, Net worth and Age of Money cards

**Files:**
- Create: `src/features/reports/IncomeSpendingCard.tsx`, `src/features/reports/NetWorthCard.tsx`, `src/features/reports/AgeOfMoneyCard.tsx`
- Modify: `src/features/reports/ReportsScreen.tsx` (render the three cards; Net worth opens `WheresMyMoneySheet` for the current month)
- Test: `tests/features/reports/reportsScreen.test.tsx` (extend), `tests/features/reports/cards.test.tsx`

**Interfaces:**
- Consumes: `incomeVsSpending`, `netWorthSeries`, `moneyPicture`, `ageOfMoney`, `ReportInput` (Task 1); `WheresMyMoneySheet` (Task 2); `ReportsScreen` slots (Task 3).
- Produces:
  - `export function IncomeSpendingCard({ input, month }: { input: ReportInput; month: string })` — title `Income vs spending`; `incomeVsSpending(input, month, 6)`; per month a pair of vertical bars (`testID={`ivs-income-${m}`}` in `theme.color.accent`, `testID={`ivs-spending-${m}`}` in `theme.color.ink`), height `Math.round(value / max * 96)` px over all 12 values (0 when max is 0), short month label under each pair (`Jul`…`Dec`); below: `Average income` `avgIncome`, `Average spending` `avgSpending`, and `Saved` + `difference` when `difference >= 0`, else `Overspent` + `−difference` (positive figure).
  - `export function NetWorthCard({ input, month, onOpen }: { input: ReportInput; month: string; onOpen: () => void })` — whole card a `Pressable` (`accessibilityLabel={`Net worth, ${formatMoney(netWorth,'IQD')}`}`); figure `testID="net-worth"` `formatMoney(moneyPicture(input, month).netWorth, 'IQD', { withCode: true })`; 12 bars from `netWorthSeries(input, month, 12)` with `testID={`nw-bar-${m}`}`, height `Math.round(|value| / max|value| * 64)`, colour `theme.color.accent` for ≥ 0 and `theme.color.overFg` for < 0.
  - `export function AgeOfMoneyCard({ input, today }: { input: ReportInput; today: string })` — title `Age of Money`; `` `${n} days` `` or `Not enough history yet`; explainer line (Global Constraints).

- [ ] **Step 1: Write the failing tests**

`tests/features/reports/cards.test.tsx` renders cards directly with hand-built `ReportInput`s (reuse the `F` fixture by moving the builders from `tests/domain/reports.test.ts` into `tests/support/reportFixtures.ts` and importing them in both files):

```ts
test('IncomeSpendingCard: 6 months, bars scaled to the biggest value, Saved summary', async () => {
  await render(<IncomeSpendingCard input={F} month="2026-12" />);
  expect(StyleSheet.flatten(screen.getByTestId('ivs-income-2026-11').props.style)).toMatchObject({ height: 96, backgroundColor: theme.color.accent });
  expect(StyleSheet.flatten(screen.getByTestId('ivs-spending-2026-12').props.style)).toMatchObject({ height: 25, backgroundColor: theme.color.ink }); // 520,000/2,000,000×96 = 24.96
  expect(StyleSheet.flatten(screen.getByTestId('ivs-income-2026-07').props.style).height).toBe(0);
  expect(screen.getByText('1,065,500')).toBeTruthy();
  expect(screen.getByText('435,000')).toBeTruthy();
  expect(screen.getByText('Saved')).toBeTruthy();
  expect(screen.getByText('630,500')).toBeTruthy();
});

test('NetWorthCard draws a negative month in overFg', async () => {
  // F plus a second adjustment −2,000,000 on the loan account dated 2026-10-01 → Oct −2,000,000, Nov −850,000, Dec −1,139,000
  const onOpen = jest.fn();
  await render(<NetWorthCard input={bigLoan} month="2026-12" onOpen={onOpen} />);
  expect(screen.getByTestId('net-worth')).toHaveTextContent('IQD −1,139,000');
  expect(StyleSheet.flatten(screen.getByTestId('nw-bar-2026-10').props.style)).toMatchObject({ height: 64, backgroundColor: theme.color.overFg });
  expect(StyleSheet.flatten(screen.getByTestId('nw-bar-2026-11').props.style).height).toBe(27); // 850/2000×64 = 27.2
  await fireEvent.press(screen.getByRole('button', { name: 'Net worth, −1,139,000' }));
  expect(onOpen).toHaveBeenCalled();
});

test('AgeOfMoneyCard shows days or not enough history', async () => {
  await render(<AgeOfMoneyCard input={A} today="2026-12-12" />);
  expect(screen.getByText('19 days')).toBeTruthy();
  expect(screen.getByText('How long money sits before you spend it. Higher is calmer.')).toBeTruthy();
  await render(<AgeOfMoneyCard input={F} today="2026-12-12" />);
  expect(screen.getByText('Not enough history yet')).toBeTruthy();
});
```

`tests/features/reports/reportsScreen.test.tsx` (Task 3 seed; wallets 600,000, people owe you 50,000):

```ts
test('net worth card shows wallets + people owe you − you owe and opens the sheet', async () => {
  await mount();
  expect(await screen.findByTestId('net-worth')).toHaveTextContent('IQD 650,000');
  await fireEvent.press(screen.getByRole('button', { name: 'Net worth, 650,000' }));
  const sheet = await screen.findByTestId('wheres-my-money');
  expect(within(sheet).getByTestId('wmm-net-worth')).toHaveTextContent('IQD 650,000');
});

test('income vs spending ignores the period selector and says Overspent', async () => {
  await mount();
  await fireEvent.press(await screen.findByRole('button', { name: '3 months' }));
  expect(screen.getByText('Overspent')).toBeTruthy();
  expect(screen.getByText('350,000')).toBeTruthy(); // 200,000 income − 550,000 spending, one active month
  expect(screen.getByText('Not enough history yet')).toBeTruthy();
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx jest tests/features/reports`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement the three cards and wire them into `ReportsScreen`** (a `sheetOpen` state renders `<WheresMyMoneySheet month={currentMonth} onClose={…} />`).

- [ ] **Step 4: Run to verify pass**

Run: `npx jest && npm run typecheck`
Expected: PASS (whole suite).

- [ ] **Step 5: Commit**

```bash
git add src/features/reports tests/features/reports tests/support/reportFixtures.ts tests/domain/reports.test.ts
git commit -m "Add Income vs spending, Net worth and Age of Money cards"
```

---

### Task 5: Playwright smoke coverage of Reports at 390 and 1280

**Files:**
- Create: `tests/e2e/helpers.ts` (move `offline(page, baseURL)` and `onboard(page)` out of `web-smoke.spec.ts`, exported)
- Modify: `tests/e2e/web-smoke.spec.ts` (import the helpers; behaviour unchanged)
- Create: `tests/e2e/reports.spec.ts`

**Interfaces:**
- Consumes: Reports UI labels and test ids from Tasks 2–4 (`Where's my money`, `wheres-my-money`, `wmm-rta`, `spending-total`, `Everyday, 12,000, 100%`, `All groups`, `net-worth`, `Not enough history yet`); quick-add labels (`Add transaction`, `quick-add`, `keypad`, `Category, None`, `Save expense`); `side-nav`.
- Produces: `export async function offline(page: Page, baseURL: string): Promise<void>`, `export async function onboard(page: Page): Promise<void>` in `tests/e2e/helpers.ts`.

- [ ] **Step 1: Write the failing test** `tests/e2e/reports.spec.ts`, one test run by both projects:

```ts
test('reports: spending two-level, net worth opens the explainer, banner opens it too', async ({ page, baseURL }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await offline(page, baseURL!);
  await page.goto('/');
  await onboard(page);

  // A 12,000 Groceries expense (accounts start at 0, so RTA stays IQD 0).
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const add = page.getByTestId('quick-add');
  for (const k of ['1', '2', '0', '0', '0']) await add.getByTestId('keypad').getByText(k, { exact: true }).click();
  await add.getByRole('button', { name: 'Category, None' }).click();
  const picker = page.getByTestId('category-picker');
  await picker.getByRole('button', { name: 'Everyday', exact: true }).click();
  await picker.getByRole('button', { name: 'Groceries', exact: true }).click();
  await add.getByRole('button', { name: 'Save expense' }).click();
  await expect(page.getByTestId('rta-amount')).toHaveText('IQD 0');

  // Banner explainer reconciles.
  await page.getByRole('button', { name: "Where's my money" }).click();
  await expect(page.getByTestId('wmm-rta')).toHaveText('0');
  await page.getByLabel('Close sheet').click();

  const wide = page.viewportSize()!.width >= 1024;
  const nav = wide ? page.getByTestId('side-nav').getByRole('tab', { name: 'Reports' }) : page.getByRole('tab', { name: /Reports/ });
  await nav.click();
  await expect(page).toHaveURL(/\/reports$/);
  await expect(page.getByTestId('spending-total')).toHaveText('IQD 12,000');
  await page.getByRole('button', { name: 'Everyday, 12,000, 100%' }).click();
  await expect(page.getByRole('button', { name: 'Groceries, 12,000' })).toBeVisible();
  await page.getByRole('button', { name: 'All groups' }).click();
  await expect(page.getByText('Not enough history yet')).toBeVisible();
  await expect(page.getByTestId('net-worth')).toHaveText('IQD −12,000');
  await page.getByRole('button', { name: 'Net worth, −12,000' }).click();
  await expect(page.getByTestId('wheres-my-money')).toBeVisible();

  await page.screenshot({ path: info.outputPath('reports.png'), fullPage: true });
  expect(errors).toEqual([]);
});
```

- [ ] **Step 2: Run to verify it fails before the UI exists** (skip if Tasks 2–4 are already merged; then it should pass first time)

Run: `npx playwright test tests/e2e/reports.spec.ts --trace off`
Expected (pre-UI): FAIL on `Where's my money`; (post-UI): see Step 4.

- [ ] **Step 3: Extract `tests/e2e/helpers.ts` and import it in both specs.** Fix any label mismatch in the app, not in the test, unless the test contradicts the plan's labels.

- [ ] **Step 4: Run the whole smoke suite at both widths**

Run: `npx playwright test --trace off`
Expected: 4 passed (2 specs × `phone-390`, `desktop-1280`), no page errors. Look at both `reports.png` screenshots: cards stacked at 390 px with nothing clipped; at 1280 px side nav plus a centred ≤ 720 px column.

- [ ] **Step 5: Commit**

```bash
git add tests/e2e/helpers.ts tests/e2e/web-smoke.spec.ts tests/e2e/reports.spec.ts
git commit -m "Add Reports web smoke test at 390 and 1280"
```
