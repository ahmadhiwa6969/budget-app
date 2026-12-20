# Stage 4b Search, Payee Report, CSV Export and Money Lover Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fast global transaction search with filters and a net IQD total; a Spending-by-payee card on Reports; a spreadsheet CSV export (all, or the search results); and a safe, re-runnable import of Money Lover CSV exports.

**Architecture:** Search runs in memory over the tables the app already loads (`useLedger` + `useRows`). A pure `src/domain/search.ts` builds a memoised per-row key once per data change and filters per keystroke. The payee report is a sibling of `spendingReport` in `src/domain/reports.ts`. CSV export is one pure builder in `src/platform/export.ts` used by both entry points. The import is split in three:
- a pure parser (`textDecode.ts`, `csv.ts`, `moneyLover.ts`);
- a pure planner (`importPlan.ts`: deterministic UUIDv5 ids, transfer pairs, balance adjustments);
- a thin service (`importServices.ts`) that creates the mapped accounts, categories and payees, skips ids that already exist through the new `Repository.existingIds`, and writes in 500-row `upsertMany` chunks: all inside one `repo.transaction` on SQLite, resumable on the web.

**Tech Stack:** Expo SDK 58, RN 0.88, expo-router, TypeScript strict, Drizzle (expo-sqlite / better-sqlite3 in tests) + Supabase PostgREST, jest-expo + RNTL 14, Playwright 1.63 (web export with `EXPO_PUBLIC_FAKE_REPO=1`), `expo-file-system` + `expo-sharing` (present), `expo-document-picker` (new).

**Spec:** `docs/superpowers/specs/2026-12-20-search-export-import-design.md`

## Global Constraints

- Branch `feat/stage4b-search` from `main`. The only new dependency is `expo-document-picker`, installed with `npx expo install expo-document-picker`. It is native, so it needs the next GitHub Actions APK (`.github/workflows/android-apk.yml`). Jest and web must not load it: import it only from `src/platform/pickFile.ts`, behind `await import(...)`.
- No Supabase migration and no SQLite migration (spec Ruling 41).
- Theme tokens only (`theme.color.*`, `theme.font.*`, `theme.space()`, `theme.radius.*`); no hex literals in `src/features`. Every Pressable, Chip, Switch and TextInput has an `accessibilityLabel` (or a visible label as its accessible name) and a role.
- Money is integer minor units. Display uses `formatMoney` (U+2212 minus); CSV uses an ASCII `-` (Ruling 14).
- Search route `/search` (`app/search.tsx`), params `payee`, `from`, `to`. Import route `/settings/import` (`app/settings/import.tsx`). Both are wrapped in `DataGate`.
- Copy (exact):
  - `Search transactions` (Accounts icon label), `Search` (More row), `Search payee, memo, category, account or amount` (input placeholder and label)
  - `No transactions match.`, `{n} transactions · net {IQD …}` (`1 transaction` when n = 1)
  - `Export these results`, `Export all transactions as CSV`
  - `Spending by payee`, `Without a payee: {IQD …}`, `Tap a payee to see its transactions`
  - `Import from Money Lover`, `Keep my current balances`, `Balance adjustment before import`
  - `This file is too big to import (over 10 MB).`, `This doesn't look like a Money Lover export: it has no Date or Amount column.`
  - `Imported {n} transactions ({b} bad rows skipped, {e} already imported).`
  - `Import stopped after {done} of {total} rows. Run the import again with the same file to finish — nothing will be duplicated.`
- Date presets and labels, in order: `All time` · `This month` · `Last month` · `Last 3 months` · `This year` · `Custom`. Types: `Expense` · `Income` · `Transfer`. Plus the `Needs approval` chip.
- CSV header (exact): `Date,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved`. It is preceded by a BOM `\uFEFF`, uses CRLF line ends and ends with a trailing CRLF.
- `IMPORT_NAMESPACE = '9b2f7c4e-1d3a-4e8b-a6f0-5c7d2e9b1a43'`. Import chunk size **500**; file size cap **10 MB**; payee report top **10**; search debounce **150 ms**; device key `search.filters`.

## Decisions (ambiguities resolved here, beyond the spec's rulings)

1. **Search data**: `SearchScreen` reads `useLedger()` plus `useRows('category_groups')` and `useRows('subtransactions')`. `buildSearchIndex` runs in a `useMemo` on those arrays (identity changes only when a table reloads), never per keystroke.
2. **Hit order**: date desc, then `time` desc (null last), then id desc. Day headers use `dateLabel`.
3. **Rows shown** come from `registerItems(ledger, { rows: hits.map(h => h.tx) })` reordered to the hit order, so labels, badges and the `Scheduled` tag match the register.
4. **Ready to Assign in CSV**: `Category` reads `Ready to Assign` and `Category group` is empty (the System group is an implementation detail).
5. **Search export with a category filter** writes only the matching split parts (`SearchHit.parts`), in line with the net total.
6. **The payee card** gets `payees` as a separate argument (`spendingByPayee(input, payees, from, to)`), so `ReportInput` and its fixtures stay unchanged. `BudgetLine` gains `payeeId: string | null` (from the parent transaction).
7. **Import setup is idempotent by name**:
   - `Imported` group: found case-insensitively, else created with `createGroup`.
   - New categories: `createCategory({ groupId, name })`, unless a live category of that name already exists in `Imported`.
   - New accounts: `createAccount({ name, type, currency, startingBalance: 0 })`, unless an open account with the same normalised name and currency already exists (a re-run that kept a stale `kind: 'new'` mapping). In that case, reuse it.
   - Payees: one `list('payees')`, then one `upsertMany` of the missing names.
   These run before the row write and outside its transaction.
8. **"Accounts with other data"**: a target account has other data when it has any live transaction (except revaluation) whose id is not in this file's full id set. This is computed from one `repo.list('transactions')`.
9. **`existingIds` on Supabase** queries `select('id').eq('budget_id', budgetId).in('id', chunk)` in chunks of **200** ids, with no `deleted` filter.
10. **Progress** is reported as `(written, total)` after each chunk, where `total` is the number of rows to write (adjustments included). On SQLite and in memory all chunks run inside one `repo.transaction`. `runImport` takes `opts.chunkSize` (default 500) so tests can use 2.
11. **New-account type**: `cash` when the normalised wallet name contains `cash` or `نقد`, else `wallet`. The user can change the type later in account settings.
12. **Wallets step blocks** with the rate message when any wallet's currency ≠ IQD and `effectiveRate(currency, rates)` is null.
13. **Search `Custom` from Reports**: `from`/`to` params set `date: 'custom'` for that visit only. Params never overwrite the remembered filters; changing any filter afterwards saves the full current filter set, without the payee.

## Review Focus

1. **The owner's real file in an unexpected locale**: `;`, `dd/MM/yyyy`, `.` thousands, a BOM, Arabic notes and quoted multi-line notes. It must parse with the date order decided per file. Owner: Task 4 fixture tests `semicolon-dmy` and `comma-mdy-usd`.
2. **Re-import after edits**: the same file, or a later overlapping export, after the user edited one imported row and deleted another. Expect no duplicates, no resurrection, no overwrite and no second adjustment for the same file. Owner: Task 5 tests `re-running the same file writes nothing` and `an edited or deleted imported row stays edited or deleted after re-import`.
3. **Interrupted web import**: a chunk fails part-way on a non-atomic store, and the import is run again. Final balances are right, with exactly one adjustment per pre-existing account. Owner: Task 5 test `a failed non-atomic import finishes on re-run with one adjustment`.
4. **20k rows**: the search key is built once per data change, and a query over 20,000 rows stays well inside a frame budget. Owner: Task 1 test `searches 20,000 rows quickly` and Task 2 test `typing does not rebuild the index`.
5. **Transfers**: a transfer must show once in search, both legs must appear in export-all, an "all accounts" net total must not count transfers, and a one-sided account filter must count the visible leg. Owner: Task 1 account-filter tests and Task 3 `export-all writes both transfer legs`.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/domain/search.ts` (create) | filters type, text normalisation, date bounds, index, `searchTransactions` |
| `src/domain/budget.ts` (modify) | `BudgetLine.payeeId` |
| `src/domain/reports.ts` (modify) | `spendingByPayee` |
| `src/features/search/SearchScreen.tsx`, `FilterBar.tsx`, `FilterSheets.tsx`, `useSearchFilters.ts` (create); `app/search.tsx` (create) | Search UI, remembered filters |
| `src/features/accounts/AccountsScreen.tsx`, `src/features/settings/MoreScreen.tsx` (modify) | entry points |
| `src/features/reports/PayeeCard.tsx` (create), `ReportsScreen.tsx` (modify) | payee card |
| `src/domain/csv.ts` (create) | `csvField`, `detectSeparator`, `parseCsv` |
| `src/platform/export.ts`, `src/features/settings/ExportScreen.tsx` (modify) | new CSV format, `transactionsCsv` |
| `src/domain/textDecode.ts`, `src/domain/moneyLover.ts` (create) | decoding, Money Lover parsing, transfer pairing |
| `src/domain/importPlan.ts` (create) | ids, mapping suggestions, `buildImportPlan` |
| `src/data/repository.ts`, `sqliteRepository.ts`, `memoryRepository.ts`, `supabaseRepository.ts` (modify) | `existingIds` |
| `src/data/importServices.ts` (create), `src/data/services.ts` (modify) | `runImport` |
| `src/platform/pickFile.ts`, `pickFile.web.ts` (create) | file picking |
| `src/features/import/ImportScreen.tsx`, `WalletStep.tsx`, `CategoryStep.tsx` (create); `app/settings/import.tsx` (create) | import UI |
| tests: `tests/domain/search.test.ts`, `tests/domain/csv.test.ts`, `tests/domain/moneyLover.test.ts`, `tests/domain/importPlan.test.ts`, `tests/data/importServices.test.ts`, `tests/features/search.test.tsx`, `tests/features/import.test.tsx`, `tests/e2e/search-export-import.spec.ts`, `tests/fixtures/moneylover/*.csv` (create); `tests/domain/reports.test.ts`, `tests/platform/export.test.ts`, `tests/support/repositoryContract.ts`, `tests/data/supabaseRepository.test.ts`, `tests/features/reports/cards.test.tsx`, `tests/features/settings.test.tsx`, `tests/features/accounts.test.tsx` (modify) | tests |

---

### Task 1: Search and payee-report domain

**Files:**
- Create: `src/domain/search.ts`
- Modify: `src/domain/budget.ts`, `src/domain/reports.ts`
- Test: `tests/domain/search.test.ts`, `tests/domain/reports.test.ts`

**Interfaces:**
- Consumes: `Transaction`, `Subtransaction`, `Account`, `Category`, `CategoryGroup`, `Payee` (types.ts); `addMonths`, `periodRange` (reports.ts); `forEachBudgetLine` (budget.ts).
- Produces (in `src/domain/search.ts`):
  - `type DatePreset = 'all' | 'this_month' | 'last_month' | '3m' | 'this_year' | 'custom'`
  - `const DATE_PRESETS: { key: DatePreset; label: string }[]` (labels per Global Constraints)
  - `type TxType = 'expense' | 'income' | 'transfer'`
  - `type CategoryFilter = { kind: 'category' | 'group'; id: string }`
  - `type SearchFilters = { date: DatePreset; from: string | null; to: string | null; accountIds: string[]; category: CategoryFilter | null; type: TxType | null; needsApproval: boolean; payeeId: string | null }`
  - `const EMPTY_FILTERS: SearchFilters` (date `'all'`, nulls, `[]`, `false`)
  - `normaliseText(s: string): string` (Ruling 2: lowercase; strip U+064B–U+0652 and U+0640; أإآ→ا, ة→ه, ى/ی→ي, ک→ك; Arabic-Indic and Persian digits → ASCII; collapse whitespace)
  - `numericToken(token: string): { minorFor(decimals: number): number | null } | null` (`25,000`, `٢٥٠٠٠`, `12.5`; null for non-numbers)
  - `dateBounds(f: SearchFilters, today: string): { from: string | null; to: string | null }` (inclusive YYYY-MM-DD)
  - `type SearchData = { accounts: Account[]; categories: Category[]; groups: CategoryGroup[]; payees: Payee[]; transactions: Transaction[]; subtransactions: Subtransaction[] }`
  - `type SearchIndex` (opaque: entries with tx, normalised key, currency decimals, parts, peer)
  - `buildSearchIndex(data: SearchData): SearchIndex`
  - `type SearchHit = { tx: Transaction; countedIqd: number; parts: Subtransaction[] | null }`
  - `searchTransactions(index: SearchIndex, query: string, filters: SearchFilters, today: string): { hits: SearchHit[]; count: number; netIqd: number }`
- Produces (in `src/domain/budget.ts`): `BudgetLine.payeeId: string | null`
- Produces (in `src/domain/reports.ts`): `type PayeeSpending = { payeeId: string; name: string; amount: number }` and `spendingByPayee(input: ReportInput, payees: Payee[], from: string, to: string, limit?: number /* 10 */): { payees: PayeeSpending[]; noPayee: number }` (from/to are `YYYY-MM` months, like `spendingReport`)

- [ ] **Step 1: Write the failing search tests**

`tests/domain/search.test.ts`, fixture `D: SearchData` (base fields from `tests/support/reportFixtures.ts` `base`):
- accounts: `a1` Cash IQD, `a2` FIB IQD, `a3` Dollars USD
- groups: `gE` Everyday, `gB` Bills, `gS` System
- categories: `cG` Groceries (gE), `cF` Fuel (gE), `cR` Rent (gB), `rta` (gS, systemKey `rta`)
- payees: `p1` `Hiwa Market`, `p2` `مطعم الأصدقاء`
- transactions:
  - `t1` 2026-12-18, a1, −25,000, cG, p1, name `weekly shop`
  - `t2` 2026-12-19, a2, −400,000, cR, `approved: false`
  - `t3` 2026-12-10, a3, −1,250 (USD 12.50), amountIqd −16,375, rateMilli 1,310,000, cF, p2
  - `t4` 2026-11-30, a1, +1,000,000, rta, name `Salary`
  - `t5`/`t6` transfer 2026-12-15: `t5` a2 −50,000, peer `t6`, transferAccountId a1; `t6` a1 +50,000, peer `t5`, transferAccountId a2
  - `t7` 2026-12-05, a1, split −30,000, subs `s1` cG −20,000 name `veg` and `s2` cF −10,000
  - `t8` 2026-12-01, a3, revaluation, amount 0, amountIqd 500
  - `t9` deleted, 2026-12-17, a1, −99

`TODAY = '2026-12-20'`, `ids = (r) => r.hits.map((h) => h.tx.id)`, `idx = buildSearchIndex(D)`.
```ts
test('no query, no filters: newest first, transfer once, revaluation and deleted out', () => {
  const r = searchTransactions(idx, '', EMPTY_FILTERS, TODAY);
  expect(ids(r)).toEqual(['t2', 't1', 't5', 't3', 't7', 't4']);
  expect(r.count).toBe(6);
  expect(r.netIqd).toBe(528_625);
});
test('amount tokens match the exact absolute amount', () => {
  for (const q of ['25000', '25,000', '٢٥٠٠٠']) expect(ids(searchTransactions(idx, q, EMPTY_FILTERS, TODAY))).toEqual(['t1']);
  expect(ids(searchTransactions(idx, '12.5', EMPTY_FILTERS, TODAY))).toEqual(['t3']);
  expect(ids(searchTransactions(idx, '2500', EMPTY_FILTERS, TODAY))).toEqual([]);
});
test('text matches payee, memo, category, group, account and split parts', () => {
  const q = (s: string) => ids(searchTransactions(idx, s, EMPTY_FILTERS, TODAY));
  expect(q('hiwa')).toEqual(['t1']);
  expect(q('WEEKLY')).toEqual(['t1']);
  expect(q('rent')).toEqual(['t2']);
  expect(q('everyday')).toEqual(['t1', 't3', 't7']);
  expect(q('dollars')).toEqual(['t3']);
  expect(q('veg')).toEqual(['t7']);
  expect(q('fib')).toEqual(['t2', 't5']);
});
test('Arabic normalisation and AND tokens', () => {
  const q = (s: string) => ids(searchTransactions(idx, s, EMPTY_FILTERS, TODAY));
  expect(q('مطعم الاصدقاء')).toEqual(['t3']);
  expect(q('hiwa shop')).toEqual(['t1']);
  expect(q('hiwa rent')).toEqual([]);
});
test('date presets', () => {
  const f = (p: Partial<SearchFilters>) => searchTransactions(idx, '', { ...EMPTY_FILTERS, ...p }, TODAY);
  expect(f({ date: 'this_month' })).toMatchObject({ count: 5, netIqd: -471_375 });
  expect(ids(f({ date: 'last_month' }))).toEqual(['t4']);
  expect(ids(f({ date: 'custom', from: '2026-12-10', to: '2026-12-15' }))).toEqual(['t5', 't3']);
  expect(dateBounds({ ...EMPTY_FILTERS, date: '3m' }, TODAY)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
  expect(dateBounds({ ...EMPTY_FILTERS, date: 'this_year' }, TODAY)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  expect(dateBounds({ ...EMPTY_FILTERS, date: 'last_month' }, '2027-01-05')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
});
test('account filter: from-leg, to-leg, and transfers inside the selection count 0', () => {
  const f = (accountIds: string[]) => searchTransactions(idx, '', { ...EMPTY_FILTERS, accountIds }, TODAY);
  expect(f(['a2'])).toMatchObject({ netIqd: -450_000 });
  expect(ids(f(['a2']))).toEqual(['t2', 't5']);
  expect(ids(f(['a1']))).toEqual(['t1', 't6', 't7', 't4']);
  expect(f(['a1']).netIqd).toBe(995_000);
  expect(f(['a1', 'a2']).netIqd).toBe(545_000);
});
test('category and group filters; split counts matching parts only', () => {
  const fuel = searchTransactions(idx, '', { ...EMPTY_FILTERS, category: { kind: 'category', id: 'cF' } }, TODAY);
  expect(ids(fuel)).toEqual(['t3', 't7']);
  expect(fuel.hits[1].parts!.map((p) => p.id)).toEqual(['s2']);
  expect(fuel.netIqd).toBe(-26_375);
  expect(searchTransactions(idx, '', { ...EMPTY_FILTERS, category: { kind: 'group', id: 'gE' } }, TODAY).netIqd).toBe(-71_375);
});
test('type, needs approval and payee filters', () => {
  const f = (p: Partial<SearchFilters>) => ids(searchTransactions(idx, '', { ...EMPTY_FILTERS, ...p }, TODAY));
  expect(f({ type: 'expense' })).toEqual(['t2', 't1', 't3', 't7']);
  expect(f({ type: 'income' })).toEqual(['t4']);
  expect(f({ type: 'transfer' })).toEqual(['t5']);
  expect(f({ needsApproval: true })).toEqual(['t2']);
  expect(f({ payeeId: 'p1' })).toEqual(['t1']);
});
test('searches 20,000 rows quickly', () => {
  // D's accounts/categories with 20,000 generated normal rows: i = 0..19,999, account a1 (IQD),
  // amount −(i + 1) × 5, category [cG, cF, cR, cG][i % 4], date 2026-01-01 + (i % 300) days.
  // Only i = 4,999 has amount −25,000, and its category is cG (4,999 % 4 = 3).
  const t0 = Date.now();
  const big = buildSearchIndex({ ...D, transactions: rows20k, subtransactions: [] });
  const r = searchTransactions(big, 'groceries 25000', EMPTY_FILTERS, TODAY);
  expect(Date.now() - t0).toBeLessThan(400); // CI-safe ceiling; the target on a phone is < 16 ms per query
  expect(r.count).toBe(1);
});
```

- [ ] **Step 2: Write the failing payee-report test**

In `tests/domain/reports.test.ts` (fixtures from `tests/support/reportFixtures.ts`, plus a `payees` array and `tx({..., payee})`; extend the `tx` helper with an optional `payee` that sets `payeeId`, default null):
```ts
test('spendingByPayee: spending lines by payee, refunds net, Money owed and income out, top N', () => {
  // Dec 2026: p1 −25,000 Groceries and +5,000 refund Groceries; p2 −16,375 Fuel; no payee −400,000 Rent and
  // −30,000 split; p1 −7,000 in a Money owed category (excluded); p3 +1,000,000 to rta (income, excluded)
  const r = spendingByPayee(input, payees, '2026-12', '2026-12');
  expect(r.payees).toEqual([
    { payeeId: 'p1', name: 'Hiwa Market', amount: 20_000 },
    { payeeId: 'p2', name: 'مطعم الأصدقاء', amount: 16_375 },
  ]);
  expect(r.noPayee).toBe(430_000);
  expect(spendingByPayee(input, payees, '2026-12', '2026-12', 1).payees).toHaveLength(1);
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `npx jest tests/domain/search.test.ts tests/domain/reports.test.ts`
Expected: FAIL, "Cannot find module '../../src/domain/search'" and `spendingByPayee is not a function`.

- [ ] **Step 4: Implement**

`buildSearchIndex` precomputes one entry per shown transaction: the normalised key (payee, name, category and group names, account name, transfer peer account name, and parts' names, categories and groups), the account currency decimals, `parts`, and the peer leg. It uses Maps for lookups (no `find` inside loops). `searchTransactions` does one pass:
- date bounds by string compare;
- every token must match `key.includes(token)`, or for a numeric token `Math.abs(tx.amount) === numericToken.minorFor(decimals)`;
- then the filters, then a sort by Decision 2.

A transfer entry is its from-leg (amount < 0), carrying its to-leg. With an account filter that holds the to-account only, the to-leg is emitted instead. `countedIqd` follows spec Ruling 6. Ready to Assign's display name in the key comes from `categoryName`. `spendingByPayee` reuses `spendingLineFilter` and keys sums by `l.payeeId`. Ties are sorted by name.

- [ ] **Step 5: Run tests and typecheck**

Run: `npx jest tests/domain && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/domain tests/domain tests/support/reportFixtures.ts
git commit -m "feat(search): in-memory transaction search and spending by payee"
```

---

### Task 2: Search screen, entry points, remembered filters, payee card

**Files:**
- Create: `src/features/search/SearchScreen.tsx`, `src/features/search/FilterBar.tsx`, `src/features/search/FilterSheets.tsx`, `src/features/search/useSearchFilters.ts`, `app/search.tsx`, `src/features/reports/PayeeCard.tsx`
- Modify: `src/features/accounts/AccountsScreen.tsx`, `src/features/settings/MoreScreen.tsx`, `src/features/reports/ReportsScreen.tsx`
- Test: `tests/features/search.test.tsx` (create), `tests/features/reports/cards.test.tsx`, `tests/features/accounts.test.tsx`, `tests/features/settings.test.tsx`

**Interfaces:**
- Consumes: Task 1 (`SearchFilters`, `EMPTY_FILTERS`, `DATE_PRESETS`, `buildSearchIndex`, `searchTransactions`, `spendingByPayee`); `useLedger`, `useRows`, `registerItems`, `RegisterRow`, `editHref`, `useToggleCleared`, `DatePickerSheet`, `CategoryList`, `Chip`, `Sheet`, `useTipStore`, `dateLabel`, `periodRange`.
- Produces:
  - `SEARCH_FILTERS_KEY = 'search.filters'`
  - `useSearchFilters(initial?: Partial<SearchFilters>): { filters: SearchFilters; setFilters: (f: SearchFilters) => void; loaded: boolean }` (route-param overrides in `initial` are not saved until the user changes a filter; on save, `payeeId` is stripped)
  - `sanitizeFilters(raw: unknown, live: { accountIds: Set<string>; categoryIds: Set<string>; groupIds: Set<string> }): SearchFilters` (exported for tests; drops stale ids, falls back to `EMPTY_FILTERS` fields)
  - `SearchScreen()`; `searchHref(p: { payee?: string; from?: string; to?: string }): Href`
  - `PayeeCard({ input, payees, period }: { input: ReportInput; payees: Payee[]; period: Period })`
  - testIDs: `search-input`, `search-summary`, `search-results`, `filter-bar`, `payee-card`
  - (Task 3 adds the `Export these results` button; this task does not render it.)

- [ ] **Step 1: Write the failing UI tests**

`tests/features/search.test.tsx` mounts `SearchScreen` like `tests/features/reports/reportsScreen.test.tsx` (`SessionProvider` + `DataProvider` + memory budget through `testDeviceDb`, with `expo-router` mocked as in `tests/features/accounts.test.tsx`, and `useLocalSearchParams` mocked to return the params under test). Seed: `Cash` (IQD, start 0), an expense `−25,000` Groceries payee `Hiwa Market` dated today, and `−400,000` Rent with memo `December` dated today.
```ts
test('lists results newest first with a count and net', async () => {
  expect(screen.getByTestId('search-summary')).toHaveTextContent('2 transactions · net IQD −425,000');
});
test('typing filters after the debounce and amounts with commas match', async () => {
  jest.useFakeTimers();
  fireEvent.changeText(screen.getByLabelText('Search payee, memo, category, account or amount'), '25,000');
  act(() => jest.advanceTimersByTime(150));
  expect(screen.getByTestId('search-summary')).toHaveTextContent('1 transaction · net IQD −25,000');
});
test('no matches shows the empty line', async () => { /* query 'zzz' → getByText('No transactions match.') */ });
test('tapping a row opens the edit flow', async () => {
  fireEvent.press(screen.getByRole('button', { name: /^Hiwa Market/ }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: expect.any(String) } });
});
test('filters are remembered across mounts; query text is not', async () => {
  // press Chip 'This month', press Chip 'Expense'; unmount; remount
  expect(screen.getByRole('button', { name: 'This month' })).toBeSelected();
  expect(screen.getByRole('button', { name: 'Expense' })).toBeSelected();
  expect(screen.getByLabelText('Search payee, memo, category, account or amount')).toHaveDisplayValue('');
});
test('route params set a payee chip and custom dates without saving them', async () => {
  // params { payee: <Hiwa id>, from: '<this month>-01', to: '<this month>-31' }
  expect(screen.getByRole('button', { name: 'Remove payee filter Hiwa Market' })).toBeTruthy();
  expect(screen.getByTestId('search-summary')).toHaveTextContent('1 transaction');
  // tipStore.get('search.filters') stays null until a chip is pressed
});
test('typing does not rebuild the index', async () => {
  // jest.spyOn(searchModule, 'buildSearchIndex'); type three characters, advance timers → called once in total since mount
});
test('sanitizeFilters drops stale account and category ids', () => {
  expect(sanitizeFilters({ date: 'this_month', accountIds: ['gone', 'a1'], category: { kind: 'category', id: 'gone' } }, { accountIds: new Set(['a1']), categoryIds: new Set(), groupIds: new Set() }))
    .toEqual({ ...EMPTY_FILTERS, date: 'this_month', accountIds: ['a1'] });
  expect(sanitizeFilters('junk', { accountIds: new Set(), categoryIds: new Set(), groupIds: new Set() })).toEqual(EMPTY_FILTERS);
});
```
`tests/features/accounts.test.tsx`: `search icon opens /search`. Pressing the `Search transactions` button calls `mockPush` with `'/search'`.
`tests/features/settings.test.tsx`: More has a `Search` row that pushes `/search`.
`tests/features/reports/cards.test.tsx`:
```ts
test('PayeeCard lists top payees and opens Search for a payee and period', () => {
  // input with p1 20,000 and p2 16,375 in this month; period 'this_month'
  expect(screen.getByTestId('payee-card')).toHaveTextContent('Spending by payee');
  fireEvent.press(screen.getByRole('button', { name: 'Hiwa Market, IQD 20,000' }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/search', params: { payee: 'p1', from: '2026-12-01', to: '2026-12-31' } }); // month from periodRange(today)
  expect(screen.getByText('Without a payee: IQD 430,000')).toBeTruthy();
});
test('PayeeCard empty state', () => { /* no spending → 'No spending in this period.' */ });
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/features/search.test.tsx tests/features/reports/cards.test.tsx tests/features/accounts.test.tsx tests/features/settings.test.tsx`
Expected: FAIL (missing modules, and no `Search transactions` button).

- [ ] **Step 3: Implement the screen, filters and entry points**

- `FilterBar` is a horizontal `ScrollView` of `Chip`s with these chips: Date (opens a sheet with the six presets; `Custom` opens two `DatePickerSheet`s, From then To; the chip label shows the range, e.g. `1 Dec – 15 Dec 2026`), `Accounts` (multi-select sheet with check rows), `Category` (a sheet with `CategoryList` plus group rows), the three type chips (single-select toggles), `Needs approval`, and, when set, `Payee: {name} ✕` (label `Remove payee filter {name}`).
- `SearchScreen`: `ScreenHeader` title `Search`, then the TextInput (testID `search-input`, label as in Global Constraints, `autoFocus` only when there are no route params), then `FilterBar`, the summary line and the `FlatList` (Decision 3; spec Ruling 8).
- The summary line uses `formatMoney(net, 'IQD', { withCode: true })`.
- Accounts header: a `Feather` `search` icon in a 44×44 Pressable next to the `Accounts` title.
- More: add a `Search` row to the Budget group with the `search` icon.
- `app/search.tsx` wraps `SearchScreen` in `DataGate`.

- [ ] **Step 4: Implement `PayeeCard`, below `SpendingCard` on Reports**

Use `BarRow` rows with the name and amount, each a button labelled `{name}, {IQD amount}`. Add the footnote and the hint (spec Ruling 11). `ReportsScreen` adds `useRows<Payee>('payees')`.

- [ ] **Step 5: Run tests and typecheck**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add app/search.tsx src/features tests/features
git commit -m "feat(search): Search screen with filters, remembered filters, entry points; payee card on Reports"
```

---

### Task 3: CSV export (new format, all and search results)

**Files:**
- Create: `src/domain/csv.ts` (only `csvField` now; Task 4 adds the parser)
- Modify: `src/platform/export.ts`, `src/features/settings/ExportScreen.tsx`, `src/features/search/SearchScreen.tsx`
- Test: `tests/platform/export.test.ts`, `tests/features/search.test.tsx`, `tests/features/settings.test.tsx`

**Interfaces:**
- Consumes: Task 1 `SearchHit`; existing `shareFile`, `plainAmount`, `fileDate`, `categoryName`.
- Produces:
  - `src/domain/csv.ts`: `csvField(v: string): string` (moved; `src/platform/export.ts` re-exports it)
  - `src/platform/export.ts`:
    - `CSV_HEADER` (new, exact per Global Constraints)
    - `type CsvLookup = { accounts: Account[]; categories: Category[]; groups: CategoryGroup[]; payees: Payee[]; subtransactions: Subtransaction[] }`
    - `type CsvItem = { tx: Transaction; parts?: Subtransaction[] | null }`
    - `transactionsCsv(items: CsvItem[], lookup: CsvLookup): string` (BOM + header + CRLF rows + trailing CRLF; a split without `parts` expands into all its live subs)
    - `exportTransactionsCsv(repo: Repository): Promise<string>` (all live non-revaluation rows, oldest first by date, time, id; both transfer legs)
    - `searchCsvFileName(now?: Date): string` → `search-YYYY-MM-DD.csv`
  - `SearchScreen`: `Export these results` button (label the same; disabled while 0 hits or busy) → `shareFile(searchCsvFileName(), transactionsCsv(hits, lookup), 'text/csv')`

- [ ] **Step 1: Rewrite the failing CSV tests**

In `tests/platform/export.test.ts` (existing `setup()`: seeded `Groceries`, `Fuel` in group `Everyday`; RATES USD 1,310,000), replace the old CSV header and line tests:
```ts
test('csv starts with a BOM and the exact header, CRLF throughout', async () => {
  const { repo } = await setup();
  const csv = await exportTransactionsCsv(repo);
  expect(csv.startsWith('\uFEFFDate,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved\r\n')).toBe(true);
  expect(csv.endsWith('\r\n')).toBe(true);
  expect(csv.replace(/\r\n/g, '')).not.toMatch(/\n/);
});
test('expense, USD, income and quoting lines', async () => {
  // Cash IQD start 0; Dollars USD start 0
  // 2026-12-01 Cash −5,000 Groceries payee Shop; 2026-12-02 Dollars −1,250 Fuel memo 'غداء, مع علي' approved false
  // 2026-12-03 Cash +1,000,000 Ready to Assign memo 'Salary'
  expect(lines).toContain('2026-12-01,Cash,Shop,Everyday,Groceries,,-5000,IQD,-5000,,yes');
  expect(lines).toContain('2026-12-02,Dollars,,Everyday,Fuel,"غداء, مع علي",-12.50,USD,-16375,,no');
  expect(lines).toContain('2026-12-03,Cash,,,Ready to Assign,Salary,1000000,IQD,1000000,,yes');
});
test('export-all writes both transfer legs', async () => {
  // addTransfer Cash → FIB 50,000 on 2026-12-04
  expect(lines).toContain('2026-12-04,Cash,,,,,-50000,IQD,-50000,FIB,yes');
  expect(lines).toContain('2026-12-04,FIB,,,,,50000,IQD,50000,Cash,yes');
});
test('splits expand to parts; part memo else parent memo', async () => {
  // split −30,000 memo 'market': Groceries −20,000 'veg', Fuel −10,000 (no memo)
  expect(lines).toContain('2026-12-05,Cash,,Everyday,Groceries,veg,-20000,IQD,-20000,,yes');
  expect(lines).toContain('2026-12-05,Cash,,Everyday,Fuel,market,-10000,IQD,-10000,,yes');
});
test('transactionsCsv with parts writes only those parts', () => { /* CsvItem { tx: split, parts: [fuelPart] } → one data line */ });
test('file names', () => { expect(searchCsvFileName(new Date(2026, 11, 20))).toBe('search-2026-12-20.csv'); });
```
Keep the `csvField` tests, now importing from `src/domain/csv`.
`tests/features/search.test.tsx`: `Export these results shares the visible rows`. Mock `src/platform/export`'s `shareFile`, type `rent`, press `Export these results`. `shareFile` is called with `('search-<today>.csv', expect.stringContaining('Rent,December,-400000'), 'text/csv')`, and the CSV has exactly 2 lines after the BOM (header + 1).
`tests/features/settings.test.tsx`: the Export screen button reads `Export all transactions as CSV`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/platform/export.test.ts tests/features/search.test.tsx tests/features/settings.test.tsx`
Expected: FAIL on the header and labels.

- [ ] **Step 3: Implement** the builder, the screen buttons, and the `csvField` move

`plainRate` stays exported but is no longer used by the CSV. Remove it if nothing else imports it (`grep -rn plainRate src tests`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/platform tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/csv.ts src/platform/export.ts src/features tests/platform tests/features
git commit -m "feat(export): spreadsheet CSV (BOM, CRLF, IQD column) for all transactions and search results"
```

---

### Task 4: Money Lover parser

**Files:**
- Create: `src/domain/textDecode.ts`, `src/domain/moneyLover.ts`; extend `src/domain/csv.ts`
- Create fixtures: `tests/fixtures/moneylover/semicolon-dmy.csv`, `comma-mdy-usd.csv`, `sep-hint.csv`, `no-amount.csv`. The UTF-16 tab file is built in the test from a string.
- Test: `tests/domain/csv.test.ts`, `tests/domain/moneyLover.test.ts`

**Interfaces:**
- Consumes: `uuidv5` (`src/domain/uuid5.ts`), `CURRENCIES`, `CurrencyCode`, `normaliseText` (Task 1).
- Produces:
  - `src/domain/textDecode.ts`: `decodeText(bytes: Uint8Array): string`
  - `src/domain/csv.ts`: `type CsvRecord = { line: number; fields: string[] }`, `detectSeparator(text: string): { sep: ',' | ';' | '\t'; skipFirstLine: boolean }`, `parseCsv(text: string, sep: string, skipFirstLine?: boolean): CsvRecord[]`
  - `src/domain/moneyLover.ts`:
    - `IMPORT_NAMESPACE = '9b2f7c4e-1d3a-4e8b-a6f0-5c7d2e9b1a43'`
    - `type MlRow = { line: number; wallet: string; date: string; amount: number; currency: CurrencyCode; category: string; note: string; payee: string; transfer: 'out' | 'in' | null; key: string }`
    - `type MlBadRow = { line: number; reason: string }`
    - `type MlWallet = { name: string; currency: CurrencyCode; rows: number; net: number }`
    - `type MlCategory = { name: string; rows: number; incomeOnly: boolean }` (transfer candidates excluded)
    - `type MlFile = { separator: ',' | ';' | '\t'; dateOrder: 'dmy' | 'mdy'; rows: MlRow[]; bad: MlBadRow[]; wallets: MlWallet[]; categories: MlCategory[]; firstDate: string | null; lastDate: string | null; digest: string }`
    - `class MlFormatError extends Error`
    - `parseMoneyLover(text: string): MlFile` (throws `MlFormatError` with the exact no-Date/Amount copy)
    - `parseMlAmount(text: string, currency: CurrencyCode): number | 'unreadable' | 'decimals'`
    - `pairTransfers(rows: MlRow[]): { pairs: { out: MlRow; in: MlRow }[]; unpaired: MlRow[] }`

- [ ] **Step 1: Write the fixtures** (exact bytes)

`semicolon-dmy.csv` has a UTF-8 BOM and CRLF line ends:
```
"Id";"Date";"Category";"Amount";"Currency";"Note";"Wallet";"With"
1;"05/12/2026";"Food & Beverage";"-25.000";"IQD";"غداء";"Cash";""
2;"05/12/2026";"Food & Beverage";"-25.000";"IQD";"غداء";"Cash";""
3;"13/12/2026";"Salary";"1.500.000";"IQD";"";"FIB";""
4;"14/12/2026";"Outgoing Transfer";"-200.000";"IQD";"";"FIB";""
5;"14/12/2026";"Incoming Transfer";"200.000";"IQD";"";"Cash";""
6;"31/02/2026";"Food & Beverage";"-1.000";"IQD";"";"Cash";""
7;"16/12/2026";"Shopping";"abc";"IQD";"";"Cash";""
8;"17/12/2026";"Outgoing Transfer";"-75.000";"IQD";"to Ali";"Cash";"Ali"
```
`comma-mdy-usd.csv` has no BOM and LF line ends (the note on line 4 spans two lines):
```
Date,Category,Amount,Currency,Note,Account,Display Name
12/25/2026,Gifts,"-1,250.50",USD,"Gift, wrapped",Dollars,Ali
12/01/2026,Gifts,-10,USD,,Dollars,
12/02/2026,Gifts,-5,USD,"line one
line two",Dollars,
12/03/2026,Gifts,-3,IQD,,Dollars,
12/04/2026,Gifts,"1.234,5",USD,,Dollars,
12/05/2026,Gifts,-1.234,USD,,Dollars,
```
`sep-hint.csv`:
```
sep=;
Date;Amount;Category;Note
1 Dec 2026;−2 500;Taxi;
2 Dec 2026;(3,000);Taxi;
```
`no-amount.csv`:
```
Date;Category;Note
05/12/2026;Food;x
```

- [ ] **Step 2: Write the failing tests**

`tests/domain/csv.test.ts`:
```ts
test('parseCsv: quotes, doubled quotes, embedded separators and newlines, physical line numbers', () => {
  expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n"l1\nl2",z\n\nlast,1', ',')).toEqual([
    { line: 1, fields: ['a', 'b'] }, { line: 2, fields: ['x, y', 'say "hi"'] }, { line: 3, fields: ['l1\nl2', 'z'] }, { line: 6, fields: ['last', '1'] },
  ]);
});
test('detectSeparator', () => {
  expect(detectSeparator('"Id";"Date";"Amount"\n')).toEqual({ sep: ';', skipFirstLine: false });
  expect(detectSeparator('Date,Amount\n')).toEqual({ sep: ',', skipFirstLine: false });
  expect(detectSeparator('Date\tAmount\n')).toEqual({ sep: '\t', skipFirstLine: false });
  expect(detectSeparator('sep=;\nDate,Amount;x\n')).toEqual({ sep: ';', skipFirstLine: true });
  expect(detectSeparator('Date;Amount,x\n')).toEqual({ sep: ';', skipFirstLine: false }); // tie prefers ';'
});
```
`tests/domain/moneyLover.test.ts`:
```ts
const read = (n: string) => decodeText(new Uint8Array(fs.readFileSync(`tests/fixtures/moneylover/${n}`)));
test('decodeText: UTF-8 BOM stripped, UTF-16LE BOM, invalid bytes', () => {
  expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe('a');
  expect(decodeText(new Uint8Array(Buffer.from('\uFEFFغداء', 'utf16le')))).toBe('غداء');
  expect(decodeText(new Uint8Array([0x61, 0xff, 0x62]))).toBe('a\uFFFDb');
});
test('semicolon-dmy: rows, bad rows, wallets, dates, ids', () => {
  const f = parseMoneyLover(read('semicolon-dmy.csv'));
  expect(f.separator).toBe(';');
  expect(f.dateOrder).toBe('dmy');
  expect(f.rows.map((r) => r.line)).toEqual([2, 3, 4, 5, 6, 9]);
  expect(f.bad).toEqual([
    { line: 7, reason: 'unreadable date "31/02/2026"' },
    { line: 8, reason: 'unreadable amount "abc"' },
  ]);
  expect(f.wallets).toEqual([
    { name: 'Cash', currency: 'IQD', rows: 4, net: 75_000 },
    { name: 'FIB', currency: 'IQD', rows: 2, net: 1_300_000 },
  ]);
  expect([f.firstDate, f.lastDate]).toEqual(['2026-12-05', '2026-12-17']);
  expect(f.rows[0]).toMatchObject({ date: '2026-12-05', amount: -25_000, note: 'غداء', category: 'Food & Beverage', transfer: null });
  expect(f.rows[0].key).not.toBe(f.rows[1].key); // identical rows stay two (#0, #1)
  expect(f.rows[5]).toMatchObject({ payee: 'Ali', transfer: 'out' });
  expect(f.categories).toEqual([
    { name: 'Food & Beverage', rows: 2, incomeOnly: false },
    { name: 'Salary', rows: 1, incomeOnly: true },
  ]);
  const p = pairTransfers(f.rows);
  expect(p.pairs.map((x) => [x.out.line, x.in.line])).toEqual([[5, 6]]);
  expect(p.unpaired.map((r) => r.line)).toEqual([9]);
});
test('comma-mdy-usd: month-first, quoted thousands, multi-line note, currency mismatch, decimal comma', () => {
  const f = parseMoneyLover(read('comma-mdy-usd.csv'));
  expect(f.dateOrder).toBe('mdy');
  expect(f.rows.map((r) => [r.line, r.date, r.amount])).toEqual([
    [2, '2026-12-25', -125_050], [3, '2026-12-01', -1_000], [4, '2026-12-02', -500], [7, '2026-12-04', 123_450],
  ]);
  expect(f.rows[0]).toMatchObject({ note: 'Gift, wrapped', payee: 'Ali', wallet: 'Dollars', currency: 'USD' });
  expect(f.rows[2].note).toBe('line one\nline two');
  expect(f.bad).toEqual([
    { line: 6, reason: 'currency IQD differs from wallet "Dollars" (USD)' },
    { line: 8, reason: 'too many decimals for USD "-1.234"' },
  ]);
});
test('sep hint, no wallet or currency column, U+2212, spaces, parentheses, month names', () => {
  const f = parseMoneyLover(read('sep-hint.csv'));
  expect(f.wallets).toEqual([{ name: 'Money Lover', currency: 'IQD', rows: 2, net: -5_500 }]);
  expect(f.rows.map((r) => [r.date, r.amount])).toEqual([['2026-12-01', -2_500], ['2026-12-02', -3_000]]);
});
test('UTF-16 tab file with ISO dates', () => {
  const text = 'Date\tCategory\tAmount\tWallet\n2026-12-01\tTaxi\t-5000\tCash\n';
  const f = parseMoneyLover(decodeText(new Uint8Array(Buffer.from('\uFEFF' + text, 'utf16le'))));
  expect(f).toMatchObject({ separator: '\t', rows: [{ date: '2026-12-01', amount: -5_000, wallet: 'Cash', currency: 'IQD' }] });
});
test('no Date or Amount column is refused with the exact copy', () => {
  expect(() => parseMoneyLover(read('no-amount.csv'))).toThrow("This doesn't look like a Money Lover export: it has no Date or Amount column.");
});
test('date order: all ≤ 12 defaults to day-first; mixed evidence picks the order that parses more', () => {
  expect(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').rows[0].date).toBe('2026-06-05');
  const m = parseMoneyLover('Date,Amount\n13/01/2026,-1\n14/01/2026,-1\n01/13/2026,-1\n');
  expect(m.dateOrder).toBe('dmy');
  expect(m.bad).toEqual([{ line: 4, reason: 'unreadable date "01/13/2026"' }]);
});
test('parseMlAmount', () => {
  expect(parseMlAmount('-25.000', 'IQD')).toBe(-25_000);
  expect(parseMlAmount('25,000', 'IQD')).toBe(25_000);
  expect(parseMlAmount('12.5', 'USD')).toBe(1_250);
  expect(parseMlAmount('1,234.56', 'USD')).toBe(123_456);
  expect(parseMlAmount('1.234,56', 'USD')).toBe(123_456);
  expect(parseMlAmount('IQD 3 000', 'IQD')).toBe(3_000);
  expect(parseMlAmount('٢٥٠٠٠', 'IQD')).toBe(25_000);
  expect(parseMlAmount('12.5', 'IQD')).toBe('decimals');
  expect(parseMlAmount('abc', 'IQD')).toBe('unreadable');
});
test('digest is stable and content-sensitive', () => {
  expect(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').digest).toBe(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').digest);
  expect(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').digest).not.toBe(parseMoneyLover('Date,Amount\n05/06/2026,-2\n').digest);
});
```

- [ ] **Step 3: Run to verify they fail**

Run: `npx jest tests/domain/csv.test.ts tests/domain/moneyLover.test.ts`
Expected: FAIL, missing modules.

- [ ] **Step 4: Implement**

Follow spec Rulings 19 and 22–28. Notes:
- The header is the first non-empty record. Header names are matched with `normaliseText` against the alias table.
- A zero amount is a bad row `zero amount`.
- The wallet's currency is the majority currency over rows whose date and amount parsed. Ties go to the earliest row.
- `key` = `[wallet, date, amount, currency, category, note, payee].join('|') + '|#' + n`, where `n` counts earlier identical tuples among good rows.
- `digest = uuidv5(text, IMPORT_NAMESPACE)`.
- Date order is decided before row parsing by scanning every numeric date field.
- Transfer category aliases (normalised): `outgoing transfer`, `incoming transfer`, `transfer`, `chuyển tiền đi`, `chuyển tiền đến`, `تحويل`. The sign sets `out` or `in`.

- [ ] **Step 5: Run tests and typecheck**

Run: `npx jest tests/domain && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/domain tests/domain tests/fixtures/moneylover
git commit -m "feat(import): tolerant Money Lover CSV parser with fixtures"
```

---

### Task 5: Import planner, `existingIds`, import service

**Files:**
- Create: `src/domain/importPlan.ts`, `src/data/importServices.ts`
- Modify: `src/data/repository.ts`, `src/data/sqliteRepository.ts`, `src/data/memoryRepository.ts`, `src/data/supabaseRepository.ts`, `src/data/services.ts`
- Test: `tests/domain/importPlan.test.ts`, `tests/data/importServices.test.ts`, `tests/support/repositoryContract.ts`, `tests/data/supabaseRepository.test.ts`

**Interfaces:**
- Consumes: Task 4 (`MlFile`, `MlRow`, `pairTransfers`, `IMPORT_NAMESPACE`); `buildTransfer`, `toIqd`, `uuidv5`, `normaliseText`, `categoryName`; the services `createGroup`, `createCategory`, `createAccount`, `systemCategory`.
- Produces:
  - `Repository.existingIds(table: TableName, ids: string[]): Promise<Set<string>>` (live *or* soft-deleted, scoped to the budget)
  - `src/domain/importPlan.ts`:
    - `type WalletTarget = { kind: 'existing'; accountId: string } | { kind: 'new'; name: string; type: 'cash' | 'wallet'; currency: CurrencyCode }`
    - `type CategoryTarget = { kind: 'existing'; categoryId: string } | { kind: 'new'; name: string }`
    - `type ImportMapping = { wallets: Record<string, WalletTarget>; categories: Record<string, CategoryTarget>; keepBalances: boolean }`
    - `suggestMapping(file: MlFile, accounts: Account[], categories: Category[]): ImportMapping`
    - `rowId(budgetId: string, key: string): string` = `uuidv5('ml|' + budgetId + '|' + key, IMPORT_NAMESPACE)`
    - `adjustmentId(budgetId: string, accountId: string, digest: string): string`
    - `ADJUSTMENT_NAME = 'Balance adjustment before import'`
    - `type PlanInput = { budgetId: string; file: MlFile; accounts: Account[]; accountIdByWallet: Record<string, string>; categoryIdByName: Record<string, string | null>; payeeIdByName: Record<string, string>; rtaId: string; feeCategoryId: string; rateFor: (c: CurrencyCode) => number; existing: Set<string>; transactions: Pick<Transaction, 'id' | 'accountId' | 'kind' | 'deleted'>[]; keepBalances: boolean; newAccountIds: Set<string> }`
    - `type ImportPlan = { rows: (UpsertInput<Transaction> & { id: string })[]; imported: number; alreadyImported: number; adjustments: number }` (adjustment rows first)
    - `buildImportPlan(p: PlanInput): ImportPlan`
  - `src/data/importServices.ts` → `createImportServices(repo, deps)` spread into `createServices`:
    - `type ImportResult = { imported: number; alreadyImported: number; bad: number; adjustments: number }`
    - `runImport(file: MlFile, mapping: ImportMapping, opts?: { chunkSize?: number; onProgress?: (written: number, total: number) => void }): Promise<ImportResult>`
    - on a web chunk failure it throws `Error` with the exact `Import stopped after …` copy; `done` is the rows written so far and `total` is `plan.rows.length`

- [ ] **Step 1: Write the failing repository tests**

`tests/support/repositoryContract.ts`:
```ts
test('existingIds returns live and soft-deleted ids, not missing ones', async () => {
  const a = await repo.upsert<Payee>('payees', { id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'A', defaultCategoryId: null });
  const b = await repo.upsert<Payee>('payees', { id: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'B', defaultCategoryId: null });
  await repo.softDelete('payees', b.id);
  expect(await repo.existingIds('payees', [a.id, b.id, 'aaaaaaaa-0000-4000-8000-000000000003'])).toEqual(new Set([a.id, b.id]));
  expect(await repo.existingIds('payees', [])).toEqual(new Set());
});
```
`tests/data/supabaseRepository.test.ts`: `existingIds chunks 450 ids into 3 requests filtered by budget, without a deleted filter`.

- [ ] **Step 2: Write the failing planner tests**

`tests/domain/importPlan.test.ts` (uses `semicolon-dmy.csv` through `parseMoneyLover`; accounts `acash` Cash IQD, `ausd` Dollars USD; categories Groceries, `rta`):
```ts
test('suggestMapping: wallets by name and currency, categories by normalised name, income to Ready to Assign', () => {
  const m = suggestMapping(file, accounts, categories);
  expect(m.wallets).toEqual({ Cash: { kind: 'existing', accountId: 'acash' }, FIB: { kind: 'new', name: 'FIB', type: 'wallet', currency: 'IQD' } });
  expect(m.categories).toEqual({ 'Food & Beverage': { kind: 'new', name: 'Food & Beverage' }, Salary: { kind: 'existing', categoryId: 'rta' } });
  expect(m.keepBalances).toBe(true);
  // a wallet named ' cash ' with currency USD does not match the IQD Cash account; a wallet 'My Cash' gets type 'cash'
});
test('buildImportPlan: ids, transfer pair, unpaired transfer, approved history, adjustment first', () => {
  const plan = buildImportPlan(input /* Cash existing with one other live row; FIB new; keepBalances true */);
  expect(plan.imported).toBe(6);
  expect(plan.adjustments).toBe(1);
  expect(plan.rows[0]).toMatchObject({ id: adjustmentId('b1', 'acash', file.digest), accountId: 'acash', date: '2026-12-04', amount: -75_000, kind: 'adjustment', name: 'Balance adjustment before import', categoryId: 'rta', approved: true, cleared: 'cleared' });
  const byLine = (l: number) => plan.rows.find((r) => r.id === rowId('b1', file.rows.find((x) => x.line === l)!.key))!;
  expect(byLine(5)).toMatchObject({ kind: 'transfer', amount: -200_000, transferPeerId: byLine(6).id, transferAccountId: 'acash' });
  expect(byLine(6)).toMatchObject({ kind: 'transfer', amount: 200_000, transferPeerId: byLine(5).id });
  expect(byLine(9)).toMatchObject({ kind: 'normal', categoryId: null, name: 'to Ali' });
  expect(byLine(4)).toMatchObject({ categoryId: 'rta', amount: 1_500_000, amountIqd: 1_500_000 });
  expect(plan.rows.every((r) => r.approved && r.cleared === 'cleared')).toBe(true);
  expect(rowId('b1', 'k')).not.toBe(rowId('b2', 'k'));
});
test('existing ids are skipped and counted; a pair is skipped if either leg exists', () => {
  // existing = { id of line 2, id of line 6 } → the pair 5/6 is skipped whole
  expect(plan).toMatchObject({ imported: 3, alreadyImported: 3, adjustments: 1 });
  expect(plan.rows[0]).toMatchObject({ accountId: 'acash', amount: 100_000, date: '2026-12-04' });
});
test('no adjustment for a new account, an account with only this file\'s rows, keepBalances off, or an existing adjustment id', () => { /* four cases → adjustments 0 */ });
test('USD rows use the current rate for amountIqd', () => { /* Dollars wallet, rateFor USD 1,310,000; −1,250 → amountIqd −16,375, rateMilli 1,310,000 */ });
test('rows into an I owe account carry no category', () => { /* wallet mapped to a liability account → categoryId null */ });
```
For the skip test, the adjustment amount is −Σ of the rows actually planned for Cash. With lines 2 and 6 existing, Cash plans lines 3 and 9 only: −(−25,000 − 75,000) = **+100,000**, dated **2026-12-04** (the day before line 3's 2026-12-05).

- [ ] **Step 3: Write the failing service tests**

`tests/data/importServices.test.ts` (better-sqlite3 + `migrate` + `createServices(repo, rateGetter({ current: ratesRef }))`, as in `tests/data/scheduleServices.test.ts`). Seed with `seedBudget('Home', ['Groceries'])`, then `createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 })`. Define `balance(name)` = Σ of the live rows' amounts on that account.
```ts
test('imports the semicolon file: balances kept, Imported group, transfers, approved', async () => {
  const r = await svc.runImport(file, suggestMapping(file, accounts, categories));
  expect(r).toEqual({ imported: 6, alreadyImported: 0, bad: 2, adjustments: 1 });
  expect(await balance('Cash')).toBe(100_000);
  expect(await balance('FIB')).toBe(1_300_000);
  // group 'Imported' exists with category 'Food & Beverage'; Salary row has the rta category
});
test('re-running the same file writes nothing', async () => {
  // second runImport with the same (stale) mapping, and a third with a fresh suggestMapping →
  // both { imported: 0, alreadyImported: 6, bad: 2, adjustments: 0 }; transaction, group, category, account and payee counts unchanged
});
test('an edited or deleted imported row stays edited or deleted after re-import', async () => {
  // edit line 2's amount to −30,000, delete line 3; re-run; line 2 amount −30,000; line 3 getIncludingDeleted → deleted: true
});
test('a later overlapping export adds only the new row and its own adjustment', async () => {
  // file + line '9;"18/12/2026";"Food & Beverage";"-10.000";"IQD";"";"Cash";""' → { imported: 1, alreadyImported: 6, adjustments: 1 }
  // the new adjustment is +10,000 dated 2026-12-17; Cash balance still 100,000
});
test('a failed non-atomic import finishes on re-run with one adjustment', async () => {
  // memory repo wrapped so transaction(fn) = fn(repo) and the 2nd upsertMany on 'transactions' throws once
  // (the payee setup's upsertMany on 'payees' does not count); chunkSize 2
  await expect(svc.runImport(file, mapping, { chunkSize: 2 })).rejects.toThrow('Import stopped after 2 of 7 rows. Run the import again with the same file to finish — nothing will be duplicated.');
  const r = await svc.runImport(file, mapping, { chunkSize: 2 });
  expect(r.adjustments).toBe(0);
  expect(await balance('Cash')).toBe(100_000);
  expect((await repo.list<Transaction>('transactions')).filter((t) => t.name === 'Balance adjustment before import')).toHaveLength(1);
});
test('keepBalances off changes balances by the imported net', async () => { /* Cash 175,000 */ });
test('progress reports written of total per chunk', async () => { /* chunkSize 3 → [[3,7],[6,7],[7,7]] */ });
test('a USD wallet without a rate is refused', async () => {
  await expect(svc.runImport(usdFile, usdMapping)).rejects.toThrow('No exchange rate for USD. Set one in Settings → Rates.');
});
```
Seven rows means 6 imported rows + 1 adjustment.

- [ ] **Step 4: Run to verify they fail**

Run: `npx jest tests/domain/importPlan.test.ts tests/data/importServices.test.ts tests/data/sqliteRepository.test.ts tests/data/memoryRepository.test.ts tests/data/supabaseRepository.test.ts`
Expected: FAIL, missing `existingIds` and modules.

- [ ] **Step 5: Implement `existingIds` on the three repositories**

- SQLite: `select id from <table> where budget_id = ? and id in (…)`, in chunks of 500.
- Memory: a map lookup.
- Supabase: Decision 9.

- [ ] **Step 6: Implement `buildImportPlan` and `suggestMapping`**

Pure. Transfer legs come from `buildTransfer({ id, peerId, from, to, amount: |out.amount|, feeCategoryId, date, name: out.note || null, rateMilliFrom, categoryId: null })`, then `approved: true`, `cleared: 'cleared'`, `scheduleId: null`. `buildTransfer` accepts a null category on every pair, liability pairs included (spec Ruling 28).

- [ ] **Step 7: Implement `runImport`**

The sequence is: validate rates → setup (Decision 7) → `repo.list('transactions')` → `existingIds` over all planned ids, adjustments included → `buildImportPlan` → write.
- SQLite/memory: chunks of `upsertMany` inside one `repo.transaction`, `onProgress` after each.
- Web: on the Supabase repo, `transaction` is not atomic; wrap each chunk's failure in the `Import stopped after` error. Use the same error path everywhere so the memory-wrapper test covers it.
- Pass `rateGetter` failures through unchanged, so the message is exact.

- [ ] **Step 8: Run tests and typecheck**

Run: `npx jest tests/domain tests/data && npm run typecheck`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/domain/importPlan.ts src/data tests/domain tests/data tests/support
git commit -m "feat(import): deterministic import plan, existingIds, chunked resumable import service"
```

---

### Task 6: Import screen and file picking

**Files:**
- Create: `src/platform/pickFile.ts`, `src/platform/pickFile.web.ts`, `src/features/import/ImportScreen.tsx`, `src/features/import/WalletStep.tsx`, `src/features/import/CategoryStep.tsx`, `app/settings/import.tsx`
- Modify: `src/features/settings/MoreScreen.tsx`, `package.json`, `package-lock.json` (via `npx expo install expo-document-picker`)
- Test: `tests/features/import.test.tsx` (create), `tests/features/settings.test.tsx`, `tests/appConfig.test.ts` (only if config plugins change)

**Interfaces:**
- Consumes: Tasks 4–5 (`decodeText`, `parseMoneyLover`, `MlFormatError`, `suggestMapping`, `ImportMapping`, `runImport`); `CategoryPicker` (`allowReadyToAssign`); `effectiveRate`; `useRows`; `Switch` colors from `src/ui/switchColors.ts`; `searchHref` (Task 2).
- Produces:
  - `pickFile(): Promise<{ name: string; bytes: Uint8Array } | null>` (null when cancelled). Native: `expo-document-picker` `getDocumentAsync({ type: ['text/*', 'application/*'], copyToCacheDirectory: true })`, then `new File(uri).bytes()`. Web: a hidden `input[type=file][accept=".csv,text/csv"]`, then `arrayBuffer()`.
  - `MAX_IMPORT_BYTES = 10 * 1024 * 1024`
  - `ImportScreen()` with testIDs `import-preview`, `import-bad-rows`, `import-wallets`, `import-categories`, `import-progress`, `import-done`

- [ ] **Step 1: Install the picker**

Run: `npx expo install expo-document-picker`
Expected: `package.json` gains an SDK-58-matched `expo-document-picker`, and `npm run typecheck` still passes.

- [ ] **Step 2: Write the failing UI tests**

`tests/features/import.test.tsx` mocks `src/platform/pickFile` to return the `semicolon-dmy.csv` bytes, mounted like Task 2 (memory budget seeded as in Task 5).
```ts
test('preview shows counts, range, wallets and bad rows with line numbers', async () => {
  fireEvent.press(screen.getByRole('button', { name: 'Choose a Money Lover CSV' }));
  const p = await screen.findByTestId('import-preview');
  expect(p).toHaveTextContent('8 rows read · 6 to import');
  expect(p).toHaveTextContent('5 Dec 2026 – 17 Dec 2026');
  expect(p).toHaveTextContent('Cash · IQD · 4 rows · IQD 75,000');
  expect(screen.getByTestId('import-bad-rows')).toHaveTextContent('Line 7: unreadable date "31/02/2026"');
});
test('wallet and category steps show the suggested mapping and allow changes', async () => {
  // Continue → Cash shows 'Cash (existing)'; FIB shows 'Create new account'
  // Continue → 'Food & Beverage' shows 'Create in Imported'; 'Salary' shows 'Ready to Assign'
  // press 'Food & Beverage, Create in Imported' → picker → 'Groceries' → row reads 'Groceries'
  // 'Keep my current balances' switch is on
});
test('import runs with progress and reports the result', async () => {
  // press 'Import 6 transactions' → findByTestId('import-done') has text 'Imported 6 transactions (2 bad rows skipped, 0 already imported).'
  // press 'Search imported' → mockPush({ pathname: '/search', params: { from: '2026-12-05', to: '2026-12-17' } })
});
test('a file over 10 MB is refused', async () => { /* pickFile returns 10*1024*1024+1 bytes → 'This file is too big to import (over 10 MB).' */ });
test('a file without Date/Amount shows the format error and stays on Pick', async () => { /* no-amount.csv → exact copy */ });
test('missing USD rate blocks the wallet step', async () => { /* comma-mdy-usd.csv, no USD rate → 'No exchange rate for USD. Set one in Settings → Rates.' and Continue disabled */ });
```
`tests/features/settings.test.tsx`: More → Data has `Import from Money Lover`, which pushes `/settings/import`.

- [ ] **Step 3: Run to verify they fail**

Run: `npx jest tests/features/import.test.tsx tests/features/settings.test.tsx`
Expected: FAIL, missing modules.

- [ ] **Step 4: Implement**

The steps follow spec Ruling 20; back uses `ScreenHeader`'s back control.
- Bad rows: list up to 50, then `and N more`.
- Primary buttons: `Continue`; the last one reads `Import {n} transactions`.
- Progress: `Importing… {written} of {total}`. Counts are grouped with `formatMoney(n, 'IQD')` (no code; same output on web and Android), not `toLocaleString`.
- Errors show inline in `theme.color.overFg`.
- While importing, the hardware back button and the header back are disabled.

- [ ] **Step 5: Run tests and typecheck**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json app/settings/import.tsx src/platform/pickFile.ts src/platform/pickFile.web.ts src/features tests/features
git commit -m "feat(import): Import from Money Lover screen with preview, mapping and progress"
```

---

### Task 7: Web smoke test and roadmap

**Files:**
- Create: `tests/e2e/search-export-import.spec.ts`, `tests/fixtures/moneylover/e2e-small.csv`
- Modify: `docs/superpowers/roadmap.md`

**Interfaces:**
- Consumes: everything above, `tests/e2e/helpers.ts` (`offline`, `onboard`).
- Produces: nothing new.

- [ ] **Step 1: Write the smoke test**

`e2e-small.csv` (`;`, dmy, wallet `Cash`, IQD; dates in the current year, written as fixed past dates in the file such as `01/01/2026`):
- `Food & Beverage -25.000` with note `غداء`
- `Salary 1.000.000`
- `Outgoing Transfer -50.000` with no partner

Test `search, filter, export and Money Lover import on web`:
1. Onboard, then go to More → `Import from Money Lover`. Set the hidden file input with `page.setInputFiles('input[type=file]', 'tests/fixtures/moneylover/e2e-small.csv')`. Expect `3 rows read · 3 to import`, then Continue, Continue, and `Import 3 transactions`. Expect `Imported 3 transactions (0 bad rows skipped, 0 already imported).`
2. Repeat the import with the same file. Expect `Imported 0 transactions (0 bad rows skipped, 3 already imported).`
3. Accounts tab, then the `Search transactions` button. Fill the search box with `25,000`. The `search-summary` has text `1 transaction · net IQD −25,000`.
4. Clear the query. Press the `Income` chip. Expect the summary to contain `1 transaction`.
5. `const download = page.waitForEvent('download')`, press `Export these results`, then check `(await download).suggestedFilename()` matches `/^search-\d{4}-\d{2}-\d{2}\.csv$/`. Read the file: it starts with `\uFEFFDate,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved\r\n` and contains `Salary`.
6. Reload. Back in Search, the `Income` chip is still selected (remembered), and there are no page errors.

It must pass in both projects (`phone-390`, `desktop-1280`). On desktop, open Accounts through the side nav, as `tests/e2e/scheduled.spec.ts` does.

- [ ] **Step 2: Run it**

Run: `npx playwright test tests/e2e/search-export-import.spec.ts --trace off`
Expected: 2 passed.

- [ ] **Step 3: Run the full suite**

Run: `npx jest && npm run typecheck && npx playwright test --trace off`
Expected: all pass.

- [ ] **Step 4: Update the roadmap**

Under Done, add `4b Search and filters, spending by payee, CSV export, Money Lover import (needs a new APK for the Android file picker).`. Remove item 1 from "Next". Add these parked minors:
- the Money Lover format is only partly confirmed; verify against the owner's real file;
- USD history is valued at today's rate;
- the search payee net may differ from the payee card (refunds).

- [ ] **Step 5: Commit**

```bash
git add tests/e2e/search-export-import.spec.ts tests/fixtures/moneylover/e2e-small.csv docs/superpowers/roadmap.md
git commit -m "test(e2e): search, export and Money Lover import on web; roadmap"
```
