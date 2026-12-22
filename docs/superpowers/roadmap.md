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

## Next, in order
1. **4d Notification capture** (Android, sideloaded APK) — read FIB / FastPay / SuperQi / Qi Card
   notification texts via NotificationListenerService, parse amount/merchant, create "needs
   approval" transactions; per-app parsers with tests on sample texts; opt-in with clear privacy.
2. **4e Quality** — keyboard avoidance on sheets with text fields, transaction templates/
   favourites, split transactions UI polish, attachments (receipt photo), Google sign-in, backup
   to file.

## Parked minors (from reviews)
- Payoff sheet: system keyboard can cover the keypad while the interest field is focused.
- Reports: ~13 passes over data per change; fine at a few thousand rows — memoize if slow.
- Uncategorised spending is excluded from Reports/Forecast.
- 4a: forecast pace is reduced by a schedule's monthly equivalent even with no occurrence in the
  window; schedules on closed accounts stay in Coming up (Enter now explains); offline auto-enter
  can overwrite a schedule edit from another device; phones that created the `bills` channel at
  DEFAULT keep it until reinstall; reminders may be a few minutes late (no exact alarms).
- 4a needs a device check: Android 13 prompt (incl. over the app lock), reminder tap opens the
  schedule, widget-task auto-enter while the app is closed.
- 4b: the Money Lover format is only partly confirmed (verify against the owner's real file); USD
  history is valued at today's rate; the search payee net may differ from the payee card (refunds).
- 4b: IQD↔USD exchange transfers in a Money Lover file never pair (each side imports uncategorised); Search/Reports minors (payee amount has no currency code, from>to dates from links not swapped).
- 4b needs a device check: the file picker cancel; a CSV from Downloads and one from Drive; one over
  10 MB; opening an exported CSV in Excel to confirm Arabic text and the BOM.
- 4c: Not a bill has no undo UI; two same-rhythm series of one payee are dismissed together; review uses booked IQD (USD history at the import-time rate).
- 4c: moving the date back or choosing a shorter rhythm before saving a suggested bill enters the occurrences already due; Assign it is not checked on a phone.
- 4c: scheduling one of a payee's bills hides suggestions for its others (Ruling 3; could block by payee plus similar amount).
- 4c: a `budget_settings` pull failure marks the whole sync as failed, as for every synced table: apply 0003 before the app update.
- 4c: unpaired Money Lover transfers and repeated lending can be suggested as bills; Not a bill clears them.
- 4c: the month review leaves out uncategorised rows without saying so, while its Ready to Assign includes them (add a "Needs a category" line).
- 4c: on the web, a handled review card stays handled for the next account in the same browser (`review.card` survives sign-out).
- 4c: deleting and re-scheduling a bill on one device, then scheduling the same row on a device that has not synced since, can still leave two schedules.
- 4c: retrying a half-saved schedule with a changed rhythm or date keeps the stored ones without a message once it has advanced.
- 4c: a no-payee transfer or income schedule hides spending suggestions with exactly the same name.
- 4c needs a device check: upgrade over the installed version keeps the data; Assign it returns to one Plan.
- Loan tab (2026-12-22): Borrowed always goes to Ready to Assign (the widget offers other categories); check on a phone that the keyboard doesn't cover Save in Add person, that every screen and sheet clears the navigation bar, and that the widget's "Couldn't save" tap opens Loan.

## APK builds (2026-12-20)
The EAS cloud quota is used up until 2027-01-01, so APKs build on GitHub Actions instead:
`.github/workflows/android-apk.yml` runs `eas build --local` (manual trigger; EXPO_TOKEN repo
secret added by the user) and publishes `budget.apk` as a prerelease `apk-N`. Dispatch with
`gh api -X POST repos/ahmadhiwa6969/budget-app/actions/workflows/android-apk.yml/dispatches -f ref=main`.
