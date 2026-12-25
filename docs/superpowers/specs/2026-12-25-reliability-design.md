# Sync that never hangs, and small repairs (Stage 4f)

**Goal:** a bad connection never leaves the app waiting without an end, and known small faults in daily use are gone.

## Rulings
1. **Every request of the sync has a time limit.** It is on silence: 30 s without a sign of an answer, counted anew with each part that arrives, so a
   large answer that keeps coming isn't cut off. How much of an upload is sent can't be seen, so each KB sent adds a second. The request then ends for
   real, counts as `offline`, not as an error, and the next run starts anew. A write whose answer was lost is sent again; by the present rules (same
   id, last write wins) that does no harm, and a test proves it.
   - The limit is in the client's `fetch`, for the tables and for everything of the login (sign-in, renewal), also on the web. Photos have their own.
   - A renewal of the login that ends this way never signs the owner out: the client keeps the login and tries again. For that, an answer is handed
     on only when it is complete. Nothing is asked of the tables without a login: the answer would look like an empty budget.
   - A run that is stopped (sign-out, restore, another account) ends its request, frees the lock, and a late answer of it writes nothing.
   - Sign-in and the budget lookup say that the server didn't answer, and can be tried again.
   - The request for the live rates has the same limit; without an answer the present rates stay.
   - **A screen that was read once stays when reading it again fails** (the web reads everything again each minute). The error screen comes only when
     nothing was ever read, so a form keeps what is typed. The next look tries again. A tab of the Add
     form that could read nothing says `Couldn't load your budget. Check your connection.` with `Try again`, and works without it. The web has no line that says how old its data is, and gets none.
2. **After a time-out** the sync tries again with the waits that it has today; nothing in a tight loop. Restore's Try again works at once: restore waits
   100 s for each of the last two syncs and three minutes for the first. That is longer than a sync on a silent server lasts: up to 60 s to renew the login and
   30 s for a request, and for the first one also what it has to send.
3. **A photo mark in the register:** a payment with at least one receipt shows a small paperclip, read out as `has a photo`. No request
   for a row, and no slower list: the ids are read once, beside the list, which doesn't wait for them. On the phone that is its own
   database; on the web it is one more request when a register opens. A transfer shows no mark, since its form can't show photos.
4. **The check form of a captured payment** can't go back twice: replace the guard that relies on `beforeRemove`, which the router never sends.
5. **Edit with the largest text** on a small screen: all fields, the photos and Save can be reached. When the height is short for the text, the tabs, Flag
   and Approve scroll with the fields, the keys are lower, and the title is `Edit`.
6. **Web:** splitting a payment, changing its rate, or `Don't split` after a lost answer never leaves a split without parts or a rate other than the one shown. What can't be
   written in one step is read again before the retry. The parts are written before the payment that becomes a split, and new parts before old
   ones go. 
   - **A new entry saved again after a lost answer is there once.** Payment, both sides of a transfer, fee, schedule with what it enters, and favourite
     keep their ids for every try. What an earlier try wrote and the entry has no use for any more is taken away first, also when Expense became Transfer
     or Loan; a new payee, or a person added in the sheet, whose name was put right goes afterwards, if nothing refers to it (payments, parts, schedules, assignments, default categories, shortcuts and
     favourites are looked at; if that fails, it stays). After a complete
     save the next entry gets new ids.
   - **One save at a time per form,** across all its tabs. While one runs nothing in the form can be changed or saved, only Close works; an error or a time-out ends that.
   - The phone sends only what was changed, also when saving again: a save that fails there has written nothing.
   - **Not covered:** a form closed after a lost answer leaves what was written, which then shows in the register. The category that a payee learned from an
     earlier try stays learned. A person stays when the sheet is closed after a lost answer, a favourite when it is switched off after one. While something is taken away, a second
     cut can leave half a transfer until the entry is saved again. If the last tidying up fails, unused parts or an unused payee stay; no amount is wrong.
7. **An unfinished payment:** the last keys aren't lost when a save fails at its very end while the form is closed.
8. **Export** says so when a backup is over 50 MB and could not be restored.

## Not in this version
A change of the sync's order, tables or conflict rules; retries in the background while the app is closed.
