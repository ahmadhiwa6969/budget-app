# Sync that never hangs, and small repairs (Stage 4f)

**Goal:** a bad connection never leaves the app waiting without an end, and known small faults in daily use are gone.

## Rulings
1. **Every request of the sync has a time limit** (30 s for a request without an answer; a large answer that keeps arriving isn't cut off). It then ends for real, counts
   as `offline`, not as an error, and the next run starts anew. A write whose answer was lost is sent again; by the present rules (same id, last write wins) that does
   no harm, and a test proves it. Sign-in and the budget lookup get a limit too, with a message and Try again.
2. **After a time-out** the sync tries again with the waits that it has today; nothing in a tight loop. Restore's Try again works at once.
3. **A photo mark in the register:** a payment with at least one receipt shows a small paperclip, read out as `has a photo`. No request
   for a row, and no slower list: the ids are read once, beside the list, which doesn't wait for them. On the phone that is its own
   database; on the web it is one more request when a register opens. A transfer shows no mark, since its form can't show photos.
4. **The check form of a captured payment** can't go back twice: replace the guard that relies on `beforeRemove`, which the router never sends.
5. **Edit with the largest text** on a small screen: all fields, the photos and Save can be reached.
6. **Web:** splitting a payment, changing its rate, or `Don't split` after a lost answer never leaves a split without parts or a rate other than the one shown. What can't be
   written in one step is read again before the retry.
7. **An unfinished payment:** the last keys aren't lost when a save fails at its very end while the form is closed.
8. **Export** says so when a backup is over 50 MB and could not be restored.

## Not in this version
A change of the sync's order, tables or conflict rules; retries in the background while the app is closed.
