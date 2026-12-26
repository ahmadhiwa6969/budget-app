# Stage 4j: change many payments at once

The use: hundreds of imported rows without a category, a run of captured payments, or a payment entered twice.

## Choosing
- In an account's register, Search, Needs a category and a category's payments: a long press on a row starts choosing; a visible
  `Select` in the header does the same. Then a tap marks a row, and the normal tap actions rest.
- The header shows `12 selected` with Close, and `Select all`, which takes every row of the present filter, not only those drawn.
- Changing the filter or search drops marks on rows that are no longer listed: nothing hidden is ever changed.
- The phone's Back ends choosing first. A bar above the navigation bar (and tab bar) holds the actions.

## Actions
- `Category`: the usual picker. `Delete`: asks with the number, and the total per currency.
- An action says beforehand which chosen rows it leaves alone and why: reconciled rows (for Delete), transfers and splits (for Category),
  and loans if their category is a person. Follow the rules of the single form exactly; a row the form would refuse is refused here.
- A transfer of which one half is chosen is deleted whole, and counted once.
- Choosing a category teaches the payee as the single form does; on a tie nothing new is invented.
- On the phone each action is one transaction: all or nothing. On the web in as few writes as the server takes; if a part fails, it says
  how many were changed, and those left stay chosen.
- The rows sync as usual. Five hundred rows must neither freeze the screen (over about a second needs a progress line) nor break the
  sync's batches.

## Undo
The bar of 4i, for both actions: `12 payments deleted` / `12 payments changed`, Undo restores each row exactly, with 4i's rules for
sign-out, restore and rows changed by another device meanwhile. For many rows: those that can come back do, and it says how many can't.
Never half a transfer or split.

## Tests
Unit tests red first, on memory, SQLite and the web stand-in, with every kind of payment mixed. Playwright at 390 and 1280. A device journey
`many`: import or enter rows, choose with a long press, scroll while choosing, Select all under a filter, change, delete, undo; every
balance is compared. Large text and dark are looked at. TalkBack labels say whether a row is chosen.
Not in this stage: changing accounts, dates or payees of many rows.
