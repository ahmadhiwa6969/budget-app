# Stage 2a — Android Home-Screen Widgets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two Android widgets: a **Quick add widget** with Expense, Income, Transfer and Loan tabs and an in-widget keypad that saves real transactions without opening the app, and a **Balance widget**.

**Architecture:**
- **Native drawing.** Native Kotlin (`AppWidgetProvider` + `RemoteViews`) draws the widgets and holds the keypad state, so taps never run JS.
- **Snapshot out.** JS writes a JSON **snapshot** of what the widgets show into native storage.
- **Entries in.** Save appends a **WidgetEntry** to a native pending queue and starts a headless JS task.
- **Applying entries.** The task applies entries through the existing `createServices(...)`. It uses the live repository when the app UI is mounted, and bootstraps one otherwise.
- **Idempotency.** Entries are idempotent because the entry's `clientId` becomes the transaction id.

**Tech Stack:**
- Existing app stack: Expo SDK 58, RN 0.88, expo-router, Drizzle/expo-sqlite, Jest.
- A **local Expo module** (`modules/budget-widgets`, Kotlin, Expo Modules API) with a **config plugin**.
- `AppRegistry.registerHeadlessTask` / `HeadlessJsTaskService`.
- Gradle 8.14 + JUnit for pure-Kotlin JVM tests.
- EAS Build is the Android compile check. This container has no Android SDK, because dl.google.com is blocked.

**Spec:** `docs/superpowers/specs/2026-12-11-widgets-design.md` (parent: `docs/superpowers/specs/2026-12-09-budget-app-design.md`)

## Global Constraints

- Stage 1 constraints still bind:
  - Money is integer minor units. IQD has 0 decimals; USD has 2.
  - Negative numbers use U+2212 "−", and display is `IQD 350,000` / `$420.00`.
  - Ids are UUIDv7 text. Dates are `'YYYY-MM-DD'` in local time.
  - Paper colours: bg `#F6F5F1`, surface `#FFFFFF`, ink `#15171A`, muted `#5D6470`, line `#ECEAE4`, chip `#F0EEE8`, accent `#1F7A4D`.
  - No secrets in files. `EXPO_PUBLIC_FAKE_REPO` never in release config.
- Widgets are **Android only**. Web and Jest must import the JS bridge without crashing (no-op there).
- **No money logic in Kotlin.** Kotlin may do keypad digit handling and display grouping only. Every transaction is written by the existing TS services.
- **The widget snapshot holds no tokens, session data or secrets.**
- Keypad rules match `src/domain/keypad.ts` exactly: `000`, `.` only for currencies with decimals, 12 integer digits max, and the leading zero is replaced.
- Key taps must not run JS. Use `partiallyUpdateAppWidget` per press.
- Save is idempotent by `clientId`. A double-tap or retry never creates two transactions.
- Widget copy, verbatim from the spec:
  - "Open Budget to get started"
  - "Saved ✓ ‹amount› · ‹category or account›"
  - "Couldn't save — tap to open"
  - "Queued — saves when Budget opens"
  - "Saving…"
  - "updated ‹N›h ago"
  - `•••••`
- Setting label: **"Show amounts on widgets"** under More → Security. Default on.
- Widget saves are allowed while the app lock is on (user decision A).
- Out of scope, so none of these may appear: Watching widget, one-tap repeat chips, payee/note/split/date entry in the widget, notification capture.

## Review Focus

1. **App killed for days, then the user saves from the widget.** The entry must land exactly once, with the stored rate. If the save can't finish, it must stay in the queue and be applied on the next app start. → Task 2 tests `processPending` replay; Task 4 tests drain-on-start.
2. **USD account selected on the widget.** The `.` key appears, the amount is entered in cents, and a missing rate fails the save visibly instead of silently saving 0 IQD. → Task 2 test "missing rate → error result"; Task 5 Kotlin keypad vectors include USD.
3. **A closed or deleted account (or category) is still selected in a widget's saved state.** The widget must fall back to the snapshot default and must not save to it. → Task 2 test "entry for closed account → error"; Task 5 `WidgetState.reconcile(snapshot)` test.
4. **Signed out or account switched while widgets are on the home screen.** Widgets show "Open Budget to get started", and queued entries from the old account are never applied to the new budget. → Task 2 test (entry carries `budgetId`; mismatch → dropped with error); Task 4 sign-out clears the snapshot.
5. **"Show amounts" off.** No stored amount leaks: no balance, no Ready to Assign, and no Saved confirmation amount. → Task 1 snapshot test (texts replaced by `•••••`).

---

### Task 1: Widget snapshot (pure TS) + "Show amounts on widgets" setting

**Files:**
- Create: `src/features/widgets/snapshot.ts`
- Create: `src/features/widgets/types.ts`
- Modify: `src/features/transactions/useQuickAddDefaults.ts`. Leave `defaultAccountId` where it is; the snapshot imports it, so it isn't duplicated.
- Modify: `src/features/settings/SecurityScreen.tsx` (add the toggle)
- Test: `tests/features/widgets/snapshot.test.ts`
- Test: extend `tests/features/settings.test.tsx` (or the existing security screen test)

**Interfaces:**
- Produces (`types.ts`):
```ts
export type WidgetSnapshot = {
  v: 1;
  writtenAt: string;            // ISO
  ready: boolean;               // budget id present and seeded
  budgetId: string | null;
  showAmounts: boolean;
  rtaText: string;              // formatMoney(rta,'IQD',{withCode:true}) or '•••••'
  accounts: { id: string; name: string; currency: CurrencyCode; decimals: number;
              type: Account['type']; balanceText: string }[];   // open accounts, sort order
  categories: { id: string; name: string; group: string; systemKey: string | null }[]; // pickable: not deleted/hidden
  chips: { expense: string[]; income: string[] };               // category ids, ≤4 each
  people: { lent: { categoryId: string; name: string }[];        // "Lent to X" → name "X"
            owe: { accountId: string; name: string }[] };        // open liability accounts
  defaultAccountId: string | null;
  lastCategoryByLiability: Record<string, string>;              // liability account id → category id
};
export const EMPTY_SNAPSHOT: (writtenAt: string) => WidgetSnapshot; // ready:false, empty lists
```
- Produces (`snapshot.ts`): `buildSnapshot(input: { budgetId: string | null; seeded: boolean; showAmounts: boolean; accounts: Account[]; categories: Category[]; groups: CategoryGroup[]; transactions: Transaction[]; rtaIqd: number; balances: Record<string, number>; now: string }): WidgetSnapshot`
- Produces: the setting key `KEY_WIDGET_AMOUNTS = 'widgets.showAmounts'` (value `'0'`/`'1'`, absent = on), exported from `src/features/widgets/types.ts`. It is read and written through the repository's settings access, the same way `SecurityScreen` stores the lock setting.

- [ ] **Step 1: Write the failing tests** in `tests/features/widgets/snapshot.test.ts`:
  - `expense chips are the 4 most-used spending categories in the last 60 days, most first, no system categories`. The fixture uses 5 categories with counts 5, 4, 3, 2, 1 inside 60 days, plus one with a count of 9 from 61 days ago, which must be excluded.
  - `expense chips fall back to the first non-system categories when there is no history`
  - `income chips start with the Ready to Assign category id, then up to 3 inflow categories by use`
  - `people.lent lists Money owed categories with the "Lent to " prefix removed; people.owe lists open liability accounts`
  - `accounts exclude closed ones and carry formatted balances`. `balanceText` for IQD 133000 is `'IQD 133,000'`; for USD −4200 it is `'−$42.00'` (whatever the app's `formatMoney` gives with code).
  - `lastCategoryByLiability maps each liability to the category of its latest paid-back transfer`
  - `showAmounts false replaces rtaText and every balanceText with '•••••'`
  - `not seeded or no budget → ready false`
- [ ] **Step 2: Run** `npx jest tests/features/widgets/snapshot.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `types.ts` and `buildSnapshot`. It is pure and has no React. Reuse `defaultAccountId`, `formatMoney`, `isInflowCategory` and `MONEY_OWED_GROUP`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Write the failing test** for the toggle: on the Security screen, the "Show amounts on widgets" switch is on by default, and turning it off stores `'0'` under `widgets.showAmounts`.
- [ ] **Step 6: Implement** the toggle in `SecurityScreen.tsx` with the existing row and switch components. Run `npx jest tests/features && npx tsc --noEmit`. Expected: PASS, clean.
- [ ] **Step 7: Commit** `feat(widgets): snapshot builder and "Show amounts on widgets" setting`

---

### Task 2: Widget entries → services (pure TS, idempotent)

**Files:**
- Create: `src/features/widgets/entries.ts`
- Modify: `src/data/services.ts`. Add optional `id?: string` to `AddTransactionInput` and `AddTransferInput`. For a transfer, it becomes the **from-side** row id.
- Modify: `src/domain/transfers.ts` if `buildTransfer` needs to accept that id.
- Test: `tests/features/widgets/entries.test.ts`
- Test: extend `tests/data/services.test.ts`

**Interfaces:**
- Consumes: `createServices(repo, getRate)`, `Repository.get/list`, and the `MONEY_OWED_GROUP` convention.
- Produces:
```ts
export type WidgetEntryKind = 'expense' | 'income' | 'transfer' | 'lent' | 'repaid' | 'borrowed' | 'paidBack';
export type WidgetEntry = {
  clientId: string;      // UUIDv7, becomes the transaction id
  budgetId: string;      // budget the widget snapshot belonged to
  kind: WidgetEntryKind;
  amount: number;        // > 0, minor units of accountId's currency
  accountId: string;     // the user's account (from-account for 'transfer')
  toAccountId?: string;  // 'transfer' only
  categoryId?: string;   // expense/income/transfer-with-liability/borrowed/paidBack
  personId?: string;     // lent/repaid: "Lent to X" category id; borrowed/paidBack: liability account id
  date: string;          // YYYY-MM-DD
};
export type EntryResult = { clientId: string; ok: true; label: string } | { clientId: string; ok: false; error: string };
export function applyWidgetEntry(deps: { repo: Repository; services: Services; budgetId: string }, e: WidgetEntry): Promise<EntryResult>;
export function processPending(deps: { repo: Repository; services: Services; budgetId: string }, entries: WidgetEntry[]): Promise<EntryResult[]>;
```
`label` is the confirmation tail, for example `'IQD 25,000 · Food'` or `'IQD 50,000 · Cash → SuperQi'`. `processPending` applies entries in order and never throws; each failure becomes an `ok:false` result.

**Mapping (the spec's Loan meanings):**

| kind | call |
|---|---|
| expense | `addTransaction({ id: clientId, accountId, amount: -amount, categoryId, date })` |
| income | `addTransaction({ id: clientId, accountId, amount, categoryId, date })` |
| transfer | `addTransfer({ id: clientId, fromAccountId: accountId, toAccountId, amount, categoryId, date })` |
| lent | expense with `categoryId = personId` |
| repaid | income with `categoryId = personId` |
| borrowed | `addTransfer({ id: clientId, fromAccountId: personId, toAccountId: accountId, amount, categoryId: categoryId ?? <rta id>, date })` |
| paidBack | `addTransfer({ id: clientId, fromAccountId: accountId, toAccountId: personId, amount, categoryId, date })` (category required) |

For `borrowed`, the amount is in the liability account's currency. When the currencies differ, the receiving side is converted by the services (`receivedAmount` omitted).

- [ ] **Step 1: Write the failing services test:** `addTransaction with id uses it as the row id` and `addTransfer with id uses it for the from-side row`.
- [ ] **Step 2: Write the failing entries tests** (memory repository plus the real services, like the existing services tests):
  - `each of the 7 kinds writes the rows in the mapping table`. Assert the account, sign, category and peer for each kind.
  - `applying the same entry twice creates one transaction and returns ok both times`
  - `processPending applies a queue in order and returns one result per entry; a failing middle entry does not stop the rest`
  - `entry for another budgetId is not applied → ok:false error 'Different budget'`
  - `entry for a closed or missing account → ok:false; nothing written`
  - `USD account with no rate → ok:false with the services' "No exchange rate for USD…" message`
  - `paidBack without categoryId → ok:false 'Pick a category'`
  - `amount <= 0 → ok:false`
- [ ] **Step 3: Run** `npx jest tests/features/widgets/entries.test.ts tests/data/services.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the `id` passthrough, then `entries.ts`. The idempotency check is `repo.get('transactions', clientId)` exists → return ok with the label rebuilt from that row.
- [ ] **Step 5: Run** the same command plus `npx tsc --noEmit`. Expected: PASS, clean. Then run `npx jest`. Expected: all suites pass.
- [ ] **Step 6: Commit** `feat(widgets): apply widget entries through services, idempotent by clientId`

---

### Task 3: Native module skeleton, JS bridge, config plugin (no widgets yet)

**Files:**
- Create: `modules/budget-widgets/expo-module.config.json`, `modules/budget-widgets/package.json`, `modules/budget-widgets/index.ts`
- Create: `modules/budget-widgets/android/build.gradle`
- Create: `modules/budget-widgets/android/src/main/java/app/budget/widgets/BudgetWidgetsModule.kt`
- Create: `modules/budget-widgets/android/src/main/java/app/budget/widgets/WidgetStore.kt`. It holds the snapshot JSON, the pending queue and the per-widget state in SharedPreferences `budget_widgets`.
- Create: `modules/budget-widgets/android/src/main/java/app/budget/widgets/SaveTaskService.kt` (extends `HeadlessJsTaskService`, task name `BudgetWidgetSave`)
- Create: `modules/budget-widgets/plugin/withBudgetWidgets.js` (config plugin: registers the service in the manifest; later tasks add receivers and activities)
- Create: `src/platform/widgets.ts` (typed bridge; a no-op when the native module is absent, i.e. web and Jest)
- Create: `index.js` (registers the headless task, then `import 'expo-router/entry'`)
- Modify: `package.json` (`"main": "index.js"`), `app.config.ts` (add the plugin)
- Test: `tests/platform/widgets.test.ts`

**Interfaces:**
- Produces (`src/platform/widgets.ts`):
```ts
export const widgetsAvailable: boolean;
export function setSnapshot(s: WidgetSnapshot): Promise<void>;         // stores JSON + refreshes all widgets
export function takePending(): Promise<WidgetEntry[]>;                 // entries not yet completed
export function completeEntries(results: EntryResult[]): Promise<void>; // removes ok ones, records errors, refreshes widgets
export function clearAll(): Promise<void>;                             // sign-out: empty snapshot, drop queue
export const HEADLESS_TASK = 'BudgetWidgetSave';
```
- Native module name: `BudgetWidgets`. Functions are `setSnapshot(json: String)`, `takePending(): String` (a JSON array), `completeEntries(json: String)` and `clearAll()`. Every function is async.

- [ ] **Step 1: Write the failing test** `tests/platform/widgets.test.ts`:
  - `without the native module every function resolves and widgetsAvailable is false`
  - `with a mocked native module, setSnapshot sends JSON.stringify(snapshot) and takePending parses the array`
- [ ] **Step 2: Run** `npx jest tests/platform/widgets.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/platform/widgets.ts` using `requireOptionalNativeModule('BudgetWidgets')`. Implement `index.js`, which registers `HEADLESS_TASK` with a handler imported from `src/features/widgets/headless.ts`. In this task the handler is a stub that resolves; Task 4 fills it in.
- [ ] **Step 4: Implement** the Kotlin module, `WidgetStore`, `SaveTaskService` (task timeout 15 000 ms, allowed in foreground) and the config plugin. Keep Kotlin to storage plus a refresh broadcast; there are no widget classes yet.
- [ ] **Step 5: Run** `npx jest && npx tsc --noEmit && npx expo config --type introspect | grep -c SaveTaskService`. Expected: all pass, and a count of at least 1. Then run `npm run build:web`. Expected: success (the bridge must not break web).
- [ ] **Step 6: Compile check:** `EXPO_TOKEN=proxy-injected EXPO_NO_TELEMETRY=1 eas build -p android --profile preview --non-interactive --wait`. Expected: `FINISHED`. If it errors, read the Gradle log from the build page output, fix it and rebuild.
- [ ] **Step 7: Commit** `feat(widgets): native module, JS bridge and headless task registration`

---

### Task 4: App wiring: snapshot publisher, live entry handler, headless bootstrap

**Files:**
- Create: `src/features/widgets/WidgetBridge.tsx` (mounted inside `DataProvider`'s ready tree)
- Create: `src/features/widgets/liveTarget.ts` (module-level registry of the mounted repo, services and budget id)
- Modify: `src/features/widgets/headless.ts` (the real handler)
- Modify: `src/features/data.tsx` (render `<WidgetBridge/>` when data is ready; native only)
- Modify: `src/features/session.tsx` (`clearAll()` on sign-out and on account erase)
- Test: `tests/features/widgets/bridge.test.tsx`
- Test: `tests/features/widgets/headless.test.ts`

**Interfaces:**
- Consumes: `buildSnapshot` (Task 1), `processPending` (Task 2), and the bridge (Task 3).
- Produces:
  - `registerLiveTarget(t: { repo; services; budgetId } | null): void`
  - `getLiveTarget()`
  - `runWidgetSave(): Promise<void>`, the headless task body:
    1. Use the live target, else bootstrap one.
    2. `takePending()`, then `processPending`, then `completeEntries`.
    3. Publish a fresh snapshot.
  - `bootstrapTarget(driver = deviceDbDriver)`:
    1. Open the DB.
    2. Read `budget.id` from settings.
    3. If there is none, return null. All pending entries then complete with `'Open Budget to get started'`.
    4. Otherwise `createSqliteRepository(db, budgetId)`, rates from `repo.list('rates')` with `effectiveRate`, and `createServices`.

- [ ] **Step 1: Write the failing tests:**
  - bridge: `publishes a snapshot on mount and again ≤600 ms after a repo change (debounced to one call for a burst of 5 changes)`
  - bridge: `drains pending entries on mount and when AppState becomes active`
  - bridge: `registers the live target while mounted and clears it on unmount`
  - headless: `uses the live target when registered (no DB open)`
  - headless: `bootstraps from the device DB when no live target; entries are applied once even if the task runs twice`
  - headless: `no budget id → every pending entry completes ok:false 'Open Budget to get started'`
  - session: `sign-out calls clearAll`
- [ ] **Step 2: Run** `npx jest tests/features/widgets`. Expected: FAIL.
- [ ] **Step 3: Implement** the files above. `WidgetBridge` builds the snapshot input with the same ledger and budget computation the Accounts and Plan screens use, for the current month. It renders nothing. Debounce 500 ms. On web or with `widgetsAvailable === false`, it returns null without doing work.
- [ ] **Step 4: Run** `npx jest && npx tsc --noEmit && npx playwright test --trace off`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(widgets): publish widget snapshots and apply widget saves in-app or headless`

---

### Task 5: Quick add widget (Kotlin)

**Files:**
- Create in `modules/budget-widgets/android/src/main/java/app/budget/widgets/`:
  - `core/Keypad.kt`: pure Kotlin, no Android imports. `applyKey(digits, key, decimals)`, `toMinor(digits, decimals)` and `group(digits)` for display (`25000` → `25,000`).
  - `core/WidgetState.kt`: pure. A data class holding tab, digits, selected chip and category, account, to-account, person, `loanKind` and status. It has `reconcile(snapshot): WidgetState` and `toEntry(clientId, budgetId, date): WidgetEntry?` (null while incomplete).
  - `core/Uuid7.kt`: a pure UUIDv7 generator.
  - `QuickAddWidget.kt` (`AppWidgetProvider`), `QuickAddRenderer.kt` (`RemoteViews` from state + snapshot), `PickerActivity.kt` (dialog-themed list for account, to-account, category and person; reads the snapshot).
- Create: `res/layout/widget_quick_add.xml`, `res/xml/quick_add_widget_info.xml` (4×4 default, resizable to 4×3), and drawables in the Paper colours.
- Modify: `plugin/withBudgetWidgets.js` (receiver + picker activity)
- Create: `modules/budget-widgets/jvm-test/` (a standalone Gradle JVM project whose `sourceSets` point at `../android/src/main/java/app/budget/widgets/core` and `jvm-test/src/test/kotlin`)
- Create: `tests/fixtures/keypad-vectors.json`, generated from `src/domain/keypad.ts` by `scripts/gen-keypad-vectors.ts`
- Test: `modules/budget-widgets/jvm-test/src/test/kotlin/KeypadTest.kt`, `WidgetStateTest.kt`, `Uuid7Test.kt`

**Behaviour (from the spec, §3.1):**
- Tabs: Expense, Income, Transfer, Loan.
- Chip row: the expense or income chips plus `→`. On Transfer it shows `From [x ›] → To [y ›]`, with a category chip when exactly one side is a liability. On Loan it shows the four kinds Lent / Got paid back / Borrowed / Paid back, then a person chip.
- Account chip, then the amount.
- Keypad `7 8 9 ⌫ / 4 5 6 C / 1 2 3 Save / 0 000 .`, with `.` hidden when decimals = 0.
- Save is disabled until `toEntry` is non-null.
- Save does this:
  1. Status becomes "Saving…".
  2. The entry goes into the queue, and `SaveTaskService` starts.
  3. On the completion broadcast, the status shows "Saved ✓ ‹label›" for 2 s, then the digits reset and the tab and account are kept.
  4. On error, it shows "Couldn't save — tap to open", which opens `budgetapp://add?mode=…&accountId=…`, and the digits are kept.
  5. If there's no completion within 10 s, it shows "Queued — saves when Budget opens".
- Income defaults to the first income chip (Ready to Assign). Paid back preselects `snapshot.lastCategoryByLiability[person]`; when there is none, the category picker opens.
- While any entry from this widget is pending, Save is ignored.
- Snapshot `ready:false` → the whole widget shows "Open Budget to get started" and opens the app.

- [ ] **Step 1: Write the vector generator and the failing JVM tests:**
  - `KeypadTest`: every vector in `keypad-vectors.json` gives the same digits as TS. The vectors cover IQD and USD, `000` on empty/`0`, the 12-digit cap, a second `.`, and back on empty.
  - `WidgetStateTest`:
    - `incomplete states give null entry` (no amount; Transfer without a to-account; paidBack without a category; Loan without a person)
    - `each loan kind maps to the TS kind name` (`lent`, `repaid`, `borrowed`, `paidBack`)
    - `reconcile replaces a closed/missing account with snapshot.defaultAccountId and a missing category with null`
    - `switching tabs keeps the account and clears digits`
  - `Uuid7Test`: version nibble 7, variant bits 10, and monotonic across 1 000 calls in the same ms.
- [ ] **Step 2: Run** `npx tsx scripts/gen-keypad-vectors.ts && gradle -p modules/budget-widgets/jvm-test test`. Expected: FAIL (classes missing). If Gradle can't resolve the Kotlin plugin through the proxy, record a ledger Ruling and keep the tests for device-time review.
- [ ] **Step 3: Implement** the `core/` classes. **Run** the same command. Expected: PASS.
- [ ] **Step 4: Implement** the widget, renderer, picker, layout XML and plugin entries. One `PendingIntent` per button with a unique request code per (widget id, key). Use `partiallyUpdateAppWidget` for key presses.
- [ ] **Step 5: Run** `npx jest && npx tsc --noEmit`. Then do the compile check from Task 3 Step 6. Expected: pass, and `FINISHED`.
- [ ] **Step 6: Commit** `feat(widgets): quick add widget with in-widget keypad`

---

### Task 6: Balance widget, then device verification

**Files:**
- Create: `BalanceWidget.kt`, `BalanceConfigActivity.kt` (on placement: pick an account or Ready to Assign, stored per widget id), `res/layout/widget_balance.xml`, `res/xml/balance_widget_info.xml` (3×1 default, resizable)
- Modify: `plugin/withBudgetWidgets.js`
- Modify: `docs/SETUP.md` (add a short "Add the widgets" section: long-press the home screen → Widgets → Budget)

**Behaviour (spec §3.2, §8.7):**
- Shows a name and an amount text from the snapshot (`•••••` when hidden).
- When `now - writtenAt > 6 h`, it adds "updated ‹N›h ago".
- Tapping the body opens `budgetapp://accounts/<id>`, or `budgetapp://plan` for Ready to Assign. Both are existing expo-router paths.
- Tapping `+` opens `budgetapp://add?accountId=<id>`.
- A deleted or closed account shows "Open Budget to get started" until it is reconfigured.

- [ ] **Step 1: Implement**, then run the compile check from Task 3 Step 6. Expected: `FINISHED`. Record the APK URL in the ledger.
- [ ] **Step 2: Device verification (user, on their Samsung).** Give the user the APK link and this checklist. Record each answer in the ledger:
  1. Add both widgets. The Quick add widget shows your categories and accounts.
  2. Expense: tap Food, type `25` `000`, Save. "Saved ✓" appears, and Plan shows the expense.
  3. Transfer Cash → SuperQi: balances in the app move both ways.
  4. Loan → Lent to a person: Money owed shows "owes you".
  5. Swipe the app away from Recents, then save from the widget. The entry appears when you open the app.
  6. Turn off "Show amounts on widgets": balances show `•••••`.
  7. Taps feel instant.
- [ ] **Step 3: Commit** `feat(widgets): balance widget; setup guide`
