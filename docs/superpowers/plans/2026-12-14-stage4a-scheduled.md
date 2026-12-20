# Stage 4a Scheduled Transactions and Bill Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Repeating expenses, income and transfers that show under "Coming up" on Plan, are entered automatically as needs-approval rows (on device, on web and from the widget task), send local bill reminders on Android, and feed the forecast.

**Architecture:** A pure domain module (`src/domain/schedule.ts`) works out occurrence dates by index from `start_date` + `rule` + `anchor_day`. It also derives a deterministic UUIDv5 for each occurrence (`scheduleId|YYYY-MM-DD`), so every device writes the same transaction id and row-level LWW sync de-duplicates. A new synced table `scheduled_transactions` follows the existing pattern: Drizzle schema + generated SQLite migration, Supabase `0002_scheduled.sql` with the 0001 RLS/LWW pattern, `TableName`/`ALL_TABLES`/`SYNC_ORDER`. `transactions` gains a nullable `schedule_id`. `src/data/scheduleServices.ts` enters occurrences through the same transaction-scoped writers `addTransaction`/`addTransfer` use. Reminders are planned by a pure function and handed to a platform module (`expo-notifications` on native, a no-op on web).

**Tech Stack:** Expo SDK 58, RN 0.88, expo-router, TypeScript strict, Drizzle (expo-sqlite / better-sqlite3 in tests) + Supabase PostgREST, jest-expo + RNTL 14, PGlite for SQL tests, Playwright 1.63 (web export with `EXPO_PUBLIC_FAKE_REPO=1`), `expo-notifications` (new).

**Spec:** `docs/superpowers/specs/2026-12-14-scheduled-transactions-design.md`

## Global Constraints

- Branch `feat/stage4a-scheduled`. The only new dependency is `expo-notifications`, installed with `npx expo install expo-notifications` (SDK-58-matched version). It is native, so reminders only work in a new native build (`eas build -p android` or `npx expo run:android`). The EAS build quota blocker noted on `main` applies. Jest and web must not need the native module.
- Repeat options, exact labels and order: `Never` (default) · `Every week` · `Every 2 weeks` · `Every month` · `Every 3 months` · `Every year` · `Custom` (every N days / weeks / months).
- Ends: `Never` / `On a date` / `After N times`. The first date is the transaction date. Works for expense, income and transfer (including to/from "I owe" accounts).
- Coming up: collapsible section above the Plan groups, next **30** days, soonest first; each row shows date, name, category badge, amount and account. Tapping a row opens the schedule edit screen (change, skip next, delete). Buttons are `Enter now` and `Skip`.
- Auto-enter: every occurrence with date ≤ today, on app open, web load and the headless widget task. Rows are `approved=false` and show a small `Scheduled` tag. Transaction id is UUIDv5 of `scheduleId|YYYY-MM-DD`. Occurrences older than **60** days are not back-filled (only the latest is created).
- Reminders: per-schedule `Remind me`, on by default for expenses. Local notification at **09:00** local the day before (`Rent — IQD 400,000 tomorrow`) and on the day if not yet entered. On every schedule change and app open: cancel all, then schedule the next **30** days, capped at **50**. Denied permission shows exactly `Notifications are off in Android settings`. Tapping a notification opens the schedule. Web has no notifications.
- Forecast: adds scheduled income/spending per future month. The pace subtracts the monthly equivalent of scheduled amounts (floor 0). The basis line gains `+ your scheduled items`.
- Table `scheduled_transactions` columns (spec): `id, budget_id, account_id, transfer_account_id (nullable), category_id (nullable), payee_id (nullable), name, amount (minor units, account currency, signed like transactions), rule (json {freq:'day'|'week'|'month'|'year', every:int≥1}), start_date, end_date (nullable), max_count (nullable), entered_count, next_date, remind (bool), updated_at, deleted`, plus `anchor_day`.
- Out of scope: split schedules, variable amounts, calendar grid, reminders for lent money.

## Decisions (ambiguities resolved here)

1. **Occurrence index model.** Occurrence *k* is computed from `start_date` (not chained from the previous date), so month clamping never drifts. `anchor_day` = the start date's day of month. Month and year rules clamp to the month's last day; a yearly Feb 29 gives Feb 28 in non-leap years.
2. **`entered_count` counts every passed occurrence (entered *or* skipped).** It is the index of `next_date`, and `After N times` ends after N slots, skips included.
3. **`next_date` is nullable; null means finished.** Finished schedules are hidden from Coming up and reminders. Editing the rule or ends can revive one.
4. **60-day rule:** among due occurrences, those dated ≥ today − 60 days are created. Older ones are passed over and still counted. If none are left, only the latest due occurrence is created.
5. **Deterministic ids use UUIDv5** (RFC 4122, SHA-1) with the fixed namespace `3f6c1d2a-8b4e-4f7a-9c15-2d8e6b0a4c71`. A transfer's to-leg uses name `scheduleId|date|to`. Postgres `id uuid` columns accept these. No new dependency: SHA-1 is written in `src/domain/uuid5.ts`.
6. **Never rewrite an existing occurrence id.** `Repository` gains `getIncludingDeleted`, and auto-enter skips (but counts) an occurrence whose row exists live *or* soft-deleted. This means a deleted or edited auto-entered row is never brought back by a later auto-enter on this device.
7. **`transactions.schedule_id`** (nullable, both stores) marks the rows a schedule created. It drives the `Scheduled` tag and the "Edit schedule" link. The tag shows while `scheduleId !== null && !approved`.
8. **Creating a schedule enters its due occurrences at once, approved.** Saving a new entry with Repeat set calls `createSchedule`, which creates the schedule and every occurrence ≤ today (normally just the transaction itself) with `approved=true`, because the user just confirmed them. A future start date creates only the schedule. Only rows entered on app open, web load or by the widget task are `approved=false`.
9. **Editing an existing (non-scheduled) transaction with Repeat set** saves the edit, then calls `createSchedule` with `firstTransactionId`. That row gets `scheduleId`, and the schedule starts at index 1. An edited row that already has `scheduleId` shows an `Edit schedule` row instead of Repeat.
10. **Enter now** creates the schedule's next occurrence dated **today** (`approved=true`). Its id still comes from the scheduled date, so the other device's auto-enter of that date de-duplicates. It then advances the schedule.
11. **Schedule edits that change `rule` or `startDate` re-anchor.** The new start (default: the current `nextDate`) becomes index 0 and `enteredCount` resets to 0. `maxCount` becomes the remaining count (`max(maxCount − enteredCount, 1)`). Other field edits keep counting.
12. **Transfers:** a repeating transfer needs both accounts in the same currency. Repeat is hidden for cross-currency transfers, and the service refuses them with `Repeating transfers need two accounts in the same currency`. A repeating transfer has no fee (the Fee row is hidden while Repeat ≠ Never). `amount` is stored as the from-side signed amount (negative) and `account_id` is the from account.
13. **Splits:** Repeat is hidden while splitting. Split schedules are out of scope.
14. **Remind default:** on for expenses and for transfers into an "I owe" account (debt payments), off for income and other transfers. The draft stores `remind: boolean | null`, where null means "use the default".
15. **Coming up row buttons** (`Enter now`, `Skip`) appear only on each schedule's *next* occurrence. Later occurrences of the same schedule show without buttons. The section is hidden when there is nothing in the next 30 days. Its fold state uses `useFoldedGroups` with id `coming-up`.
16. **Auto-enter timing.** Web and unsynced device: right after services load. Synced device: after the first sync run of the session *ends* (status `idle`, `offline` or `error`), so another device's progress is pulled first when online. Also on every return to the foreground, and in the widget headless task after the queue drains. Failures are logged and never block the app.
17. **A schedule that cannot be entered** (account or category deleted, account closed) is skipped and left due. The rest of the batch continues, and `autoEnterDue` logs the error.
18. **Forecast window:** scheduled occurrences dated after today through the end of month *current+n* add to point *n*. Wallet effect per occurrence: a normal row on a wallet is its IQD value; wallet→"I owe" is the amount (negative); "I owe"→wallet is +|amount|; wallet↔wallet is 0. Monthly equivalents use 365.25/12 days per month. Scheduled income = positive normal rows on wallets; scheduled spending = negative normal rows on wallets plus wallet→"I owe" transfers. The shown Income/Spending = pace remainder (floor 0) + scheduled equivalent. Debt lines are unchanged.
19. **Notification copy:** title `{label} — {IQD 400,000} tomorrow` / `… today`, body `From {account name}`. Here `label` = schedule name, else payee name, else category name, else `Scheduled`. Android channel id is `bills` ("Bill reminders"). Foreground notifications show a banner with no sound.
20. **Supabase 0002 is re-runnable** (`if not exists` / `drop … if exists` before create), so the apply step can be retried safely.
21. **Custom `every` range:** 1–99. `maxCount` must be an integer ≥ 1. `endDate` must be ≥ `startDate`.

## Review Focus

1. **A deleted or edited auto-entered row reappears.** If the user deletes Tuesday's auto-entered rent and auto-enter runs again (resume, widget task, second device), it must stay deleted and an edit must stay edited. Owner: Task 2 test `autoEnterDue never rewrites an occurrence row that exists, even soft-deleted`.
2. **Month-end and leap-year anchors.** A schedule on the 31st, the 30th every 3 months, or yearly on Feb 29 must land on the month's last day and go back to the anchor day afterwards. Owner: Task 1 `occurrenceAt` clamp tests.
3. **Old schedule, first open after weeks away (or first sync on a new phone).** Only the last 60 days are entered, and a daily schedule years old must not create hundreds of rows. Owner: Task 1 `planCatchUp` tests.
4. **Schedule pointing at a deleted category or closed or deleted account.** One bad schedule must not stop the others from being entered, and must not crash app start. Owner: Task 2 test `autoEnterDue skips a schedule whose account is gone and enters the others`.
5. **Day-of reminder after 09:00.** Opening the app at 10:00 on the due day must not fire a past-dated notification at once, and a schedule already entered today must get no day-of reminder. Owner: Task 5 `planReminders` tests.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/domain/uuid5.ts` (create) | `uuidv5(name, namespace)`: RFC 4122 v5, pure TS SHA-1 |
| `src/domain/schedule.ts` (create) | rules, occurrence dates, catch-up plan, occurrence ids, upcoming list, monthly equivalent, labels |
| `src/domain/types.ts` (modify) | `ScheduleRule`, `ScheduledTransaction`; `Transaction.scheduleId` |
| `src/data/schema.ts`, `drizzle/0001_scheduled.sql` + `drizzle/meta/*` + `drizzle/migrations.js` (generated) | SQLite table + `transactions.schedule_id` |
| `supabase/migrations/0002_scheduled.sql` (create) | cloud table, column, triggers, RLS, grants |
| `src/data/repository.ts`, `sqliteRepository.ts`, `memoryRepository.ts`, `supabaseRepository.ts` (modify) | new table name; `getIncludingDeleted` |
| `src/data/sync/syncEngine.ts` (modify) | `SYNC_ORDER` gains the table |
| `src/domain/transfers.ts` (modify) | `TransferInput.peerId` |
| `src/data/services.ts` (modify) | transaction-scoped writers; `approved`/`scheduleId`/`peerId` inputs; `approveTransaction`; spreads schedule services |
| `src/data/scheduleServices.ts` (create) | create/update/delete/skip/enter-now/autoEnterDue |
| `src/features/schedules/RepeatRows.tsx`, `RepeatSheet.tsx`, `EndsSheet.tsx`, `repeatDraft.ts` (create) | Repeat / Ends / Remind me rows and sheets |
| `src/features/schedules/ScheduleEditScreen.tsx`, `app/schedule/[id].tsx` (create) | edit, skip next, enter now, delete |
| `src/features/transactions/EntryForm.tsx`, `TransferForm.tsx`, `QuickAdd.tsx` (modify) | Repeat rows, Approve, Edit schedule link |
| `src/features/plan/ComingUp.tsx` (create), `PlanScreen.tsx` (modify) | Coming up section |
| `src/features/accounts/RegisterRow.tsx` (modify) | `Scheduled` tag |
| `src/features/schedules/autoEnter.ts` (create), `src/features/data.tsx`, `src/features/widgets/headless.ts` (modify) | auto-enter triggers |
| `src/domain/reminders.ts` (create) | `planReminders` |
| `src/platform/notifications.ts`, `notifications.web.ts` (create) | expo-notifications wrapper / web no-op |
| `src/features/schedules/ReminderBridge.tsx`, `useReminderPermission.ts` (create), `app/_layout.tsx`, `app.config.ts`, `package.json` (modify) | reschedule, tap routing, permission |
| `src/domain/forecast.ts`, `src/features/reports/ForecastCard.tsx`, `ReportsScreen.tsx` (modify) | forecast with schedules |
| tests: `tests/domain/uuid5.test.ts`, `tests/domain/schedule.test.ts`, `tests/data/scheduleServices.test.ts`, `tests/domain/reminders.test.ts`, `tests/features/schedules.test.tsx`, `tests/e2e/scheduled.spec.ts` (create); `tests/data/sql.test.ts`, `tests/support/repositoryContract.ts`, `tests/features/plan.test.tsx`, `tests/features/data.test.tsx`, `tests/features/widgets/headless.test.ts`, `tests/domain/forecast.test.ts`, `tests/features/reports/cards.test.tsx`, `tests/appConfig.test.ts` (modify) | tests |

---

### Task 1: Pure schedule domain

**Files:**
- Create: `src/domain/uuid5.ts`, `src/domain/schedule.ts`
- Modify: `src/domain/types.ts`
- Test: `tests/domain/uuid5.test.ts`, `tests/domain/schedule.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces (in `src/domain/types.ts`):
  - `export type ScheduleRule = { freq: 'day' | 'week' | 'month' | 'year'; every: number }`
  - `export type ScheduledTransaction = RowBase & { accountId: string; transferAccountId: string | null; categoryId: string | null; payeeId: string | null; name: string | null; amount: number; rule: ScheduleRule; anchorDay: number; startDate: string; endDate: string | null; maxCount: number | null; enteredCount: number; nextDate: string | null; remind: boolean }`
  - `Transaction` gains `scheduleId: string | null`
- Produces (in `src/domain/uuid5.ts`): `uuidv5(name: string, namespace: string): string` (lowercase, hyphenated)
- Produces (in `src/domain/schedule.ts`):
  - `SCHEDULE_NAMESPACE = '3f6c1d2a-8b4e-4f7a-9c15-2d8e6b0a4c71'`
  - `type ScheduleShape = Pick<ScheduledTransaction, 'rule' | 'startDate' | 'anchorDay' | 'endDate' | 'maxCount'>`
  - `type Occurrence = { index: number; date: string }`
  - `shiftDays(date: string, n: number): string`
  - `assertRule(rule: ScheduleRule): void` (throws `Invalid repeat` unless freq is one of the four and `every` is an integer 1–99)
  - `occurrenceAt(s: ScheduleShape, index: number): string | null` (null past `maxCount` or `endDate`)
  - `occurrencesBetween(s: ScheduleShape & { enteredCount: number }, from: string, to: string): Occurrence[]` (indices ≥ enteredCount, dates in [from, to], ascending)
  - `planCatchUp(s: ScheduleShape & { enteredCount: number }, today: string, backfillDays?: number /* 60 */): { enter: Occurrence[]; nextIndex: number }`
  - `occurrenceId(scheduleId: string, date: string, side?: 'from' | 'to'): string`
  - `type UpcomingItem = { schedule: ScheduledTransaction; index: number; date: string; isNext: boolean }`
  - `upcoming(schedules: ScheduledTransaction[], from: string, to: string): UpcomingItem[]` (live, unfinished; sorted by date, then name, then id)
  - `monthlyEquivalent(amount: number, rule: ScheduleRule): number`
  - `REPEAT_PRESETS: { label: string; rule: ScheduleRule }[]` and `ruleLabel(rule: ScheduleRule): string`

- [ ] **Step 1: Write the failing tests**

`tests/domain/uuid5.test.ts`:
```ts
test('RFC 4122 vector', () => {
  expect(uuidv5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
});
test('non-ASCII names hash their UTF-8 bytes', () => {
  expect(uuidv5('إيجار', SCHEDULE_NAMESPACE)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
```

`tests/domain/schedule.test.ts` (`s(rule, start, extra?)` builds a `ScheduleShape` with `anchorDay = Number(start.slice(8))`, `endDate: null`, `maxCount: null`):
```ts
test('occurrenceId is UUIDv5 of scheduleId|date', () => {
  expect(occurrenceId('s1', '2026-12-14')).toBe('8c4c9427-4f91-59a7-beb6-627813a388b9');
  expect(occurrenceId('s1', '2026-12-14', 'to')).toBe('336408c2-f335-571c-8f53-d0495d5356db');
});
test('monthly on the 31st clamps and returns to the anchor', () => {
  const m = s({ freq: 'month', every: 1 }, '2027-01-31');
  expect([1, 2, 13].map((i) => occurrenceAt(m, i))).toEqual(['2027-02-28', '2027-03-31', '2028-02-29']);
});
test('every 3 months from the 30th', () => {
  const m = s({ freq: 'month', every: 3 }, '2026-11-30');
  expect([1, 2].map((i) => occurrenceAt(m, i))).toEqual(['2027-02-28', '2027-05-30']);
});
test('yearly on Feb 29', () => {
  const y = s({ freq: 'year', every: 1 }, '2028-02-29');
  expect([1, 4].map((i) => occurrenceAt(y, i))).toEqual(['2029-02-28', '2032-02-29']);
});
test('weeks and days', () => {
  expect(occurrenceAt(s({ freq: 'week', every: 2 }, '2026-12-14'), 2)).toBe('2027-01-11');
  expect(occurrenceAt(s({ freq: 'day', every: 1 }, '2026-12-14'), 18)).toBe('2027-01-01');
});
test('ends: max count and end date (inclusive)', () => {
  expect(occurrenceAt(s({ freq: 'month', every: 1 }, '2026-12-14', { maxCount: 3 }), 3)).toBeNull();
  const w = s({ freq: 'week', every: 1 }, '2026-12-14', { endDate: '2027-01-10' });
  expect(occurrenceAt(w, 3)).toBe('2027-01-04');
  expect(occurrenceAt(w, 4)).toBeNull();
});
test('planCatchUp keeps the last 60 days', () => {
  const r = planCatchUp({ ...s({ freq: 'week', every: 1 }, '2026-09-01'), enteredCount: 0 }, '2026-12-14');
  expect(r.enter.map((o) => o.date)).toEqual(['2026-10-20', '2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01', '2026-12-08']);
  expect(r.nextIndex).toBe(15);
});
test('planCatchUp with nothing in the window enters only the latest', () => {
  const r = planCatchUp({ ...s({ freq: 'year', every: 1 }, '2025-06-01'), enteredCount: 0 }, '2026-12-14');
  expect(r.enter).toEqual([{ index: 1, date: '2026-06-01' }]);
  expect(r.nextIndex).toBe(2);
});
test('planCatchUp on a years-old daily schedule enters at most 61 rows', () => {
  const r = planCatchUp({ ...s({ freq: 'day', every: 1 }, '2020-01-01'), enteredCount: 0 }, '2026-12-14');
  expect(r.enter).toHaveLength(61);
  expect(r.enter[0].date).toBe('2026-10-15');
});
test('planCatchUp respects enteredCount and max count', () => {
  const r = planCatchUp({ ...s({ freq: 'month', every: 1 }, '2026-10-20', { maxCount: 2 }), enteredCount: 1 }, '2026-12-14');
  expect(r).toEqual({ enter: [{ index: 1, date: '2026-11-20' }], nextIndex: 2 });
});
test('upcoming lists every occurrence in the window, soonest first, isNext on each schedule\'s first', () => { /* two weekly schedules, window 30 days; deleted and nextDate=null schedules excluded */ });
test('monthlyEquivalent', () => {
  expect(monthlyEquivalent(-90_000, { freq: 'month', every: 3 })).toBe(-30_000);
  expect(monthlyEquivalent(-70_000, { freq: 'week', every: 1 })).toBe(-304_375);
  expect(monthlyEquivalent(1_000, { freq: 'day', every: 1 })).toBe(30_438);
  expect(monthlyEquivalent(-1_000, { freq: 'day', every: 1 })).toBe(-30_438);
  expect(monthlyEquivalent(120_000, { freq: 'year', every: 1 })).toBe(10_000);
});
test('labels', () => {
  expect(REPEAT_PRESETS.map((p) => p.label)).toEqual(['Every week', 'Every 2 weeks', 'Every month', 'Every 3 months', 'Every year']);
  expect(ruleLabel({ freq: 'day', every: 5 })).toBe('Every 5 days');
  expect(ruleLabel({ freq: 'month', every: 1 })).toBe('Every month');
});
test('assertRule refuses every 0 and 100', () => { /* toThrow('Invalid repeat') */ });
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx jest tests/domain/uuid5.test.ts tests/domain/schedule.test.ts`
Expected: FAIL, "Cannot find module '../../src/domain/schedule'".

- [ ] **Step 3: Implement `src/domain/uuid5.ts` and `src/domain/schedule.ts`; add the types**

Dates are handled as UTC day numbers (no local-time `Date` math). `planCatchUp` must not iterate one date at a time from a years-old start: jump straight to the first index whose date is ≥ the cutoff (for day/week, use arithmetic; for month/year, the month difference), and keep "latest older due" as the fallback. Monthly equivalent factors: day `365.25/12/every`, week `365.25/(12*7)/every`, month `1/every`, year `1/(12*every)`. Round half away from zero (`divRoundHalfAway` in `src/domain/money.ts` or the same rule). UTF-8-encode the name by hand, without relying on `TextEncoder`. Adding `scheduleId` to `Transaction` makes `tsc` flag the object literals that build transactions (`buildTransfer`, services, test fixtures); set `scheduleId: null` there.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/domain && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/domain tests/domain
git commit -m "feat(domain): schedule rules, occurrence dates and deterministic occurrence ids"
```

---

### Task 2: Data layer: table, migrations (applied to Supabase), repositories, sync, services

**Files:**
- Modify: `src/data/schema.ts`, `src/data/repository.ts`, `src/data/sqliteRepository.ts`, `src/data/memoryRepository.ts`, `src/data/supabaseRepository.ts`, `src/data/sync/syncEngine.ts`, `src/domain/transfers.ts`, `src/data/services.ts`
- Create: `supabase/migrations/0002_scheduled.sql`, `src/data/scheduleServices.ts`; generated `drizzle/0001_scheduled.sql`, `drizzle/meta/0001_snapshot.json`, `drizzle/meta/_journal.json`, `drizzle/migrations.js`
- Test: `tests/data/sql.test.ts`, `tests/support/repositoryContract.ts`, `tests/data/scheduleServices.test.ts`, `tests/data/supabaseRepository.test.ts`

**Interfaces:**
- Consumes: Task 1 types and `occurrenceAt`, `planCatchUp`, `occurrenceId`, `assertRule`.
- Produces:
  - `TableName` gains `'scheduled_transactions'`; `tables.scheduled_transactions = scheduledTransactions`; `ALL_TABLES` and `SYNC_ORDER` include it, placed after `'payees'` and before `'transactions'`
  - `Repository.getIncludingDeleted<T>(table: TableName, id: string): Promise<T | null>` (the row as stored, including soft-deleted ones; scoped to the budget like `get`)
  - `AddTransactionInput` gains `approved?: boolean` (default true) and `scheduleId?: string | null`; `AddTransferInput` gains `peerId?: string`, `approved?: boolean`, `scheduleId?: string | null`; `TransferInput` gains `peerId?: string`
  - services: `approveTransaction(id: string): Promise<void>` (sets `approved: true` on the row and its transfer peer, `force: true`)
  - `src/data/scheduleServices.ts` → `createScheduleServices(repo, writers)` spread into `createServices`, exposing:
    - `type ScheduleInput = { accountId: string; transferAccountId?: string | null; categoryId?: string | null; payeeName?: string | null; name?: string | null; amount: number; rule: ScheduleRule; startDate: string; endDate?: string | null; maxCount?: number | null; remind: boolean; firstTransactionId?: string }`
    - `type SchedulePatch = Partial<Omit<ScheduleInput, 'firstTransactionId'>>`
    - `createSchedule(input: ScheduleInput, today?: string): Promise<ScheduledTransaction>`
    - `updateSchedule(id: string, patch: SchedulePatch, today?: string): Promise<ScheduledTransaction>`
    - `deleteSchedule(id: string): Promise<void>`
    - `skipNext(id: string): Promise<ScheduledTransaction>`
    - `enterNow(id: string, today?: string): Promise<ScheduledTransaction>`
    - `autoEnterDue(today?: string): Promise<number>` (occurrences entered, a transfer counting once; `today` defaults to `today()` from `serviceUtils`)

- [ ] **Step 1: Write the failing SQL tests**

In `tests/data/sql.test.ts`, read `0002_scheduled.sql` next to `MIGRATION` and `exec` it after 0001 in `beforeEach`. Then add:
```ts
test("rls hides other users' scheduled_transactions", async () => {
  // as superuser: insert a schedule in B_ALICE; as(BOB): select count(*) → 0; as(ALICE) → 1
});
test('scheduled_transactions has select/insert/update policies, RLS on, lww_guard, pull index', async () => {
  const p = await db.query(`select policyname from pg_policies where tablename = 'scheduled_transactions' order by 1`);
  expect(p.rows.map((r) => r.policyname)).toEqual(['scheduled_transactions_insert', 'scheduled_transactions_select', 'scheduled_transactions_update']);
  // an older updated_at upsert keeps the newer row
});
test('transactions.schedule_id exists and is nullable', async () => { /* information_schema.columns */ });
test('0002 can be applied twice', async () => { await db.exec(MIGRATION_2); });
```
Existing tests that loop over "every table" (`every table has RLS enabled and no delete policy`, `client roles get only the explicit grants`) must now also cover `scheduled_transactions`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/data/sql.test.ts`
Expected: FAIL, ENOENT for `0002_scheduled.sql`.

- [ ] **Step 3: Write `supabase/migrations/0002_scheduled.sql`**

Re-runnable (Decision 20). Contents:
- `alter table public.transactions add column if not exists schedule_id uuid;`
- `create table if not exists public.scheduled_transactions` with the 0001 row columns (`id uuid primary key`, `budget_id uuid not null references public.budgets(id)`, `updated_at timestamptz not null`, `deleted boolean not null default false`, `server_updated_at timestamptz not null default now()`) plus `account_id uuid not null`, `transfer_account_id uuid`, `category_id uuid`, `payee_id uuid`, `name text`, `amount bigint not null`, `rule jsonb not null check (rule->>'freq' in ('day','week','month','year') and (rule->>'every')::int between 1 and 99)`, `anchor_day smallint not null check (anchor_day between 1 and 31)`, `start_date text not null`, `end_date text`, `max_count integer check (max_count >= 1)`, `entered_count integer not null default 0`, `next_date text`, `remind boolean not null default false`
- `drop trigger if exists` + `create trigger` for `lww_guard` and `set_server_updated_at` (same functions as 0001); `create index if not exists scheduled_transactions_pull_idx on public.scheduled_transactions (budget_id, server_updated_at)`
- `alter table … enable row level security`; `drop policy if exists` + create the `_select`, `_insert` and `_update` policies with exactly the 0001 non-budget expression `budget_id in (select budget_id from public.budget_members where user_id = (select auth.uid()))`
- `revoke all on public.scheduled_transactions from anon, authenticated;` then `grant select, insert, update on public.scheduled_transactions to authenticated;` (Supabase default privileges grant ALL to new tables)

- [ ] **Step 4: Run the SQL tests**

Run: `npx jest tests/data/sql.test.ts`
Expected: PASS.

- [ ] **Step 5: Apply 0002 to the live project and verify**

The session proxy injects the Management API token for `api.supabase.com`, so the literal `proxy-injected` is correct.
```bash
python3 -c 'import json,sys; print(json.dumps({"query": sys.stdin.read()}))' < supabase/migrations/0002_scheduled.sql \
 | curl -sS -X POST https://api.supabase.com/v1/projects/xhnszdngbsjbizfraphr/database/query \
   -H 'Authorization: Bearer proxy-injected' -H 'Content-Type: application/json' -d @-
```
Expected: `[]` (no error object).

Verify the policies, RLS flag and column:
```bash
curl -sS -X POST https://api.supabase.com/v1/projects/xhnszdngbsjbizfraphr/database/query \
  -H 'Authorization: Bearer proxy-injected' -H 'Content-Type: application/json' \
  -d '{"query": "select policyname, cmd from pg_policies where schemaname = '\''public'\'' and tablename = '\''scheduled_transactions'\'' union all select '\''rls:'\'' || relrowsecurity::text, null from pg_class where oid = '\''public.scheduled_transactions'\''::regclass union all select '\''col:'\'' || column_name, null from information_schema.columns where table_schema = '\''public'\'' and table_name = '\''transactions'\'' and column_name = '\''schedule_id'\''"}'
```
Expected: `scheduled_transactions_insert` INSERT, `scheduled_transactions_select` SELECT, `scheduled_transactions_update` UPDATE, `rls:true`, `col:schedule_id`.

Verify that another user sees nothing. The block always raises, so nothing is kept:
```bash
curl -sS -X POST https://api.supabase.com/v1/projects/xhnszdngbsjbizfraphr/database/query \
  -H 'Authorization: Bearer proxy-injected' -H 'Content-Type: application/json' \
  -d '{"query": "do $$ declare b uuid := gen_random_uuid(); n int; begin insert into public.budgets (id, budget_id, updated_at, name) values (b, b, now(), '\''rls-check'\''); insert into public.scheduled_transactions (id, budget_id, updated_at, account_id, amount, rule, anchor_day, start_date) values (gen_random_uuid(), b, now(), gen_random_uuid(), -1, '\''{\"freq\":\"month\",\"every\":1}'\'', 1, '\''2026-12-01'\''); perform set_config('\''request.jwt.claim.sub'\'', gen_random_uuid()::text, true); execute '\''set local role authenticated'\''; select count(*) into n from public.scheduled_transactions; raise exception '\''rls-check visible=%'\'', n; end $$;"}'
```
Expected: an error message containing `rls-check visible=0`. Anything else (`visible=1`, a permission error before the count) means the RLS is wrong: stop and fix 0002.

- [ ] **Step 6: Write the failing repository and service tests**

In `tests/support/repositoryContract.ts`, add:
```ts
test('getIncludingDeleted returns soft-deleted rows; get does not', async () => { /* upsert account, softDelete, expect get null, getIncludingDeleted toMatchObject({ deleted: true }) */ });
test('scheduled_transactions round-trips rule JSON, remind and nullable columns', async () => {
  const s = await repo.upsert<ScheduledTransaction>('scheduled_transactions', { accountId: 'a', transferAccountId: null, categoryId: null, payeeId: null, name: 'Rent', amount: -400_000, rule: { freq: 'month', every: 1 }, anchorDay: 31, startDate: '2027-01-31', endDate: null, maxCount: null, enteredCount: 0, nextDate: '2027-01-31', remind: true });
  expect(await repo.get('scheduled_transactions', s.id)).toEqual(s);
});
test('transactions.scheduleId defaults to null', ...);
```
`tests/data/supabaseRepository.test.ts`: `getIncludingDeleted` queries by id and budget **without** a `deleted` filter.

`tests/data/scheduleServices.test.ts` (better-sqlite3 + `migrate(db, { migrationsFolder: './drizzle' })` + `createServices`, like `tests/data/services.test.ts`; seed with `seedBudget`; `TODAY = '2026-12-14'` passed explicitly):
- `createSchedule dated today enters it approved with the occurrence id`: the transaction has `id === occurrenceId(s.id, TODAY)`, `scheduleId === s.id`, `approved: true`, and the schedule has `enteredCount: 1`, `nextDate: '2027-01-14'`.
- `createSchedule in the future creates no transaction`: `enteredCount: 0`, `nextDate` = start.
- `createSchedule with firstTransactionId links that row and starts at index 1`.
- `autoEnterDue enters due occurrences unapproved and is idempotent`: a weekly schedule created with start 2026-12-01 has its due rows entered approved at create. Creating it with `today = '2026-12-14'` enters 12-01 and 12-08 approved, leaving `nextDate: '2026-12-15'`. Then `autoEnterDue('2026-12-22')` → returns 2 (12-15 and 12-22), both `approved: false`. A second call → 0, and the transaction count is unchanged.
- `autoEnterDue never rewrites an occurrence row that exists, even soft-deleted` (Review Focus 1): after the above, soft-delete the 12-22 row and edit the 12-15 row's amount. Rewind the schedule to `enteredCount: 2, nextDate: '2026-12-15'` with `repo.upsert`, which simulates a stale copy from another device. Call `autoEnterDue('2026-12-22')` → returns 0. `getIncludingDeleted` still shows 12-22 with `deleted: true`, 12-15 keeps the edited amount, and the schedule's `nextDate` is `'2026-12-29'`.
- `autoEnterDue skips a schedule whose account is gone and enters the others` (Review Focus 4): two schedules, the account of one soft-deleted → returns 1, the broken schedule's `nextDate` is unchanged.
- `transfer schedule writes both legs with deterministic linked ids`: the from leg `id === occurrenceId(s.id, d)`, the to leg `id === occurrenceId(s.id, d, 'to')`, the legs are each other's `transferPeerId`, and both have `scheduleId`.
- `refuses a cross-currency transfer` (`Repeating transfers need two accounts in the same currency`), `every: 0` (`Invalid repeat`), `endDate` before `startDate`, `maxCount: 0`, `amount: 0`.
- `skipNext advances without a transaction; max count finishes the schedule` (`nextDate: null`).
- `enterNow dates the row today, ids it by the scheduled date, approved`.
- `updateSchedule changing the rule re-anchors at nextDate with the remaining count` (Decision 11): monthly, `maxCount: 6`, `enteredCount: 2` → after `{ rule: { freq: 'week', every: 2 } }`: `startDate` = old `nextDate`, `enteredCount: 0`, `maxCount: 4`.
- `updateSchedule of name/amount keeps counting`.
- `deleteSchedule leaves entered transactions`.
- `two devices produce the same ids`: two separate in-memory SQLite DBs with the same schedule row (same id) both run `autoEnterDue('2026-12-22')` and list identical transaction ids.
- `approveTransaction approves both legs of a transfer`.

- [ ] **Step 7: Run to verify they fail**

Run: `npx jest tests/data tests/support`
Expected: FAIL (`scheduled_transactions` unknown table, `createSchedule` not a function).

- [ ] **Step 8: Schema + generated SQLite migration**

In `src/data/schema.ts`, add `scheduledTransactions = sqliteTable('scheduled_transactions', { ...base, accountId, transferAccountId, categoryId, payeeId, name, amount: integer, rule: text('rule', { mode: 'json' }).$type<ScheduleRule>().notNull(), anchorDay: integer('anchor_day').notNull(), startDate, endDate, maxCount: integer('max_count'), enteredCount: integer('entered_count').notNull().default(0), nextDate: text('next_date'), remind: integer('remind', { mode: 'boolean' }).notNull().default(false) })`, and `scheduleId: text('schedule_id')` on `transactions`. Register it in `tables`, `TableName`, `ALL_TABLES` and `SYNC_ORDER`.

Run: `npx drizzle-kit generate --name scheduled`
Expected: `drizzle/0001_scheduled.sql` containing `CREATE TABLE \`scheduled_transactions\`` and `ALTER TABLE \`transactions\` ADD \`schedule_id\` text;`, and `drizzle/migrations.js` importing `m0001`.

- [ ] **Step 9: Implement repositories, transfer peer id, writers and schedule services**

- `getIncludingDeleted` in all three repositories: SQLite selects by id + budget (`budgets` exempt, as in `list`) without the deleted condition. Memory reads the store map. Supabase selects `*` with `eq('id')` and `eq('budget_id')`, mapped by `fromDb`.
- `buildTransfer`: `toId = input.peerId ?? uuidv7()`.
- `services.ts`: move the bodies of `addTransaction`/`addTransfer` into inner `writeTransaction(tx, input)` / `writeTransfer(tx, input)`; the public methods wrap them in `repo.transaction`. Pass `approved` (default true) and `scheduleId` (default null) through. Pass `{ writeTransaction, writeTransfer }` to `createScheduleServices`.
- `scheduleServices.ts`: each public method runs in one `repo.transaction` and uses only the `tx` repo inside it. An occurrence is entered through `enterOccurrence(tx, s, occ, { date, approved })`. It writes `occurrenceId(s.id, occ.date)` (and the `'to'` leg) only when `tx.getIncludingDeleted('transactions', id)` is null, and always counts the occurrence. A schedule's `payeeName` is resolved to `payeeId` at save, and `writeTransaction` gets the payee's current name. `nextDate = occurrenceAt(s, enteredCount)`. `autoEnterDue` lists schedules with `nextDate !== null && nextDate <= today`, runs `planCatchUp` + `enterOccurrence(…, { approved: false })` per schedule in its own transaction, and catches and logs (`console.warn('Could not enter scheduled', s.id, e)`) per schedule.

- [ ] **Step 10: Run the data tests and the full suite**

Run: `npx jest tests/data tests/domain && npm run typecheck && npx jest`
Expected: all PASS (existing sync and services tests unchanged).

- [ ] **Step 11: Commit**

```bash
git add src/data src/domain supabase/migrations/0002_scheduled.sql drizzle tests/data tests/support
git commit -m "feat(data): scheduled_transactions table, sync, Supabase 0002 and schedule services"
```

---

### Task 3: Repeat / Ends / Remind me in the entry forms, and the schedule edit screen

**Files:**
- Create: `src/features/schedules/repeatDraft.ts`, `src/features/schedules/RepeatRows.tsx`, `src/features/schedules/RepeatSheet.tsx`, `src/features/schedules/EndsSheet.tsx`, `src/features/schedules/ScheduleEditScreen.tsx`, `app/schedule/[id].tsx`
- Modify: `src/features/transactions/EntryForm.tsx` (`FormCommon`), `src/features/transactions/TransferForm.tsx`, `src/features/transactions/QuickAdd.tsx`, `src/features/transactions/useQuickAddDefaults.ts` (load `scheduled_transactions` into `QuickAddData.schedules`)
- Test: `tests/features/schedules.test.tsx`, `tests/features/quickAdd.test.tsx`

**Interfaces:**
- Consumes: Task 1 `REPEAT_PRESETS`, `ruleLabel`, `occurrenceAt`; Task 2 `createSchedule`, `updateSchedule`, `skipNext`, `enterNow`, `deleteSchedule`.
- Produces:
  - `type RepeatDraft = { rule: ScheduleRule | null; ends: { kind: 'never' } | { kind: 'date'; date: string } | { kind: 'count'; count: number }; remind: boolean | null }`; `NO_REPEAT: RepeatDraft`
  - `defaultRemind(mode: Mode, toAccount?: Account): boolean` (Decision 14); `endsLabel(ends): string` (`Never`, `On 31 Jan 2027` via `dateLabel`, `After 12 times`)
  - `RepeatRows({ value, onChange, mode, toAccount }: { value: RepeatDraft; onChange(v: RepeatDraft): void; mode: Mode; toAccount?: Account }): JSX.Element`: rows `Repeat`, then `Ends` and `Remind me` (Switch, `accessibilityLabel="Remind me"`) only when `rule !== null`
  - `FormCommon` gains `repeat: RepeatDraft; setRepeat(v: RepeatDraft): void` (owned by `Editor` in QuickAdd, kept across tabs)
  - route `/schedule/[id]` → `ScheduleEditScreen({ id }: { id: string })`; Task 4 and Task 5 push to it

- [ ] **Step 1: Write the failing tests**

`tests/features/quickAdd.test.tsx` (same harness as the existing tests in that file):
- `Repeat row offers the spec options`: tap `Repeat` → the sheet shows `Never`, `Every week`, `Every 2 weeks`, `Every month`, `Every 3 months`, `Every year`, `Custom`.
- `saving a repeating expense creates the schedule and today's row`: type 400000, name `Rent`, Repeat `Every month`, Save → one `scheduled_transactions` row `{ amount: -400000, rule: { freq: 'month', every: 1 }, remind: true, enteredCount: 1 }` and one transaction with `scheduleId`.
- `Custom every 10 days and Ends after 3 times`: `{ rule: { freq: 'day', every: 10 }, maxCount: 3 }`.
- `Ends on a date`: `endDate` set; a date before the transaction date disables Save, with caption `Ends before it starts`.
- `income defaults Remind me off; expense on`.
- `Repeat is hidden while splitting and for a cross-currency transfer; the Fee row is hidden while repeating`.
- `repeating transfer to an I owe account saves transferAccountId and category, Remind me on`.
- `editing a scheduled row shows Edit schedule, not Repeat`.

`tests/features/schedules.test.tsx`:
- `ScheduleEditScreen shows next date, edits amount and rule` → `updateSchedule` result in the repo.
- `Skip next advances the next date` (text `Next: …` changes).
- `Enter now creates today's row and advances`.
- `Delete schedule asks, then removes it and goes back`; entered rows remain.
- `missing schedule shows "This schedule no longer exists."`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/features/quickAdd.test.tsx tests/features/schedules.test.tsx`
Expected: FAIL (no `Repeat` row).

- [ ] **Step 3: Implement the draft helpers, sheets, rows and form wiring**

`RepeatSheet` and `EndsSheet` use `Sheet`, `Chip` and `Button` from `src/ui/components`. Custom has a number field (`accessibilityLabel="Every"`, 1–99) and unit chips `days` / `weeks` / `months`. `EndsSheet` reuses `DatePickerSheet` and a number field `accessibilityLabel="Times"`. In `EntryForm.save`/`TransferForm.save`:
- **New entry with `rule`:** call `createSchedule` with the signed amount, `startDate: common.date`, payee/category/name, `remind: value.remind ?? defaultRemind(...)`, and ends mapped to `endDate`/`maxCount`. Do not also call `addTransaction`.
- **Edit of a non-scheduled row with `rule`:** run the existing update, then `createSchedule({ …, firstTransactionId: edit.id })`.
- **Edit of a row with `scheduleId`:** show `FormRow label="Schedule" value="Edit schedule"`, which pushes `/schedule/${edit.scheduleId}`.

`ScheduleEditScreen` uses `ScreenHeader` (title `Schedule`), `AmountHeader` + `SaveBar` (keypad) for the amount, `FormRow`s for account, category and payee, `RepeatRows`, a `Next: {dateLabel}` caption (`Finished` when `nextDate` is null), and buttons `Skip next`, `Enter now`, `Delete schedule` (confirm sheet as in `QuickAdd`'s `DeleteButton`) and `Save changes`. `app/schedule/[id].tsx` wraps it in `DataGate`, like `app/category/[id].tsx`.

- [ ] **Step 4: Run tests**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features app/schedule tests/features
git commit -m "feat(schedules): Repeat, Ends and Remind me in the entry forms; schedule edit screen"
```

---

### Task 4: Coming up on Plan, auto-enter on app start / web load / widget task, Scheduled tag and approval

**Files:**
- Create: `src/features/plan/ComingUp.tsx`, `src/features/schedules/autoEnter.ts`
- Modify: `src/features/plan/PlanScreen.tsx`, `src/features/data.tsx`, `src/features/widgets/headless.ts`, `src/features/accounts/RegisterRow.tsx`, `src/features/transactions/QuickAdd.tsx`
- Test: `tests/features/plan.test.tsx`, `tests/features/data.test.tsx`, `tests/features/widgets/headless.test.ts`, `tests/features/accounts.test.tsx`, `tests/features/quickAdd.test.tsx`

**Interfaces:**
- Consumes: Task 1 `upcoming`, `shiftDays`; Task 2 `autoEnterDue`, `enterNow`, `skipNext`, `approveTransaction`; Task 3 route `/schedule/[id]`.
- Produces:
  - `ComingUp(): JSX.Element | null` (testID `coming-up`; header button `accessibilityLabel` `Fold Coming up` / `Unfold Coming up`; row testID `upcoming-${scheduleId}-${date}`)
  - `runAfterFirstSyncRun(engine: Pick<SyncEngine, 'status$'>, fn: () => void): () => void` in `src/features/schedules/autoEnter.ts` (fires once on the first `idle` | `offline` | `error` after a `syncing`)
  - `autoEnterSafely(services: Services): Promise<void>` (calls `autoEnterDue(today())` and logs failures)

- [ ] **Step 1: Write the failing tests**

- `plan.test.tsx`:
  - `Coming up lists the next 30 days soonest first with name, amount and account`: two schedules created through services, one weekly from today+3 and one monthly from today+40. Only the weekly rows within 30 days show, in date order. `within(row)` has the name, `IQD 25,000` and the account name.
  - `Enter now and Skip appear only on a schedule's next occurrence`.
  - `Enter now creates the row; Skip moves the next date`.
  - `tapping a row opens /schedule/<id>` (`mockPush` called with `/schedule/${id}`).
  - `no schedules → no Coming up section`.
  - `Coming up folds and stays folded` (via `plan.folded` containing `coming-up`).
- `data.test.tsx`:
  - `auto-enters due occurrences when the data loads (unsynced device)`: `testDeviceDb({ 'budget.id': 'b1' }, prepare)` seeds an account and a schedule with `nextDate` = yesterday. After ready, the repo has the row with `approved: false`.
  - `synced device waits for the first sync run to end` (with the mocked sync engine already in that file: nothing is entered before status goes `syncing` → `offline`; the row is there after).
  - `foreground resume runs it again` (captured AppState listener).
- `headless.test.ts`: `bootstrapped run also enters due scheduled rows`, seeded through the `testDeviceDb` prepare hook.
- `accounts.test.tsx`: `an unapproved scheduled row shows the Scheduled tag`; an approved one does not.
- `quickAdd.test.tsx`:
  - `Approve on an unapproved row approves it and its transfer peer`.
  - `saving an edit approves the row`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/features/plan.test.tsx tests/features/data.test.tsx tests/features/widgets/headless.test.ts tests/features/accounts.test.tsx tests/features/quickAdd.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `ComingUp` reads `useRows` for `scheduled_transactions`, `accounts`, `categories` and `payees`, and computes `upcoming(rows, today(), shiftDays(today(), 30))`. Each row shows `dateLabel(date)` from `transactions/format`, the label (Decision 19's label rule), `CategoryBadge`, the amount in the account currency (`moneyLabel`) and the account name. `Enter now` / `Skip` use `useAction`. Render it in `PlanScreen`'s `ListHeaderComponent` after the RTA tip and before the filter chips, with the fold state from the existing `useFoldedGroups()` (`toggle('coming-up')`).
- `data.tsx`: after `setLoaded`, call `autoEnterSafely(services)` unless `syncOn`. In the sync effect, `runAfterFirstSyncRun(engine, () => autoEnterSafely(createServices(repo, getRateFromLoaded)))`, or keep a ref to the loaded services. In the existing `AppState` `active` handler, call `autoEnterSafely` as well, guarded by a running flag.
- `headless.ts` `drainOnce`: after the entries are processed and before `publishSnapshot`, `await autoEnterSafely(target.services)`.
- `RegisterRow`: a small `Pill`/text `Scheduled` (testID `scheduled-tag`) next to the title when `tx.scheduleId && !tx.approved`.
- `QuickAdd` `Editor`: when `edit && !edit.approved`, show a `Chip label="Approve"` next to `FlagToggle` that calls `services.approveTransaction(edit.id)`. Successful saves in `EntryForm`/`TransferForm` call `approveTransaction` when `edit && !edit.approved`.

- [ ] **Step 4: Run tests**

Run: `npx jest && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features tests/features
git commit -m "feat(schedules): Coming up on Plan, auto-enter on open/web load/widget task, Scheduled tag"
```

---

### Task 5: Bill reminders with expo-notifications

**Files:**
- Create: `src/domain/reminders.ts`, `src/platform/notifications.ts`, `src/platform/notifications.web.ts`, `src/features/schedules/ReminderBridge.tsx`, `src/features/schedules/useReminderPermission.ts`
- Modify: `package.json`/`package-lock.json` (via `npx expo install`), `app.config.ts`, `app/_layout.tsx` (mount `ReminderBridge` in `ReadyShell` when `useDataReady()`), `src/features/schedules/RepeatRows.tsx`
- Test: `tests/domain/reminders.test.ts`, `tests/appConfig.test.ts`, `tests/features/schedules.test.tsx`

**Interfaces:**
- Consumes: Task 1 `occurrencesBetween`, `shiftDays`; Task 3 `RepeatRows`; route `/schedule/[id]`.
- Produces:
  - `type PlannedReminder = { scheduleId: string; date: string; kind: 'before' | 'day'; at: Date; title: string; body: string }`
  - `planReminders(input: { schedules: ScheduledTransaction[]; accounts: Account[]; payees: Payee[]; categories: Category[]; now: Date; days?: number /* 30 */; cap?: number /* 50 */ }): PlannedReminder[]` (sorted by `at`)
  - `src/platform/notifications.ts`: `notificationsSupported: boolean`; `reminderPermission(): Promise<'granted' | 'denied' | 'undetermined'>`; `requestReminderPermission(): Promise<'granted' | 'denied'>`; `rescheduleReminders(plan: PlannedReminder[]): Promise<void>`; `onReminderTap(cb: (scheduleId: string) => void): () => void`. The `.web.ts` twin exports the same names: `notificationsSupported = false`, permission `'denied'`, no-op functions.
  - `useReminderPermission(): { denied: boolean; ensure(): Promise<boolean> }`

- [ ] **Step 1: Install and configure**

Run: `npx expo install expo-notifications`
Expected: `expo-notifications` `~58.x` in `dependencies`.

In `app.config.ts`, add the plugin `['expo-notifications', { icon: './assets/images/android-icon-monochrome.png', defaultChannel: 'bills' }]` and `android.permissions: ['android.permission.POST_NOTIFICATIONS']`. Add to `tests/appConfig.test.ts`:
```ts
test('notifications plugin and Android 13 permission', () => {
  expect((config.plugins ?? []).some((p) => (Array.isArray(p) ? p[0] : p) === 'expo-notifications')).toBe(true);
  expect(config.android?.permissions).toContain('android.permission.POST_NOTIFICATIONS');
});
```

- [ ] **Step 2: Write the failing `planReminders` tests** (`now = new Date(2026, 11, 14, 8, 0)`, local time)
```ts
test('day before and day of at 09:00 local, with the spec text', () => {
  // Rent, IQD account, amount -400_000, monthly, nextDate '2026-12-16', remind true
  expect(plan.slice(0, 2).map((r) => [r.kind, r.date, r.at.getHours(), r.at.getMinutes(), r.title])).toEqual([
    ['before', '2026-12-16', 9, 0, 'Rent — IQD 400,000 tomorrow'],
    ['day', '2026-12-16', 9, 0, 'Rent — IQD 400,000 today'],
  ]);
  expect(plan[0].at.getDate()).toBe(15);
  expect(plan[0].body).toBe('From Cash');
});
test('past trigger times are dropped (opened at 10:00 on the due day)', ...);       // Review Focus 5
test('a schedule already entered today (nextDate moved on) gets no day-of reminder', ...);
test('remind off, deleted and finished schedules get nothing', ...);
test('only the next 30 days; at most 50, soonest kept', ...);                   // daily schedule → 50
test('label falls back to payee, then category, then "Scheduled"', ...);
```

- [ ] **Step 3: Run to verify they fail**

Run: `npx jest tests/domain/reminders.test.ts tests/appConfig.test.ts`
Expected: FAIL.

- [ ] **Step 4: Implement `planReminders` and the platform module**

`at` is `new Date(y, m-1, d-1 or d, 9, 0)` (device local). The amount is `formatMoney(Math.abs(amount), currency, { withCode: true })`, which must read `IQD 400,000`. Check against `moneyLabel` in `src/features/accounts/balances.ts` and reuse the same formatting.

Native module: on import, `setNotificationHandler` (banner, no sound). On Android, `setNotificationChannelAsync('bills', { name: 'Bill reminders', importance: AndroidImportance.DEFAULT })`. `rescheduleReminders` calls `cancelAllScheduledNotificationsAsync()`, then `scheduleNotificationAsync({ content: { title, body, data: { scheduleId } }, trigger: { type: SchedulableTriggerInputTypes.DATE, date: at, channelId: 'bills' } })` for each. It does nothing unless the permission is granted. `onReminderTap` handles `getLastNotificationResponseAsync()` once at start and `addNotificationResponseReceivedListener`.

- [ ] **Step 5: Write the failing UI tests** (`tests/features/schedules.test.tsx`, with `jest.mock('../../src/platform/notifications', …)` returning jest fns and `notificationsSupported: true`)
- `turning Remind me on asks for permission; denied shows "Notifications are off in Android settings"` (the switch keeps its value).
- `ReminderBridge reschedules when schedules change`: `rescheduleReminders` is called with a plan containing the new schedule after `createSchedule`.
- `a notification tap opens /schedule/<id>`: invoke the captured `onReminderTap` callback → `mockPush('/schedule/s1')`.
- `with notificationsSupported false (web) Remind me is hidden and nothing is scheduled`.

- [ ] **Step 6: Implement `useReminderPermission`, the RepeatRows hook-up and `ReminderBridge`**

`ReminderBridge` uses `useRepo()` and `useRouter()`. It reloads the four tables on `onChange` of `scheduled_transactions` | `accounts` | `payees` | `categories`, coalesced like `useBudget`, plus on mount and on `AppState` `active`, then calls `rescheduleReminders(planReminders({ …, now: new Date() }))`. It subscribes to `onReminderTap` and pushes `/schedule/${id}`, and renders `null`. Mount it in `app/_layout.tsx` `ReadyShell` only when `useDataReady()` and `notificationsSupported`.

- [ ] **Step 7: Run tests**

Run: `npx jest && npm run typecheck`
Expected: PASS.

- [ ] **Step 8: Native check** (needs a build that includes the new native module)

Run: `npx expo prebuild -p android --no-install --clean` and check that `android/app/src/main/AndroidManifest.xml` contains `android.permission.POST_NOTIFICATIONS`, then delete the generated `android/` folder (managed workflow). On a device build (`eas build -p android --profile preview`, if the EAS quota allows): turn Remind me on → the Android 13 prompt appears; a reminder for tomorrow is listed with `adb shell dumpsys alarm | grep app.budget.personal`. If the build is blocked by quota, record that in the PR description as not verified on device.

- [ ] **Step 9: Commit**

```bash
git add package.json package-lock.json app.config.ts app/_layout.tsx src tests
git commit -m "feat(reminders): local bill reminders via expo-notifications (Android), no-op on web"
```

---

### Task 6: Forecast uses schedules, and the web smoke test

**Files:**
- Modify: `src/domain/forecast.ts`, `src/features/reports/ForecastCard.tsx`, `src/features/reports/ReportsScreen.tsx`
- Create: `tests/e2e/scheduled.spec.ts`
- Test: `tests/domain/forecast.test.ts`, `tests/features/reports/cards.test.tsx`

**Interfaces:**
- Consumes: Task 1 `occurrencesBetween`, `monthlyEquivalent`, `shiftDays`; `effectiveRate`, `toIqd`, `addMonths`.
- Produces:
  - `type ScheduledForecastInput = { schedules: ScheduledTransaction[]; today: string }`
  - `forecast(input: ReportInput, currentMonth: string, horizon: Horizon, scheduled?: ScheduledForecastInput): Forecast`; the `ready` variant gains `scheduled: boolean` (true when any live, unfinished schedule affects wallets in the window or the equivalents)
  - `scheduledEffects(input: ReportInput, sched: ScheduledForecastInput, currentMonth: string, horizon: Horizon): { byPoint: number[]; incomeEq: number; spendingEq: number }` (exported for tests; `byPoint[n-1]` = cumulative wallet IQD effect from after today through the end of month current+n)
  - `ForecastCard` gains a `schedules: ScheduledTransaction[]` prop

- [ ] **Step 1: Write the failing forecast tests** (reuse the fixtures in `tests/support/reportFixtures.ts` that already produce a `ready` forecast with known income/spending, `today` in the current month)
```ts
test('without schedules the forecast is unchanged', () => {
  expect(forecast(input, M, 6, { schedules: [], today: T })).toEqual({ ...forecast(input, M, 6), scheduled: false });
});
test('scheduled monthly rent: pace spending drops by its equivalent, each point adds the real occurrences', () => {
  // history spending S, rent -400_000 monthly on a wallet from the 1st of next month
  // f.spending === Math.max(S - 400_000, 0) + 400_000
  // f.points[0].wallets === walletsTotal + (income - Math.max(S - 400_000, 0)) - 400_000
  // f.scheduled === true
});
test('pace remainder floors at 0 when schedules exceed history', ...);
test('wallet-to-wallet scheduled transfer has no effect; wallet → I owe counts as spending; I owe → wallet adds to wallets only', ...);
test('foreign-currency schedule is valued at the current rate', ...);
test('occurrences later this month (after today) count in point 1; finished and deleted schedules are ignored', ...);
```
`cards.test.tsx`: `basis line reads "based on your last 3 months + your scheduled items" when scheduled` (`getByTestId('forecast-basis')`), and is unchanged without schedules.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/domain/forecast.test.ts tests/features/reports/cards.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

Apply Decision 18. `paceIncome = max(income − incomeEq, 0)` and `paceSpending = max(spending − spendingEq, 0)`. The shown `income`/`spending` add the equivalents back, `net = income − spending`, and `wallets_n = walletsTotal + n·(paceIncome − paceSpending) + byPoint[n−1]`. `runOutMonth`, `debts` and the `basis` logic (targets vs history, compared before subtraction) are unchanged. In `ForecastCard`, append ` + your scheduled items` to the basis text when `f.scheduled`. In `ReportsScreen`, pass `useRows<ScheduledTransaction>('scheduled_transactions') ?? []`, and pass `{ schedules, today: today() }` through.

- [ ] **Step 4: Run unit tests**

Run: `npx jest && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Write the Playwright smoke test `tests/e2e/scheduled.spec.ts`**

Follow `tests/e2e/web-smoke.spec.ts` (`offline`, `onboard`, keypad clicks, `pageerror` collection, phone and desktop projects):
1. Add an expense of 25,000 named `Gym`, then `Repeat` → `Every week`, Date `Today`, `Save expense`. On Plan, `getByTestId('coming-up')` contains `Gym` with the date 7 days ahead (format with the same `dateLabel` rules: compute the expected text in the spec like `forecast.spec.ts` does for months).
2. Add an expense of 5,000 named `Water`, `Repeat` → `Custom`, `Every` 1, `days`, Date `Yesterday`, Save. The Accounts register then shows two `Water` rows (yesterday's and today's catch-up). Coming up shows `Water` tomorrow.
3. In Coming up, click `Enter now` on Gym. The register gains a second `Gym` row, and Coming up shows Gym 14 days ahead.
4. Click `Skip` on Water. Its next date moves one day later.
5. Tap the Gym row → the `Schedule` screen opens, `Delete schedule` → confirm. Gym is gone from Coming up and the two Gym rows stay in the register.
6. Reports: the Forecast card renders with no page errors (`errors` is empty).

- [ ] **Step 6: Run the smoke tests**

Run: `npx playwright test --trace off`
Expected: all specs pass on `phone-390` and `desktop-1280`, including the existing `web-smoke`, `forecast`, `reports` and `dark-mode` specs.

- [ ] **Step 7: Commit**

```bash
git add src/domain/forecast.ts src/features/reports tests/domain/forecast.test.ts tests/features/reports tests/e2e/scheduled.spec.ts
git commit -m "feat(forecast): scheduled items in the forecast; web smoke test for schedules"
```
