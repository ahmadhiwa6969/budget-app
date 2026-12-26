# Stage 4i: Undo a deletion, and small faults the virtual phone found

## 1. A deleted payment can be brought back
- Delete keeps its question, without "It can't be brought back". After it, a bar says `Payment deleted` with `Undo`, on the screen the owner
  lands on. It stays about 8 seconds (longer when a screen reader is on), clears the navigation bar and keyboard, and is announced.
- Undo restores exactly what the deletion removed, in one step on the phone: the payment, both halves of a transfer and its fee, the parts of a
  split, a loan's rows, photos, and whatever else that deletion changed (e.g. the state of a schedule or a captured message). Balances,
  Ready to Assign and the widgets equal those from before.
- Rows get a new `updatedAt`, so that Undo wins over the deletion on other devices, also when the deletion was synced already.
- What was deleted earlier and separately (one part, one photo) stays deleted. If something it needs is gone by then (closed account, deleted
  category), Undo either works soundly or says why not; never half.
- Photos: their files must outlive the deletion at least as long as Undo is offered.
- Web writes aren't atomic: a failed Undo says so and can be tried again.
- Signing out, or restoring a backup, ends the offer.

## 2. Small faults
- Payment capture's page updates by itself while it is open.
- Back just after returning to the app never leaves it by mistake. With the app lock on, nothing of the budget may show or be reachable before
  the lock is decided; that weighs more than Back.
- Two captured payments of the same minute stand in the order they came.
- The form shows an amount of up to 12 digits whole: the text gets smaller.
- The month review says how much is uncategorised, with a way to it, when there is any.

## Tests
Unit tests red first, for every kind of payment in 1. Device journeys: `everyday` deletes and undoes a transfer with a fee and a split with a
photo, and compares every balance; `capture` sees the page change while open; `chaos` keeps its checks.
Not in this stage: exact alarms (they need a further permission), Google sign-in.
