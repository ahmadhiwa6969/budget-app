# Stage 4c Regular-Bill Detection and Month Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Suggest scheduling spending that repeats on a regular rhythm ("Looks like a regular bill" on Plan, with Schedule it / Not a bill synced across devices), and a "Your month" review screen reachable from a Plan card and from Reports.

**Architecture:** Detection is a pure `src/domain/bills.ts` (`detectBills`) run in a `useMemo` over the tables Plan already loads. "Schedule it" reuses the transaction edit form (`/add?id=…&repeat=month`), whose save already calls `createSchedule({ firstTransactionId })`. "Not a bill" writes a row in a new generic synced key-value table `budget_settings` (Supabase `0003`, drizzle `0002`) with a deterministic UUIDv5 id. The review is `monthReview` in `src/domain/reports.ts`, built on `spendingReport`, `incomeVsSpending`, `computeBudget` and `forEachBudgetLine`, shown by `app/review.tsx`.

**Tech Stack:** Expo SDK 58, RN 0.88, expo-router, TypeScript strict, Drizzle (expo-sqlite / better-sqlite3 in tests) + Supabase PostgREST, jest-expo + RNTL 14, PGlite (SQL tests), Playwright 1.63 (web export with `EXPO_PUBLIC_FAKE_REPO=1`, `page.clock`).

**Spec:** `docs/superpowers/specs/2026-12-21-bills-detection-month-review-design.md`

## Global Constraints

- Branch `feat/stage4c-review` from `main`. No new dependencies.
- One schema change: the synced table `budget_settings` (spec Ruling 31–32). The Supabase migration `supabase/migrations/0003_budget_settings.sql` is additive and re-runnable, and is applied to project `xhnszdngbsjbizfraphr` and verified in Task 3. The SQLite migration is generated with `npx drizzle-kit generate --name budget_settings`.
- Theme tokens only (`theme.color.*`, `theme.font.*`, `theme.space()`, `theme.radius.*`); no hex literals in `src/features`. Every Pressable, Chip and Button has an `accessibilityLabel` (or its visible label as accessible name) and a role.
- Money is integer minor units; display uses `formatMoney`/`moneyLabel` (U+2212 minus). Review IQD figures are booked `amountIqd`; a bill's `typicalIqd` uses `effectiveRate` + `toIqd`.
- Dates are `YYYY-MM-DD` strings, months `YYYY-MM`; date math only through `shiftDays`, `occurrenceAt` (schedule.ts) and `addMonths` (reports.ts). `{Month}` in copy is always `monthLabel(month)` (forecast.ts), e.g. `November 2026`.
- Constants: `BUDGET_SETTINGS_NAMESPACE = 'c4a8e2f1-6b3d-4d9e-8f27-1a5b9c3e7d60'`; `BILL_DISMISSED_PREFIX = 'bill-dismissed:'`; suggestions shown **3**; review lists top **3**; new payees listed **5**; review card days **1–7**; device key `review.card`.
- Detection thresholds: amount cluster ±10% (`10 × |a − anchor| ≤ |anchor|`); week gap 6–8 days; month ±3 days; year ±7 days; minimum run 3 (week, month) / 2 (year); runs under 4 need identical amounts, 4+ within ±10% of the lower median.
- Routes: `/review` (`app/review.tsx`, param `month`), `/add` gains param `repeat` (`week | month | year`). Both in `DataGate`.
- Copy (exact):
  - `LOOKS LIKE A REGULAR BILL`, `Schedule it` (label `Schedule {name}`), `Not a bill` (label `Not a bill: {name}`)
  - row line `{amount} · {ruleLabel} · next {dateLabel(nextDate)}`; foreign: `{USD amount} (≈ IQD …) · …`
  - `Save to schedule this bill. This transaction becomes the first one.`
  - Plan card: `Your {Month}`, `See how {Month} went.`, `Open` (label `Open your {Month} review`), `✕` (label `Dismiss the {Month} review`)
  - Reports: `Monthly review`, hint `How a month went`
  - Review: title `Your {Month}`; `So far this month.`; `Nothing was recorded in {Month}.`; `Income`, `Spending`, `Net`; `Changes vs {previous Month}`, `Went up`, `Went down`, `No category went up.`, `No category went down.`, `new`; `Overspent`, `{amount} over`, `No category was overspent.`, `Nothing was assigned in {Month}, so there is no plan to compare against.`; `Biggest expenses`; `New payees`, `No new payees.`, `and {n} more`; `Ready to Assign`, `Left unassigned at the end of {Month}: {IQD …}`, `Ready to Assign now: {IQD …}`, `Assign it`, `Everything is assigned now.`

## Decisions (beyond the spec's rulings)

1. **Files**: detection in `src/domain/bills.ts`; settings ids and the dismissed-key helper in `src/domain/budgetSettings.ts`; review and `reviewCardMonth` in `src/domain/reports.ts` (it needs the module-private `spendingLineFilter`).
2. **Run order inside a cluster**: rows sorted by `date`, then `id`; the walk compares each row with the next older one only, so a same-day second row (gap 0) ends the run.
3. **Lower median**: amounts sorted ascending, element at index `floor((n − 1) / 2)`.
4. **`nextDate`** = `occurrenceAt({ rule, startDate: latestDate, anchorDay: Number(latestDate.slice(8)), endDate: null, maxCount: null }, 1)`.
5. **Name for a memo series** is the newest row's `name` as typed (trimmed).
6. **Review "biggest expenses" native amount** is the parent transaction's `|amount|` in its account currency, shown only when that currency is not IQD.
7. **The review screen marks the card handled** in an effect when its month equals `addMonths(currentMonth, −1)`.
8. **Plan data**: `BillSuggestions` reads `useRows` for `transactions`, `accounts`, `categories`, `payees`, `scheduled_transactions`, `rates`, `budget_settings`, and memoises `detectBills` on those arrays plus `today()`.

## Review Focus

1. **Everyday spending looking like a bill** (same shop weekly, close amounts; two coffees on one day; a monthly barber with one extra visit) must not be suggested. Owner: Task 1 `irregular spending, same-day repeats and an extra visit are not bills`.
2. **Imported Money Lover history** with no payee, empty or case-varied notes, and same-day duplicates must group by memo then category. Owner: Task 1 `imported Money Lover history: memo and category series`.
3. **A due-but-unpaid or stopped bill** must not be suggested, so Schedule it never back-fills an approved row. Owner: Task 1 `exclusions` (due and stale cases) and Task 4 `Schedule it links the newest row and enters nothing new`.
4. **Two devices dismissing** the same suggestion converge on one row; different dismissals both survive. Owner: Task 3 `dismissBill uses a deterministic id per budget and key`.
5. **Unplanned imported months** must not list every category as overspent, and review totals must equal the Spending card and Plan's RTA. Owner: Task 2 `monthReview: a month with no assignments is unplanned` and `monthReview matches spendingReport and computeBudget`.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/domain/bills.ts` (create) | `detectBills`, `BillSuggestion`, `BillInput` |
| `src/domain/budgetSettings.ts` (create) | namespace, `budgetSettingId`, `billSettingKey`, `dismissedBillKeys` |
| `src/domain/types.ts` (modify) | `BudgetSetting` |
| `src/domain/budget.ts` (modify) | `BudgetLine.transactionId` |
| `src/domain/reports.ts` (modify) | `monthReview`, `MonthReview`, `reviewCardMonth` |
| `src/data/schema.ts`, `repository.ts`, `sqliteRepository.ts`, `memoryRepository.ts`, `supabaseRepository.ts`, `sync/syncEngine.ts`, `services.ts` (modify); `drizzle/0002_budget_settings.sql` + meta (generated); `supabase/migrations/0003_budget_settings.sql` (create) | synced table, services |
| `src/platform/export.ts` (modify) | `EXPORT_TABLES` gains `budget_settings` |
| `src/features/plan/BillSuggestions.tsx` (create), `PlanScreen.tsx` (modify) | suggestion card |
| `app/add.tsx`, `src/features/transactions/QuickAdd.tsx`, `EntryForm.tsx` (modify) | `repeat` param preset + caption |
| `src/features/review/ReviewScreen.tsx`, `src/features/review/ReviewCard.tsx`, `src/features/review/useReviewCard.ts`, `app/review.tsx` (create); `PlanScreen.tsx`, `src/features/reports/ReportsScreen.tsx` (modify) | review screen, Plan card, Reports entry |
| tests: `tests/domain/bills.test.ts`, `tests/domain/budgetSettings.test.ts`, `tests/features/billSuggestions.test.tsx`, `tests/features/review.test.tsx`, `tests/e2e/bills-review.spec.ts`, `tests/fixtures/moneylover/e2e-bills.csv` (create); `tests/domain/reports.test.ts`, `tests/data/sql.test.ts`, `tests/support/repositoryContract.ts`, `tests/data/services.test.ts`, `tests/data/sync.test.ts`, `tests/platform/export.test.ts`, `tests/features/quickAdd.test.tsx`, `tests/features/reports/reportsScreen.test.tsx` (modify) | tests |

---

### Task 1: Bill detection domain

**Files:**
- Create: `src/domain/bills.ts`
- Test: `tests/domain/bills.test.ts`

**Interfaces:**
- Consumes: `normaliseText` (search.ts), `occurrenceAt`, `shiftDays` (schedule.ts), `effectiveRate` (rates.ts), `toIqd` (money.ts), `categoryName` (budget.ts), types.
- Produces (in `src/domain/bills.ts`):
  - `type BillInput = { accounts: Account[]; categories: Category[]; payees: Payee[]; transactions: Transaction[]; schedules: ScheduledTransaction[]; rates: RateEntry[] }`
  - `type BillFreq = 'week' | 'month' | 'year'`
  - `type BillSuggestion = { id: string; key: string; name: string; payeeId: string | null; currency: CurrencyCode; accountId: string; categoryId: string | null; rule: { freq: BillFreq; every: 1 }; typicalAmount: number; typicalIqd: number | null; count: number; latestTransactionId: string; latestDate: string; nextDate: string }`
  - `detectBills(input: BillInput, today: string, dismissed?: ReadonlySet<string>): BillSuggestion[]` (all qualifying suggestions, sorted by `nextDate`, `name`, `id`; `dismissed` holds suggestion `key`s)

- [ ] **Step 1: Write the failing tests**

`tests/domain/bills.test.ts`, using `base`, `acct`, `cat`, `tx`, `rate` from `tests/support/reportFixtures.ts` plus a local `payee(id, name)` and `sched(o: Partial<ScheduledTransaction>)` (defaults: not deleted, `nextDate: '2027-01-10'`, nulls). `TODAY = '2026-12-21'`. Accounts: `cash` (IQD), `fib` (wallet IQD), `usd` (wallet USD), `old` (cash IQD, `closed: true`). Categories (names set): `net` Internet, `fit` Gym, `phone` Phone, `rta` (systemKey rta). Payees: `pE` Earthlink, `pR` Car registration, `pN` Netflix, `pW` Water, `pH` Hiwa Market, `pB` Barber, `pK` Korek, `pA` Asiacell, `pS` Shop. `inp(rows, extra?)` builds a `BillInput` with these, `rates: [rate('USD', 1_310_000)]`, `schedules: []`.
`ex(id, account, date, amount, o?)` = `tx({ id, account, date, iqd: amount, cat: o?.cat ?? null, payee: o?.payee ?? null, name: o?.name ?? null, kind: o?.kind })`.

```ts
const earthlink = [
  ex('e1', 'fib', '2026-09-05', -35_000, { payee: 'pE', cat: 'net' }),
  ex('e2', 'fib', '2026-10-04', -35_000, { payee: 'pE', cat: 'net' }),
  ex('e3', 'fib', '2026-11-06', -36_000, { payee: 'pE', cat: 'net' }),
  ex('e4', 'fib', '2026-12-05', -35_000, { payee: 'pE', cat: 'net' }),
];
test('monthly bill with ±3-day drift and a 10% price wobble', () => {
  expect(detectBills(inp(earthlink), TODAY)).toEqual([{
    id: 'month|IQD|p:pE|e4', key: 'month|IQD|p:pE', name: 'Earthlink', payeeId: 'pE', currency: 'IQD',
    accountId: 'fib', categoryId: 'net', rule: { freq: 'month', every: 1 }, typicalAmount: 35_000, typicalIqd: 35_000,
    count: 4, latestTransactionId: 'e4', latestDate: '2026-12-05', nextDate: '2027-01-05',
  }]);
});
test('weekly by memo, case and spaces normalised; name as typed on the newest row', () => {
  // no payee, cat 'fit', −10,000 on cash: 2026-11-30 'Gym', 12-07 'gym ', 12-14 'GYM', 12-21 'Gym'
  expect(detectBills(inp(gym), TODAY)).toMatchObject([{ key: 'week|IQD|n:gym', name: 'Gym', count: 4, nextDate: '2026-12-28', rule: { freq: 'week', every: 1 } }]);
});
test('yearly needs two, within ±7 days', () => {
  // pR −150,000 cash on 2024-12-30 and 2025-12-28
  expect(detectBills(inp(car), TODAY)).toMatchObject([{ key: 'year|IQD|p:pR', count: 2, nextDate: '2026-12-28' }]);
});
test('USD: typical in USD minor units, IQD at the effective rate; null without a rate', () => {
  // pN on usd, amount −1,549 (iqd −20,292, rateMilli 1,310,000) on 2026-10-12, 11-12, 12-12
  expect(detectBills(inp(netflix), TODAY)).toMatchObject([{ currency: 'USD', typicalAmount: 1_549, typicalIqd: 20_292, nextDate: '2027-01-12' }]);
  expect(detectBills({ ...inp(netflix), rates: [] }, TODAY)[0].typicalIqd).toBeNull();
});
test('fewer than 4 need identical amounts; 4 within 10% of the median pass', () => {
  // pW cash: 2026-10-10 −10,000, 11-10 −10,500, 12-10 −10,000
  expect(detectBills(inp(water3), TODAY)).toEqual([]);
  // plus 2026-09-10 −10,000
  expect(detectBills(inp(water4), TODAY)).toMatchObject([{ key: 'month|IQD|p:pW', count: 4, typicalAmount: 10_000 }]);
});
test('irregular spending, same-day repeats and an extra visit are not bills', () => {
  // pH: 12-01 −25,000, 12-03 −40,000, 12-10 −25,000, 12-18 −30,000
  // memo 'Coffee': 12-13 −2,000, 12-20 −2,000, 12-20 −2,000
  // pB: 10-15, 11-15, 11-25, 12-15 all −15,000
  expect(detectBills(inp([...hiwa, ...coffee, ...barber]), TODAY)).toEqual([]);
});
test('exclusions', () => {
  const none = (rows: Transaction[], schedules: ScheduledTransaction[] = []) => expect(detectBills({ ...inp(rows), schedules }, TODAY)).toEqual([]);
  none(monthly('t', 'cash', ['2026-10-01', '2026-11-01', '2026-12-01'], -100_000, { kind: 'transfer', name: 'Savings' }));
  none(monthly('k', 'cash', ['2026-10-02', '2026-11-02', '2026-12-02'], -25_000, { payee: 'pK' }).map((t) => ({ ...t, scheduleId: 's-old' })));
  const asia = monthly('a', 'cash', ['2026-10-10', '2026-11-10', '2026-12-10'], -25_000, { payee: 'pA' });
  none(asia, [sched({ payeeId: 'pA' })]);
  expect(detectBills({ ...inp(asia), schedules: [sched({ payeeId: 'pA', deleted: true })] }, TODAY)).toHaveLength(1);
  expect(detectBills({ ...inp(asia), schedules: [sched({ payeeId: 'pA', nextDate: null })] }, TODAY)).toHaveLength(1);
  none(monthly('s', 'cash', ['2026-10-01', '2026-11-01', '2026-12-01'], 1_000_000, { cat: 'rta' }));          // income
  none(monthly('o', 'old', ['2026-10-03', '2026-11-03', '2026-12-03'], -5_000, { name: 'Club' }));            // closed account
  none(monthly('g', 'cash', ['2026-06-10', '2026-07-10', '2026-08-10'], -20_000, { name: 'Old gym' }));       // stopped
  none(monthly('d', 'cash', ['2026-09-20', '2026-10-20', '2026-11-20'], -30_000, { name: 'Due' }));           // next 2026-12-20 ≤ today
  none([...monthly('x', 'cash', ['2026-10-01', '2026-11-01'], -5_000, { payee: 'pS' }), ex('x3', 'usd', '2026-12-01', -5_000, { payee: 'pS' })]);
  none(earthlink.map((t) => ({ ...t, deleted: true })));
});
test('one payee, two series; dismissing the key hides both', () => {
  // pA cash: −25,000 on 10-10, 11-10, 12-10 and −10,000 on 10-20, 11-20, 12-20
  const r = detectBills(inp(asiaTwo), TODAY);
  expect(r.map((s) => [s.key, s.typicalAmount, s.nextDate])).toEqual([
    ['month|IQD|p:pA', 25_000, '2027-01-10'],
    ['month|IQD|p:pA', 10_000, '2027-01-20'],
  ]);
  expect(new Set(r.map((s) => s.id)).size).toBe(2);
  expect(detectBills(inp(asiaTwo), TODAY, new Set(['month|IQD|p:pA']))).toEqual([]);
});
test('category fallback; schedules block name and category series', () => {
  // no payee, no memo, cat 'phone', −10,000 cash on 10-14, 11-14, 12-14
  expect(detectBills(inp(phone), TODAY)).toMatchObject([{ key: 'month|IQD|c:phone', name: 'Phone', nextDate: '2027-01-14' }]);
  expect(detectBills({ ...inp(phone), schedules: [sched({ categoryId: 'phone' })] }, TODAY)).toEqual([]);
  expect(detectBills({ ...inp(gym), schedules: [sched({ name: 'GYM' })] }, TODAY)).toEqual([]);
});
test('order: next date, then name', () => {
  expect(detectBills(inp([...earthlink, ...gym, ...car, ...netflix]), TODAY).map((s) => s.name)).toEqual(['Car registration', 'Gym', 'Earthlink', 'Netflix']);
});
test('imported Money Lover history: memo and category series', () => {
  // parseMoneyLover of the inline text below; buildImportPlan as in tests/domain/importPlan.test.ts with
  // budgetId 'b1', accounts [acct('acash','cash','IQD')], accountIdByWallet { Cash: 'acash' },
  // categoryIdByName { Internet: 'cNet', Bills: 'cBills', Phone: 'cPhone', 'Food & Beverage': 'cFood', Salary: 'rta' },
  // payeeIdByName { Earthlink: 'pE' }, rtaId 'rta', feeCategoryId 'fees', rateFor () => 1000, existing new Set(),
  // transactions [], keepBalances false, newAccountIds new Set(); rows → { ...r, budgetId: 'b1', updatedAt: '', deleted: false }
  const text = [
    'Id;Date;Category;Amount;Currency;Note;Wallet;With',
    '1;08/10/2026;Internet;-35.000;IQD;;Cash;Earthlink', '2;08/11/2026;Internet;-35.000;IQD;;Cash;Earthlink', '3;07/12/2026;Internet;-35.000;IQD;;Cash;Earthlink',
    '4;01/09/2026;Bills;-12.000;IQD;Generator;Cash;', '5;03/10/2026;Bills;-12.000;IQD;Generator ;Cash;', '6;03/11/2026;Bills;-13.000;IQD;generator;Cash;', '7;02/12/2026;Bills;-12.500;IQD;GENERATOR;Cash;',
    '8;14/10/2026;Phone;-10.000;IQD;;Cash;', '9;14/11/2026;Phone;-10.000;IQD;;Cash;', '10;14/12/2026;Phone;-10.000;IQD;;Cash;',
    '11;10/12/2026;Food & Beverage;-25.000;IQD;غداء;Cash;', '12;10/12/2026;Food & Beverage;-25.000;IQD;غداء;Cash;',
    '13;01/12/2026;Salary;1.500.000;IQD;;Cash;',
  ].join('\n');
  const r = detectBills(importedInput, TODAY); // categories include cPhone named 'Phone'
  expect(r.map((s) => [s.name, s.key, s.count, s.typicalAmount, s.nextDate])).toEqual([
    ['GENERATOR', 'month|IQD|n:generator', 4, 12_000, '2027-01-02'],
    ['Earthlink', 'month|IQD|p:pE', 3, 35_000, '2027-01-07'],
    ['Phone', 'month|IQD|c:cPhone', 3, 10_000, '2027-01-14'],
  ]);
  expect(r[1].latestTransactionId).toBe(rowId('b1', file.rows.find((x) => x.line === 4)!.key)); // line 4 = the 07/12 Earthlink row (header is line 1)
});
test('20,000 rows quickly', () => {
  // i = 0..19,999 on cash: payee `p${i % 500}`, amount −(1,000 + (i × 7,919) % 50,000), date shiftDays('2026-01-01', i % 350); plus `earthlink`
  const t0 = Date.now();
  const r = detectBills(inp([...rows20k, ...earthlink]), TODAY);
  expect(Date.now() - t0).toBeLessThan(400);
  expect(r).toContainEqual(expect.objectContaining({ key: 'month|IQD|p:pE' }));
});
```
(`monthly(prefix, account, dates, amount, o)` makes one `ex` per date with ids `${prefix}1…`.)

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/domain/bills.test.ts`
Expected: FAIL, "Cannot find module '../../src/domain/bills'".

- [ ] **Step 3: Implement `detectBills`**

Follow spec Rulings 1–12 and Decisions 2–5. One pass builds groups in a `Map` keyed `currency|groupKey` (accounts and categories through `Map`s, never `find` in loops), then per group: sort newest first, peel clusters (Ruling 4), walk the rhythm per freq (Ruling 5), check evidence and amounts (Rulings 6–7), then `nextDate` (Decision 4) `> today`, closed newest account, blocked keys (Ruling 3) and `dismissed`. The month check compares the older row with the previous row's date one calendar month back, clamped to the month's last day (reuse `occurrenceAt` with `startDate` = the older candidate and index 1, or an equivalent helper), within ±3 days by `shiftDays`-style day numbers.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/domain/bills.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/bills.ts tests/domain/bills.test.ts
git commit -m "feat(bills): detect regular bills from unscheduled spending"
```

---

### Task 2: Month review domain

**Files:**
- Modify: `src/domain/budget.ts`, `src/domain/reports.ts`
- Test: `tests/domain/reports.test.ts`

**Interfaces:**
- Consumes: `forEachBudgetLine`, `computeBudget`, `spendingReport`, `incomeVsSpending`, `firstBudgetMonth`, `addMonths`, `divRoundHalfAway`, `MONEY_OWED_GROUP`.
- Produces:
  - `BudgetLine.transactionId: string` (the parent transaction's id, split subs included)
  - `type CategoryChange = { categoryId: string; name: string; thisMonth: number; lastMonth: number; change: number; pct: number | null }`
  - `type ReviewExpense = { transactionId: string; date: string; label: string; amountIqd: number; amount: number; currency: CurrencyCode }` (positive amounts)
  - `type NewPayee = { payeeId: string; name: string; firstDate: string; net: number }`
  - `type MonthReview = { month: string; previous: string; empty: boolean; income: number; spending: number; net: number; increases: CategoryChange[]; decreases: CategoryChange[]; planned: boolean; overspent: { categoryId: string; name: string; amount: number }[]; biggest: ReviewExpense[]; newPayees: NewPayee[]; leftover: number; readyToAssignNow: number }`
  - `monthReview(input: ReportInput, payees: Payee[], month: string, currentMonth: string): MonthReview`
  - `reviewCardMonth(today: string, handled: string | null, firstMonth: string | null): string | null`

- [ ] **Step 1: Write the failing tests**

In `tests/domain/reports.test.ts`, fixture `R: ReportInput` (helpers from `reportFixtures.ts`): accounts `cash` IQD, `usd` USD; groups `gS` System, `gE` Everyday, `gB` Bills, `gM` `Money owed`; categories `rta` (systemKey rta), `groc` Groceries, `fuel` Fuel, `travel` Travel (gE), `rent` Rent, `net` Internet (gB), `lent` `Lent to Ali` (gM); payees `pS` Salary Co, `pH` Hiwa Market, `pE` Earthlink, `pC` City Center; rates USD 1,310,000.
- Oct 2026: `+1,000,000` rta 10-01 pS; `groc −200,000` 10-05 pH; `fuel −50,000` 10-06; `rent −400,000` 10-01; `net −35,000` 10-08 pE.
- Nov 2026: `+1,000,000` rta 11-01 pS; `n2 groc −180,000` 11-05 pH; `groc −100,000` 11-20 pH; `groc +20,000` 11-22 pH (refund); `fuel −20,000` 11-06; `n1 rent −400,000` 11-01; `net −35,000` 11-08 pE; `n6` on `usd` amount −10,000 iqd −131,000 rateMilli 1,310,000 `travel` 11-12 pC; `lent −50,000` 11-15.
- Assignments Nov: groc 200,000, fuel 50,000, rent 400,000, net 35,000.

```ts
test('monthReview: totals, changes, overspent, biggest, new payees, RTA', () => {
  const r = monthReview(R, payees, '2026-11', '2026-12');
  expect(r).toMatchObject({ month: '2026-11', previous: '2026-10', empty: false, income: 1_000_000, spending: 846_000, net: 154_000, planned: true, leftover: 630_000, readyToAssignNow: 389_000 });
  expect(r.increases).toEqual([
    { categoryId: 'travel', name: 'Travel', thisMonth: 131_000, lastMonth: 0, change: 131_000, pct: null },
    { categoryId: 'groc', name: 'Groceries', thisMonth: 260_000, lastMonth: 200_000, change: 60_000, pct: 30 },
  ]);
  expect(r.decreases).toEqual([{ categoryId: 'fuel', name: 'Fuel', thisMonth: 20_000, lastMonth: 50_000, change: -30_000, pct: -60 }]);
  expect(r.overspent).toEqual([{ categoryId: 'travel', name: 'Travel', amount: 131_000 }, { categoryId: 'groc', name: 'Groceries', amount: 60_000 }]);
  expect(r.biggest).toEqual([
    { transactionId: 'n1', date: '2026-11-01', label: 'Rent', amountIqd: 400_000, amount: 400_000, currency: 'IQD' },
    { transactionId: 'n2', date: '2026-11-05', label: 'Hiwa Market', amountIqd: 180_000, amount: 180_000, currency: 'IQD' },
    { transactionId: 'n6', date: '2026-11-12', label: 'City Center', amountIqd: 131_000, amount: 10_000, currency: 'USD' },
  ]);
  expect(r.newPayees).toEqual([{ payeeId: 'pC', name: 'City Center', firstDate: '2026-11-12', net: -131_000 }]);
});
test('monthReview: a month with no assignments is unplanned; changes cap at 3', () => {
  const r = monthReview(R, payees, '2026-10', '2026-12');
  expect(r.planned).toBe(false);
  expect(r.overspent).toEqual([]);
  expect(r.increases.map((c) => [c.categoryId, c.change, c.pct])).toEqual([['rent', 400_000, null], ['groc', 200_000, null], ['fuel', 50_000, null]]);
  expect(r.newPayees.map((p) => p.payeeId)).toEqual(['pS', 'pH', 'pE']); // by first date 10-01, 10-05, 10-08
});
test('monthReview: empty month', () => {
  expect(monthReview(R, payees, '2026-09', '2026-12')).toMatchObject({ empty: true, income: 0, spending: 0, net: 0, increases: [], biggest: [], newPayees: [] });
});
test('monthReview matches spendingReport and computeBudget', () => {
  const r = monthReview(R, payees, '2026-11', '2026-12');
  expect(r.spending).toBe(spendingReport(R, '2026-11', '2026-11').total);
  expect(r.leftover).toBe(computeBudget(R, '2026-11').readyToAssign);
  expect(r.readyToAssignNow).toBe(computeBudget(R, '2026-12').readyToAssign);
});
test('reviewCardMonth: days 1–7, not handled, data in or before last month', () => {
  expect(reviewCardMonth('2026-12-03', null, '2026-10')).toBe('2026-11');
  expect(reviewCardMonth('2026-12-07', null, '2026-10')).toBe('2026-11');
  expect(reviewCardMonth('2026-12-08', null, '2026-10')).toBeNull();
  expect(reviewCardMonth('2026-12-03', '2026-11', '2026-10')).toBeNull();
  expect(reviewCardMonth('2026-12-03', null, '2026-12')).toBeNull();
  expect(reviewCardMonth('2026-12-03', null, null)).toBeNull();
  expect(reviewCardMonth('2027-01-01', '2026-11', '2026-10')).toBe('2026-12');
});
```
Existing `forEachBudgetLine` tests in `tests/domain/budget.test.ts` that compare whole lines gain `transactionId`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/domain/reports.test.ts tests/domain/budget.test.ts`
Expected: FAIL, `monthReview is not a function`.

- [ ] **Step 3: Implement** per spec Rulings 19–28 and Decision 6. `empty` is true when `forEachBudgetLine` yields no line dated in the month. `planned` is true when any live assignment to a row category has `month === month`. Changes are ranked by `|change|` desc, then name.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/domain && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/budget.ts src/domain/reports.ts tests/domain
git commit -m "feat(review): monthReview and the review card rule"
```

---

### Task 3: Synced `budget_settings` table, migrations (applied to Supabase), dismissals service

**Files:**
- Create: `src/domain/budgetSettings.ts`, `supabase/migrations/0003_budget_settings.sql`, `tests/domain/budgetSettings.test.ts`; generated `drizzle/0002_budget_settings.sql`, `drizzle/meta/0002_snapshot.json`, `drizzle/meta/_journal.json`, `drizzle/migrations.js`
- Modify: `src/domain/types.ts`, `src/data/schema.ts`, `src/data/repository.ts`, `src/data/sqliteRepository.ts`, `src/data/memoryRepository.ts`, `src/data/supabaseRepository.ts` (only if it lists tables), `src/data/sync/syncEngine.ts`, `src/data/services.ts`, `src/platform/export.ts`
- Test: `tests/data/sql.test.ts`, `tests/support/repositoryContract.ts`, `tests/data/services.test.ts`, `tests/data/sync.test.ts`, `tests/platform/export.test.ts`

**Interfaces:**
- Produces:
  - `type BudgetSetting = RowBase & { key: string; value: string }` (types.ts)
  - `TableName` gains `'budget_settings'`; `ALL_TABLES`, `SYNC_ORDER` (last, after `'rates'`), `tables.budget_settings`, `EXPORT_TABLES` include it
  - `src/domain/budgetSettings.ts`: `BUDGET_SETTINGS_NAMESPACE`, `BILL_DISMISSED_PREFIX`, `budgetSettingId(budgetId: string, key: string): string` (= `uuidv5(budgetId + '|' + key, BUDGET_SETTINGS_NAMESPACE)`), `billSettingKey(billKey: string): string`, `dismissedBillKeys(settings: BudgetSetting[]): Set<string>` (live rows with the prefix and value `'1'`, prefix stripped)
  - services: `setBudgetSetting(key: string, value: string): Promise<BudgetSetting>`, `dismissBill(billKey: string): Promise<void>`

- [ ] **Step 1: Write the failing SQL tests**

In `tests/data/sql.test.ts`, read `0003_budget_settings.sql` as `MIGRATION_3` and `exec` it after 0002 in `beforeEach`. Add:
```ts
test("rls hides other users' budget_settings", async () => { /* superuser inserts a row in B_ALICE; as(BOB) count → 0; as(ALICE) → 1 */ });
test('budget_settings has select/insert/update policies, RLS on, lww_guard, pull index', async () => {
  // pg_policies → ['budget_settings_insert', 'budget_settings_select', 'budget_settings_update']; an older updated_at upsert keeps the newer value
});
test('0003 can be applied twice', async () => { await db.exec(MIGRATION_3); });
```
The loops `every table has RLS enabled and no delete policy` and `client roles get only the explicit grants` cover `public.budget_settings` too.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/data/sql.test.ts`
Expected: FAIL, ENOENT for `0003_budget_settings.sql`.

- [ ] **Step 3: Write `supabase/migrations/0003_budget_settings.sql`**

The 0002 shape exactly: `create table if not exists public.budget_settings (id uuid primary key, budget_id uuid not null references public.budgets(id), updated_at timestamptz not null, deleted boolean not null default false, server_updated_at timestamptz not null default now(), key text not null, value text not null)`; drop-then-create `lww_guard` and `set_server_updated_at` triggers; `create index if not exists budget_settings_pull_idx on public.budget_settings (budget_id, server_updated_at)`; RLS on; drop-then-create `budget_settings_select`/`_insert`/`_update` with the `budget_members` expression; `revoke all … from anon, authenticated;` `grant select, insert, update … to authenticated;`.

- [ ] **Step 4: Run the SQL tests**

Run: `npx jest tests/data/sql.test.ts`
Expected: PASS.

- [ ] **Step 5: Apply 0003 to the live project and verify**

The session proxy injects the Management API token for `api.supabase.com`.
```bash
python3 -c 'import json,sys; print(json.dumps({"query": sys.stdin.read()}))' < supabase/migrations/0003_budget_settings.sql \
 | curl -sS -X POST https://api.supabase.com/v1/projects/xhnszdngbsjbizfraphr/database/query \
   -H 'Authorization: Bearer proxy-injected' -H 'Content-Type: application/json' -d @-
```
Expected: `[]`.
```bash
curl -sS -X POST https://api.supabase.com/v1/projects/xhnszdngbsjbizfraphr/database/query \
  -H 'Authorization: Bearer proxy-injected' -H 'Content-Type: application/json' \
  -d '{"query": "select policyname, cmd from pg_policies where schemaname = '\''public'\'' and tablename = '\''budget_settings'\'' union all select '\''rls:'\'' || relrowsecurity::text, null from pg_class where oid = '\''public.budget_settings'\''::regclass"}'
```
Expected: `budget_settings_insert` INSERT, `budget_settings_select` SELECT, `budget_settings_update` UPDATE, `rls:true`.
```bash
curl -sS -X POST https://api.supabase.com/v1/projects/xhnszdngbsjbizfraphr/database/query \
  -H 'Authorization: Bearer proxy-injected' -H 'Content-Type: application/json' \
  -d '{"query": "do $$ declare b uuid := gen_random_uuid(); n int; begin insert into public.budgets (id, budget_id, updated_at, name) values (b, b, now(), '\''rls-check'\''); insert into public.budget_settings (id, budget_id, updated_at, key, value) values (gen_random_uuid(), b, now(), '\''k'\'', '\''1'\''); perform set_config('\''request.jwt.claim.sub'\'', gen_random_uuid()::text, true); execute '\''set local role authenticated'\''; select count(*) into n from public.budget_settings; raise exception '\''rls-check visible=%'\'', n; end $$;"}'
```
Expected: an error containing `rls-check visible=0`. Anything else: stop and fix 0003.

- [ ] **Step 6: Write the failing repository, service, sync and export tests**

`tests/domain/budgetSettings.test.ts`:
```ts
test('ids are deterministic per budget and key', () => {
  expect(budgetSettingId('b1', 'k')).toBe(budgetSettingId('b1', 'k'));
  expect(budgetSettingId('b1', 'k')).not.toBe(budgetSettingId('b2', 'k'));
  expect(billSettingKey('month|IQD|p:pE')).toBe('bill-dismissed:month|IQD|p:pE');
});
test('dismissedBillKeys keeps live prefixed rows with value 1', () => {
  // rows: 'bill-dismissed:a' '1'; 'bill-dismissed:b' '0'; 'other' '1'; 'bill-dismissed:c' '1' deleted
  expect(dismissedBillKeys(rows)).toEqual(new Set(['a']));
});
```
`tests/support/repositoryContract.ts`: `budget_settings round-trips with a caller-chosen id` (upsert `{ id: budgetSettingId('b', 'k'), key: 'k', value: '1' }`, `get` equals it; a second upsert with value `'2'` keeps one row).
`tests/data/services.test.ts`: `dismissBill uses a deterministic id per budget and key`: `dismissBill('month|IQD|p:pE')` twice → `list('budget_settings')` has 1 row with `key: 'bill-dismissed:month|IQD|p:pE'`, `value: '1'`, `id: budgetSettingId(row.budgetId, row.key)`; a second key adds a second row.
`tests/data/sync.test.ts`: `SYNC_ORDER ends with budget_settings` and a pushed/pulled `budget_settings` row round-trips like `rates`.
`tests/platform/export.test.ts`: `expect(EXPORT_TABLES).toContain('budget_settings')`.

- [ ] **Step 7: Run to verify they fail**

Run: `npx jest tests/domain/budgetSettings.test.ts tests/data tests/support tests/platform/export.test.ts`
Expected: FAIL (`budget_settings` unknown, `dismissBill` not a function).

- [ ] **Step 8: Schema and generated SQLite migration**

In `src/data/schema.ts` add `budgetSettings = sqliteTable('budget_settings', { ...base, key: text('key').notNull(), value: text('value').notNull() })` and register it in `tables`; extend `TableName`, `ALL_TABLES`, `SYNC_ORDER`, `EXPORT_TABLES`.
Run: `npx drizzle-kit generate --name budget_settings`
Expected: `drizzle/0002_budget_settings.sql` containing ``CREATE TABLE `budget_settings` ``, and `drizzle/migrations.js` importing `m0002`.

- [ ] **Step 9: Implement the services** in `src/data/services.ts`: `setBudgetSetting` reads the budget id from the Ready to Assign category's `budgetId` (as `importServices`) and upserts `{ id: budgetSettingId(budgetId, key), key, value }`; `dismissBill(k)` = `setBudgetSetting(billSettingKey(k), '1')`.

- [ ] **Step 10: Run the data tests and the full suite**

Run: `npx jest && npm run typecheck`
Expected: all PASS.

- [ ] **Step 11: Commit**

```bash
git add src/domain/types.ts src/domain/budgetSettings.ts src/data src/platform/export.ts supabase/migrations/0003_budget_settings.sql drizzle tests/domain/budgetSettings.test.ts tests/data tests/support tests/platform
git commit -m "feat(data): synced budget_settings table (Supabase 0003) and bill dismissals"
```

---

### Task 4: Suggestion card on Plan and Schedule it

**Files:**
- Create: `src/features/plan/BillSuggestions.tsx`
- Modify: `src/features/plan/PlanScreen.tsx`, `app/add.tsx`, `src/features/transactions/QuickAdd.tsx`, `src/features/transactions/EntryForm.tsx`
- Test: `tests/features/billSuggestions.test.tsx` (create), `tests/features/quickAdd.test.tsx`

**Interfaces:**
- Consumes: Task 1 `detectBills`, `BillSuggestion`; Task 3 `dismissedBillKeys`, `services.dismissBill`, `BudgetSetting`; `ruleLabel`, `dateLabel`, `moneyLabel`, `Button` (`variant="chip"`).
- Produces:
  - `BillSuggestions()` (no props; `testID="bill-suggestions"`; each row `testID="bill-{id}"`)
  - `billLine(s: BillSuggestion, now?: string): string` (exported for tests)
  - `QuickAdd` prop `repeat?: 'week' | 'month' | 'year'`; `app/add.tsx` reads param `repeat`
  - `FormCommon` gains `repeatPreset: boolean` (shows the caption)

- [ ] **Step 1: Write the failing UI tests**

`tests/features/billSuggestions.test.tsx` mounts `PlanScreen` like `tests/features/plan.test.tsx` (`mount`, `expo-router` mocked with `mockPush`). `T = today()`. Seed: account `Cash` (IQD, start 0); expenses payee `Earthlink`, −35,000, a category, on `shiftDays(T, −14)`, `shiftDays(T, −7)` and `T`.
```ts
test('shows a weekly suggestion with amount, rhythm and next date', async () => {
  expect(within(screen.getByTestId('bill-suggestions')).getByText('LOOKS LIKE A REGULAR BILL')).toBeTruthy();
  expect(screen.getByText(`IQD 35,000 · Every week · next ${dateLabel(shiftDays(T, 7))}`)).toBeTruthy();
});
test('Schedule it opens the newest row with Repeat preset', async () => {
  fireEvent.press(screen.getByRole('button', { name: 'Schedule Earthlink' }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: newestId, repeat: 'week' } });
});
test('Not a bill hides it and stores a synced dismissal', async () => {
  fireEvent.press(screen.getByRole('button', { name: 'Not a bill: Earthlink' }));
  await waitFor(() => expect(screen.queryByTestId('bill-suggestions')).toBeNull());
  expect(await repo.list('budget_settings')).toEqual([expect.objectContaining({ key: 'bill-dismissed:week|IQD|p:' + earthlinkId, value: '1' })]);
});
test('at most 3 show; dismissing one brings the 4th', async () => {
  // four weekly payees A–D (−1,000 each, same three dates; names sort A < B < C < D)
  expect(screen.getAllByRole('button', { name: /^Schedule / })).toHaveLength(3);
  fireEvent.press(screen.getByRole('button', { name: 'Not a bill: A' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Schedule D' })).toBeTruthy());
});
test('billLine for USD shows the IQD estimate', () => {
  expect(billLine({ ...usdSuggestion, typicalAmount: 1_549, typicalIqd: 20_292, currency: 'USD', nextDate: '2027-01-12' }, '2026-12-21'))
    .toBe('USD 15.49 (≈ IQD 20,292) · Every month · next 12 Jan 2027');
});
```
`tests/features/quickAdd.test.tsx`:
```ts
test('Schedule it links the newest row and enters nothing new', async () => {
  // an expense on shiftDays(T, -1), payee Earthlink, −35,000; render QuickAdd with { id, repeat: 'month' }
  expect(screen.getByText('Save to schedule this bill. This transaction becomes the first one.')).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Repeat, Every month/ })).toBeTruthy();
  // press Save
  const [s] = await repo.list<ScheduledTransaction>('scheduled_transactions');
  expect(s).toMatchObject({ startDate: shiftDays(T, -1), enteredCount: 1, amount: -35_000, rule: { freq: 'month', every: 1 } });
  expect((await repo.get<Transaction>('transactions', id))!.scheduleId).toBe(s.id);
  expect(await repo.list('transactions')).toHaveLength(txCountBefore);
});
test('repeat param is ignored for a row that already has a schedule', async () => { /* no caption; the Edit schedule row shows */ });
```
(Use the Repeat row's actual accessible name from `RepeatRows`; adjust the regex to it.)

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/features/billSuggestions.test.tsx tests/features/quickAdd.test.tsx`
Expected: FAIL (missing module, no caption).

- [ ] **Step 3: Implement**

- `BillSuggestions` per spec Rulings 13–18 and Decision 8; header styled like Coming up's; rows show the name and `billLine`; two chip buttons; `useAction` for dismiss errors (shown in `theme.color.overFg`, like Coming up).
- `PlanScreen`: render `<BillSuggestions />` right after `<ComingUp … />`.
- `app/add.tsx` passes `repeat` when it is one of `week|month|year`. `QuickAdd` initialises `repeat` state to `{ rule: { freq, every: 1 }, ends: { kind: 'never' }, remind: null }` when `edit` exists, has no `scheduleId` and is not a split; sets `repeatPreset`. `EntryForm` shows the caption (`formStyles.caption`) under the amount header when `common.repeatPreset && canRepeat`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/add.tsx src/features tests/features
git commit -m "feat(bills): Looks like a regular bill on Plan with Schedule it and Not a bill"
```

---

### Task 5: Review screen, Plan review card, Reports entry

**Files:**
- Create: `src/features/review/ReviewScreen.tsx`, `src/features/review/ReviewCard.tsx`, `src/features/review/useReviewCard.ts`, `app/review.tsx`
- Modify: `src/features/plan/PlanScreen.tsx`, `src/features/reports/ReportsScreen.tsx`
- Test: `tests/features/review.test.tsx` (create), `tests/features/reports/reportsScreen.test.tsx`

**Interfaces:**
- Consumes: Task 2 `monthReview`, `MonthReview`, `reviewCardMonth`, `firstBudgetMonth`; `useReportInput`, `useRows<Payee>`, `useTipStore`, `MonthSwitcher`, `ScreenHeader`, `monthLabel`, `formatMoney`, `dateLabel`.
- Produces:
  - `REVIEW_CARD_KEY = 'review.card'`
  - `useReviewCard(): { month: string | null; dismiss: () => void; markHandled: (month: string) => void }`
  - `ReviewCard()` (`testID="review-card"`), `ReviewScreen({ month }: { month?: string })`
  - testIDs: `review-summary`, `review-changes`, `review-overspent`, `review-biggest`, `review-new-payees`, `review-leftover`

- [ ] **Step 1: Write the failing UI tests**

`tests/features/review.test.tsx` mounts `ReviewScreen` with the provider stack of `tests/features/reports/reportsScreen.test.tsx` and `expo-router` mocked (`mockPush`). Seed: `Cash` IQD start 0; category `Groceries`; income +1,000,000 Ready to Assign on 2026-11-01; Groceries −250,000 payee `City Center` on 2026-11-12; Groceries −100,000 payee `Hiwa Market` on 2026-10-05; no assignments.
```ts
test('November: totals, changes, unplanned note, biggest, new payees, RTA', async () => {
  // render <ReviewScreen month="2026-11" />
  expect(screen.getByRole('header', { name: 'Your November 2026' })).toBeTruthy();
  expect(screen.getByTestId('review-summary')).toHaveTextContent(/Income.*IQD 1,000,000.*Spending.*IQD 250,000.*Net.*IQD \+750,000/);
  expect(screen.getByTestId('review-changes')).toHaveTextContent(/Changes vs October 2026.*Groceries.*IQD \+150,000 · \+150%/);
  expect(screen.getByText('No category went down.')).toBeTruthy();
  expect(screen.getByText('Nothing was assigned in November 2026, so there is no plan to compare against.')).toBeTruthy();
  expect(screen.getByTestId('review-new-payees')).toHaveTextContent('City Center');
  expect(screen.getByText('Left unassigned at the end of November 2026: IQD 900,000')).toBeTruthy();
  expect(screen.getByText('Ready to Assign now: IQD 650,000')).toBeTruthy();
});
test('Assign it goes to Plan; a biggest expense opens the row', async () => {
  fireEvent.press(screen.getByRole('button', { name: 'Assign it' }));
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/plan');
  fireEvent.press(screen.getByRole('button', { name: /^City Center, IQD 250,000, 12 Nov 2026/ }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: cityCenterTxId } });
});
test('month picker stays within the data and the current month', async () => {
  // month="2026-10": 'Previous month' does nothing (first month); 'Next month' → 'Your November 2026'
});
test('an empty month says so', async () => {
  // <ReviewScreen month="2026-09" /> (a param outside the picker range is shown as given)
  expect(screen.getByText('Nothing was recorded in September 2026.')).toBeTruthy();
  expect(screen.queryByTestId('review-summary')).toBeNull();
});
test('opening last month marks the card handled', async () => {
  // month = addMonths(today().slice(0, 7), -1) → tipStore.get('review.card') resolves to that month
});
test('ReviewCard: shows in days 1–7, Open pushes /review, ✕ hides it', async () => {
  // jest.useFakeTimers({ now: new Date(2026, 11, 3, 10) }) with the seed above; render <ReviewCard />
  expect(screen.getByTestId('review-card')).toHaveTextContent(/Your November 2026.*See how November 2026 went\./);
  fireEvent.press(screen.getByRole('button', { name: 'Open your November 2026 review' }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/review', params: { month: '2026-11' } });
  fireEvent.press(screen.getByRole('button', { name: 'Dismiss the November 2026 review' }));
  await waitFor(() => expect(screen.queryByTestId('review-card')).toBeNull());
  // on 2026-12-08 it does not render
});
```
`tests/features/reports/reportsScreen.test.tsx`: `Monthly review opens /review` (press the `Monthly review` button → `mockPush('/review')`).

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/features/review.test.tsx tests/features/reports/reportsScreen.test.tsx`
Expected: FAIL (missing modules).

- [ ] **Step 3: Implement** per spec Rulings 19–30 and Decision 7. Sections are cards like the Reports cards (`theme.color.surface`, `theme.radius.md`). Changes rows read `{name}` + `{formatMoney(change, 'IQD', { withCode: true, signDisplay: 'always' })} · {pct === null ? 'new' : (pct > 0 ? '+' : '−') + |pct| + '%'}`. Biggest rows are buttons labelled `{label}, IQD {amount}, {dateLabel(date)}`, with `USD 100.00 · ` before the IQD amount for foreign rows. `app/review.tsx` wraps `ReviewScreen` in `DataGate` and passes `month` when it matches `^\d{4}-\d{2}$`. `PlanScreen` renders `<ReviewCard />` first in the list header. Reports adds the `Monthly review` row under the chips.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/review.tsx src/features tests/features
git commit -m "feat(review): Your month review screen, Plan card and Reports entry"
```

---

### Task 6: Web smoke test and roadmap

**Files:**
- Create: `tests/e2e/bills-review.spec.ts`, `tests/fixtures/moneylover/e2e-bills.csv`
- Modify: `docs/superpowers/roadmap.md`

**Interfaces:**
- Consumes: everything above; `tests/e2e/helpers.ts` (`offline`, `onboard`); the Money Lover wizard as driven in `tests/e2e/search-export-import.spec.ts`.

- [ ] **Step 1: Write the fixture**

`e2e-bills.csv` (`;`, dmy, `.` thousands, wallet `Cash`, IQD), header `"Id";"Date";"Category";"Amount";"Currency";"Note";"Wallet";"With"`:
- `Internet` −35.000 with `Earthlink` on 05/09/2026, 05/10/2026, 05/11/2026
- `Salary` 1.000.000 on 01/10/2026 and 01/11/2026
- `Food & Beverage` −40.000 `Hiwa Market` on 15/10/2026; −90.000 `Hiwa Market` on 20/11/2026
- `Shopping` −120.000 `City Center` on 21/11/2026

- [ ] **Step 2: Write the smoke test**

Test `bill suggestion → schedule, and the month review` (both projects; on desktop use the side nav as `scheduled.spec.ts` does):
1. `await page.clock.setFixedTime(new Date('2026-12-03T10:00:00'))` before `page.goto('/')`; `offline`; `onboard`.
2. Import the fixture: expect `8 rows read · 8 to import`; on the wallets step turn off the `Keep my current balances` switch; Continue, Continue, `Import 8 transactions`; expect `Imported 8 transactions (0 bad rows skipped, 0 already imported).`; `Done`.
3. Plan: `bill-suggestions` contains `Earthlink` and `IQD 35,000 · Every month · next 5 Dec 2026`. Press `Schedule Earthlink`; expect the caption; press `Save`.
4. Back on Plan: `coming-up` has a button matching `/^Earthlink, .*, 5 Dec 2026, /`; `bill-suggestions` is hidden.
5. Accounts → `Search transactions` → fill `35,000` → `search-summary` is `3 transactions · net IQD −105,000` (no duplicate).
6. Plan: `review-card` has `Your November 2026`; press `Open your November 2026 review`; URL matches `/review`; the summary has `IQD 1,000,000`, `IQD 245,000` and `IQD +755,000`; changes show `new` and `+125%`; the unplanned note for `November 2026` shows; `review-biggest` lists `City Center` first; `review-new-payees` has `City Center`; `Left unassigned at the end of November 2026: IQD 1,890,000`; `Ready to Assign now: IQD 1,645,000`.
7. Press `Assign it`: URL matches `/plan$`; `review-card` is gone. No page errors.

- [ ] **Step 3: Run it**

Run: `npx playwright test tests/e2e/bills-review.spec.ts --trace off`
Expected: 2 passed.

- [ ] **Step 4: Run the full suite**

Run: `npx jest && npm run typecheck && npx playwright test --trace off`
Expected: all pass.

- [ ] **Step 5: Update the roadmap**

Under Done add `4c Regular-bill detection (Schedule it / Not a bill, synced via budget_settings) + Your month review.`; remove item 1 from "Next"; add parked minors: `4c: Not a bill has no undo UI; two same-rhythm series of one payee are dismissed together; review uses booked IQD (USD history at the import-time rate).`

- [ ] **Step 6: Commit**

```bash
git add tests/e2e/bills-review.spec.ts tests/fixtures/moneylover/e2e-bills.csv docs/superpowers/roadmap.md
git commit -m "test(e2e): bill suggestion to schedule and the month review on web; roadmap"
```
