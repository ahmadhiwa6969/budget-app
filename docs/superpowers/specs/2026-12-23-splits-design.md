# Splits that are quick to enter (Stage 4e)

**Goal:** a market bill of 47,250 is split over groceries and household in a few taps, with no mental arithmetic, and without typing zeros.

Today: every part is typed on the system keyboard as plain digits, the rest is only shown, and Save on the Add form stays grey without a
reason while the split is unfinished.

## Rulings
1. **The app's own keypad** (with 000) enters the parts, as on Add; the chosen part is marked. Amounts show separators and follow the
   currency's decimals. No system keyboard in the sheet, except for a part's note and the category search.
2. **`Rest`:** one button `Rest · 12,250` beside the state fills what is missing into the chosen part. Shown only when something positive is
   missing. For a part that has an amount, it adds the rest to it. (Not one on every empty part: three rows with it don't fit 360 wide, and a
   tap meant to choose a part would fill it.)
3. **`Split evenly`** divides the total over all parts; what can't be divided goes to the first part, so that the sum is exact. IQD parts
   are whole multiples of 250 when the total is one (the smallest note in use) and there are enough for every part, else whole dinars. Not
   offered when a part would get nothing. Other currencies: whole cents.
4. **The next step is ready:** choosing a category for a part goes back to the list with that part's amount chosen; opening the split chooses the
   first part without an amount, or the first part when all have one.
5. **The state in words**, always in view, above the keypad: `12,250 left to split` · `1,000 too much` · `All split`. When the total is 0:
   `Enter the total first`. When the money is right but the split can't be saved yet: `Enter an amount for each part`, then
   `Choose a category for each part`; `All split` means that it can be saved.
6. **The total can change after splitting:** the parts stay and the words say what is left. Nothing is rescaled without a tap.
7. **On the Add form:** the row says `Split (3)` and the reason when it can't be saved: `12,250 left to split`, `Choose a category for each part`.
   Save stays disabled, as now, and tapping the row opens the split. The form uses the same words as the sheet, and scrolls to the row when an
   unfinished split is closed.
8. **A note per part**, optional, for the existing `name` column; search and the CSV use it already (the register shows no parts). An edit keeps
   the notes that exist. `Note` opens a field of its own in the sheet, so that the system keyboard and the keypad never share it.
9. **Done** keeps an unfinished split (the form says what is missing). `Don't split` stays where it is offered today.
10. Two parts may have the same category. Parts of 0 are not saved: they count as unfinished.
11. Favourites, schedules and payment capture are unchanged.
12. **An account in another currency:** the digits of the parts stay, exactly as those of the total do (12.50 USD becomes 12 IQD, and is 12.50 again
    on the way back). What the lost cents leave open shows as `left to split`. Nothing is converted.
13. **Editing writes only what changed.** Untouched parts keep their row, note and dinar value; a split that isn't touched isn't written at all.
    - Once a save of the parts was tried and failed, all of them are written again, whatever the form then shows: on the web half of it can be saved.
    - Parts that another device changed while the form was open stay when only another field is saved here.
    - Parts that add up in the account's currency but not in dinars get their dinars anew when the payment is saved. The usual rounding does add up.
14. **A damaged split** (from another device: a deleted category, parts that don't add up, a part missing or going the other way) opens and says what
    is wrong. Its date, name and payee can be saved while its money stays as it is; new money needs a complete split.
15. Back, or a tap beside the sheet, goes from the category list or a note to the parts, and only from there out of the split.

## Not in this version
Percentages; a split across accounts; a split with money in and out in one payment; scanning receipts.

## Accessibility
Parts are announced as `Part 1, Groceries, 12,250`; targets at least 44 dp; the sheet fits 360x640 with the keypad, three parts in view, and scrolls
beyond that; large text must not hide the state or Done. For this Done stands beside the title, only the list of parts scrolls, and the keys are 46 dp
high instead of 56 when the sheet has less than 560 dp. With large text `Don't split` moves to the row of buttons, and `Rest` shows without its amount
(it is still announced with it).
