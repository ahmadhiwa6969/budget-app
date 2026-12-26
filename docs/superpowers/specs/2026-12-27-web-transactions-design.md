# Stage 4k, part 2: real transactions on the web

The web wrote each part of an action by a request of its own, and since 4j repaired what a cut or another device left half done. Two reviews
found new gaps in those repairs each time. The phone has none of them, because an action there is one transaction. The web gets the same.

## The server: `0005_commit_changes.sql`
- `public.commit_changes(p_budget_id uuid, p_expected jsonb, p_writes jsonb)`, one Postgres transaction: every row is written, or none.
- `security invoker`, `set search_path = ''`: the row-level security and grants of the tables decide, as for any request. Only a fixed list of
  tables (those the web writes) and only their real columns; every row must be of `p_budget_id`. Execute only for `authenticated`.
- `p_expected`: for each row that the action read and decided on or writes, its `updated_at` as read, or that it doesn't exist. The rows are
  locked in a fixed order; if one differs, nothing is written and a conflict is raised with a code of its own.
- The same call sent again after a lost answer is recognised (all rows carry the sent times) and answers like the first.
- Additive only: no table, policy or trigger changes, and the released apps go on working before and after it.

## The web's repository
- `transaction(fn)`: reads go to the server and see the transaction's own writes; writes are kept until `fn` ends, then go up in one call.
- Conflict: `fn` runs again on fresh rows, 3 times at most, then a plain message. No retry ever puts a newer time on an old decision.
- Lost answer: the same call again. If the server stays silent: "may be …" with Undo, as now; Undo and trying again are safe either way.
- A single write outside a transaction goes the same way. `isPiecemeal` and all code for half-done actions goes: put-backs, partly-done
  results and words, continuing with `earlier`, chunks of an action. Fewer lines than before is expected.
- Messages for the owner never hold the database's text.
- Phone and sync are unchanged.

## Must hold (from the reviews)
- A category deleted on the web leaves a backup as clean as one deleted on the phone.
- An undo keeps a category, amount or reconciled state that another device chose meanwhile; it counts what it left.
- Neither a lost answer, a refusal, another device at the same moment (its clock ahead or behind) nor a sheet closed early makes or loses money,
  or leaves half a transfer, split, move or deletion.
- 500 payments in one action stay well within the server's time limit and request size; 5,000 are tried in the tests.

## Tests
The real repository on Postgres with the real migrations: the shared repository contract, all undo and many tests, two web clients and a phone
working on the same rows with interleavings at every request, lost answers at every request. The function: another user's budget, an unknown
table or column, a missing expectation, `anon`. The web stand-in goes, or is only a thin layer on this.

## As built: what the design left open or had wrong
- **Rows that were not there.** Row times alone miss a row that *joins* a list the action read (a new payment in a category that is being deleted). So
  `p_expected` also has `sets`: each list as a filter, with the count of its live rows and the sum of their times. Times only grow, so any change shows.
- **Knowing a call again** by its times alone is wrong: two devices that change a row whose time lies ahead gave it the same next time, and the second
  call counted as a repeat. A call is known by at least one row that is still exactly as it was sent, while no row is older. The web also adds a chance
  of 1 to 1,000 ms to the next time of such a row, so that two devices doing the very same thing differ. And every call has three random
  digits of microseconds in its times, for two devices that do the same in the same millisecond. Only the server keeps them; every device reads and
  compares times in milliseconds.
- **A second code.** `W0001`: not as read, and never done. `W0002`: the same, but every row has been changed since, so nobody can tell. The web runs
  again after both, unless it had sent the call before; then the Undo leaves everything as it is and says so.
- **Single rows** go up with only the columns that change, so nothing that wasn't meant is written.
- **Trying again in a form** can hold other input. The next save first finds out what became of the last one, takes that back (never a payee, category or
  person that something else uses by now), and saves the form as it is.
- **Imports** are the one thing in several transactions (500 payments each), for the server's time limit; their ids make starting again safe.
- **What is left:** the phones' uploads don't wait for the function, so one that is stored within the milliseconds of its check can still slip in.
  The row-level "last write wins" and the unique index then decide, as between two phones.
- **Waiting.** The function waits 0.9 seconds for a lock (`lock_timeout`), then ends with 55P03, and the web runs again as after a conflict. More than
  1,000 lists in one call are refused; deleting a category uses the most of all actions, 7, however many payments it has.
- **"Enter now" and "Skip"** say which occurrence the owner saw. On a screen that is old by then they say "This was entered or skipped already. Please
  look again." instead of taking the next one. That is so on the phone too.
