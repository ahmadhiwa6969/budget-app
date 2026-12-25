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
2. **After a time-out** the sync tries again with the waits that it has today; nothing in a tight loop. Restore's Try again works at once: restore waits
   45 s for the last sync, longer than one request can be silent.
3. **A photo mark in the register:** a payment with at least one receipt shows a small paperclip, read out as `has a photo`. No request
   for a row, and no slower list: the ids are read once, beside the list, which doesn't wait for them. On the phone that is its own
   database; on the web it is one more request when a register opens. A transfer shows no mark, since its form can't show photos.
4. **The check form of a captured payment** can't go back twice: replace the guard that relies on `beforeRemove`, which the router never sends.
5. **Edit with the largest text** on a small screen: all fields, the photos and Save can be reached. When the height is short for the text, the tabs, Flag
   and Approve scroll with the fields, the keys are lower, and the title is `Edit`.
6. **Web:** splitting a payment, changing its rate, or `Don't split` after a lost answer never leaves a split without parts or a rate other than the one shown. What can't be
   written in one step is read again before the retry. The parts are written before the payment that becomes a split, and new parts before old
   ones go. A new expense or income keeps its id for every try, so a repeat is not a second payment.
7. **An unfinished payment:** the last keys aren't lost when a save fails at its very end while the form is closed.
8. **Export** says so when a backup is over 50 MB and could not be restored.

## Not in this version
A change of the sync's order, tables or conflict rules; retries in the background while the app is closed.
