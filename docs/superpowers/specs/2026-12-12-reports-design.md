# Stage 3b — Reports and "Where's my money" — design

Base: branch `feat/stage3b-reports` from `feat/stage3a-categories` (09e09e3+). Parent spec:
`docs/superpowers/specs/2026-12-09-budget-app-design.md` §6 Stage 3 ("Reflect: spending by
category/payee, income vs expense, net worth, Age of Money, trends…").

## Why

User, on device: "What is ready to assign, it would make sense if it was the money i had plus
money i lent but as it stands not quite sure." Earlier: "the ready to assign and the total amount
of money I have are different. It shouldn't be."

The numbers are right (on-budget wallets = Ready to Assign + Σ category Available), but the app
never shows that sum, and "money I have plus money I lent" is a real number the user wants — it is
**net worth** (wallets + people owe me − I owe). So this stage ships an explainer first, then the
reports.

Ease of use rule from the user ("I want ease of use", "when I press fun it shows the list in fun"):
every breakdown is **two-level** — groups first, tap a group to see its categories.

## A. "Where's my money" sheet

Opens from the Plan screen's Ready to Assign banner (tapping the banner's text area; the Assign
button keeps its job). Also reachable from Reports (net worth card). Content, top to bottom, all IQD:

1. **In your wallets** — Σ on-budget open accounts' balances in IQD (each account's IQD equivalent,
   the same figure the Accounts screen totals). Expandable list of wallets with their own currency
   amount.
2. **Given a job** — − Σ Available of every non-RTA category for the current month, shown per group
   (tap a group to see its categories). Negative (overspent) Available reduces this total, as it
   does in the budget.
3. **= Ready to Assign** — equals the banner. The three lines must reconcile exactly (domain test).
4. Divider, then **Net worth**:
   - People owe you: Σ outstanding of Money owed ("Lent to X") categories (the figure the Money owed
     group shows; never red).
   - You owe: Σ balances of "I owe" (liability) accounts, as a positive number.
   - **Net worth = wallets + people owe you − you owe.**
5. One plain sentence under the top block: "Ready to Assign is the money in your wallets that you
   haven't given a job yet. Money in categories is still yours — it's waiting for its job."

USD wallets count at their current IQD equivalent (same as Accounts). Money owed balances are
already tracked as categories; make sure "Given a job" **excludes** Money owed categories (they are
not in the wallets — the money left with the person) only if the budget invariant says so: the
builder must derive the exact lines from `computeBudget` so that line 1 − line 2 = line 3 holds for
every budget, and the sheet test asserts it on a budget with a lent person, an overspent category,
a USD wallet and an "I owe" account.

## B. Reports tab

A new bottom tab **Reports** between Accounts and More (side nav on wide screens too). Period
selector at the top: This month · Last month · 3 months · 6 months · 12 months (default This month;
remembered in settings key `reports.period`). Cards, top to bottom:

1. **Spending** — total spent in the period, then one horizontal bar per category group, biggest
   first, with the group's colour (its first category's colour) and amount + % of total. Tapping a
   group replaces the list with that group's categories (badge, bar, amount) and a "‹ All groups"
   row. Spending = −(activity) of normal and split rows (and adjustment rows) in spending
   categories, net of refunds; excludes transfers between on-budget accounts, Ready to Assign,
   `fx_rate_change`/revaluation, and the Money owed group (lending is not spending). A group or
   category whose net is ≤ 0 is omitted.
2. **Income vs spending** — one pair of bars per month for the last 6 months (fixed, ignores the
   period selector), income in the accent colour, spending in ink; under it the average monthly
   income, spending and the difference ("Saved" / "Overspent"). Income = inflows to Ready to Assign
   from normal transactions (not adjustments, not revaluations, not transfers).
3. **Net worth** — the current figure (same as A.4) and a 12-month bar row of month-end net worth;
   tap opens the "Where's my money" sheet. Month-end values are computed from transactions' stored
   `amountIqd` (no revaluation of history).
4. **Age of Money** — YNAB definition: average age in days of the money spent by the last 10
   outflows from on-budget accounts, matching outflows to inflows first-in-first-out, in IQD. Shown
   as "N days"; fewer than 10 outflows or no inflows → "Not enough history yet". One-line explainer:
   "How long money sits before you spend it. Higher is calmer."

Charts are plain React Native views (bars), no chart library. Amounts use the app's money
formatting (IQD, U+2212 minus). Empty period → "No spending in this period." Hidden categories
still count. Deleted rows never count.

## Out of scope (later stages)

Spending by payee, trend lines per category, upcoming-bills calendar (needs scheduled
transactions), subscription detection, monthly review, exporting.

## Rulings made without asking (record in ledger)

- Reports is a 4th bottom tab — cost if wrong: one more tab; easy to move into More.
- Income vs spending is always 6 months — cost: no long-range view until trends.
- Charts are hand-made bars, no library — cost: no animated/interactive charts.
- Net worth history uses stored IQD amounts, not today's rate — cost: USD-heavy history looks a
  little different from today's valuation.
