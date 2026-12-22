# Stage 4c — Regular-bill detection and the month review — design

Base: branch `feat/stage4c-review` from `main` (after 4b). Roadmap item "4c Subscription detection +
monthly review". The owner asked for no interviews, so every choice below is a ruling (§ Rulings).

## What the user gets

1. **"Looks like a regular bill"** on Plan, right under Coming up. The app spots spending that repeats
   on a regular rhythm (weekly, monthly or yearly) and is not scheduled yet: the internet bill, the
   generator subscription, a gym, a yearly car registration. Each suggestion shows the name, the
   typical amount, how often it repeats and when the next one is expected. At most 3 show at a time.
   - **Schedule it** opens the latest of those transactions in the normal edit form with Repeat
     already set. Saving turns that transaction into the schedule's first occurrence, so nothing is
     entered twice, and the bill then shows in Coming up with reminders like any schedule.
   - **Not a bill** hides the suggestion for good, on every device (phone and web).
2. **"Your month"** — a review of a month:
   - income, spending and the net;
   - the 3 categories that went up most and the 3 that went down most against the month before
     (IQD and %);
   - overspent categories and by how much;
   - the 3 biggest single expenses;
   - payees seen for the first time;
   - Ready to Assign left over, with **Assign it** (goes to Plan).
   In the first 7 days of a month, a card on Plan offers last month's review until it is opened or
   dismissed. Reports has a **Monthly review** entry that opens any month (month picker).

## Approaches considered

**Where detection runs**

- **A. A pure domain function over the rows the app already holds (picked).** Plan already loads
  whole tables through `useRows`, on SQLite and on the web. `detectBills(input, today, dismissed)`
  groups, sorts and scans in one pass (`O(n log n)`), runs in a `useMemo`, and is the same code on
  both stores. Thorough tests on hand-made histories are cheap.
- B. A background job that stores suggestions in a table. It needs a new table for derived data,
  invalidation on every edit, and sync of something that can be recomputed. No gain at 20k rows.
- C. SQL (`GROUP BY payee` + window functions). Two implementations (SQLite, Postgres), and interval
  tolerance and amount clustering are awkward in SQL.

**Where "Not a bill" is stored (it must follow the user across devices)**

- There is **no synced key-value mechanism today**: `settings` (SQLite) is local-only and not a
  `TableName`; the TipStore is per device; every synced table is a domain table. So a schema change
  is unavoidable if dismissals must sync.
- **A. A new generic synced table `budget_settings` (key, value), one row per key, with a
  deterministic id (picked).** One additive, re-runnable migration (`0003_budget_settings.sql`, the
  0002 style). It gets row-level LWW sync like every table. Because the id is
  `uuidv5(budgetId|key)`, two devices that dismiss the same suggestion write the same row, and two
  different dismissals never overwrite each other. Later stages (4d capture opt-ins, 4e) can reuse
  it without another migration.
- B. A `dismissed_bills` table. The same migration cost, but single-purpose.
- C. One JSON row holding the whole dismissed list. Row-level LWW would drop a dismissal made
  concurrently on another device.
- D. A column on `payees`. It cannot hold name-only or category-only series, and it is still a
  schema change.

**How "Schedule it" reuses the schedule flow**

- **A. Open the latest matching transaction in the existing edit form (`/add?id=…&repeat=month`)
  with Repeat preset (picked).** The edit form already saves `createSchedule({ …,
  firstTransactionId: edit.id })`, so the account, category, payee, memo, amount and start date all
  come from the real transaction, and the row becomes occurrence 0 (no duplicate). The only change
  is a `repeat` route param that presets the Repeat draft.
- B. A new "New schedule" screen prefilled from the suggestion. It duplicates the entry form and
  still needs `firstTransactionId` wiring.
- C. A one-tap create with no form. Fast, but the user never sees what will repeat, and there is no
  chance to fix the category or the amount.

**Month review computation**

- **A. A `monthReview` function in `src/domain/reports.ts` built on `spendingReport`,
  `incomeVsSpending`, `computeBudget` and `forEachBudgetLine` (picked).** The numbers match the
  Reports cards and Plan exactly.
- B. A separate aggregation. Two sources of truth for "spending".

## Data

- **New synced table `budget_settings`** (Supabase `0003_budget_settings.sql`, SQLite via a generated
  drizzle migration `0002_budget_settings`): `id, budget_id, key text, value text, updated_at,
  deleted, server_updated_at` (Supabase), RLS identical to the other budget tables (select, insert,
  update; no delete policy), the `lww_guard` and `set_server_updated_at` triggers, and a pull index.
  `TableName`, `ALL_TABLES` and `SYNC_ORDER` (last, after `rates`) gain it, and so does the JSON
  backup's `EXPORT_TABLES`.
- Domain type `BudgetSetting = RowBase & { key: string; value: string }`.
- A dismissal is the row `key = 'bill-dismissed:' + suggestion.key`, `value = '1'`, with id
  `uuidv5(budgetId + '|' + key, BUDGET_SETTINGS_NAMESPACE)`.
- `BudgetLine` gains `transactionId` (in memory only), which the month review's "biggest expenses"
  uses.
- The Plan review card's "handled" month is a device setting (TipStore key `review.card`).

The migration must be applied to the live Supabase project with the 4a apply-and-verify steps (exact
SQL, RLS check as another user).

## Out of scope

Variable "about" amounts on schedules; "Show dismissed suggestions" / undo of Not a bill (the row
can be soft-deleted later; no UI in 4c); detecting income (salary) or transfers; every-2-weeks,
quarterly and other multi-unit intervals; push notifications for the review; a shareable review;
historical exchange rates (4b parked item).

## Rulings

Detection (`src/domain/bills.ts`)
1. **Candidate rows**: live (`deleted = false`) transactions of kind `normal` with `amount < 0`
   (spending), `scheduleId = null`, dated ≤ today, on an account that is not deleted. Transfers,
   splits, adjustments and revaluations are never candidates. Approved and unapproved rows both
   count.
2. **Grouping key**, by precedence, plus the account currency (a bill paid from Cash one month and
   FIB the next is still one series; IQD and USD never mix):
   - `p:{payeeId}` when the row has a payee;
   - else `n:{normaliseText(name)}` when the memo is not blank (the 4b Arabic-aware normaliser:
     case, tashkeel, أ/إ/آ, ة, ى, digits and whitespace);
   - else `c:{categoryId}` when it has a category. This fallback is a ruling beyond the brief: Money
     Lover users often leave "With" and the note empty, and the category ("Internet", "Phone") is
     then the only name the history has;
   - else the row is not a candidate.
3. **Excluded series**:
   - Payees that already have a **live schedule** (`deleted = false` and `nextDate ≠ null`) are
     skipped entirely. A finished schedule does not block.
   - For name keys, a live schedule with no payee whose normalised `name` equals the key blocks it,
     and so does a live schedule for a payee whose normalised name equals the key (the same bill
     recorded by memo). In reverse, a live schedule with no payee also blocks every payee whose
     normalised name equals its normalised `name`. A payee schedule's own `name` blocks nothing.
   - For category keys, a live schedule with no payee, no name and that `categoryId` blocks it.
4. **Amount clusters**: inside one group, take the newest unused row as the anchor. Its cluster is
   every unused row whose amount is within ±10% of the anchor's
   (`10 × |a − anchor| ≤ |anchor|`, integers). Mark the cluster used and repeat. One payee can
   therefore yield two series (for example Asiacell 25,000 on the 10th and 10,000 on the 20th).
5. **Rhythm**: on a cluster (sorted by date, then id), walk back from the newest row while each
   older row is the expected step before the previous one. Try `month`, then `week`, then `year`;
   the first that qualifies wins:
   - `week`: the gap is 6–8 days;
   - `month`: within ±3 days of the same day one calendar month earlier (clamped to the month's last
     day, like schedules);
   - `year`: within ±7 days of the same date one year earlier.
   The run stops at the first row that does not fit (so an older irregular stretch, a gap of a missed
   month, or a second row on the same day ends it). Only the run counts as evidence.
6. **Minimum evidence**: 3 occurrences in the run for `week` and `month`, 2 for `year`.
7. **Amount similarity**: a run of **fewer than 4** must have **identical** amounts. A run of 4 or
   more must have every amount within ±10% of the run's median (lower median for an even count).
   The generator ("amperes") bill, which moves a little every month, is found once it has 4 months.
8. **Still running**: `nextDate` is occurrence 1 of the schedule the flow would create (`startDate`
   = the newest row's date, `anchorDay` = its day, `every = 1`, via `occurrenceAt`). The suggestion
   shows only when `nextDate > today`. A stopped subscription (next date passed) and a bill that is
   due but not yet paid are not suggested; the latter comes back once it is recorded.
9. **Suggestion fields**:
   - `name`: the payee's name; else the newest row's memo as typed; else the category's display
     name.
   - `typicalAmount`: the run's median as a positive number, in the account currency.
   - `typicalIqd`: `toIqd(typicalAmount, currency, effectiveRate(currency, rates))`, or null without
     a rate (equal to `typicalAmount` for IQD).
   - `accountId` and `categoryId` from the newest row; `rule = { freq, every: 1 }`; `count`;
     `latestTransactionId`; `latestDate`; `nextDate`.
   - `key = '{freq}|{currency}|{groupKey}'`, e.g. `month|IQD|p:{payeeId}`; `id = key + '|' +
     latestTransactionId` (unique, used as the list key).
10. **Closed accounts**: a series whose newest row is on a closed account is not suggested
    (scheduling it would fail).
11. **Order**: `nextDate` ascending, then name, then id. The domain returns all; the card shows the
    first **3** not dismissed, so dismissing one brings the next forward.
12. **Speed**: 20,000 rows in well under a frame budget on a phone (test ceiling 400 ms on CI),
    computed in a `useMemo` keyed on the tables, never per render.

Suggestion UI (`src/features/plan/BillSuggestions.tsx`)
13. **Placement**: a section on Plan directly under Coming up (inside the list header), titled
    `LOOKS LIKE A REGULAR BILL` in the Coming up header style, `testID="bill-suggestions"`. It is
    hidden when there is nothing to show. It is not foldable: it is at most 3 rows and goes away
    when acted on. It shows whatever month Plan is on, like Coming up.
14. **Row**: the name (title) and the line `IQD 35,000 · Every month · next 5 Jan 2027`. For a
    foreign currency the line is `USD 15.49 (≈ IQD 20,292) · Every month · next 12 Jan 2027`
    (without the bracket when there is no rate). It uses `moneyLabel`, `ruleLabel` and `dateLabel`.
    The row's accessible label is the name and line joined with `, `.
15. **Schedule it** (chip button, label `Schedule {name}`) pushes
    `{ pathname: '/add', params: { id: latestTransactionId, repeat: freq } }`. `QuickAdd` takes an
    optional `repeat` (`'week' | 'month' | 'year'`). In edit mode, for a row with no schedule and no
    splits, it presets the Repeat draft to `{ rule: { freq, every: 1 }, ends: never, remind: null }`
    (the default remind applies, on for expenses) and shows the caption
    `Save to schedule this bill. This transaction becomes the first one.` Saving uses the existing
    path, `updateTransaction` + `createSchedule({ …, firstTransactionId: edit.id })`, so the schedule
    starts at the newest row's date and its next occurrence is the suggestion's `nextDate`. Its
    account, category, payee, memo and amount come from that row.
16. **The amount scheduled is the newest row's amount**, not the median shown on the card: it is
    the current price, and the form shows it before saving. A changed amount in the form also edits
    that transaction (it is the first occurrence), as any edit does.
17. **Not a bill** (chip, label `Not a bill: {name}`) calls `services.dismissBill(key)`, which
    upserts the `budget_settings` row (Data). The dismissal covers that payee/name/category, currency
    and rhythm, whatever the amount, so a price change does not bring it back. Two series of one
    payee with the same rhythm are dismissed together (accepted).
18. **After Schedule it** the payee (or name/category) has a live schedule, so the suggestion
    disappears by Ruling 3, and the occurrence shows in Coming up.

Month review (`monthReview` in `src/domain/reports.ts`, `src/features/review/`)
19. **Basis**: every IQD figure is the booked `amountIqd` (computed with `toIqd` at the row's rate
    when entered or imported), the same basis as Reports and Plan. USD rows are therefore included,
    converted. The biggest-expenses list also shows the native amount of a non-IQD row.
20. **Income, spending, net**: income and spending are `incomeVsSpending(input, month, 1)`'s month
    (normal lines to Ready to Assign; the Spending card's lines: Money owed out, refunds net);
    `net = income − spending`.
21. **Category changes**: per category, spending from `spendingReport(input, m, m)` for the month
    and the month before (absent = 0). `change = this − before`; zero changes are left out.
    `pct = round half away(change × 100 / before)` when `before > 0`, else null, shown as `new`.
    **Went up**: the top 3 positive changes, largest first. **Went down**: the top 3 negative
    changes, largest drop first. Ties go by category name.
22. **Overspent**: categories with `available < 0` in `computeBudget(input, month)`, outside the
    Money owed group (lending is shown in Where's my money), as `amount = −available`, largest first.
    **If the month has no assignment at all** (typical for imported Money Lover months, where every
    category with spending is "overspent"), the section shows
    `Nothing was assigned in {Month}, so there is no plan to compare against.` instead of a list.
23. **Biggest expenses**: the Spending card's lines for the month, summed per parent transaction
    (`BudgetLine.transactionId`), top 3 by amount, then date descending, then id. The label is the
    payee's name, else the memo, else the category's name (`Split` for a split), else `Expense`. A
    row opens the transaction (`/add?id=`).
24. **New payees**: live payees whose earliest live transaction (any kind except revaluation) is
    dated in the month, ordered by that date, then name, with their net `amountIqd` in the month
    (transfers excluded). It works for imported history because it reads transaction dates, not
    when the payee row was created. Up to 5 are listed, then `and {n} more`.
25. **Ready to Assign**: `leftover = computeBudget(input, month).readyToAssign`, shown as
    `Left unassigned at the end of {Month}: IQD …`, or for the current month
    `Unassigned so far in {Month}: IQD …`. `now = computeBudget(input, currentMonth)
    .readyToAssign`.
    - `now > 0`: `Ready to Assign now: IQD …` and an **Assign it** button that closes the review and
      returns to the existing Plan tab at the current month (`showCurrentMonthOnPlan()`, then
      `router.dismissTo('/(tabs)/plan')`; `push` and `navigate` stack a second Plan).
    - `now = 0`: `Everything is assigned now.`
    - `now < 0`: `Ready to Assign is short by IQD ….` (the positive amount), with no button. Overspending
      alone can cause it, so the text does not blame assigning.
26. **Empty month**: with no budget line in the month, the screen shows
    `Nothing was recorded in {Month}.` under the picker and no sections.
27. **Route** `app/review.tsx` (`/review`, in `DataGate`), param `month` (`YYYY-MM`, default: the
    previous month). The title is `Your {Month}` (e.g. `Your November 2026`), with the existing
    `MonthSwitcher` as the picker, limited to `firstBudgetMonth … currentMonth`; arrows past the
    limits do nothing. A malformed `month`, or one after the current month, is ignored (the default
    shows); one before the first month is shown as given. The current month adds the note
    `So far this month.`
28. **Plan card**: `reviewCardMonth(today, handled, firstMonth)` returns the previous month when
    today's day is 1–7, the previous month is not `handled`, and the budget has data in or before
    it (`firstBudgetMonth ≤ previous`). Otherwise it returns null. The card sits at the top of the
    Plan list header (above Needs a category): `Your {Month}` / `See how {Month} went.` with
    **Open** (label `Open your {Month} review`) and a ✕ (label `Dismiss the {Month} review`).
    `testID="review-card"`. `{Month}` is always `monthLabel(month)`, e.g. `November 2026`.
29. **Handled** means the TipStore key `review.card` holds that month. It is set by the ✕, and by
    opening `/review` on the previous month from anywhere (Plan card or Reports). It is local by the
    owner's instruction (it is a nudge, not data).
30. **Reports entry**: a `Monthly review` row at the top of Reports (under the period chips) with
    the hint `How a month went`, label `Monthly review`, pushing `/review`.

Data
31. **`budget_settings`** as in Data; `services.setBudgetSetting(key, value)` and
    `services.dismissBill(key)` (= `setBudgetSetting('bill-dismissed:' + key, '1')`). The budget id
    comes from the Ready to Assign category's `budgetId`, as in `importServices`. The id is
    deterministic, so a repeat dismissal rewrites the same row.
32. **Migration**: `supabase/migrations/0003_budget_settings.sql`, additive and re-runnable (`create
    table if not exists`, `drop … if exists` before every trigger and policy, `revoke all` then
    `grant select, insert, update`). It is applied to the live project through the Management API
    and verified (policies, RLS flag, another user sees 0 rows), exactly as 4a did.

Global
33. Theme tokens only, from `src/ui/theme.ts` (no hex in feature code; dark mode works). Every
    Pressable, chip and button has an `accessibilityLabel` and a role.
34. Web parity: detection, dismissals (synced through Supabase), the review and every entry point
    work on the web. A Playwright smoke test (`page.clock` fixed at 2026-12-03 10:00) covers a
    Money Lover import → suggestion → Schedule it → Coming up with no duplicate, and the Plan review
    card → review screen → Assign it.

## Review Focus inputs

1. **False positives on everyday spending**: weekly groceries at the same shop with amounts that
   happen to be close; two coffees on one day; a monthly-ish pattern with one extra visit. The
   rhythm walk must stop at irregular rows, and fewer than 4 occurrences need identical amounts.
2. **Imported Money Lover history**: rows with no payee and an empty or varied note, same-day
   duplicates (`#n` keys), USD wallets valued at the import-time rate. Detection must group by
   memo and then by category, and the review's overspent section must not list every category of an
   unplanned month.
3. **Schedule it never duplicates**: the newest row becomes occurrence 0 and the next occurrence is
   the suggestion's `nextDate`. A bill that is due but unpaid is not suggested, so `createSchedule`'s
   catch-up never enters a back-dated approved row. The same row cannot be scheduled twice from two
   devices (the second sees `scheduleId` after sync, and the payee's live schedule).
4. **Dismissals across devices**: the same dismissal from phone and web converges on one row
   (deterministic id), and two different dismissals made offline both survive sync.
5. **Review numbers match the rest of the app**: spending equals the Spending card for that month,
   leftover RTA equals Plan's RTA for that month, and USD rows appear converted with their native
   amount beside them.
