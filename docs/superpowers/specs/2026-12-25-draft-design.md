# An unfinished payment is not lost (Stage 4e)

**Goal:** when Android closes the app while a payment is being typed (the camera is open, a call comes in, memory is short), the payment is there
again the next time.

## Rulings
1. **What:** one draft, of a **new** payment on the Add screen (expense, income, transfer, loan; splits, notes, repeat and rate included). Edits of saved
   payments aren't kept.
2. **When it is written:** when the app goes to the background and just before the camera or picker opens, and shortly after typing stops. Only when the
   owner has changed something. Never so that typing gets slower. "Shortly after" is one second after the last change. An empty form with the camera
   open is kept only for the picture, and never in place of another draft. With several Add forms open, only the one in front writes; one below writes
   again when it is in front and there is room, or something is changed in it. A form that has closed writes nothing.
3. **When it goes:** in the same step as the payment is saved, so that a draft can never give the same payment twice; when the owner closes the form with
   X or Back; at sign-out, an account switch, Erase and a restore; and by itself after 24 hours.
   - The 24 hours count from the last change of the payment, not from the last look at it.
   - Behind the lock screen, or another screen that covers the whole app, Back doesn't reach the form: it leaves the app. The app stays locked, and the
     form and its draft stay. The same for every other screen behind it.
   - A form that goes in another way (a link, the end of a session by itself) leaves its draft. So does Back when nothing is below the form, as after
     the widget's +: Back then leaves the app.
   - X or Back during a save: the save decides. If it fails, Home offers the draft, for the owner thinks that the payment is saved.
   - One draft means one: saving any new payment ends the draft that is there, for the first change in its form had already replaced it.
4. **Coming back:** the next time the app opens, Home shows a quiet card `Unfinished payment · 47,250` with `Continue` and `Discard`. It never opens a form or saves
   anything by itself. Opening Add in another way (widget, favourite, captured payment) starts empty and leaves the draft until something is typed.
   While it is empty it has one line, `Unfinished payment · 47,250` with `Continue`: Android opens an app that it closed on the link that started it, so
   after the widget's + the owner comes back to an empty form and not to Home, and the first key would replace the draft unseen.
5. **Continue** fills in the form as it was. Accounts, categories and payees that no longer exist are left empty, and the form says what is missing as it does today.
   The date stays the one that was chosen; if it was `Today`, it is the day on which it was typed.
   An amount belongs to the currency of its account. If that account is gone, closed or has another currency now, the amount is shown in the old currency
   until an account is chosen, and is emptied if that one has another, together with the parts of a split. A fee, an amount received or a rate goes with its account.
6. **Photos** that were already prepared come back with the draft; the picture that the camera was taking does too, when Android delivers it and it belongs to this
   draft. It can come a second after the start: the draft is offered before that, and the picture joins it, or the form that already shows it.
   With an account, or an expired login, nothing is deleted or judged before the budget is known. Otherwise the picture is deleted, as now. A photo never goes to another payment. Android may clear the app's cache, where prepared photos wait; the form
   then says that a photo is gone.
7. **Where:** only on this phone, in the app's private database; never synced, exported or logged. Not on the web, where closing the tab is a choice.
8. A draft that can't be read, or is of another version, is deleted without a word: never a crash at the start. The version is a number in the
   draft that is raised when its shape changes, not that of the app: an update alone takes nothing away. Every field is checked when it is read.

## Not in this version
Several drafts; drafts of edits, accounts or categories.
