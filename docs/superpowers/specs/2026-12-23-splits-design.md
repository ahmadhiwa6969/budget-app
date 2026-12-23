# Splits that are quick to enter (Stage 4e)

**Goal:** a market bill of 47,250 is split over groceries and household in a few taps, with no mental arithmetic, and without typing zeros.

Today: every part is typed on the system keyboard as plain digits, the rest is only shown, and Save on the Add form stays grey without a
reason while the split is unfinished.

## Rulings
1. **The app's own keypad** (with 000) enters the parts, as on Add; the chosen part is marked. Amounts show separators and follow the
   currency's decimals. No system keyboard in the sheet, except for a part's note and the category search.
2. **`Rest`:** an empty or chosen part has a button `Rest · 12,250` that fills what is missing. Shown only when something positive is missing.
   For a part that has an amount, it adds the rest to it.
3. **`Split evenly`** divides the total over all parts; what can't be divided goes to the first part, so that the sum is exact. IQD parts
   are whole multiples of 250 when the total is one (the smallest note in use), else whole dinars.
4. **The next step is ready:** choosing a category for a part goes back to the list with that part's amount chosen; opening the split chooses the
   first part without an amount.
5. **The state in words**, always in view, above the keypad: `12,250 left to split` · `1,000 too much` · `All split`. When the total is 0:
   `Enter the total first`.
6. **The total can change after splitting:** the parts stay and the words say what is left. Nothing is rescaled without a tap.
7. **On the Add form:** the row says `Split (3)` and the reason when it can't be saved: `12,250 left to split`, `Choose a category for each part`.
   Save stays disabled, as now, and tapping the row opens the split.
8. **A note per part**, optional, for the existing `name` column; it is in the register's detail, search and CSV already where they show parts.
   An edit keeps the notes that exist.
9. **Done** keeps an unfinished split (the form says what is missing). `Don't split` stays where it is offered today.
10. Two parts may have the same category. Parts of 0 are not saved: they count as unfinished.
11. Favourites, schedules and payment capture are unchanged.

## Not in this version
Percentages; a split across accounts; a split with money in and out in one payment; scanning receipts.

## Accessibility
Parts are announced as `Part 1, Groceries, 12,250`; targets at least 44 dp; the sheet fits 360x640 with the keypad, three parts in view, and scrolls
beyond that; large text must not hide the state or Done.
