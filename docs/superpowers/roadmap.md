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

## Next, in order
1. **4b Search and filters** — search all transactions by name/payee/amount/category/account/date
   range, saved filters; spending by payee in Reports; CSV export (and import from Money Lover
   CSV, since the user came from Money Lover).
2. **4c Subscription detection + monthly review** — detect repeating same-payee amounts, suggest
   scheduling them; a month-end review card (top changes vs last month, overspent categories,
   assign leftover).
3. **4d Notification capture** (Android, sideloaded APK) — read FIB / FastPay / SuperQi / Qi Card
   notification texts via NotificationListenerService, parse amount/merchant, create "needs
   approval" transactions; per-app parsers with tests on sample texts; opt-in with clear privacy.
4. **4e Quality** — keyboard avoidance on sheets with text fields, transaction templates/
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

## APK builds (2026-12-20)
The EAS cloud quota is used up until 2027-01-01, so APKs build on GitHub Actions instead:
`.github/workflows/android-apk.yml` runs `eas build --local` (manual trigger; EXPO_TOKEN repo
secret added by the user) and publishes `budget.apk` as a prerelease `apk-N`. Dispatch with
`gh api -X POST repos/ahmadhiwa6969/budget-app/actions/workflows/android-apk.yml/dispatches -f ref=main`.
