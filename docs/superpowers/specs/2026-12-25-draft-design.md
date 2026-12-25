# An unfinished payment is not lost (Stage 4e)

**Goal:** when Android closes the app while a payment is being typed (the camera is open, a call comes in, memory is short), the payment is there
again the next time.

## Rulings
1. **What:** one draft, of a **new** payment on the Add screen (expense, income, transfer, loan; splits, notes, repeat and rate included). Edits of saved
   payments aren't kept.
2. **When it is written:** when the app goes to the background and just before the camera or picker opens, and shortly after typing stops. Only when the
   owner has changed something. Never so that typing gets slower.
3. **When it goes:** in the same step as the payment is saved, so that a draft can never give the same payment twice; when the owner closes the form with
   X or Back; at sign-out, an account switch, Erase and a restore; and by itself after 24 hours.
4. **Coming back:** the next time the app opens, Home shows a quiet card `Unfinished payment · 47,250` with `Continue` and `Discard`. It never opens a form or saves
   anything by itself. Opening Add in another way (widget, favourite, captured payment) starts empty and leaves the draft until something is typed.
5. **Continue** fills in the form as it was. Accounts, categories and payees that no longer exist are left empty, and the form says what is missing as it does today.
   The date stays the one that was chosen; if it was `Today`, it is the day on which it was typed.
6. **Photos** that were already prepared come back with the draft; the picture that the camera was taking does too, when Android delivers it and it belongs to this
   draft. Otherwise it is deleted, as now. A photo never goes to another payment.
7. **Where:** only on this phone, in the app's private database; never synced, exported or logged. Not on the web, where closing the tab is a choice.
8. A draft that can't be read, or is of another version of the app, is deleted without a word: never a crash at the start.

## Not in this version
Several drafts; drafts of edits, accounts or categories.
