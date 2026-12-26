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
