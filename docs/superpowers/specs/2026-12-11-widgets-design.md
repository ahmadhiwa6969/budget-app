# Stage 2a — Android home-screen widgets: design

Status: approved by the user 2026-12-11 · Date: 2026-12-11 · Parent spec: `2026-12-09-budget-app-design.md` (Stage 2)

## 1. Intent

The user wants to record money from the Android home screen without opening the app. Their
benchmark is Money Lover's keypad widget (screenshot shared 2026-12-11): tabs, a row of common
categories, an account chip, the amount, and a full keypad with `000` and **Save**. Money Lover never
let them transfer quickly between wallets, which was their main pain point. Our widget must also cover
**Transfer** and **Loan**. The parent spec's goal: "Adding an expense or transfer from the home
screen in a few seconds."

## 2. Goals, non-goals, anti-goals

**Goals**
- A **Quick add widget** with four tabs (Expense, Income, Transfer, Loan) and an in-widget keypad.
  It saves a real transaction without opening the app.
- A small **Balance widget** that shows one account's balance or Ready to Assign, with a `+` that
  opens the app's full add screen.
- Saved entries behave exactly as if they were entered in the app. They use the same budget math,
  exchange rates, LWW stamps and outbox, and they sync on the next app sync.

**Non-goals (this part)**
- Notification capture and the Inbox (Stage 2b, a separate design).
- "Watching" (pinned categories) widget, and repeat chips that save in one tap. Both are deferred to
  after the user has lived with the keypad widget. Builder: do not build them.
- Splits, payee and note entry, and date other than today from the widget. The `+`/app covers these.
- Web: widgets are Android only.

**Anti-goals (failure even if it "works")**
- Key taps that lag visibly (more than about 150 ms). The keypad must feel like Money Lover's.
- A widget save that loses money, double-saves on a double-tap of Save, or bypasses budget rules
  (for example, a transfer without the category a liability transfer needs).
- Widget amounts that disagree with the app.
- Secrets or session tokens stored in widget storage.

## 3. What the user sees

### 3.1 Quick add widget (default 4×4 cells, resizable down to 4×3)

```
┌──────────────────────────────────────┐
│ Expense │ Income │ Transfer │ Loan   │  ← tabs (selected = dark pill)
├──────────────────────────────────────┤
│ (Food) (Generator) (Taxi) (Bills) →  │  ← chip row (depends on tab)
│ [Cash · IQD  ›]                0     │  ← account chip + amount
│  7   8   9   ⌫                       │
│  4   5   6   C                       │
│  1   2   3  ┌────┐                   │
│  0  000  .  │Save│                   │
└──────────────────────────────────────┘
```

Paper style colours from the parent spec (surface white, ink `#15171A`, muted `#5D6470`, accent green
`#1F7A4D` for Save, rounded 20dp corners). Digits use tabular figures.

**Per tab: chip row and account chip**
- **Expense:** chips are the 4 most-used categories in the last 60 days (fallback: first 4 non-system
  categories). `→` opens the category picker. The selected chip is highlighted. The account chip is
  the payment account.
- **Income:** the first chip is **Ready to Assign** (selected by default), then up to 3
  non-system, non-Money-owed categories most used by inflow (positive) normal transactions in the
  last 60 days, by count (final-review ruling). Same account chip.
- **Transfer:** the picks row shows `From [Cash ›]  To [SuperQi ›]` (not the chip row, so the status line never covers them). If exactly one side is an
  "I owe" account, a category chip appears, as the app's TransferForm requires.
- **Loan:** four choice chips: **Lent**, **Got paid back**, **Borrowed**, **Paid back**. Then a
  person chip and the account chip.
  - **Lent** = an expense from the account in category "Lent to ‹person›" (the Money owed group).
  - **Got paid back** = income to the account in "Lent to ‹person›".
  - **Borrowed** = a transfer from the "I owe ‹person›" liability account into the account. The
    category defaults to Ready to Assign.
  - **Paid back** = a transfer from the account to the "I owe ‹person›" account. It needs a
    spending category: the last one used for that liability, else the picker opens.
  - Person list: Lent and Got paid back list the "Lent to …" categories; Borrowed and Paid back list
    the liability accounts. "+ New person" in the picker opens the app at the relevant create screen.

**Amount and keypad**
- Keypad rules are the same as the app's `src/domain/keypad.ts`: `000` appends three zeros, and `.`
  is shown only when the account currency has decimals (USD yes, IQD no). The amount is capped the
  same way.
- `C` clears and `⌫` deletes one digit.
- **Save** is disabled (greyed) until the amount is above 0 and the tab's required picks are set.
- After Save, the amount area shows "Saved ✓ IQD 25,000 · Food" for about 2 s, then resets to 0
  on the same tab and account.
- If the save fails, the widget shows "Couldn't save — tap to open" and keeps the amount. A tap opens
  the app's add screen pre-filled.
- A transaction in a non-IQD account uses the effective rate, as in the app (live or manual override).

**Pickers (account, category, person)**
- A small native dialog-style screen over the home screen, with a scrollable list from the widget
  snapshot (below). Picking closes it and updates the widget. It does not launch the full app.

**Signed out / not onboarded / budget not loaded**
- The widget shows "Open Budget to get started" and a tap opens the app.

### 3.2 Balance widget (default 3×1, resizable)

```
┌─────────────────────────────┐
│ Cash                    [+] │
│ IQD 133,000                 │
└─────────────────────────────┘
```

- On placement, the user picks what it shows: any open account, or **Ready to Assign**.
- Tapping the body opens that account's register in the app (or Plan for Ready to Assign).
- Tapping `+` opens the app's quick add with that account pre-selected.

### 3.3 Privacy

- A new setting, **More → Security → "Show amounts on widgets"**, defaults to on. When it is off,
  widgets show `•••••` in place of amounts and balances. The keypad's typed amount is still shown.
- Widget saves are allowed while the app lock is on. This matches the user's Money Lover habit and
  the "few seconds" goal. The app lock still guards viewing the app. **Decided by the user (2026-12-11): option A.**

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Hybrid.** Native Kotlin `AppWidgetProvider` + `RemoteViews` own all widget drawing and keypad state. Save hands the finished entry to a **headless JS task** that calls the existing `createServices(...)` methods. | Taps are instant (no JS on key press). One source of truth for money logic. Costs a small native module, an Expo config plugin, and a JSON snapshot bridge. |
| B | `react-native-android-widget`: widgets written in JSX, and every click runs a headless JS task | Least native code. But every key press waits on JS, and a cold start after idle can take about 1 s. This fails the "feels like Money Lover" anti-goal. |
| C | All Kotlin, including writing transactions straight into SQLite | Fastest save, but it duplicates the budget, rate, stamp and outbox logic in a second language. The copies would drift, which is the costliest bug class in a money app. |

Chosen by Claude. The user handed over the how and approved the in-widget keypad (option "B" in the
conversation, meaning the in-widget keypad, not table row B).

## 5. Design (the how that is decided)

- **Local Expo module** `modules/budget-widgets` (Kotlin + TS) plus a **config plugin** that adds to
  the Android manifest:
  - two widget receivers;
  - their `appwidget-provider` XML (with preview layouts);
  - the picker activity;
  - the configuration activity for the Balance widget;
  - the headless task service.
  It is built by EAS (no Expo Go). Package `app.budget.personal` is unchanged.
- **Snapshot bridge (JS → Kotlin).** After any local data change and after each sync, JS writes a
  compact JSON **widget snapshot** to the module, which stores it in app-private storage
  (SharedPreferences or a file). The snapshot holds:
  - accounts (id, name, currency, decimals, type, balance minor, closed);
  - Ready to Assign;
  - categories (id, name, group, systemKey, the top-used order per tab);
  - Money owed people;
  - liability accounts;
  - the default account per tab;
  - the "show amounts" flag;
  - a `signedIn`/`ready` state.
  It contains no tokens or secrets. Writing the snapshot triggers a widget refresh. The write is
  debounced (about 500 ms).
- **Keypad state (Kotlin)** per widget id: tab, amount digits, selected chips and accounts. It is
  stored so that it survives process death. Each button has its own `PendingIntent`. Key presses
  update state and call `partiallyUpdateAppWidget`. They never run JS.
- **Save (Kotlin → JS).** Save builds a `WidgetEntry` with:
  - a fresh UUID `clientId`;
  - `kind`: expense / income / transfer / lent / repaid-to-me / borrowed / paid-back;
  - the amount in minor units, account ids, category id and person id;
  - the date (today, local).
  It is appended to a persistent **pending-entries queue**, and the headless JS task is started.
  The JS task:
  - opens the device DB and repository the same way the app does, without UI;
  - maps the entry to `addTransaction` or `addTransfer` with the existing rules;
  - marks the entry done by `clientId`. This makes it idempotent: a double-tap or retry can never
    create two transactions.
  - writes a fresh snapshot;
  - reports the result to Kotlin.
  If the app process is already running, the same handler runs in-process.
- **Double-tap guard:** Save is ignored while an entry from this widget is pending (the
  "Saving…" state).
- **Sync:** the widget never talks to the network. Entries enter the outbox like app entries and
  sync on the app's next sync, including the app's resume and focus triggers.
- **Deep links** for "open the app" paths use the existing `budgetapp://add?mode=…&accountId=…`.
  Add `budgetapp://accounts/<id>` and `budgetapp://plan` if they are missing.

## 6. Constraints

- Global constraints of the Stage 1 plan stay binding: integer minor units, U+2212 minus, IQD with
  0 decimals, monotonic stamps, no secrets in files, EXPO_PUBLIC_FAKE_REPO never in release config.
- Android 8+ (`minSdk` as Expo SDK 58 sets it). It must work on Samsung One UI, the user's phone.
- No Play Store requirements (sideloaded APK).
- Test bar:
  - JS unit tests for snapshot building, entry → service mapping for all 7 kinds, idempotency
    by `clientId`, and the "show amounts" flag.
  - Kotlin keypad-state logic kept as a pure class with JVM unit tests where the build allows it.
  - Final check on the user's device (there's no Android emulator in the cloud session).

## 7. Left to the builder

- Exact layouts, padding, and the widget preview images.
- Chip ranking details within "most used in the last 60 days".
- SharedPreferences or a file for the snapshot and queue.
- How the headless task bootstraps the repository, reusing `deviceDb`/`sqliteRepository` code
  without duplicating it.
- Module/plugin file structure.

## 8. Decisions from the builder check (Claude's calls unless marked)

1. **The only save path is JS, including from a cold start.** Kotlin shows "Saving…". Target: a
   typical cold save in under 2 s. The entry sits in the persistent pending queue until JS marks it
   done. If it isn't done within 10 s, the widget shows "Queued — saves when Budget opens", and the
   app drains the queue on every start or resume (idempotent by `clientId`). Save never runs money
   logic in Kotlin.
2. **One process and one writer.** `HeadlessJsTaskService` runs in the app's own process and reuses
   the live React context when there is one.
   - When the app's `DataProvider` is mounted, it registers the live repository and services as the
     handler's target. The entry goes through them, so in-memory state, listeners and the sync
     engine see it at once.
   - Only when no UI is mounted does the task bootstrap its own repository from `deviceDb` /
     `sqliteRepository`, reusing that code without copying it.
   - There is never a second process writing `budget.db`.
3. **Budget and signed-in state without auth.** The task reads the budget id from the settings table
   (the same key `session.tsx` writes) and needs no network or token. The widget's state is:
   - **ready:** a budget id is present and the budget is seeded;
   - **signed out / not set up:** otherwise. Sign-out clears the snapshot and shows "Open Budget to
     get started".
4. **Rates.** Use the stored effective rate (manual override, else the last live rate), exactly as the
   app does offline. If there's no rate at all for that currency, the save fails with "Couldn't save
   — tap to open". Revaluation corrects drift the next time the app runs, as today.
5. **Defaults and date.** Per-tab default accounts come from the same rules as
   `useQuickAddDefaults`. Extract its pure logic into a shared function and don't duplicate it. The
   date is "today, local" at the moment Save is pressed.
6. **Build.** EAS builds the APK today (first build 2026-12-11). A local Expo module plus a config
   plugin through EAS's prebuild is the intended path. No `android/` folder is committed.
7. **Staleness.** The snapshot carries `writtenAt`. The Balance widget shows "updated 5h ago" under
   the amount when the snapshot is older than 6 h.
8. **Privacy flag scope.** When "Show amounts on widgets" is off, every stored amount is hidden
   (balances, Ready to Assign, the Saved confirmation's amount). The amount being typed stays
   visible.
9. **Paid back category.** The snapshot includes the last spending category used per liability
   account, so the widget can preselect it. With none, the category picker opens.
