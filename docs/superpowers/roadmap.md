# Roadmap (living)

User instruction (2026-12-14): keep finding and building new features and improvements without
interviews. Order is the controller's call; each stage = spec → plan → subagent-driven build →
reviews → APK → merge to main after tests pass.

## Done
- Stage 1 core budget, accounts, multi-currency, sync, web.
- 2a widgets (quick add with keypad, balance), widget background save (foreground service).
- 3a category looks, two-level pickers, Set balance.
- 3b Reports + Where's my money.
- 3c Forecast + loan payoff planner.
- 3d Dark mode.
- 4a Scheduled transactions + bill reminders (Coming up, auto-enter with approval, reminders,
  forecast uses schedules).
- 4b Search and filters, spending by payee, CSV export, Money Lover import (needs a new APK for the
  Android file picker).
- 4c Regular-bill detection (Schedule it / Not a bill, synced via budget_settings) + Your month review.
- Add screen: Loan tab (Lent, Got paid back, Borrowed, Paid back; shares the widget's writes); screens and sheets clear the phone's navigation bar.
- Sheets stay above the keyboard; tall ones scroll.
- 4e (part): fields and buttons on full screens stay above the keyboard (**not yet checked on a phone**).
- 4e (part): favourites (**one was saved and used on the virtual phone; the rest not yet checked on a phone**). Save as favourite on Add, chips that fill the form with one tap, and
  More → Favourites to change, order and delete them. Synced via `budget_settings`; no new table.
- 4e (part): restore a budget from a backup file (**not yet checked on a phone**). More → Backup and export: choose a file, compare it with the
  budget in the app, confirm. A copy of the present budget is kept on the phone first. Android only.
- 4e (part): splits that are quick to enter (**not yet checked on a phone**). The app's own keypad, Rest, Split evenly and a note per part; the
  sheet and the form say what is missing. An edit keeps the notes and writes only the parts that changed.
- 4e (part): photos of receipts (**not yet checked on a phone**). Up to 3 on an expense or income: take or choose one, open it, remove it with
  Undo. The payment is always saved first. Made small and without place or camera details; private, synced, and kept on the phone offline.
- 4e (part): an unfinished payment is kept (**not yet checked on a phone**). When Android closes the app during a new payment, Plan offers
  `Unfinished payment · 47,250` with Continue and Discard, for a day. Its prepared photos come back too. Only on the phone, never synced.
- 4d Payment capture (**checked on the virtual phone with invented payments; not yet with real ones**): reads the owner's chosen payment apps' notifications on the phone, asks
  about new wordings, learns them, and enters known ones for approval. More → Payment capture; Plan card → Captured.
- 4f Sync that never hangs, and small repairs (**not yet checked on a phone**). A request without an answer ends after 30 seconds, and the sync
  tries again by itself. A paperclip in the register marks a payment with a photo; Edit can be used with large text on a small screen; an export
  says when it is too big to restore. On the web, saving again after a lost answer leaves no half split, no wrong rate
  and no second payment, transfer, loan or schedule, and a lost connection doesn't close an open form
  or a tab of it. One save runs at a time per form.
- 4g What the virtual phone found: the app's own icon and start screen; a swipe that starts on a right or centred field scrolls the form; the
  widget's chips and the tabs break no word; the step in onboarding isn't cut while typing; no permission to draw over other apps.
- 4h With large text the widgets show amounts, tabs and names whole (at 1.3 the balance said `IQD 487,5…`), and `100%` in Reports stays on one line.
- 4h An amount on a widget never loses a digit: it gets smaller, the names beside it give way, and at last the currency code goes. Android 7, which
  can't fit a text by itself, gets the measured size. Kurdish and Arabic category names show both words on the chips.
- 4h After a transfer, Add and the widget start with the account the money left, so the next amount doesn't turn into dollars after an exchange.
- 4i Undo a deletion (**seen on the virtual phone and in a browser; not yet with a real server or TalkBack**). After deleting a payment a bar offers
  Undo for 8 seconds (longer with a screen reader or Android's "Time to take action"): the payment comes back whole, with the other half of a
  transfer, the parts of a split, a loan's row and the photos, or the bar says why it can't. The fee of a transfer is a payment of its own: deleting
  the transfer never took it, so Undo has nothing to do there.
- 4i Payment capture's page changes while it is open; Back does nothing in the moment before the app lock is decided, instead of leaving the app;
  captured payments of one minute stand as they came; twelve digits are whole in the form; the month review says what still needs a category.
- 4j Many payments at once (**seen on the virtual phone and in a browser; not yet with TalkBack on a real phone**). In an account's register, Search (also
  under a category) and Needs a category: a long press or `Select`, then `Select all` under a filter, and one new category or a deletion for all of them,
  by the rules of the form. It says beforehand what it leaves alone and why, and Undo takes it back. 500 rows are a few statements in one transaction.
- 4k Undo on the Plan (**seen on the virtual phone and in a browser; not yet with a real server or TalkBack**). Assigning, moving, covering and assigning
  by itself, and deleting or merging a category (or an empty group), offer Undo in the bar of 4i. It puts back the exact amounts of the month in which it was
  done, all or none: when one was changed since, it changes nothing and says which. A move, and assigning by itself, are now one write; on the web
  they were several, and a lost connection could take from one side only.

## Next, in order
1. **4e Quality** — Google sign-in.

## Parked minors (from reviews)
- 4k: undoing the first amount of a category in a month leaves a row of 0, which counts as none, instead of deleting it.
- 4k: a payment that got another category after the deletion of its own keeps it when the deletion is undone; the bar counts such payments.
- 4k: a group can be deleted only when it is empty, as before.
- 4k, web only: an action on assigned amounts is one write. The sheet closes also when nobody answered: the bar says `may be …`, and Undo asks the
  server what became of it. An action never goes on in another sheet; one that fails after its sheet was closed is told in the bar (`Not done: …`).
- 4k, web only: deleting a category is several requests. When one fails, the sheet stays, says why, and goes on when tried again there, to the same
  category only. Closing it offers Undo at once; deleting anew after that is a new action, and its Undo covers only what it did itself.
- 4k, web only: the assigned rows of a deleted category stay, at 0. Money that another device gives it at that moment is moved too, or is ready to assign again.
- 4j and 4k, web only: a write is known by the times it carried. When another device was newer at one of the rows, the action starts again from what is there,
  three times at most. Still lost: a change by another device between reading an amount and the reading of its time just before the write; and a request that
  arrives only after the server was asked isn't noticed.
- Seen in 4k, older than it: on a small phone with text at 1.5, a long category name beside a nine-digit amount breaks within a word on the Plan (`Registr|ation`).
- 4k: a category's deletion and its Undo count as a change of its payments, so they are the last changed ones.
- 4j: reconciled payments are never deleted among many; the form still deletes one, after its own warning.
- 4j: after a transfer deleted with others its fee stays, as in the form, unless it was chosen too.
- 4j, web only: after an error the server is asked what became of the request. When it can't be reached either, the app says how many payments may be done,
  keeps them selected and offers Undo; trying again finds out. A request that arrives only after that question is not noticed.
- 4j, web only: the rows are read again just before each request, and a category is written without the rest of its row. A deletion's Undo writes whole
  rows: an amount that another device enters in the moment between that reading and the writing is lost.
- 4j: a push of 200 rows can carry the halves of a transfer in two requests, as an import does; another device that looks in between sees one half for a moment.
- 4j: `N selected` counts rows, the question counts payments: both halves of a transfer are one.
- 4i: Undo is offered for the last deletion only, and is gone when Android closes the app.
- 4i: when an account was closed, or a category deleted, within those seconds, Undo refuses and says which.
- 4i: Undo makes the payment the one changed last, so the widget may start with its account, or a loan's payback with its category.
- 4i: payments captured before this version keep the order they had within a minute.
- 4i: Back in the moment before the app lock is decided is dropped, not done afterwards. When that takes over 2 seconds, Back leaves the app.
- 4i: signing out ends the offer at once, and waits for an Undo that is running; on a dead line, on the web, that can take a while.
- 4i needs a device check: with TalkBack the bar is read out and Undo can be reached in time; delete on the phone and undo after a sync, then look on the web.
- 4h: reminders aren't exact: Android may bring the one for nine o'clock up to an hour later.
- 4h: the widgets were never seen on Android 7 (nor 8 to 14): the virtual phone has Android 15.
- 4h widget, large system text: the row of chips keeps its height, so their text grows only by about a sixth; with three choices beside the
  amount (Loan, Paid back) all of them are small.
- 4g widget, a phone set to a right-to-left language: the dot may lie on the name. (Arabic and Kurdish names on an English phone are fine.)
- 4g: pasting text with a line break into the middle of a note probably moves the cursor to the end.
- 4g: tests/features/insets.test.tsx failed twice on a cold Jest cache (a route that is waited for), never on a warm one.
- 4g needs a device check: a swipe that starts on Rate scrolls; the widgets at the owner's own text size, if it is above 1.3.
- 4e restore: a budget whose backup is over 50 MB (about 80,000 transactions) can't be restored, nor replaced, since the copy made first has the
  same limit. The export says so.
- 4f: a full batch of 200 rows on a line that sends less than about 1000 characters a second is ended and begun again each time, so it never gets
  through. Counting bytes, or a smaller batch after a time-out, would help.
- 4f, web only: a form that is closed after a lost answer leaves what was written, which can also be parts without a payment, or a payee, person or favourite.
  Such parts count nowhere. The category that a payee learned from an earlier try stays.
- 4f, web only: nothing says that the shown data is old when reading it again fails.
- 4f: on a dead line a large upload ends after up to about two minutes, not 30 seconds: how much of it was sent can't be seen.
- 4f: when the app starts with an expired login and the server doesn't answer, it shows the sign-in screen until the connection is back (as before).
- 4f needs a device check:
  1. On a very weak connection, or on a Wi-Fi without internet, sync: within about a minute it says offline. With a good connection again it syncs by itself.
  2. The same at sign-in: a message comes, and trying again works. The owner is never signed out by a bad connection.
  3. First sync of the whole budget on mobile data: it isn't cut off.
  4. Register: the paperclip is on the payments with a photo, and TalkBack says `has a photo`. A long register scrolls as smoothly as before.
  5. The largest font size: open a payment, scroll to its photos, change something and save.
  6. Payments to check: press Save, then Back at once. It goes back one screen only.
- 4e restore: the phone's file picker copies the whole file before the app can check its size. The app can't force a copy to the disk (no fsync).
- 4e restore: rows that another device wrote offline arrive after the restore; with a clock ahead its edits can win. Devices with an older app
  version treat every deleted occurrence of a schedule as entered. A web tab with an open form keeps its old rows.
- 4e restore: a row that the server refuses for good keeps a sync from ending cleanly, and so stops a restore.
- 4e restore: damage in a file without a checksum (older versions) that still gives a valid budget isn't seen.
- 4e restore: after restoring into another budget, importing the same Money Lover file again adds its rows twice.
- 4e restore: a session that ends by itself with unsent changes saves a copy, and that can push out the oldest of the 3 (never one of a restore
  that isn't uploaded yet).
- 4e restore: a file shared from the app stays in its cache until an export at least an hour later, or the sign-out.
- 4e restore needs a device check:
  1. Export, save the file to Downloads and to Drive, change something, and restore from each. The numbers are those of the file.
  2. `Reading the backup…` and `Replacing your budget…` show before the screen stands still. Note the time with the real budget.
  3. The phone's Back: on the comparison, on the question, and while it replaces (nothing happens then).
  4. Leave Add open with something typed, restore, press Done: Plan shows, and Back leaves the app.
  5. Restore from a copy, and share one. Sign out: the sheet names the copies, and they are gone after signing in again.
  6. Tap Replace budget on a weak connection, then in flight mode: it comes back to the comparison with a message, within two minutes or so.
  7. With changes waiting, open the app offline after more than an hour, several times: Copies on this phone shows one new copy at most.
  8. The largest font size, and TalkBack on the comparison. A second device or the web shows the restored budget after a sync.
- Payoff sheet: system keyboard can cover the keypad while the interest field is focused.
- Reports: ~13 passes over data per change; fine at a few thousand rows — memoize if slow.
- Uncategorised spending is excluded from Reports/Forecast (the month review says how much there is).
- 4a: forecast pace is reduced by a schedule's monthly equivalent even with no occurrence in the
  window; schedules on closed accounts stay in Coming up (Enter now explains); offline auto-enter
  can overwrite a schedule edit from another device; phones that created the `bills` channel at
  DEFAULT keep it until reinstall.
- 4a needs a device check: Android's question about notifications over the app lock; a bill entered by the widget's task while the
  app is closed.
- 4b: the Money Lover format is only partly confirmed (verify against the owner's real file); USD
  history is valued at today's rate; the search payee net may differ from the payee card (refunds).
- 4b: IQD↔USD exchange transfers in a Money Lover file never pair (each side imports uncategorised); Search/Reports minors (payee amount has no currency code, from>to dates from links not swapped).
- 4b needs a device check: the file picker cancel; a CSV from Downloads and one from Drive; one over
  10 MB; opening an exported CSV in Excel to confirm Arabic text and the BOM.
- 4c: Not a bill has no undo UI; two same-rhythm series of one payee are dismissed together; review uses booked IQD (USD history at the import-time rate).
- 4c: moving the date back or choosing a shorter rhythm before saving a suggested bill enters the occurrences already due; Assign it is not checked on a phone.
- 4c: scheduling one of a payee's bills hides suggestions for its others (Ruling 3; could block by payee plus similar amount).
- 4c: a `budget_settings` pull failure marks the whole sync as failed, as for every synced table: apply 0003 before the app update.
- 4e receipts: apply 0004 (the private bucket) before the app update. Without it photos wait on the phone and nothing else is affected.
- 4e unfinished payment: if Android stops the whole app while the camera is open, the form comes back but usually not the picture that was being
  taken: Android hands it over only when it had closed the screen in an orderly way.
- 4e unfinished payment: if the app is closed in the seconds between saving a payment and adding its photos, the payment is there without them.
- 4e unfinished payment: what was typed in the last second before a crash is lost. Going to the background first loses nothing.
- 4e unfinished payment: with an expired login, what the camera left stays in the app's cache until the owner signs in again.
- 4e unfinished payment: at twice the text size on a 360x640 screen, the line in an empty Add form leaves no room for the amount until a key is pressed.
- 4e unfinished payment: the form keeps only the tab that is open; what was typed only on another tab isn't in the draft.
- 4e unfinished payment: a loan's or a transfer's failed save closed with X is offered again; a schedule that failed after its payment isn't.
- 4e unfinished payment needs a device check:
  1. Add: type 47,250, a payee and a category. Press Home, open Recents and swipe Budget away. Open it: Plan has the card. Continue: all is there. Save:
     one payment, and no card after swiping it away again.
  2. The same with a photo that shows in the form already; and with a split, a transfer with a fee and a loan.
  3. The same, started from the widget's + instead of the app. Open Budget from its icon: the card, or the line in the empty form, offers it.
  4. Type something and close with X, then with the phone's Back: no card, also after swiping the app away.
  5. Discard on the card: it goes, and stays away.
  6. Open the camera from the form, and swipe Budget away from Recents instead of taking the picture. The card is there; Continue shows the form.
  7. Take a photo in the usual way with a few large apps open. The form is still there, or the card offers it.
  8. With the app lock on: type something, leave for longer than the lock time, come back, cancel the fingerprint and press Back. The app closes. Open
     it: it is still locked, and after unlocking the form is there, or the card.
  9. The widget's + after swiping the app away during a payment: the line is there before the first key.
  10. The largest font size.
- 4e receipts: no zoom in the viewer; the see-through part of a PNG turns black; what the camera needs keeps the old permission to write files
  on Android 9 and older only.
- 4e receipts need a device check:
  1. Take a photo on a new payment: Android asks for the camera only then. Save: the photo shows on the phone and on the web, the right way up.
  2. A photo taken at 200 megapixels, one in HEIF format, and one held sideways. Each appears within a few seconds, and the app doesn't close.
  3. Refuse the camera once, then for good: the words fit, and Open settings leads to the app's page. Choose a photo asks for nothing.
  4. In flight mode: add a payment with a photo; it says Not uploaded yet. Online again it goes up by itself.
  5. Leave the camera open for more than a minute, with the app lock on: the form and the photo are still there after unlocking.
  6. Remove a photo and undo it. The phone's Back closes the viewer first, then the form.
  7. In Android's page of the app, Permissions lists the camera and notifications, but no microphone, photos or files.
- 4e receipts, from the final review: a picker that never answers when Android destroys only the activity (a restart cures it); Undo while another photo
  is prepared can give a fourth, which is refused; closing the form during a save can lose a failing photo without a word; `Try again` when only Done
  is left; WRITE_EXTERNAL_STORAGE stays up to Android 12.
- 4e receipts, a limit: the app can't force a photo's bytes onto the disk before the file gets its name (`expo-file-system` has no flush). If the power
  fails, not just the app, within seconds of adding a photo, an empty file can be left. It is then shown as not uploaded, and has to be removed.
- 4c: unpaired Money Lover transfers and repeated lending can be suggested as bills; Not a bill clears them.
- 4c: on the web, a handled review card stays handled for the next account in the same browser (`review.card` survives sign-out).
- 4c: deleting and re-scheduling a bill on one device, then scheduling the same row on a device that has not synced since, can still leave two schedules.
- 4c: retrying a half-saved schedule with a changed rhythm or date keeps the stored ones without a message once it has advanced.
- 4c: a no-payee transfer or income schedule hides spending suggestions with exactly the same name.
- 4c needs a device check: Assign it returns to one Plan.
- Loan tab (2026-12-22): Borrowed always goes to Ready to Assign (the widget offers other categories); check on a phone that every screen and sheet clears the navigation bar, and that the widget's "Couldn't save" tap opens Loan.
- 4e: Plan's category search shows its matches below the banners and Coming up, so on a small screen they need a scroll.
- 4e: tapping Fee while typing can move the form twice (about a third of a second); lists keep their scroll after the keyboard.
- 4e favourites, web only: Back has nowhere to go after a reload on the Favourites screen (by reading only).
- 4e full-screen keyboard needs a device check (Samsung; layout only simulated in a browser so far):
  1. Add expense/income, transfer, loan, schedule, category edit, rates, onboarding name and rate, sign in/up: tap each field.
     It stays visible, and Save (or Continue, Sign in) can be reached with the keyboard open.
  2. Add: the number keypad gives way to the keyboard and comes back with its amount when that closes; tapping Amount,
     Fee or You received while typing brings it back. The payee's suggestions show, and the first tap on one counts.
  3. The gap above the keyboard is right with 3-button and with gesture navigation, with the suggestions row, the emoji
     panel and a floating keyboard, and on Plan and an account's register (above the tab bar).
  4. Plan, Search and Register scroll to their last row with the keyboard open; the first tap on a row counts.
  5. A field in a sheet (Add person, category search) does not move the screen behind it, also while the sheet closes.
  6. Closing the keyboard, with back and with Done, leaves no gap.
  7. Add and Schedule edit: type a payee and close the keyboard with back, with Done, and by opening Category. The amount is
     in view with the keypad each time, without a visible jump.
  8. Plan: search, then tap a category: the keyboard closes and the sheet stays put. Save on Add with the keyboard open: Plan's
     Add button does not jump.
  9. Add: change the phone's font size while typing a payee, then return: the keypad is there or comes back on a tap on the amount.
- 4e favourites: two devices that each save or move one offline can go over 30, or get an order neither chose; the last write
  to one favourite wins.
- 4e favourites: a repeating or split payment can't be saved as one, and a category can be changed but not taken off.
- 4e favourites: on a very small screen (360x568, with the test banner) the chips row leaves the amount partly cut.
- Add, web only (its writes are not atomic): a schedule that failed part-way can stay behind when Repeat is then turned off.
- 4e favourites need a device check:
  1. Tap a chip while the keyboard is open: the form fills, the keyboard closes and the keypad comes back with the amount.
  2. Swipe the chips row to Edit, change a favourite, and go back twice with the phone's Back: Add still has what was typed.
  3. More → Favourites: move, change and delete one; the name field and Save stay above the keyboard; an Arabic name reads well.
  4. Two quick taps on Save, and Back during a save: one payment, and one screen closes.
- 4e splits: Split evenly replaces the amounts that were typed, and has no undo.
- 4e splits: a part that goes the other way than its payment (only from another device or a file) can be kept or typed anew, not entered.
- 4e splits: two devices that edit one split offline can mix it (a note from one, amounts from the other), so that the parts don't add up. The split
  then says so when it is opened, and is put right by hand.
- 4e splits: with the largest text on a 360x640 phone one or two parts show at a time; the list scrolls.
- 4e splits: when only the payment of another device's change has arrived, and not yet its parts, saving that payment here takes the split for
  damaged and writes the old parts again, over the other device's.
- 4e splits need a device check:
  1. Split 47,250 over two categories: category, amount, category, Rest, Done, Save. No system keyboard opens except to search a category.
  2. Three parts, the state and the whole keypad are above the navigation bar; with six parts the list scrolls under the finger.
  3. Note: the keyboard opens by itself, the field and Done stay above it, and the keypad is back in its place at once after Done.
  4. The phone's Back in the category list and in a note returns to the parts.
  5. Close an unfinished split: the form shows why Save is grey, and a tap on that row opens the split again.
  6. Change the note of one part of an old split; the other notes and amounts are the same after a sync.
  7. The largest font size, and TalkBack: `Part 1, Groceries, 12,250`, and the state is read out when it changes.
- 4d: every sample text is invented. Needs real samples from FIB, FastPay and SuperQi, then per-app parsers (`APP_PARSERS`);
  the gate's rules and the word lists (declined, scale words, fees, balances) are unverified, above all in Kurdish.
- 4d: fees beside an amount and repayments to "I owe" accounts are entered by hand.
- 4d: two equal moves within an hour, each reported by only one app, count as one; balances then differ until reconciled.
- 4d: some payment shapes are dropped and only counted (card digits beside an amount, `Dec 22 IQD 5000`).
- 4d: a real move that repeats a row already in the account offers only Same payment.
- 4d: a wording is taught only when its amount is certain to be the payment. A message that writes the payment only in words
  Budget doesn't know, beside an equal amount, can still teach the wrong place (rows stay unapproved). About one in five
  messages with a balance keep asking.
- 4d: the name guess can take what follows "at" when that is a time or a branch; a transfer first saved as Spent keeps being
  entered as spending until it is forgotten in settings; a session that ends on its own erases what was learned, unsaid.
- 4d: Play Protect did not block apk-7 on the owner's phone (2026-12-23). If it does later, build with `capture` off.
- 4d: a widget save made while the app is loaded doesn't refresh the screen; `openDeviceDatabase` leaves its connection open
  when a migration fails.
- Android developer verification for sideloaded apps reaches all regions in 2027: decide how the owner keeps installing.
- 4d needs a device check:
  1. When access is refused at first: note the exact wording of "Allow restricted settings", and whether an update asks again.
  2. The three payment apps show under Likely payment apps.
  3. A small real payment in each app shows in Check these with the right amount and name; a second one enters by itself.
  4. A real login code of each app does not appear, and the "looked like a code" (or "no amount") count goes up. On Android 15+, note
     whether payments arrive hidden.
  5. Capture works with Budget closed for a day, and after a restart of the phone.
  6. Sign-out empties the list, and a later payment is not captured.
  7. Moving money between two of the apps creates one transfer.
  8. The check form and Save stay above the keyboard; words can be tapped with TalkBack; Arabic is aligned right.
  9. Speed of opening the app with messages waiting.

## APK builds (2026-12-20)
The EAS cloud quota is used up until 2027-01-01, so APKs build on GitHub Actions instead:
`.github/workflows/android-apk.yml` runs `eas build --local` (manual trigger; EXPO_TOKEN repo
secret added by the user) and publishes `budget.apk` as a prerelease `apk-N`. Dispatch with
`gh api -X POST repos/ahmadhiwa6969/budget-app/actions/workflows/android-apk.yml/dispatches -f ref=main`.
Payment capture is included by default; add `-F 'inputs[capture]=false'` to leave it out.

## Virtual phone (2026-12-25)
`.github/workflows/device-tests.yml` builds a test APK (the same code, no Supabase settings, its own application id) and drives it on Android 15
emulators, with the driver in `tests/device/`. Everything it makes is public: invented data only, and no secret.
- **Run it:** Actions → "Device tests" → Run workflow (once it is on main), or push a change in `tests/device/` or the workflow to `feat/**`. A
  change of the app alone doesn't start it. About 25 minutes with a new APK, 15 when the app is the same as in an earlier run.
- **Read it:** the job "Journeys" says `passed` or `FAILED` for each; the artifacts `results-…` have a picture of each step and the phone's log.
- **Covers:** first start, tabs, a payment with the keypad and with the phone's keyboard; a split with Rest; an unfinished payment after the app was
  killed; photos from the camera and the picker after a restart; permissions; export, compare, Cancel, Replace and back from the copy; the app lock's
  cover, Back and PIN; the quick add widget; Add and Edit at 720x1280 with large text. Each journey was seen to fail on a build with a fault in it.
- **Covers since 4h:** `update`: the version of APK 17, built from its commit, with payments, a split, a photo, a placed widget and an unfinished
  payment, updated by installing over it. `capture`: Android's own page, a new wording that asks, a taught one to approve, a login code and another
  app's message that leave no trace (each is on the phone first), turning off; the payment app is a small one of the tests (`pay-app/`). `chaos`: 7,200 random events on
  three seeds, the app sent away and killed; no crash, and every balance is the sum of its payments. `everyday`: a transfer with a fee, dinars to
  dollars, the next payment from the account the money left, a loan and its return, a favourite, an edit and a delete. `bill`: Android's question, reminders the day before and on the day (the
  phone's clock is moved), a tap opens the bill, entered once. `looks`: dark, gesture navigation, text at 1.3, both widgets; the texts on them
  are whole at both ends, also the narrowest balance, twelve digits and a Kurdish category.
- **Covers since 4i:** `everyday` deletes a transfer with a fee and a split with a photo and undoes both; every balance on Plan and Accounts is as before,
  also after a restart, and the photo shows. `small_phone`: twelve digits stand whole beside the currency. `capture`: its page changes while open, and payments of one minute stand in order.
- **Covers since 4j:** `many`: 500 imported payments with a split and a transfer; a long press, scrolling while choosing, a search, Back, a category,
  deletions, and Undo of each, with every balance compared, also after a restart; 500 rows in more than 5 s fail it. What a row says to TalkBack is read by uiautomator. `looks` and
  `small_phone` show choosing in the dark and with large text.
- **Covers since 4k:** `plan`: assign, move, cover, assign by itself (also in the next month, undone from this one), and a deleted category with payments, a part of a
  split and a target; Undo of each, with every amount on Plan and Accounts and the rows in the database compared, at the end also after a restart.
  `looks` and `small_phone` show the bar in the dark and with large text, above the last row of the Plan.
- `chaos` found something: its seed stands in the message, and `monkey-….txt`, the database (`after-…`) and the log are in the results.
- **Can't:** sign-in, sync and anything else with the server (the phone is offline); real payment apps, and Android's "Restricted setting";
  fingerprint; a maker's own Android (battery rules, launcher, camera); speed; TalkBack. The exported file is taken from the app's own folder, since
  the emulator has no app that saves a shared file.
- A swipe with the finger on a field, words broken or cut off in the tabs and on the widget's chips, and a permission that isn't in its list fail
  the run too. `WRONG` in the log: a fault in how something looks; the journey goes on, and fails at its end.
- Solved: the first press on Continue that did nothing. It never reached the app. Android's launcher draws the navigation bar in a window of its
  own ("Taskbar"), and in some boots that window stayed twice as high as the bar, so its invisible half took the presses on the lower half of
  Continue (10 of 10 such boots; with a normal bar 158 of 158 presses worked; runs 51846854967 and 51851641378). The driver caused it: it
  switched to three buttons while the launcher was starting. It now does so once the phone is at rest: 0 of 72 boots, before 10 of 96.
- Before each press on the app the driver asks Android which window would get it, and fails with that window's name if it isn't the one it
  has just read. It no longer presses Continue a second time, so a press that the app itself loses fails the journey.
- On a real phone the same fault of a launcher would take presses just above the navigation bar in every app, until the launcher or the phone
  starts anew. The app can't see it: Android reports the normal height of the bar. Never seen on a real phone.
- Open: one crash on the way back into the locked app (2026-12-25, run 51818613897; 161 more returns without one). The likely cause is taken away
  (the view around the app always exists), which isn't proven.
