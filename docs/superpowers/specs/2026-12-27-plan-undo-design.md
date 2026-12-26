# Stage 4k: undo on the Plan

Assigning, moving and auto-assigning money, and deleting a category, take effect at once and can't be taken back.

## What gets the Undo bar of 4i
- Assign (an amount typed for a category): `IQD 50,000 assigned to Groceries`.
- Move money, and covering an overspent category: `IQD 20,000 moved from Fun to Groceries`.
- Auto-assign: `IQD 450,000 assigned to 9 categories`. One Undo for all of it.
- Deleting a category (or a group, if the app can): the category, and everything that its deletion changed (payments, parts, payees, targets,
  assignments, schedules, favourites), come back as they were.
- Reversible edits with an own button (rename, hide, reorder, look) get none. Nothing is said when nothing changed.

## Rules
- Undo puts back the exact assigned amount of each category and month that the action touched, in one step on the phone. Ready to Assign and
  every balance equal those before, unless something else changed meanwhile.
- If the amount of one of them was changed since (another device, or a later action), that action isn't undone at all, and the bar says why.
  Money is never created or lost: a move is undone on both sides or on neither.
- It works for the month in which the action was made, also when another month is shown by then; the words name the month if it isn't the
  current one.
- A new action replaces the offer, as in 4i. Sign-out and restore end it. Web: lost answers and failures part-way as in 4j.
- The bar covers neither the keypad of a sheet nor the last row of the Plan, and is readable with large text and in dark.

## Tests
Unit tests red first on memory, SQLite and the web stand-in, with cut writes. Playwright at 390 and 1280. The device journey `everyday` or a new
one: assign, move, auto-assign and undo each, comparing every number on the Plan; delete a category with payments, a split part and a
target, and undo.
