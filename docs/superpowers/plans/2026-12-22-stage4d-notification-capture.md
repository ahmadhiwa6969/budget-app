# Stage 4d Notification Capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With the owner's opt-in, read payment notifications from the apps they choose on Android and turn them into transactions that wait for approval, learning each kind of message from the owner.

**Architecture:** A thin `NotificationListenerService` in a new local module `modules/notification-capture` passes chosen apps' text through a pure-Kotlin gate (drops codes, masks digits) into a private queue. When Budget is open, a TypeScript drain moves the queue into local-only SQLite tables and a pure `decide()` either writes an unapproved transaction (taught wording, known name, nothing similar) or leaves the message under Check these. Saving a checked message teaches a rule.

**Tech Stack:** Expo SDK 58 (`expo` 58.1.2, `expo-modules-core` 58.2.1, `expo-router` 58.0.35), RN 0.88.2, Kotlin, TypeScript strict, Drizzle 0.45 with expo-sqlite (better-sqlite3 in tests), jest-expo + RNTL 14, Gradle 8.14.3 JVM tests.

**Spec:** `docs/superpowers/specs/2026-12-22-notification-capture-design.md`

## Global Constraints

- Branch `feat/stage4d-notification-capture`. No new dependencies. No Supabase migration and no contact with Supabase.
- **Every sample text is invented.** Say so in each test file and fixture. Never describe a wording as what FIB, FastPay or SuperQi writes.
- **Never log message text or an error object in capture code.** `console.warn` takes a fixed string only (drizzle errors carry query parameters). Kotlin capture code has no `Log` calls.
- Notification text never goes into `transactions`, any `TableName` table, exports, widgets or notifications. Captured transactions have `name: null`.
- Automatic writes are always `approved: false`, `categorySource: 'captured'`. Only an owner's tap approves.
- Money is integer minor units; dates `YYYY-MM-DD`; date math through `shiftDays`.
- Theme tokens only (`theme.*`), no hex in `src/features`. Every control has a role and an accessible name. All copy is exactly the spec's § Copy.
- Constants: `CAPTURE_NAMESPACE = '5d0c7a52-93d4-4c1b-9e0e-7f4b1a6c2d38'`; text limit **1,000** characters; queue **200** entries, **30** days; text kept **30** days; ids kept **90** days; repeat window **10** minutes; own-move window **60** minutes; duplicate window **1** day; schedule window **3** days; category history **180** days, at least **2** rows.
- Kotlin package `app.budget.capture`; native module name `NotificationCapture`; preferences file `notification_capture`; service `app.budget.capture.CaptureListenerService`; build flag `BUDGET_CAPTURE` (`'0'` leaves the service out).
- In test blocks, `…` or a comment as the body means: assert exactly what the title and comment state, with the values given there. Every such test must be seen failing first.
- Android calls and their API levels: `requestRebind` 24, `isNotificationListenerAccessGranted` 27, `ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS` 30, `ACTION_NOTIFICATION_LISTENER_SETTINGS` 22. Minimum SDK is 24, so guard them.

## Decisions (beyond the spec's rulings)

1. **New module**, not an addition to `budget-widgets`: separate privacy rules, separate tests, removable by the build flag.
2. **Gate vectors** live in `tests/fixtures/capture-gate-vectors.json`. Kotlin tests check the gate against them; jest feeds the kept texts to the TypeScript reader, so both sides agree on the masked format.
3. **Item id** = `uuidv5(budgetId|pkg|key|when|text, CAPTURE_NAMESPACE)`, also used as the transaction id; a transfer's other leg is `uuidv5(itemId + '|to', CAPTURE_NAMESPACE)`. A repeated drain or save can never write twice.
4. **Drain order**: insert the item, acknowledge the native entry, then decide. A crash between steps repeats safely.
5. **Rows already linked to another captured item** are never "similar": two captured payments of the same amount hours apart are two payments.
6. **Same payment, It's this bill and It was a move teach nothing**; only Save and Not a payment do.
7. After a rule or a name is learned, items of that app waiting with reason `new_message` or `new_name` are decided again.

## Review Focus

1. **A code beside an amount, with Arabic digits, or in unknown wording** must leave no code digits in storage. Owner: Task 1 vectors.
2. **A declined payment resembling a taught one** must ask. Owner: Task 4 `a stop word asks even when the wording is taught`.
3. **The same payment twice** (updated, typed, scheduled, imported) must neither double nor vanish. Owner: Task 4 `similar` tests, Task 6 `running the drain twice`.
4. **Unusual separators or a balance beside the amount** must not enter a wrong amount. Owner: Task 3 `readAmount` table, Task 4 `an uncertain amount asks until its reading is taught`.
5. **Sign-out or turn-off during a drain** must leave nothing behind. Owner: Task 6 `clearing during a drain writes nothing after`.

---

## File Structure

| File | Responsibility |
|---|---|
| `modules/notification-capture/android/src/main/java/app/budget/capture/core/CaptureGate.kt`, `core/CaptureQueue.kt` (create) | pure Kotlin: gate, queue rules |
| `…/capture/CaptureStore.kt`, `CaptureListenerService.kt`, `NotificationCaptureModule.kt` (create) | preferences, the service, the JS bridge |
| `modules/notification-capture/{package.json,index.ts,expo-module.config.json,android/build.gradle,plugin/withNotificationCapture.js}` (create) | module shell and config plugin |
| `modules/notification-capture/jvm-test/` (create) | JVM tests of `core/` |
| `app.config.ts`, `.github/workflows/android-apk.yml`, `.gitignore` (modify) | plugin, build flag, JVM tests and manifest check in CI |
| `src/platform/notificationCapture.ts` (create) | typed bridge; no-op without the module |
| `src/domain/capture/{types,text,words,decide}.ts`, `parsers/index.ts` (create) | reading, shapes, guesses, decisions |
| `src/data/schema.ts`, `src/data/sqliteRepository.ts` (modify), `drizzle/0003_capture.sql` + meta (generated), `src/data/captureStore.ts` (create) | local-only tables and their store |
| `src/data/services.ts` (modify) | `categorySource`, `replaceWithTransfer` |
| `src/features/capture/{drain,actions,clear,useCapture}.ts` (create); `src/features/{data,session}.tsx` (modify) | processing, owner's actions, clearing |
| `src/features/capture/{CaptureSettingsScreen,CapturedScreen,CaptureItemScreen,CapturedCard}.tsx`, `app/settings/capture.tsx`, `app/captured/index.tsx`, `app/captured/[id].tsx` (create); `MoreScreen.tsx`, `PlanScreen.tsx`, `RegisterRow.tsx` (modify) | UI |

---

### Task 1: The native gate and queue rules (pure Kotlin)

**Files:**
- Create: `modules/notification-capture/android/src/main/java/app/budget/capture/core/CaptureGate.kt`, `core/CaptureQueue.kt`, `modules/notification-capture/jvm-test/{build.gradle.kts,settings.gradle.kts}`, `modules/notification-capture/jvm-test/src/test/kotlin/{CaptureGateTest,CaptureQueueTest}.kt`, `tests/fixtures/capture-gate-vectors.json`
- Modify: `.gitignore` (the new `jvm-test/build/`, `.gradle/`)

**Interfaces:**
- Produces:
  - `sealed interface GateResult { data class Keep(val text: String); data class Drop(val reason: String) }`, reasons `"code"`, `"no_amount"`, `"too_long"`
  - `object CaptureGate { fun check(title: String?, body: String?): GateResult }`
  - `data class QueueEntry(val seq: Long, val pkg: String, val key: String, val whenMs: Long, val postedAt: Long, val text: String)`
  - `object CaptureQueue { fun add(queue: List<QueueEntry>, e: QueueEntry, now: Long): Pair<List<QueueEntry>, Int> }` (new queue, number dropped)
  - Vectors: `[{ "title", "body", "keep"?: string, "drop"?: string }]`

- [ ] **Step 1: Write the vectors and failing tests**

`capture-gate-vectors.json` starts with a `"_note": "Invented texts"` wrapper: `{ "_note": …, "vectors": [...] }`. Rows (title | body → result; `⏎` is a newline):

| title | body | result |
|---|---|---|
| Payment | You paid IQD 25,000 at Hiwa Market. Ref 88213377 | keep `Payment⏎You paid IQD 25,000 at Hiwa Market. Ref ••••••••` |
| FIB | Your OTP is 483920 | drop code |
| Purchase | OTP 483920 for IQD 25,000 | drop code |
| Login | رمز التحقق 483920 | drop code |
| بانک | کۆدی دڵنیایی ٤٨٣٩٢٠ | drop code |
| x | Your code is A1B2C3 for IQD 25,000 | drop code |
| دفع | رمزك هو 1234 | drop code |
| x | 483920 IQD 5000 | drop code (a number on each side, neither grouped) |
| Hi | 483920 is yours, do not share | drop no_amount |
| Welcome | Get 10% off | drop no_amount |
| QR payment | QR code payment of 25,000 IQD to Cafe 11 | keep `…of 25,000 IQD to Cafe ••` |
| پارە | بە کۆدی QR ٢٥,٠٠٠ دینار درا | keep unchanged |
| دفع | رمزي استلم 25,000 د.ع | keep unchanged (Ramzi is a name) |
| Barcode | Paid 5,000 IQD by barcode | keep unchanged |
| دفع | تم دفع ٢٥٬٠٠٠ د.ع إلى متجر ٧ | keep `…إلى متجر •` |
| پارەدان | ٢٥,٠٠٠ دینار نێردرا | keep unchanged |
| Pay | Paid $12.50 on 22/12/2026 14:05 | keep `Pay⏎Paid $12.50 on ••/••/•••• ••:••` |
| Pay | Paid 25,000 IQD, card 1234 | keep `…, card ••••` |
| Pay | Paid 25 000 IQD | keep unchanged |
| Pay | Paid 25.000 IQD | keep unchanged |
| Pay | 25000IQD spent | keep unchanged |
| Pay | Spent 25,000 IQD. Balance: IQD 1,250,000 | keep unchanged |
| Balance | Balance: 1,250,000 | keep unchanged |
| x | 123 456 IQD 25,000 | keep `x⏎••• ••• IQD 25,000` |
| x | Use 483-920 at IQD 25,000 | keep `x⏎Use •••-••• at IQD 25,000` |

`CaptureGateTest`: every vector; plus `blank title or body` (null title → the body alone; both blank → drop no_amount), `1,001 characters → too_long`, `bidi marks are removed` (`"\u200F٢٥٬٠٠٠ د.ع"` → `"٢٥٬٠٠٠ د.ع"`).
`CaptureQueueTest`:
```kotlin
@Test fun sameKeyWhenAndTextIsAddedOnce()        // size stays 1, dropped 0
@Test fun entriesOver30DaysOldAreRemoved()       // counted in dropped
@Test fun keepsTheNewest200()                    // 201st add → size 200, oldest gone, dropped 1
```
Copy `budget-widgets/jvm-test/build.gradle.kts` (source dir, vectors property), but **without** `jvmToolchain`, so it runs on CI's JDK 17 as well.

- [ ] **Step 2: Run to verify they fail**

Run: `gradle -p modules/notification-capture/jvm-test test`
Expected: FAIL, `Unresolved reference 'CaptureGate'`.

- [ ] **Step 3: Implement**

`check` joins non-blank title and body with `\n`, removes U+061C, U+200E/F, U+202A–202E, U+2066–2069, trims, then:
1. Longer than 1,000 → `too_long`.
2. Code words on a normalised copy (ASCII digits, lowercase, no ZWNJ, tatweel or tashkeel; the letter map of `CHAR_MAP` in `src/domain/search.ts`). First collapse "QR code" in any order and language to `qr`: `qr[ -]?(code|كۆد\S*|كود|رمز)` and `(كۆد|كود|رمز|الرمز|الكود)\S* qr`. Then drop as `code` when it contains
   - a whole Latin word: otp, code, codes, passcode, password, pin, verification, verify, login, log in, log-in, sign in, sign-in, signin, one time, one-time, activation;
   - a phrase: كلمه المرور، كلمه مرور، كلمه السر، رقم سري، الرقم السري، تحقق، تسجيل الدخول، وشەي نهێني، وشەي تێپەر (as normalised);
   - a word starting `كۆد`, or matching `(و|ف|ب|ل|ال|لل)*(رمز|كود)(ك|كم|ه)?`.
3. Numbers: `\d{1,3}(?: \d{3})+` or `\d+(?:[.,٬٫'\u00A0\u202F]\d+)*` on an ASCII-digit copy of the same length. Currency markers: IQD, USD, US$, $, د.ع, د.ع., دينار, دینار, دولار, دۆلار (no Latin letter directly on either side).
   Keep a number grouped with `,` or `٬`, or beside a marker (at most one space before it; at most two of space or `:` after it). With a number on both sides of a marker keep only grouped ones; if neither is grouped → `code`.
4. None kept → `no_amount`. Otherwise replace every other digit (any script) with `•`.

- [ ] **Step 4: Run tests**

Run: `gradle -p modules/notification-capture/jvm-test test`
Expected: `BUILD SUCCESSFUL`.

- [ ] **Step 5: Commit**

```bash
git add modules/notification-capture tests/fixtures/capture-gate-vectors.json .gitignore
git commit -m "feat(capture): native gate drops codes and masks digits before storage"
```

---

### Task 2: Listener service, native module, config plugin, bridge

**Files:**
- Create: `CaptureStore.kt`, `CaptureListenerService.kt`, `NotificationCaptureModule.kt` in `modules/notification-capture/android/src/main/java/app/budget/capture/`; the module shell files and `plugin/withNotificationCapture.js`; `src/platform/notificationCapture.ts`
- Modify: `app.config.ts`, `.github/workflows/android-apk.yml`
- Test: `tests/platform/capturePlugin.test.ts`, `tests/platform/notificationCapture.test.ts`, `tests/appConfig.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces (`src/platform/notificationCapture.ts`):
```ts
export type CaptureAppStats = { pkg: string; lastAt: number | null; code: number; noAmount: number; other: number };
export type CaptureStatus = {
  unsupported: null | 'web' | 'build' | 'phone';
  enabled: boolean; granted: boolean; connected: boolean; sdk: number; apps: CaptureAppStats[];
};
export type QueuedNotification = { seq: number; pkg: string; key: string; when: number; postedAt: number; text: string };
export type LauncherApp = { pkg: string; label: string };
export const captureAvailable: boolean; // the native module is present
export function captureStatus(): Promise<CaptureStatus>;
export function enableCapture(packages: string[]): Promise<void>;
export function readCaptureQueue(): Promise<QueuedNotification[]>;
export function ackCaptureQueue(seqs: number[]): Promise<void>;
export function listLauncherApps(): Promise<LauncherApp[]>;
export function openNotificationAccess(): Promise<boolean>; // false when no settings page exists
export function clearNativeCapture(): Promise<void>;
```

- [ ] **Step 1: Write the failing tests**

`capturePlugin.test.ts` (style of `widgetsPlugin.test.ts`), on `plugin.addComponents(manifest())`:
```ts
expect(service).toEqual({
  $: {
    'android:name': 'app.budget.capture.CaptureListenerService', 'android:exported': 'false',
    'android:label': 'Budget payment capture', 'android:permission': 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
  },
  'intent-filter': [{ action: [{ $: { 'android:name': 'android.service.notification.NotificationListenerService' } }] }],
  'meta-data': [{ $: { 'android:name': 'android.service.notification.disabled_filter_types', 'android:value': 'ongoing' } }],
});
// queries gains one intent: action MAIN + category LAUNCHER; existing queries are kept
// running twice adds nothing; QUERY_ALL_PACKAGES never appears
```
`appConfig.test.ts`: the plugin is listed by default and absent with `BUDGET_CAPTURE=0`.
`notificationCapture.test.ts` (style of `widgets.test.ts`): without the module `captureStatus()` is `{ unsupported: 'build', enabled: false, granted: false, connected: false, sdk: 0, apps: [] }` on Android and `unsupported: 'web'` on web, and every other call resolves to its empty value; with a mock module, JSON is parsed, malformed JSON gives `[]`, entries with a missing or wrong-typed field are skipped, and `ackCaptureQueue([])` does not call native.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/platform/capturePlugin.test.ts tests/platform/notificationCapture.test.ts tests/appConfig.test.ts`
Expected: FAIL (missing modules).

- [ ] **Step 3: Implement**

- `CaptureListenerService.onNotificationPosted(sbn)` and the catch-up in `onListenerConnected()` (over `activeNotifications`) call one `handle(sbn)`, which returns in this order **before reading `extras`**: not enabled; package not chosen; `postTime < enabledAt`; ongoing or `FLAG_GROUP_SUMMARY`. Then title = `EXTRA_TITLE`, body = `EXTRA_BIG_TEXT` else `EXTRA_TEXT`; `CaptureGate.check`; keep → queue with `key` = SHA-256 hex of `sbn.key` and `when` = `notification.when`; drop → count only. All exceptions are swallowed.
- A companion `@Volatile var connected`. `onListenerConnected` when not enabled calls `requestUnbind()`. `clearAll` sets enabled false first, clears the file, then `requestUnbind()` on the live instance.
- `CaptureStore`: all reads and writes under one lock, `commit()`. It keeps enabled, enabledAt, packages, queue, `nextSeq` and per-package stats (`other` = too long + dropped from the queue). `enableCapture` with capture already on keeps `enabledAt`.
- `getStatus`: `phone` when SDK < 27 or (`isLowRamDevice` and SDK ≤ 29); `build` when `PackageManager.getServiceInfo` does not find the service. When enabled, granted and not connected it calls `requestRebind`.
- `listLauncherApps`: `queryIntentActivities(MAIN/LAUNCHER)`, distinct packages, without our own and `Telephony.Sms.getDefaultSmsPackage`, sorted by label. `enableCapture` filters the same two out again.
- `openNotificationAccess`: API 30+ the detail action with `EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME` = `flattenToString()`, then the list action; catch `ActivityNotFoundException`; `FLAG_ACTIVITY_NEW_TASK`.
- Workflow: boolean input `capture` (default true) passed to the build as `BUDGET_CAPTURE` = `1` or `0`; `gradle-version: 8.14.3` on `setup-gradle`; a step `gradle -p modules/notification-capture/jvm-test test` before the build; after it, a step that dumps the APK manifest with `aapt2 dump xmltree budget.apk --file AndroidManifest.xml` and fails unless `CaptureListenerService` is present exactly when `capture` is true.

- [ ] **Step 4: Run tests, typecheck, and inspect the generated manifest**

Run: `npx jest tests/platform tests/appConfig.test.ts && npm run typecheck`
Expected: PASS.
Run: `npx expo config --type introspect --json | grep -c CaptureListenerService`, then the same with `BUDGET_CAPTURE=0` in front.
Expected: at least 1, then 0.
Kotlin outside `core/` cannot run here: it compiles only in the APK workflow, and its behaviour is checked by the device list in Task 9. Say this in the report; do not claim it works.

- [ ] **Step 5: Commit**

```bash
git add modules/notification-capture src/platform/notificationCapture.ts app.config.ts .github/workflows/android-apk.yml tests
git commit -m "feat(capture): notification listener, native bridge and config plugin"
```

---

### Task 3: Reading a message (TypeScript domain)

**Files:**
- Create: `src/domain/capture/types.ts`, `text.ts`, `words.ts`, `parsers/index.ts`, `tests/fixtures/capture/README.md`
- Test: `tests/domain/capture/text.test.ts`, `words.test.ts`, `parsers.test.ts`

**Interfaces:**
- Consumes: `normaliseText` (search.ts), the Task 1 vectors.
- Produces:
```ts
export type CaptureCurrency = 'IQD' | 'USD';
export type CaptureAction = 'spent' | 'money_in' | 'refund' | 'move_out' | 'move_in' | 'ignore';
export type Reading = 'plain' | 'thousands' | 'decimals';
export type AmountOption = { minor: number; reading: Reading };
export type AmountToken = { start: number; end: number; number: string; currency: CaptureCurrency | null; options: AmountOption[]; sure: boolean };
export type CaptureToken = { kind: 'word' | 'number' | 'amount' | 'newline'; norm: string; start: number; end: number; amountIndex?: number; endsClause: boolean };
export type NameRange = { from: number; to: number }; // token indexes, inclusive
export type Guess = { action: CaptureAction | null; amountIndex: number | null; name: NameRange | null };

export function readAmount(number: string, currency: CaptureCurrency): { options: AmountOption[]; sure: boolean };
export function findAmounts(text: string): AmountToken[];
export function captureTokens(text: string): CaptureToken[];
export function nameText(text: string, tokens: CaptureToken[], r: NameRange): string; // as written, outer punctuation removed
export function nameKey(name: string): string;
export function shapeOf(tokens: CaptureToken[], name: NameRange | null): string;
export function matchShape(shape: string, tokens: CaptureToken[]): { name: NameRange | null } | null;
export function hasStopWord(text: string): boolean;   // words.ts
export function guessMessage(text: string): Guess;    // words.ts
export type AppParser = { id: string; packages: string[]; fixture: string; parse(text: string): Guess | null };
export const APP_PARSERS: AppParser[]; // []
```

- [ ] **Step 1: Write the failing tests**

```ts
test.each([
  // number, currency, options, sure
  ['25,000', 'IQD', [[25_000, 'plain']], true], ['25000.00', 'IQD', [[25_000, 'plain']], true],
  ['25,000.000', 'IQD', [[25_000, 'plain']], true], ['٢٥٬٠٠٠', 'IQD', [[25_000, 'plain']], true],
  ['1.250.000', 'IQD', [[1_250_000, 'plain']], true],
  ['25.000', 'IQD', [[25_000, 'thousands'], [25, 'decimals']], false], ['25.500', 'IQD', [[25_500, 'thousands']], false],
  ['25 000', 'IQD', [[25_000, 'thousands']], false], ['25,000.50', 'IQD', [], false], ['0', 'IQD', [], false],
  ['12.50', 'USD', [[1_250, 'plain']], true], ['1,250', 'USD', [[125_000, 'plain']], true],
  ['1.250', 'USD', [[125_000, 'thousands'], [125, 'decimals']], false], ['12,50', 'USD', [[1_250, 'decimals']], false],
])('readAmount %s %s', …);
const PAID = 'Payment\nYou paid IQD 25,000 at Hiwa Market. Ref ••••••••';
test('shapes', () => {
  expect(shapeOf(captureTokens(PAID), null)).toBe('payment ⏎ you paid {IQD} at hiwa market ref #');
  // the words "Hiwa Market." as the name:
  expect(shapeOf(captureTokens(PAID), hiwa)).toBe('payment ⏎ you paid {IQD} at {name} ref #');
  expect(nameText(PAID, captureTokens(PAID), hiwa)).toBe('Hiwa Market');
  expect(shapeOf(captureTokens('Balance\nBalance: 1,250,000'), null)).toBe('balance ⏎ balance {?}');
  expect(shapeOf(captureTokens('پارەدان\n٢٥,٠٠٠ دینار نێردرا'), null)).toBe('پارەدان ⏎ {IQD} نێردرا');
});
test('matchShape: name of 1–6 words; other words must be the same', () => {
  // the {name} shape matches '… at City Center Erbil. Ref ••' and gives that name
  // no match: 'You paid USD 5.00 at …', an extra word 'Declined' in the title, a 7-word name,
  // a name holding an amount or a line break, a name with no letter ('••')
});
test('every kept gate vector has at least one amount', () => { /* fixture: findAmounts(keep).length > 0 */ });
test('hasStopWord', () => {
  for (const s of ['Payment of IQD 5,000 declined', 'Transfer failed', 'لم تتم العملية', 'فشل الدفع', 'پارەدان ڕەتکرایەوە', 'Request for 5,000 IQD'])
    expect(hasStopWord(s)).toBe(true);
  expect(hasStopWord(PAID)).toBe(false);
});
test('guessMessage prefills, or says it does not know', () => {
  expect(guessMessage(PAID)).toEqual({ action: 'spent', amountIndex: 0, name: hiwa });
  // 'Spent 25,000 IQD. Balance: IQD 1,250,000' → spent, amountIndex 0
  // 'You received 50,000 IQD from Ali' → money_in; 'Refund of 5,000 IQD' → refund
  // 'Balance: 1,250,000' → ignore, amountIndex null; 'Fee 250 IQD, total 25,250 IQD' → action null, amountIndex null
});
test('a parser needs a fixture with a real sample', () => {
  // for each APP_PARSERS entry: tests/fixtures/capture/{fixture} exists, has a row with source 'user', and every row parses as expected
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/domain/capture`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement**

- Amount spans include an adjacent currency marker (same markers and distances as Task 1). Spec Ruling 19 decides `sure`; a token with no currency has `options: []`, `sure: false` (the form calls `readAmount` with the chosen account's currency).
- Tokens split on whitespace; `norm` = `normaliseText` after removing U+200C, with outer punctuation stripped; empty tokens are skipped; a run of `•` with separators is `#` (kind `number`, or part of a word). `endsClause` is true when the original ended in `. , ; ، ؛`.
- Words (all normalised, whole words; **assumptions**, said in a file comment). Stop: declined, failed, rejected, refused, cancelled, canceled, reversed, unsuccessful, insufficient, pending, request, requested, unable, مرفوض, رفض, فشل, فشلت, ملغي, الغاء, معلق, "لم تتم", "لم يتم", "غير ناجح", "غير كاف", and words starting ڕەتكرا, رەتكرا, هەڵوەش, سەركەوتوو نەبوو. Out: paid, spent, sent, purchase, payment, debited, withdrawn, دفع, شراء, خصم, ارسال, سحب, نێردرا, كڕین (normalised), درا. In: received, credited, deposit, استلام, استلمت, ايداع, وەرگیرا (normalised). Refund: refund, refunded, استرداد, استرجاع. Balance: balance, رصيد, الرصيد, رصيدك, باڵانس.
- `guessMessage`: refund wins; otherwise exactly one of out/in decides, else null. Amounts within 3 tokens after a balance word on the same line are set aside; `amountIndex` only if exactly one is left; if none is left and a balance word was found, action is `ignore`. Name: up to 4 words after the first of at, to, from, لدي, الي, من, بۆ, لە that follow the preposition directly, stopping at an amount, number, new line, after a token with `endsClause`, or before on, ref, balance, via, card, رصيد, في.
- `README.md` in the fixtures folder: how to add a real sample (`{ source: 'user' | 'invented', text, expected }`), and to replace names, amounts and references first.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/domain/capture && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/capture tests/domain/capture tests/fixtures/capture
git commit -m "feat(capture): read amounts, message shapes and prefill guesses"
```

---

### Task 4: Deciding what to do with a message

**Files:**
- Create: `src/domain/capture/decide.ts`
- Modify: `src/domain/capture/types.ts`
- Test: `tests/domain/capture/decide.test.ts`

**Interfaces:**
- Consumes: Task 3; `shiftDays` (schedule.ts); domain types.
- Produces:
```ts
export type CaptureApp = { pkg: string; label: string; iqdAccountId: string | null; usdAccountId: string | null };
export type CaptureRule = { id: string; pkg: string; shape: string; action: CaptureAction; amountIndex: number; currency: CaptureCurrency; reading: Reading; payeeId: string | null; otherAccountId: string | null };
export type CaptureName = { key: string; payeeId: string };
export type ItemStatus = 'waiting' | 'check' | 'entered' | 'saved' | 'done';
export type CheckReason = 'new_message' | 'stop_word' | 'amount' | 'no_account' | 'same_again' | 'other_side' | 'already_entered' | 'scheduled' | 'money_in' | 'new_name' | 'failed';
export type CaptureItem = { id: string; pkg: string; postedAt: number; text: string | null; status: ItemStatus; reason: CheckReason | null; detail: string | null; signedAmount: number | null; currency: CaptureCurrency | null; transactionId: string | null; keepBoth: boolean };
export type CaptureContext = { apps: CaptureApp[]; rules: CaptureRule[]; names: CaptureName[]; items: CaptureItem[]; accounts: Account[]; transactions: Transaction[]; schedules: ScheduledTransaction[]; payees: Payee[]; categories: Category[] };
export type Similar =
  | { kind: 'other_side' | 'transaction'; transactionId: string }
  | { kind: 'item'; itemId: string } | { kind: 'schedule'; scheduleId: string };
export type CaptureEntry = { accountId: string; signedAmount: number; currency: CaptureCurrency; payeeId: string | null; categoryId: string | null; otherAccountId: string | null; date: string; time: string };
export type Prefill = Guess & { reading: Reading; accountId: string | null; payeeId: string | null; otherAccountId: string | null; categoryId: string | null };
export type Decision =
  | { kind: 'enter'; entry: CaptureEntry }
  | { kind: 'done'; transactionId: string | null }  // Not a payment (null), or the other side of an entered move
  | { kind: 'check'; reason: CheckReason; prefill: Prefill; signedAmount: number | null; currency: CaptureCurrency | null };

export function decide(item: CaptureItem, ctx: CaptureContext): Decision;
export function findSimilar(q: { itemId: string; pkg: string; postedAt: number; accountId: string; currency: CaptureCurrency; signedAmount: number }, ctx: CaptureContext): Similar | null;
export function guessCategory(payeeId: string | null, date: string, ctx: CaptureContext): string | null;
export function possibleDuplicates(items: CaptureItem[], transactions: Transaction[]): { itemId: string; captured: Transaction; other: Transaction }[];
export function postedDate(ms: number): { date: string; time: string }; // phone's time zone
```

- [ ] **Step 1: Write the failing tests**

Fixture: app `fib` (accounts `fibIqd`, no USD) and `fast` (`fastIqd`); payee `pH` Hiwa Market with default category `groc`; rule `R` = the `{name}` shape of Task 3 for `fib`, `spent`, amount 0, IQD, plain; item `PAID` posted 2026-12-22 14:05 local.
```ts
test('taught wording and a known name enter an expense', () => {
  expect(decide(item, ctx)).toEqual({ kind: 'enter', entry: { accountId: 'fibIqd', signedAmount: -25_000, currency: 'IQD', payeeId: 'pH', categoryId: 'groc', otherAccountId: null, date: '2026-12-22', time: '14:05' } });
});
test('asks: reasons', () => {
  // no rules → new_message, prefill action 'spent', payeeId 'pH'
  // 'at New Shop' → new_name; the same text with name 'new shop' → payee in ctx.names → enter
  // rule for the same shape from 'fast' only → new_message
  // fib without iqdAccountId, or that account closed or deleted → no_account
  // two rules that both match with different actions → new_message
});
test('a stop word asks even when the wording is taught', () => { /* 'Payment declined ⏎ …' with its own rule 'spent' → stop_word; with rule 'ignore' → done */ });
test('money in and refunds always ask, with the payee and category filled in', () => { /* money_in; refund prefill categoryId 'groc', money_in prefill categoryId null */ });
test('an uncertain amount asks until its reading is taught', () => { /* 'IQD 25.000': reading 'plain' → amount; 'thousands' → enter −25,000; 'decimals' → enter −25 */ });
test('Not a payment is done, whatever else is in the ledger', …);
test('similar: same app and amount within 10 minutes', () => { /* 9 min → same_again; 11 min → enter, though that item's transaction has the same account, amount and day; an ignored item never counts */ });
test('similar: typed by hand', () => { /* −25,000 in fibIqd dated 12-21, 12-22 or 12-23 → already_entered; 12-20 → enter; another account, +25,000, or deleted → enter */ });
test('similar: schedules', () => { /* −25,000 in fibIqd due 12-25 → scheduled; 12-26 → enter; nextDate null → enter; an entered occurrence (scheduleId set) dated 12-19 → already_entered */ });
test('moves between own accounts', () => {
  // rule move_out to fastIqd → enter with otherAccountId; fast's 'move_in' rule for the same amount 20 min later → done with the to-leg's id
  // a second identical move_in → not done again (one to one)
  // first entered as a plain expense, then fast 'received' 25,000 within 60 min → other_side; 61 min → money_in
  // other account closed, "I owe" or another currency → no_account
});
test('guessCategory', () => { /* default; else the category of most of the payee's normal expenses in 180 days with ≥ 2 rows; hidden, deleted and system categories → null; tie → null */ });
test('possibleDuplicates', () => {
  // captured and an imported row, same account and amount, 1 day apart → one pair; keepBoth → none; 91-day-old item → none
  // two captured rows never pair with each other; one other row pairs with at most one captured row; a scheduled row pairs within 3 days
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/domain/capture/decide.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** per spec Rulings 17–34 and Decision 5. Rules first (exact shape before `{name}`), then `APP_PARSERS`, then `guessMessage`; only rules can lead to `enter` or `done`. When several reasons apply, use the order of `CheckReason` (`failed` is set by the drain). `findSimilar` checks other side, item, transaction, schedule in that order.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/domain && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/capture tests/domain/capture
git commit -m "feat(capture): decide between entering, asking and ignoring"
```

---

### Task 5: Local-only tables and their store

**Files:**
- Modify: `src/data/schema.ts`, `src/data/sqliteRepository.ts` (export `exclusive`)
- Create: `src/data/captureStore.ts`; generated `drizzle/0003_capture.sql`, `drizzle/meta/0003_snapshot.json`, `drizzle/meta/_journal.json`, `drizzle/migrations.js`
- Test: `tests/data/captureStore.test.ts`, `tests/platform/export.test.ts`

**Interfaces:**
- Consumes: Task 4 types.
- Produces:
```ts
export type CaptureStore = {
  apps(): Promise<CaptureApp[]>; saveApps(apps: CaptureApp[]): Promise<void>; // replaces all
  items(): Promise<CaptureItem[]>; item(id: string): Promise<CaptureItem | null>;
  addItem(i: CaptureItem): Promise<boolean>; // false when the id exists
  updateItem(id: string, patch: Partial<Omit<CaptureItem, 'id'>>): Promise<void>;
  rules(): Promise<CaptureRule[]>; saveRule(r: CaptureRule): Promise<void>; // replaces a rule with the same pkg and shape
  deleteRule(id: string): Promise<void>;
  names(): Promise<CaptureName[]>; saveName(n: CaptureName): Promise<void>;
  purge(now: number, decided: Set<string>): Promise<void>; // decided = ids of entered items whose row is approved or deleted
  clear(): Promise<void>;
  onChange(cb: () => void): () => void;
};
export function captureStore(db: Db): CaptureStore; // one store (and listener set) per db
```

- [ ] **Step 1: Write the failing tests**

```ts
test('round trip of apps, items, rules and names', …);
test('addItem keeps the first row', async () => { /* the second addItem with the same id → false, nothing changed */ });
test('purge', async () => {
  // check item 31 days old → row gone; entered item: text null when decided or over 30 days old, row stays; any row over 90 days → gone; 29-day check item untouched
});
test('clear empties all four tables and notifies', …);
test('capture tables are local only', async () => {
  for (const t of ['capture_apps', 'capture_items', 'capture_rules', 'capture_names']) {
    expect(ALL_TABLES).not.toContain(t); expect(SYNC_ORDER).not.toContain(t); expect(EXPORT_TABLES).not.toContain(t); expect(Object.keys(tables)).not.toContain(t);
  }
  // after addItem: readOutbox(db, 10) is [] and exportJson does not contain the item's text
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/data/captureStore.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add `captureApps`, `captureItems`, `captureRules`, `captureNames` beside `settings`, with a comment that they must never join `tables`. Generate with `npx drizzle-kit generate --name capture`; the SQL must contain only four `CREATE TABLE` statements (plus indexes). Every store call runs inside `exclusive(db, …)`; like `getSetting`, none may be called inside `repo.transaction`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/data tests/platform/export.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/data drizzle tests
git commit -m "feat(capture): local-only tables for captured messages and learned wording"
```

---

### Task 6: Processing, the owner's actions, and clearing

**Files:**
- Modify: `src/data/services.ts`, `src/features/data.tsx`, `src/features/session.tsx`
- Create: `src/features/capture/drain.ts`, `actions.ts`, `clear.ts`
- Test: `tests/data/services.test.ts`, `tests/features/capture/drain.test.ts`, `tests/features/capture/actions.test.ts`, `tests/features/session.test.tsx`, `tests/features/data.test.tsx`

**Interfaces:**
- Consumes: Tasks 2, 4, 5.
- Produces:
```ts
// services.ts: AddTransactionInput and AddTransferInput gain  categorySource?: 'manual' | 'captured'  (default 'manual')
replaceWithTransfer(transactionId: string, input: AddTransferInput): Promise<Transaction[]>; // one repo.transaction
// drain.ts
export type CaptureTarget = { repo: Repository; services: Services; db: Db; budgetId: string };
export function drainCaptures(t: CaptureTarget): Promise<void>; // never throws; one run per db, a call during a run repeats it once
export function loadContext(t: CaptureTarget): Promise<CaptureContext>;
// actions.ts
export type CaptureForm = { action: CaptureAction; amountIndex: number; reading: Reading; amount: number; name: NameRange | null; payeeName: string; accountId: string; otherAccountId: string | null; categoryId: string | null; date: string };
export function saveCapture(t: CaptureTarget, itemId: string, f: CaptureForm): Promise<void>;
export function removeCapture(t: CaptureTarget, itemId: string): Promise<void>;
export function samePayment(t: CaptureTarget, itemId: string, transactionId: string | null): Promise<void>;
export function isScheduledBill(t: CaptureTarget, itemId: string, scheduleId: string, date: string): Promise<void>;
export function wasAMove(t: CaptureTarget, itemId: string, transactionId: string): Promise<void>;
export function removeDuplicate(t: CaptureTarget, itemId: string): Promise<void>;
export function keepBoth(t: CaptureTarget, itemId: string): Promise<void>;
export function turnOffCapture(db: Db | null): Promise<void>;
// clear.ts
export function captureGeneration(): number;
export function clearCapture(db: Db | null): Promise<void>; // bumps the generation, native first, then the tables; never throws
```

- [ ] **Step 1: Write the failing tests**

Services: `addTransaction({ …, categorySource: 'captured', approved: false })` stores both and leaves the payee's default category unchanged; `addTransfer` marks both legs; `replaceWithTransfer` soft-deletes the row and writes the pair, and rolls back both if the transfer is invalid.

`drain.test.ts` (bridge mocked, real SQLite as in `headless.test.ts`):
```ts
test('a taught message becomes one unapproved captured transaction', () => { /* id = item id, approved false, categorySource 'captured', name null, time '14:05'; item 'entered' */ });
test('an unknown message becomes a check item and no transaction', …);
test('running the drain twice, or with the queue delivered again, writes nothing new', …);
test('a captured row the owner deleted is not written again', …);
test('a crash after the insert is recovered: a waiting item is decided on the next run', …);
test('no exchange rate: the item stays under check with reason failed and the service message', …);
test('clearing during a drain writes nothing after', () => { /* clearCapture while readCaptureQueue is pending → no items, no transactions, no ack */ });
test('nothing logged contains message text', () => { /* store throws an Error carrying the text; console.warn calls hold only fixed strings */ });
```
`actions.test.ts`: Save writes an approved row, a rule, the name and the item as `saved` with `text: null`; a second Save of the same item adds nothing; after Save the next message of that shape and name enters by itself, and another waiting `new_message` item of that shape is entered (Decision 7); Save as Not a payment writes only an `ignore` rule and erases the text; Refund writes +amount with the category; Money in with no category stays uncategorised; a move writes a transfer; `isScheduledBill` enters the occurrence dated the payment date and advances the schedule; `wasAMove` leaves one transfer and no plain row; `removeDuplicate` deletes only the captured row; `turnOffCapture` keeps transactions.
`session.test.tsx`: sign-out, account switch and account conflict each call the native clear and leave the capture tables empty. `data.test.tsx`: the drain runs after `autoEnterDue`, only after the first sync run on a synced device, again on return to the foreground, and not on web.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/data/services.test.ts tests/features/capture tests/features/session.test.tsx tests/features/data.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `drainCaptures`: return early if `!captureAvailable`; read the queue; `addItem` each; ack; purge; then decide `waiting` items oldest first, reloading the context after each write. Compare `captureGeneration()` before every write. Existing row (via `getIncludingDeleted`) → mark `entered` without writing. A payee is passed by name (`payeeName`).
- `writeTransaction` passes `null` instead of the category to `resolvePayee` when `categorySource` is `'captured'` and `approved` is false.
- `saveCapture` order: transaction (id = item id), item, name, rule, then `drainCaptures`. The rule's `payeeId` is the saved payee only when no name range was chosen. Saved rows also have `categorySource: 'captured'`.
- `data.tsx`: both places that call `autoEnterSafely` run the drain after it when `db` is set.
- `session.tsx`: `clearSignedOut()` also awaits `clearCapture(dbRef.current)`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/data tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat(capture): process captured messages, teach rules, clear on sign-out"
```

---

### Task 7: Payment capture settings

**Files:**
- Create: `src/features/capture/CaptureSettingsScreen.tsx`, `src/features/capture/useCapture.ts`, `app/settings/capture.tsx` (in `DataGate`)
- Modify: `src/features/settings/MoreScreen.tsx`
- Test: `tests/features/capture/settings.test.tsx`, `tests/features/settings.test.tsx`

**Interfaces:**
- Consumes: Tasks 2, 5, 6; `Linking.openSettings()` (opens Android's app-info page).
- Produces: `useCaptureTarget(): CaptureTarget | null`; `useCaptureItems(): CaptureItem[]` (`[]` without a device database); `isLikelyPaymentApp(a: LauncherApp): boolean` (the three package names from the spec, or a label containing fib, first iraqi bank, fastpay, superqi, or the word qi).

- [ ] **Step 1: Write the failing tests**

```ts
test('off: Set up shows the consent text; nothing is enabled until Turn on', () => { /* every consent line of the spec; enableCapture not called before Turn on */ });
test('picker: likely apps first, the messages-app note, several can be chosen', …);
test('accounts: only open on-budget accounts of that currency; Turn on needs one account per app', () => { /* saveApps, then enableCapture(['a', 'b']), then the access step */ });
test('access step: restricted-setting steps on SDK 33+, not on 32; buttons call openNotificationAccess and Linking.openSettings', …);
test('returning to the app re-reads the status and shows Capture is on', …);
test('on: last read, counts, learned messages with Forget, battery hint', …);
test('Turn off asks first, then clears and shows the Android reminder', …);
test('unsupported: web, build and phone copy', …);
```
`settings.test.tsx`: the More row shows on Android and not on web.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/features/capture/settings.test.tsx tests/features/settings.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** with the exact copy and the styles of `src/features/settings/styles.ts`. The step shown follows `captureStatus()`, re-read on focus and when `AppState` becomes `active`. Apps can be edited later from the same screen (`saveApps` + `enableCapture`). A learned message shows `{app label} · {action}` and its shape.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest tests/features && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/settings/capture.tsx src/features tests/features
git commit -m "feat(capture): Payment capture settings with consent and access steps"
```

---

### Task 8: Captured screens, Plan card, register tag

**Files:**
- Create: `src/features/capture/CapturedScreen.tsx`, `CaptureItemScreen.tsx`, `CapturedCard.tsx`, `app/captured/index.tsx`, `app/captured/[id].tsx` (both in `DataGate`)
- Modify: `src/features/plan/PlanScreen.tsx`, `src/features/accounts/RegisterRow.tsx`
- Test: `tests/features/capture/captured.test.tsx`, `tests/features/capture/item.test.tsx`, `tests/features/plan.test.tsx`, `tests/features/accounts.test.tsx`

**Interfaces:**
- Consumes: Tasks 4–7; `CategoryPicker`, `AccountPicker`, `DateRow`, `PayeeField`, `useAction`.
- Produces: `CapturedCard()` (`testID="captured-card"`), `CapturedScreen()`, `CaptureItemScreen({ id })`.

- [ ] **Step 1: Write the failing tests**

```ts
test('Plan card: counts joined, hidden when all are zero, opens /captured', …); // '2 to approve · 1 to check'
test('Captured: ready rows approve in place; a tap opens /add?id=', …);
test('Captured without a device database still lists unapproved captured rows', …); // web
test('Captured: possible duplicates, Remove the captured one, Keep both', …);
test('a ready row shows its message only while the text is kept', …);
test('item: prefilled Spent, 25,000, Hiwa Market; Save calls the action and goes back', …);
test('item: tapping two words selects the range between them as the name', …);
test('item: IQD 25.000 offers IQD 25,000 and IQD 25, none chosen; Save is disabled until one is', …);
test('item: Save is disabled without an action, amount, account, or other account for a move', …);
test('item: Same payment, It\'s this bill and It was a move show for the matching Similar only', …);
test('item: the message is not selectable and Arabic text has automatic direction', …);
```
`accounts.test.tsx`: an unapproved captured row shows `Captured` (and `, Captured` in its label); approved, it does not; a scheduled row still shows `Scheduled`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest tests/features/capture tests/features/plan.test.tsx tests/features/accounts.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** with the exact copy.
- Ready to approve = live transactions with `!approved && categorySource === 'captured'`; a transfer shows once, as its from-leg.
- The item screen calls `findSimilar` with the current form values, so the notice follows edits. Amount chips are shown only when there is more than one amount or reading. For Money in, the category picker allows Ready to Assign and starts empty.
- `PlanScreen` renders `<CapturedCard transactions={transactions} />` after `<ReviewCard />`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx jest && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/captured src/features tests/features
git commit -m "feat(capture): Captured screen, check form, Plan card and register tag"
```

---

### Task 9: Whole-stage check, roadmap and device checklist

**Files:**
- Modify: `docs/superpowers/roadmap.md`

- [ ] **Step 1: Run everything**

Run: `npx jest && npm run typecheck && gradle -p modules/notification-capture/jvm-test test && npx playwright test --trace off`
Expected: all pass.

- [ ] **Step 2: Check the privacy constraints by search**

Run: `grep -rnE "console\.|Log\." src/features/capture src/domain/capture src/data/captureStore.ts src/platform/notificationCapture.ts modules/notification-capture/android`
Expected: only `console.warn` with one fixed string argument.
Run: `git diff main --stat -- supabase`
Expected: empty.

- [ ] **Step 3: Update the roadmap**

Move 4d to Done, marked **not yet checked on a phone**. Add under Parked minors: real samples and per-app parsers; fees beside an amount; repayments to "I owe" accounts; the word lists are unverified; Play Protect may block the APK (build with the workflow's `capture` input off); Android developer verification reaches all regions in 2027. Copy the spec's "What the owner must check on a phone" list.

- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/roadmap.md
git commit -m "docs(roadmap): Stage 4d and its device checks"
```

After the merge the controller builds an APK with `capture` on. The owner installs it first, before anything else depends on it (spec A11).
