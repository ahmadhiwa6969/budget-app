# Favourites (Stage 4e)

**Goal:** a payment the owner makes often (taxi, bread, a regular transfer in from a shop) is added with two taps: the
favourite, then Save.

**Who uses it:** one person, on Android, standing at a counter. Fewer taps matter more than options.

## Rulings

1. **A favourite fills in the Add form; it never saves by itself.** Every field can still be changed, and one Save button stays
   the only thing that writes money. Cost: one more tap than saving at once.
2. **Expense and income only.** Transfers have shortcuts already (`transfer_shortcuts`), and loans need a person.
   Split transactions can't be favourites in this version.
3. **Storage:** one `budget_settings` row per favourite, key `favourite:<uuid>`, value JSON. It syncs, is in the JSON export, and
   needs no migration on the phone or the server. Two devices changing different favourites don't conflict; the same one: the last
   write wins, as everywhere.
   Value: `{ v: 1, name, mode: 'expense' | 'income', amount: number | null, accountId, payeeId: string | null,
   categoryId: string | null, memo: string | null, sort: number }`. `amount` is positive minor units of the account's currency.
   Deleting sets `deleted` on the row.
4. **Values are data from outside:** a row that doesn't parse, has another `v`, a wrong type, or an amount that isn't a positive safe
   integer is skipped, never shown and never overwritten.
5. **What went away is left out.** Deleted or hidden category, or one in a deleted or hidden group (the
   category picker doesn't offer it either): Category stays empty; Ready to Assign stays for income. Deleted payee: Payee stays empty. Closed or
   deleted account: the form keeps its default account, and the amount is filled in only when that account has the same currency.
   The currency comes from the favourite's account row, also when it is closed; when that row is gone, no amount is filled in.
6. **Creating:** a switch `Save as favourite` in the Expense and Income form, off by default, like `Save as shortcut` in Transfer; also
   shown when editing a plain transaction, so an old one can be made a favourite. Under it, when on: a name field
   `Name` (starts as the payee, else the category, else empty) and a switch `Remember the amount` (on by default).
   The name is required while the switch is on. The payment is saved first; when the favourite then fails:
   `Saved, but the favourite couldn't be saved. Try again.`, and trying again never adds or changes the payment a second time.
   From then on only the favourite is left to save: the button reads `Save favourite` (`Done` with the switch off, which only
   closes), and the form says `The payment is saved. Only the favourite is left to save.` and shows the payment to read only: no
   fields, keypad, chips or other tabs. The favourite is made from that payment, with the name and `Remember the amount`, which
   can still be changed. While any save runs, tabs, chips and fields are locked.
   Not offered with a split, with Repeat on, or for a row that a schedule entered (those are bills).
7. **Using:** a row of chips `Favourites` at the top of the Expense and the Income form, in `sort` then name order, only those of that
   mode, scrolling sideways; not shown when there are none, nor in edit mode. A chip reads its name, and the amount when it has one
   (`Taxi · 3,000`, a USD amount with its symbol as elsewhere).
   Tapping one replaces amount, payee, category, account and memo with the favourite's. A favourite without an amount leaves an
   amount the owner typed, and clears one that an earlier favourite filled in. An amount never changes
   its currency through a favourite: one that a favourite filled in is cleared when the form's currency changes by any route
   (another account, another tab), and a typed one when the tapped favourite changes the currency. When the owner changes the
   account by hand, a typed amount stays. Date, time and Repeat stay as they are, and a typed
   rate while the currency stays the same; a split gives way to the favourite's category. Tapping another one replaces the first
   completely. On a small screen the row is hidden while the phone's keyboard is open, like the tabs; a tap closes the keyboard.
   The filled category counts as chosen by the owner, so a payee's default doesn't replace it.
8. **Managing:** the last chip in the row is `Edit`, and More has a row `Favourites` / `Payments you add often`. Both open a
   screen that lists all favourites by mode with move up, move down, and tap to change: name, amount (empty means ask each time),
   account, category, and `Delete favourite` with a confirm. Empty list: `No favourites yet. Turn on "Save as favourite" when you add
   a payment.` The editor also shows the payee and the note, to read only. An account or category that the form can't use any more
   (deleted, closed, hidden) reads `Choose an account` / `Choose a category` with the reason, and stays stored until another one is
   chosen. Only what was changed here is written, so a change from another device to the rest stays; a favourite deleted meanwhile
   says `This favourite no longer exists.` and does not come back.
9. **Changing the account to one in another currency** in the edit screen clears the amount; it is never reinterpreted. When the account's
   row is gone there is no amount to see or type until another account is chosen, and that one starts without an amount.
10. **At most 30 favourites.** At the limit the switch is replaced by `You have 30 favourites. Delete one to add another.`
11. **Same name twice is allowed**; the amount tells them apart.
12. Two taps on Save, or on a chip and Save, write one payment. The existing guard in `useAction` covers this; a test pins it.

## Out of scope
Favourites in the widget (next, if the owner uses them), suggestions of favourites from history, splits, transfers.

## Accessibility
Chips are buttons named `{name}, {amount}`; move buttons are named `Move {name} up` / `Move {name} down` and disabled at the ends; touch
targets are at least 44 dp; everything stays above the keyboard with the shared mechanism.

## Tasks
1. **Domain and services.** `src/domain/favourites.ts`: `FAVOURITE_PREFIX`, `type Favourite`, `parseFavourites(settings): Favourite[]`
   (Rulings 3, 4, order of 7), `fillFrom(favourite, { accounts, categories, groups, payees, defaultAccountId }): { digits: string | null, accountId: string | null,
   payeeName: string, categoryId: string | null, memo: string }` (Rulings 5, 7). Services: `saveFavourite(input)`,
   `updateFavourite(id, patch)`, `deleteFavourite(id)`, `moveFavourite(id, 'up' | 'down')`, the limit of Ruling 10.
2. **The Add form.** Chips, the switch, name and amount (Rulings 1, 6, 7, 10, 12), in new files next to `EntryForm.tsx`, which is large
   already.
3. **The Favourites screen** and the More row (Rulings 8, 9), then the roadmap.
