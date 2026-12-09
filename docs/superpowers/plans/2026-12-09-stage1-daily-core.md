# Budget App — Stage 1 (Daily-Use Core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship stage 1 of a YNAB-style zero-based budgeting app: an Android app and a web version on one account. Stage 1 covers accounts, multi-currency transactions, quick add, fast transfers, the Plan screen, categories and targets, app lock and export.

**Architecture:**
- **One codebase:** Expo/React Native in TypeScript, serving Android and web.
- **Domain layer:** all money and budget rules live in pure TypeScript under `src/domain`, fully unit-tested, with no UI or database imports.
- **Android data:** the phone is local-first. It stores data in SQLite through Drizzle and syncs to Supabase Postgres using row-level last-write-wins.
- **Web data:** the web build is online-only and talks to Supabase through the same `Repository` interface.
- **Derived totals:** budget figures are always computed from transactions and assignments, never stored.

**Tech Stack:**
- Expo SDK 58 (`expo@58.1.2`), React Native 0.89, Expo Router 58, TypeScript (strict)
- Data: `expo-sqlite@58`, `drizzle-orm@0.45`, `@supabase/supabase-js@2.120`
- Device: `expo-local-authentication@58`, `expo-secure-store`, `expo-file-system`, `expo-sharing`
- Ids: `uuidv7`
- Tests: Jest via `jest-expo@58`, `@testing-library/react-native`, `better-sqlite3` (repository tests), `@electric-sql/pglite` (SQL/RLS tests), Playwright (web smoke)

**Spec:** `docs/superpowers/specs/2026-12-09-budget-app-design.md`

## Global Constraints

- **UI:** English only, no RTL layout.
- **Money values:**
  - Money is **integers in the currency's minor unit**, never floats. Decimals: IQD 0, USD 2, EUR 2, GBP 2, TRY 2, AED 2.
  - Budget base currency is **IQD**. Categories, targets, assignments and Ready to Assign are IQD integers.
  - Every transaction stores `amount` (its account's currency, minor units), `amount_iqd` (integer) and `rate_milli` (IQD×1000 per 1 major unit; IQD rows use 1000) as a snapshot.
  - Rate math uses BigInt and rounds **half away from zero**.
- **Number display:**
  - Negative numbers use U+2212 "−", not "-".
  - IQD is formatted `350,000` (with an `IQD ` prefix where a label is needed). USD is formatted `$420.00`.
  - Amounts use tabular numerals (`fontVariant: ['tabular-nums']`).
- **Visual style "Paper":**
  - Colors: background `#F6F5F1`, surface `#FFFFFF`, ink `#15171A`, ink-2 `#3A404A`, muted `#5D6470`, line `#ECEAE4`, chip `#F0EEE8`, accent `#1F7A4D`.
  - Status pills: funded `#DDF3E6`/`#13603A`, underfunded `#FBEFC9`/`#6B4F00`, overspent `#FBE0DE`/`#A3261F`.
  - Inter font; corner radii 14–24. Touch targets are at least 44×44.
  - Mockups: https://claude.ai/artifact/BaywYVGyjaaMPFQ5ibuYDe (board "B · Paper", "Home-screen widgets", "Quick add").
- **Rows and sync:**
  - Every synced row has `id` (UUIDv7 text), `budget_id`, `updated_at` (ISO ms, client clock), `deleted` (0/1).
  - Deletes are soft. Supabase adds `server_updated_at` for pull cursors.
- **Out of stage 1** — none of these may appear: credit-card logic, Kurdish/Arabic UI, sharing UI, widgets, notification capture, reports, dark mode.
- **Months** are `'YYYY-MM'` strings and dates are `'YYYY-MM-DD'` in the device's local time zone.

## Review Focus

1. **Huge IQD amounts and the "000" key:** an amount like 250,000,000 must format, add up and survive USD conversion without precision loss. → Task 1 test `handles 12-digit IQD and BigInt conversion`.
2. **Eastern-Arabic, Persian and Kurdish digits and separators typed or pasted into amount fields** (`٢٥٬٠٠٠`, `۲۵,۰۰۰`) must parse to 25000. → Task 1 test `parses eastern digits`.
3. **Editing or deleting a transaction or assignment in a past month** must change every later month's carried balances and Ready to Assign. → Task 3 test `back-dated edit ripples forward`.
4. **Deleting a category or account that has transactions:**
   - A category delete must move its transactions and assignments to a chosen replacement.
   - An account with transactions can only be closed, not deleted.
   - → Task 5 tests `deleteCategory requires replacement` and `deleteAccount refuses when transactions exist`.
5. **Sync edge cases:** the same row edited offline on the phone and online on the web, or a push retried after a dropped connection, must converge with no duplicates and the newest edit kept. → Task 8 tests `retry push is idempotent` and `newer remote wins, older remote ignored`.

---

## File Structure

```
app/                         Expo Router screens (thin; call features/*)
  _layout.tsx                providers: db, repo, auth, lock, fonts
  (auth)/sign-in.tsx, (auth)/sign-up.tsx
  onboarding/index.tsx       multi-step onboarding
  (tabs)/_layout.tsx         tabs: Plan, Accounts, More
  (tabs)/plan.tsx
  (tabs)/accounts/index.tsx, (tabs)/accounts/[id].tsx
  (tabs)/more.tsx
  add.tsx                    quick add / transfer modal (params: mode, accountId)
  category/[id].tsx          category edit + target editor
  categories.tsx             manage groups/categories
  settings/rates.tsx, settings/security.tsx, settings/export.tsx
src/domain/                  PURE logic, no RN imports
  currency.ts  money.ts  keypad.ts  budget.ts  targets.ts  autoAssign.ts
  transfers.ts  revaluation.ts  reconcile.ts  rates.ts  starterCategories.ts  types.ts
src/data/
  schema.ts                  drizzle sqlite-core tables
  repository.ts              Repository interface
  sqliteRepository.ts        drizzle implementation (native + tests via better-sqlite3)
  supabaseRepository.ts      web implementation
  services.ts                use-cases combining domain + repository
  sync/syncEngine.ts  sync/merge.ts
src/platform/  supabase.ts  appLock.ts  fx.ts  export.ts
src/ui/  theme.ts  components/{Pill,AmountText,Keypad,ListRow,Sheet,Button,Chip,MonthSwitcher,Tip}.tsx
src/features/  plan/  accounts/  transactions/  categories/  onboarding/  settings/
supabase/migrations/0001_init.sql
tests/  (mirrors src/)   e2e/web-smoke.spec.ts
```

---

### Task 0: Scaffold, theme and test harness

**Files:**
- Create: the Expo app at the repo root (`npx create-expo-app@latest . --template default@sdk-58`, then remove the sample screens), `tsconfig.json` (`strict: true`), `jest.config.js` (preset `jest-expo`, `testPathIgnorePatterns: ['e2e']`), `src/ui/theme.ts`, `app/_layout.tsx`, `.gitignore` (add `.superpowers/`, `*.keystore`, `.env*`)
- Test: `tests/ui/theme.test.ts`

**Interfaces:**
- Produces:
  - `theme`: `{ color: {bg, surface, ink, ink2, muted, line, chip, accent, fundedBg, fundedFg, underBg, underFg, overBg, overFg}, radius: {sm:10, md:14, lg:24}, space: (n:number)=>number, font: {regular:'Inter_400Regular', medium:'Inter_500Medium', semibold:'Inter_600SemiBold', bold:'Inter_700Bold'} }`
  - The values are exactly those in Global Constraints.

- [ ] **Step 1:** Scaffold the app, add `@expo-google-fonts/inter`, and make `npx expo start --web` render a blank `bg` screen.
- [ ] **Step 2:** Write the test `theme colors match spec`. It asserts `theme.color.bg === '#F6F5F1'`, `accent === '#1F7A4D'` and `overFg === '#A3261F'`.
- [ ] **Step 3:** Run `npx jest tests/ui/theme.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 4:** Implement `src/ui/theme.ts`.
- [ ] **Step 5:** Run `npx jest && npx tsc --noEmit`. Expected: PASS, with 0 type errors.
- [ ] **Step 6:** Commit `chore: scaffold expo app, theme, jest`.

### Task 1: Currency, money and keypad (domain)

**Files:**
- Create: `src/domain/currency.ts`, `src/domain/money.ts`, `src/domain/keypad.ts`
- Test: `tests/domain/money.test.ts`, `tests/domain/keypad.test.ts`

**Interfaces:**
- Produces:
  - `type CurrencyCode = 'IQD'|'USD'|'EUR'|'GBP'|'TRY'|'AED'`
  - `CURRENCIES: Record<CurrencyCode,{decimals:number,symbol:string}>` — IQD `{0,'IQD'}`, USD `{2,'$'}`, EUR `{2,'€'}`, GBP `{2,'£'}`, TRY `{2,'₺'}`, AED `{2,'AED'}`
  - `parseAmount(text: string, currency: CurrencyCode): number | null` — returns minor units
  - `formatMoney(minor: number, currency: CurrencyCode, opts?: {withCode?: boolean, signDisplay?: 'auto'|'always'}): string`
  - `toIqd(minor: number, currency: CurrencyCode, rateMilli: number): number`
  - `parseRate(text: string): number | null` — returns rateMilli; `'1480'` → 1480000, `'1478.5'` → 1478500; null for ≤ 0
  - `applyKey(digits: string, key: KeypadKey, currency: CurrencyCode): string`, where `type KeypadKey = '0'|…|'9'|'000'|'.'|'back'`
  - `keypadToMinor(digits: string, currency: CurrencyCode): number`

- [ ] **Step 1: Write failing tests**

```ts
test('formats IQD and USD', () => {
  expect(formatMoney(350000,'IQD')).toBe('350,000');
  expect(formatMoney(-18000,'IQD')).toBe('−18,000');
  expect(formatMoney(350000,'IQD',{withCode:true})).toBe('IQD 350,000');
  expect(formatMoney(42000,'USD')).toBe('$420.00');
});
test('parses eastern digits', () => {
  expect(parseAmount('٢٥٬٠٠٠','IQD')).toBe(25000);
  expect(parseAmount('۲۵,۰۰۰','IQD')).toBe(25000);
  expect(parseAmount('12.5','USD')).toBe(1250);
  expect(parseAmount('١٢٫٥','USD')).toBe(1250);
  expect(parseAmount('abc','IQD')).toBeNull();
});
test('handles 12-digit IQD and BigInt conversion', () => {
  expect(formatMoney(250000000,'IQD')).toBe('250,000,000');
  expect(toIqd(42000,'USD',1480000)).toBe(621600);
  expect(toIqd(99999999999,'USD',1480000)).toBe(1479999999985); // 999,999,999.99 × 1480, half away from zero
  expect(toIqd(-1,'USD',1500)).toBe(0); // −0.01 × 1.5 = −0.015 → rounds to −0, returned as 0
  expect(toIqd(12500,'IQD',1000)).toBe(12500);
});
test('parseRate', () => {
  expect(parseRate('1480')).toBe(1480000);
  expect(parseRate('1478.5')).toBe(1478500);
  expect(parseRate('0')).toBeNull();
});
// keypad.test.ts
test('000 key and limits', () => {
  expect(applyKey('12','000','IQD')).toBe('12000');
  expect(applyKey('','000','IQD')).toBe('');
  expect(applyKey('0','5','IQD')).toBe('5');
  expect(applyKey('999999999999','1','IQD')).toBe('999999999999'); // max 12 integer digits
  expect(applyKey('12','.','IQD')).toBe('12');        // IQD has no decimals
  expect(applyKey('12.34','5','USD')).toBe('12.34');  // max 2 decimals
  expect(applyKey('120','back','IQD')).toBe('12');
  expect(keypadToMinor('12.5','USD')).toBe(1250);
});
```

- [ ] **Step 2:** Run `npx jest tests/domain/money.test.ts tests/domain/keypad.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the three files.
  - Digit normalisation maps U+0660–0669 and U+06F0–06F9 to 0–9.
  - `٬` and `,` are thousands separators; `٫` and `.` are the decimal mark.
  - `toIqd` computes `BigInt(minor) * BigInt(rateMilli)`, divided by `10^decimals * 1000` with half-away-from-zero rounding, then converted back to Number.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat(domain): money, currency, keypad`.

### Task 2: Local schema and SQLite repository

**Files:**
- Create: `src/domain/types.ts`, `src/data/schema.ts`, `src/data/repository.ts`, `src/data/sqliteRepository.ts`, `drizzle.config.ts`, generated `drizzle/` migrations
- Test: `tests/data/sqliteRepository.test.ts` (uses `drizzle-orm/better-sqlite3` with `:memory:`)

**Interfaces:**
- Produces (`src/domain/types.ts`). Every row type also has `id, budgetId, updatedAt: string, deleted: boolean`.
  - `Budget{name, baseCurrency:'IQD'}`
  - `Account{name, type:'cash'|'card'|'wallet'|'liability', currency:CurrencyCode, closed:boolean, sort:number, icon:string|null}`
  - `CategoryGroup{name, sort, hidden:boolean}`
  - `Category{groupId, name, sort, hidden:boolean, icon:string|null, color:string|null, systemKey:'rta'|'bank_fees'|'fx_rate_change'|null, target:Target|null}`
  - `Payee{name, defaultCategoryId:string|null}`
  - `Transaction{accountId, date, time:string|null, amount:number, amountIqd:number, rateMilli:number, payeeId:string|null, categoryId:string|null, name:string|null, kind:'normal'|'transfer'|'adjustment'|'revaluation'|'split', transferPeerId:string|null, transferAccountId:string|null, cleared:'uncleared'|'cleared'|'reconciled', approved:boolean, categorySource:'manual'|'learned'|'captured', flag:string|null}`
  - `Subtransaction{transactionId, categoryId, amount, amountIqd, name:string|null}`
  - `Assignment{categoryId, month, amountIqd}`
  - `TransferShortcut{name, fromAccountId, toAccountId, amount:number|null, fee:number|null}`
  - `RateEntry{currency, rateMilli, source:'live'|'manual', effectiveAt:string, cleared:boolean}`
  - `Setting{key, value:string}` (local only, not synced)
  - `Outbox{table, rowId}` (local only)
- Produces `Repository` (`src/data/repository.ts`), all async:
  - `list<T>(table: TableName, where?: Partial<T>): Promise<T[]>`, excluding deleted rows
  - `get<T>(table, id): Promise<T|null>`
  - `upsert<T>(table, row: Omit<T,'updatedAt'|'deleted'> & Partial<…>): Promise<T>`. It sets `updatedAt = now`, `deleted = false` and, on SQLite, enqueues the row in the outbox.
  - `softDelete(table, id): Promise<void>`
  - `transaction<R>(fn: (repo: Repository)=>Promise<R>): Promise<R>`
  - `TableName = 'budgets'|'accounts'|'category_groups'|'categories'|'payees'|'transactions'|'subtransactions'|'assignments'|'transfer_shortcuts'|'rates'`
  - `Target` is defined in Task 4 (types.ts holds it; JSON column)
- `createSqliteRepository(db: BaseSQLiteDatabase<'sync'|'async', any>, budgetId: string): Repository`
- Unique constraint: one `assignments` row per (`category_id`, `month`) among non-deleted rows.

- [ ] **Step 1:** Write tests:
  - `upsert sets updatedAt and outbox`
  - `softDelete hides from list but keeps row`
  - `assignment upsert by (category, month) replaces, not duplicates`
  - `transaction() rolls back on throw`
- [ ] **Step 2:** Run `npx jest tests/data/sqliteRepository.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the schema (snake_case columns, camelCase TS), the repository and `npx drizzle-kit generate`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(data): schema and sqlite repository`.

### Task 3: Budget engine

**Files:**
- Create: `src/domain/budget.ts`
- Test: `tests/domain/budget.test.ts`

**Interfaces:**
- Consumes: the types from Task 2.
- Produces:
  - `computeBudget(input: BudgetInput, month: string): MonthView`
  - `BudgetInput = { categories: Category[]; transactions: Transaction[]; subtransactions: Subtransaction[]; assignments: Assignment[] }`
  - `MonthView = { month; readyToAssign: number; needsCategory: number; overspentLastMonth: number; rows: Record<categoryId, {assigned:number; activity:number; available:number; carried:number}> }`

Rules (copied from the spec). All values are `amountIqd`:
- **Lines.** A non-split transaction contributes one line `(categoryId, month(date), amountIqd)`. A `split` transaction contributes one line per subtransaction. `transfer` rows contribute nothing.
- **Inflow to Ready to Assign.** A line counts toward Ready to Assign (RTA) when its category has `systemKey 'rta'`, its category is `'fx_rate_change'`, or it is a `revaluation`/`adjustment` with `categoryId` null mapped to RTA.
- **Uncategorised lines** (`kind normal`, `categoryId` null) also count toward RTA, and are summed into `needsCategory` for that month.
- **Per category per month:** `available(c,m) = max(available(c,m−1),0) + assigned(c,m) + activity(c,m)`, where `carried = max(available(c,m−1),0)`.
- **Ready to Assign:** `RTA(m) = Σ_{k≤m} inflowRTA(k) − Σ_{all k} assigned(k) + Σ_{k<m} Σ_c min(available(c,k),0)`.
- Months iterate from the earliest month present to `m`. Deleted rows are ignored.

- [ ] **Step 1: Write failing tests**

```ts
// helpers: cat(id,systemKey?), tx({cat, date, iqd, kind?}), asg(cat, month, iqd)
test('income, assignment, spending in one month', () => {
  const v = computeBudget({categories:[rta, groceries], transactions:[tx({cat:'rta',date:'2026-12-01',iqd:1000000}), tx({cat:'groceries',date:'2026-12-05',iqd:-147500})], subtransactions:[], assignments:[asg('groceries','2026-12',330000)]}, '2026-12');
  expect(v.readyToAssign).toBe(670000);
  expect(v.rows.groceries).toEqual({assigned:330000, activity:-147500, available:182500, carried:0});
});
test('positive available carries; overspending hits next month RTA', () => {
  // Nov: assign 50k eating out, spend 68k → available −18k; groceries 20k left
  const v = computeBudget(/* Nov data + Dec income 0 */, '2026-12');
  expect(v.rows.eatingOut.carried).toBe(0);
  expect(v.rows.groceries.carried).toBe(20000);
  expect(v.overspentLastMonth).toBe(-18000);
  expect(v.readyToAssign).toBe(/* Nov RTA */ - 18000);
});
test('future assignment reduces current RTA', /* assign 100k in 2027-01; RTA for 2026-12 drops by 100k */);
test('split lines hit each category; transfers ignored');
test('uncategorised outflow reduces RTA and shows in needsCategory', /* −5,000 uncategorised → needsCategory −5000, RTA −5000 */);
test('back-dated edit ripples forward', /* change an Oct spend from −10k to −30k; Dec available & RTA reflect −20k */);
```

- [ ] **Step 2:** Run `npx jest tests/domain/budget.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `computeBudget`. Build a per-month line index once, then iterate months ascending. It must stay O(lines + months×categories).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(domain): budget engine`.

### Task 4: Targets, "needed this month", auto-assign

**Files:**
- Create: `src/domain/targets.ts`, `src/domain/autoAssign.ts`; add `Target` to `src/domain/types.ts`
- Test: `tests/domain/targets.test.ts`, `tests/domain/autoAssign.test.ts`

**Interfaces:**
- Produces:
  - `Target`, one of:
    - `{type:'monthly', amount}`
    - `{type:'weekly', amount, weekday:0..6}`
    - `{type:'by_date', amount, date:'YYYY-MM'}`
    - `{type:'refill', amount}`
    - `{type:'spending_limit', amount}`
  - `neededThisMonth(target: Target, row: {assigned, carried, activity, available}, month: string): number` — remaining to assign, never below 0
  - `targetProgress(target, row, month): number` — 0..1
  - `autoAssign(view: MonthView, categories: Category[], strategy: 'underfunded'|'assigned_last_month'|'spent_last_month', prev: MonthView|null): Record<categoryId, number>` — amounts to ADD. It never exceeds `view.readyToAssign`, filling categories in sort order.
  - `totalNeeded(view, categories, month): number`

- [ ] **Step 1:** Write the tests with these exact cases:
  - **monthly:** 500,000 with 300,000 assigned → 200,000.
  - **weekly:** 25,000 on Thursdays in 2026-12 (5 Thursdays) → 125,000.
  - **by_date:** 6,000,000 by 2027-06, carried 2,400,000, nothing assigned, month 2026-12 (7 months including this one) → ceil(3,600,000/7) = 514,286.
  - **refill:** up to 150,000 with available 90,000 → 60,000.
  - **spending_limit:** 150,000 → `150,000 − assigned`.
  - **Auto-assign:** RTA 100,000 with two underfunded categories needing 80,000 and 50,000 → `{a:80000, b:20000}`.
- [ ] **Step 2:** Run `npx jest tests/domain/targets.test.ts tests/domain/autoAssign.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(domain): targets and auto-assign`.

### Task 5: Transaction services — entries, transfers, categories, accounts

**Files:**
- Create: `src/domain/transfers.ts`, `src/domain/starterCategories.ts`, `src/data/services.ts`
- Test: `tests/domain/transfers.test.ts`, `tests/data/services.test.ts` (sqlite repo in memory)

**Interfaces:**
- Consumes: Repository (Task 2), money (Task 1).
- Produces:
  - `buildTransfer(input: {from: Account, to: Account, amount: number /*minor, from-currency*/, receivedAmount?: number /*minor, to-currency, required if currencies differ*/, fee?: number /*minor, from-currency*/, feeCategoryId: string, date, time, name?: string, rateMilliFrom: number}): Transaction[]`
    - It returns 2 rows (`kind 'transfer'`, linked by `transferPeerId`/`transferAccountId`), plus a `normal` fee row on the `from` account when `fee > 0`.
    - For cross-currency transfers, both sides use the actual rate implied by `receivedAmount`, so their `amountIqd` values are equal and opposite.
  - `STARTER_CATEGORIES: {group: string, categories: string[]}[]` — exactly the spec's list, plus a hidden System group containing Bank fees (`bank_fees`) and Rate change (`fx_rate_change`), and an Inflow: Ready to Assign category (`rta`).
  - In `services.ts`, `createServices(repo: Repository, getRate: (c: CurrencyCode)=>number)` returns:
    - `addTransaction(input: {accountId, date, time?, amount, payeeName?, categoryId?|null, name?, splits?: {categoryId, amount, name?}[], rateMilli?: number}): Promise<Transaction>`. Unknown payee names create a `Payee`. The payee's `defaultCategoryId` is learned from the last manual category. `rateMilli` defaults to `getRate(account.currency)`.
    - `updateTransaction(id, patch)` — recomputes `amountIqd` when the amount or rate changes; refuses reconciled rows unless `force: true`
    - `deleteTransaction(id)` — deleting one side of a transfer also deletes its peer
    - `addTransfer(input as buildTransfer minus resolved accounts, accountIds instead)`
    - `saveShortcut`, `listShortcuts`
    - `assign(categoryId, month, amountIqd)` (sets the value), `moveMoney(fromCategoryId, toCategoryId, month, amountIqd)` (moves between assignments)
    - `createCategory`, `updateCategory`, `reorder(table, ids[])`, `hideCategory`
    - `deleteCategory(id, replacementId: string)` — moves its transactions, subtransactions and assignments (summed per month) to the replacement
    - `mergeCategories(sourceId, targetId)`
    - `createAccount({name,type,currency,startingBalance})` — the starting balance becomes an `adjustment` transaction to RTA, named "Starting balance"
    - `closeAccount(id)`, `deleteAccount(id)` — refuses when the account has transactions
    - `seedBudget(name, selectedStarter: string[])`

- [ ] **Step 1:** Write tests:
  - `same-currency transfer has equal opposite amounts and no category`
  - `fee creates bank_fees expense` — 250,000 withdrawal with a 2,000 fee: the from account changes −252,000, the to account +250,000
  - `USD→IQD exchange uses actual rate` — $100 → 148,000: rateMilli is 1,480,000 on both sides and amountIqd is ∓148,000
  - `transfer to same account throws`
  - `zero or negative rate throws`
  - `payee learns default category`
  - `starting balance is RTA adjustment`
  - `deleteCategory requires replacement` — it throws without one; with one, assignments are summed per month
  - `deleteAccount refuses when transactions exist`
  - `deleting one transfer side deletes peer`
  - `moveMoney keeps total assigned constant`
- [ ] **Step 2:** Run `npx jest tests/domain/transfers.test.ts tests/data/services.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: transaction, transfer, category and account services`.

### Task 6: Rates, revaluation, reconcile

**Files:**
- Create: `src/domain/rates.ts`, `src/domain/revaluation.ts`, `src/domain/reconcile.ts`, `src/platform/fx.ts`; extend `services.ts`
- Test: `tests/domain/rates.test.ts`, `tests/domain/revaluation.test.ts`, `tests/domain/reconcile.test.ts`, `tests/platform/fx.test.ts`

**Interfaces:**
- Produces:
  - `effectiveRate(currency, entries: RateEntry[]): number | null`
    - IQD returns 1000.
    - An active manual entry (latest manual with `cleared:false`) beats live rates. Otherwise the latest live rate applies, otherwise null.
  - `computeRevaluation(accounts: Account[], transactions: Transaction[], rates: (c)=>number|null, date: string, existing: Transaction[]): Transaction[]`
    - It returns at most one `revaluation` row per foreign currency for `date`, with `categoryId` set to the `fx_rate_change` category.
    - `amount` is 0 in a foreign account's currency; `amountIqd = Σ toIqd(balance) − Σ booked amountIqd` across non-closed accounts of that currency.
    - If a row for that currency and date already exists, it updates that row instead of adding another.
    - Pick the first open account of the currency as the carrier.
  - `reconcile(account, transactions, actualBalanceMinor, date, rateMilli): {adjustment: Transaction|null, toReconcile: string[]}`
    - The adjustment is categorised to `rta` and named "Reconciliation adjustment".
    - Cleared transactions become reconciled.
  - `fetchLiveRates(fetchFn = fetch): Promise<Partial<Record<CurrencyCode, number /*rateMilli IQD per unit*/>>>`
    - It requests `https://open.er-api.com/v6/latest/USD` and derives `IQD per X = rates.IQD / rates.X`.
    - It returns `{}` on any error and never throws.
  - Service `refreshRates()`: runs on app open and at most hourly. It writes `live` RateEntry rows and then calls `computeRevaluation` for today.
  - Services `setManualRate(currency, rateMilli)` and `clearManualRate(currency)`.

- [ ] **Step 1:** Write tests:
  - `manual beats live until cleared`
  - `revaluation +12,600 when $420 booked at 1450 and rate is 1480` — booked 609,000, value 621,600
  - `second revaluation same day updates not duplicates`
  - `no revaluation for IQD-only budgets`
  - `reconcile creates difference adjustment and locks cleared`
  - `reconcile with matching balance creates no adjustment`
  - `fx parses er-api payload` — fixture `{rates:{USD:1,IQD:1310,EUR:0.92}}` gives USD 1,310,000 and EUR 1,423,913, rounded
  - `fx returns {} on network error`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: rates, revaluation, reconcile`.

### Task 7: Supabase schema, RLS and web repository

**Files:**
- Create: `supabase/migrations/0001_init.sql`, `src/data/supabaseRepository.ts`, `src/platform/supabase.ts`
- Test: `tests/data/sql.test.ts` (PGlite), `tests/data/supabaseRepository.test.ts` (fake client)

**Interfaces:**
- Produces:
  - **Tables:** Postgres tables mirroring Task 2 (snake_case, `amount`/`amount_iqd` as `bigint`, `target` as `jsonb`), each with `server_updated_at timestamptz` maintained by trigger `set_server_updated_at`.
  - **Last-write-wins guard:** trigger `lww_guard` is a BEFORE UPDATE that returns OLD when `NEW.updated_at < OLD.updated_at`.
  - **Membership:** `budget_members(budget_id, user_id uuid references auth.users, role text default 'owner')`.
  - **Row-level security:** RLS on every table, using `budget_id in (select budget_id from budget_members where user_id = auth.uid())`.
  - **Budget creation:** RPC `create_budget(p_id uuid, p_name text)` inserts the budget and the owner membership.
  - `createSupabaseRepository(client: SupabaseClient, budgetId: string): Repository` — the same interface, writing straight to Postgres (`upsert` with `onConflict: 'id'`).
  - `supabase: SupabaseClient` is built from `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. Session storage is SecureStore on native and localStorage on web.

- [ ] **Step 1:** Write tests. In PGlite, create the `auth` schema stub (`auth.users`, `auth.uid()` reading `current_setting('request.jwt.claim.sub')`) and run the migration. Tests:
  - `rls hides other users' budgets`
  - `lww_guard keeps newer row`
  - `server_updated_at advances on update`
  - `supabaseRepository.upsert sends snake_case with onConflict id`
- [ ] **Step 2:** Run `npx jest tests/data/sql.test.ts tests/data/supabaseRepository.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(data): supabase schema, RLS, web repository`.

### Task 8: Sync engine (Android)

**Files:**
- Create: `src/data/sync/merge.ts`, `src/data/sync/syncEngine.ts`
- Test: `tests/data/sync.test.ts` (sqlite in memory plus an in-memory fake remote that implements `RemoteStore`)

**Interfaces:**
- Produces:
  - `interface RemoteStore { push(table, rows[]): Promise<void>; pullSince(table, cursor: string|null): Promise<{rows: any[]; cursor: string|null}> }`, plus `supabaseRemote(client)`.
  - `mergeRow(local|null, remote): 'take_remote'|'keep_local'` — newer `updatedAt` wins; ties go to remote.
  - `createSyncEngine({db, repo, remote, budgetId, tables}): { syncNow(): Promise<SyncResult>; start(): void /* on app foreground, after local writes debounced 2s, every 60s online */; stop(): void; status$: subscribe((s:'idle'|'syncing'|'offline'|'error')=>void) }`
  - Order: push the outbox (batched per table; a row is removed from the outbox only after the push succeeds), then pull per table in dependency order (`budgets`, `accounts`, `category_groups`, `categories`, `payees`, `transactions`, `subtransactions`, `assignments`, `transfer_shortcuts`, `rates`). Cursors are stored in `settings`.

- [ ] **Step 1:** Write tests:
  - `offline writes queue and push on next sync`
  - `retry push is idempotent` — the push fails after the remote stored the rows; the next sync leaves no duplicates and an empty outbox
  - `newer remote wins, older remote ignored`
  - `soft delete propagates both ways`
  - `pull cursor advances and is persisted`
- [ ] **Step 2:** Run `npx jest tests/data/sync.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(data): sync engine`.

### Task 9: UI kit

**Files:**
- Create: `src/ui/components/{Button,Pill,AmountText,Keypad,ListRow,Sheet,Chip,MonthSwitcher,Tip}.tsx`
- Test: `tests/ui/components.test.tsx`

**Interfaces:**
- Produces:
  - `<Pill status:'funded'|'under'|'over'|'neutral'>{text}</Pill>`
  - `<AmountText minor currency size? tone?: 'auto'|'ink'>` — 'auto' colours negatives with `overFg`
  - `<Keypad value currency onChange(digits)>` — 3×4 grid: 1–9, `000` (or `.` for 2-decimal currencies), `0`, and back (aria label "Delete digit"); uses `applyKey`
  - `<Button variant:'primary'|'dark'|'chip'|'ghost' onPress label>`
  - `<ListRow title subtitle? right? onPress?>`
  - `<Sheet visible onClose>` — bottom sheet, radius 28, grab handle
  - `<Chip selected? onPress label>`
  - `<MonthSwitcher month onChange>` — shows 'Dec 2026'
  - `<Tip id title body>` — shown once per id; dismissal is stored in settings key `tip:<id>`
  - `pillStatus(available:number, needed:number): Pill['status']` — <0 'over', needed>0 'under', else 'funded'

- [ ] **Step 1:** Write tests:
  - `keypad 000 builds 12000`
  - `keypad shows '.' for USD`
  - `pillStatus mapping`
  - `Tip hides after dismiss`
  - `AmountText renders −18,000 in overFg`
- [ ] **Step 2:** Run `npx jest tests/ui/components.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement to match the Paper mockup styles.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(ui): component kit`.

### Task 10: Auth, app shell, app lock, data providers

**Files:**
- Create: `app/_layout.tsx` (replace), `app/(auth)/sign-in.tsx`, `app/(auth)/sign-up.tsx`, `app/(tabs)/_layout.tsx`, `app/(tabs)/more.tsx`, `src/platform/appLock.ts`, `src/features/session.tsx`
- Test: `tests/platform/appLock.test.ts`, `tests/features/session.test.tsx`

**Interfaces:**
- Produces:
  - `useSession(): {user, budgetId|null, signIn(email,pw), signUp(email,pw), signInWithGoogle(), signOut()}`
  - `useRepo(): Repository` — SQLite on Android, Supabase on web
  - `useServices()`
  - `useBudget(month): MonthView`, which recomputes on repo change events
  - `shouldLock(lastBackgroundAt: number|null, now: number, timeoutSec: number, enabled: boolean): boolean`
  - `useAppLock()` — prompts through `expo-local-authentication` with device credential fallback
  - Settings keys `lock.enabled` (default `'true'` on Android) and `lock.timeoutSec` (default `'60'`). The lock is never used on web.
  - Routing: no session → sign-in; a session without a budget → onboarding; otherwise tabs Plan / Accounts / More.

- [ ] **Step 1:** Write tests:
  - `shouldLock`: true when enabled and the app was backgrounded longer than the timeout; false when disabled; true on cold start (`lastBackgroundAt` null)
  - `routes to onboarding when no budget`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Google sign-in uses Supabase OAuth with `expo-auth-session` and redirect scheme `budgetapp://auth`.
  - Sign-out wipes the local DB after a final sync.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: auth, shell, app lock`.

### Task 11: Onboarding

**Files:**
- Create: `app/onboarding/index.tsx`, `src/features/onboarding/*`
- Test: `tests/features/onboarding.test.tsx`

**Interfaces:**
- Consumes: `seedBudget`, `createAccount` (Task 5), `create_budget` RPC (Task 7).
- Steps, in order:
  1. **Welcome**, plus a 4-rule intro. Copy: "Give every dinar a job", "Plan for big expenses", "Roll with the punches", "Age your money", one plain sentence each.
  2. **Name your budget.**
  3. **Accounts:** pre-filled suggestions Qi Card (card, IQD), FIB (wallet, IQD), FastPay (wallet, IQD), Cash · wallet (cash, IQD), Cash · home (cash, IQD), USD cash (cash, USD). Each can be toggled, renamed and given a starting balance, and you can add your own.
  4. **Categories:** the starter list with all categories pre-ticked.
  5. **USD rate:** the live rate pre-filled, editable, and saved as manual if changed.
  6. **Done** → Plan, with the RTA tip.

- [ ] **Step 1:** Write test `completing onboarding creates budget, chosen accounts with starting balances, chosen categories; RTA equals sum of IQD starting balances` (Qi Card 1,240,000 + Cash 85,000 → RTA 1,325,000).
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit `feat: onboarding`.

### Task 12: Plan screen

**Files:**
- Create: `app/(tabs)/plan.tsx`, `src/features/plan/{PlanScreen,AssignSheet,MoveMoneySheet,CategoryRow,RtaBanner}.tsx`
- Test: `tests/features/plan.test.tsx`

**Interfaces:**
- Consumes: `useBudget`, `assign`, `moveMoney`, `autoAssign`, `neededThisMonth`, `targetProgress`, `pillStatus`.
- Layout follows mockup B:
  - Header: MonthSwitcher, Search, Edit (→ `categories`).
  - RTA banner: dark `#15171A` with white text, a subtitle "Needed this month: X" (from `totalNeeded`), and an "Assign" button that opens auto-assign choices. When RTA is below 0 the banner turns `overBg`/`overFg` with the text "Assigned too much — take some back".
  - Filter chips: All / Underfunded / Overspent (with a count).
  - Groups: uppercase muted header; white rounded cards; rows show the name, a progress bar (when a target exists), the target subtitle, and an Available pill.
  - A "Needs a category" row appears at the top when `needsCategory ≠ 0`.
  - A FAB "+" opens `add`.
- Tap a row → AssignSheet: Keypad for the assigned amount, Needed and Available lines, and "Move money" / "Cover overspending", which picks a source category.

- [ ] **Step 1:** Write tests:
  - `renders RTA 350,000 and Groceries pill 182,500 funded`
  - `overspent filter shows only negative rows`
  - `assign sheet sets assignment and RTA updates`
  - `cover overspending moves from chosen category`
  - `negative RTA shows warning copy`
  - `banner shows Needed this month 200,000`
- [ ] **Step 2:** Run `npx jest tests/features/plan.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement. Use FlashList or virtualised `SectionList` for rows.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: plan screen`.

### Task 13: Category management and targets

**Files:**
- Create: `app/categories.tsx`, `app/category/[id].tsx`, `src/features/categories/*`
- Test: `tests/features/categories.test.tsx`

**Interfaces:**
- Consumes: Task 5 category services, Task 4 `Target`.
- Covers:
  - create, rename, reorder (drag or up/down buttons), hide and delete groups and categories
  - delete requires picking a replacement
  - merge
  - icon picker (24 curated stroke icons) and colour picker (8 colours)
  - target editor offering the 5 target types
  - the "Money owed" group, where "Add person" creates a category "Lent to <name>"

- [ ] **Step 1:** Write tests:
  - `create category in group appears on plan`
  - `delete asks for replacement and moves transactions`
  - `weekly target saves weekday`
  - `add person creates Lent to Karwan`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: category management and targets`.

### Task 14: Accounts and register

**Files:**
- Create: `app/(tabs)/accounts/index.tsx`, `app/(tabs)/accounts/[id].tsx`, `src/features/accounts/*`
- Test: `tests/features/accounts.test.tsx`

**Interfaces:**
- **List:** each account shows its native balance plus `≈ IQD` for foreign currencies. A total in IQD comes first. Liability ("I owe") accounts are listed under their own heading, and closed accounts are collapsed. An "Add account" button sits at the bottom.
- **Register:**
  - Running balance; search by payee, name, category or amount.
  - Filters for uncleared and flagged.
  - Swipe or tap to toggle cleared; tap a row to edit (opens `add` in edit mode).
  - A "Reconcile" button asks "Is your balance X?" with Yes/No. On No you enter the balance and an adjustment is made.
  - Close account.

- [ ] **Step 1:** Write tests:
  - `total shows USD at effective rate`
  - `running balance after edits`
  - `reconcile no-match creates adjustment`
  - `liability account listed under I owe`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: accounts and register`.

### Task 15: Quick add and transfers

**Files:**
- Create: `app/add.tsx`, `src/features/transactions/{QuickAdd,TransferForm,SplitEditor,PayeeField,CategoryPicker,AccountPicker}.tsx`
- Test: `tests/features/quickAdd.test.tsx`

**Interfaces:**
- Consumes: Task 5 `addTransaction`, `addTransfer` and shortcuts; Task 9 Keypad.
- Layout follows the "Quick add" mockup:
  - Expense / Income / Transfer segmented control, a big amount with a currency chip (the account's currency; it can be overridden for display only), and an optional **Name / note** under the amount.
  - Rows: Payee (autocomplete), Category (shows "· X left"), From/To account, Date (default now).
  - Suggested categories: the payee's default plus the 2 most-used.
  - Keypad, and a Save button labelled "Save expense", "Save income" or "Save transfer".
  - For a foreign-currency account, a "Rate" row shows the effective rate, editable per transaction.
- **Transfer mode:**
  - From and To account chips, plus saved shortcut chips at the top ("ATM: Qi → Wallet"). A shortcut fills both and an optional amount.
  - An optional Fee field.
  - When currencies differ, a second amount, "You received", shows the implied rate.
  - "Save as shortcut" toggle.
- Route params `mode=expense|income|transfer` and `accountId?` are deep-linkable (`budgetapp://add?mode=transfer`) for stage-2 widgets.
- Saving within 3 taps after typing the amount: the category is prefilled from the payee and the account defaults to the last used.

- [ ] **Step 1:** Write tests:
  - `expense with name only saves (no payee)`
  - `000 key then save creates −12,000`
  - `income goes to RTA by default`
  - `transfer shortcut prefills and saves pair + fee`
  - `USD purchase with custom rate stores rateMilli`
  - `split totals must equal amount (Save disabled otherwise)`
  - `deep link mode=transfer opens transfer tab`
- [ ] **Step 2:** Run `npx jest tests/features/quickAdd.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: quick add and transfers`.

### Task 16: Settings — rates, security, export

**Files:**
- Create: `app/settings/rates.tsx`, `app/settings/security.tsx`, `app/settings/export.tsx`, `src/platform/export.ts`; link them from `more.tsx`
- Test: `tests/platform/export.test.ts`, `tests/features/settings.test.tsx`

**Interfaces:**
- Produces:
  - `exportJson(repo): Promise<string>` — every table, with `{version:1, exportedAt, budget, ...tables}`
  - `exportTransactionsCsv(repo): Promise<string>` — header `date,account,payee,name,category,amount,currency,amount_iqd,rate,cleared`; amounts in major units with a dot decimal
  - On Android the file is shared through `expo-sharing`; on web it is downloaded.
- **Rates screen:** for each foreign currency in use, shows the live rate and its time, a manual override field, and "Use live rate" (clears the manual rate).
- **Security:** an app-lock toggle and a timeout choice (immediately / 1 min / 5 min).
- **More** also holds: Categories, Sign out (confirm), Help (re-show tips).

- [ ] **Step 1:** Write tests:
  - `csv escapes commas and quotes`
  - `json round-trips row counts`
  - `manual rate override shows and clears`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat: settings, rates, export`.

### Task 17: Web layout and smoke test

**Files:**
- Modify: `app/(tabs)/_layout.tsx` (at widths ≥1024 use side navigation, with Plan and the account register side by side on the Plan route)
- Create: `tests/e2e/web-smoke.spec.ts`, `playwright.config.ts`

**Interfaces:**
- The web build needs `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. When they are absent it shows "Not connected — configure Supabase" instead of crashing.

- [ ] **Step 1:** Write a Playwright test against `npx expo export -p web` served statically. With a test env using a fake repository (`EXPO_PUBLIC_FAKE_REPO=1`), it signs in, adds an expense, and sees RTA change and the register row. It runs at widths 390 and 1280.
- [ ] **Step 2:** Run `npx playwright test --trace off`. Expected: FAIL.
- [ ] **Step 3:** Implement the responsive layout and the fake-repo flag (tests only).
- [ ] **Step 4:** Run `npx playwright test --trace off`. Expected: PASS at both widths.
- [ ] **Step 5:** Commit `feat(web): responsive layout and smoke test`.

### Task 18: Go live (needs the user)

**Files:**
- Create: `eas.json` (profile `preview` → `android.buildType: "apk"`), `app.config.ts` (scheme `budgetapp`, Android package `app.budget.personal`, name "Budget"), `docs/SETUP.md` (step-by-step for the user)

- [ ] **Step 1:** Guide the user through creating free Supabase, GitHub and Expo accounts (`docs/SETUP.md`). Get the Supabase access token, then the Expo token, through the secure credential form.
- [ ] **Step 2:** Apply `0001_init.sql` to the user's project. Enable email and Google auth with redirect `budgetapp://auth` and the web URL. Verify with a test sign-up, then delete that test user.
- [ ] **Step 3:** Build the APK with `eas build -p android --profile preview`. Expected: a download URL for the `.apk`. Download the keystore with `eas credentials` and upload it to the user's Google Drive (the user approves the upload).
- [ ] **Step 4:** Push to the user's GitHub repo. Deploy `expo export -p web` to GitHub Pages through an Actions workflow. Expected: the site loads and the user can sign in.
- [ ] **Step 5:** The user installs the APK, signs in, and completes onboarding. Check: an expense added on the phone appears on the web within 60 s.
- [ ] **Step 6:** Commit `chore: release config and setup guide`.
