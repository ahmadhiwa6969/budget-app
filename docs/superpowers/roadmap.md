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

## Next, in order
1. **3d Dark mode** (in progress).
2. **4a Scheduled transactions + bill reminders** — repeat rules (monthly/weekly/every N, end
   date), upcoming list on Plan ("Coming up"), auto-enter on the day (or "needs approval"), local
   notifications the day before for bills, the forecast uses scheduled items instead of averages
   where present, widget/web parity.
3. **4b Search and filters** — search all transactions by name/payee/amount/category/account/date
   range, saved filters; spending by payee in Reports; CSV export (and import from Money Lover
   CSV, since the user came from Money Lover).
4. **4c Subscription detection + monthly review** — detect repeating same-payee amounts, suggest
   scheduling them; a month-end review card (top changes vs last month, overspent categories,
   assign leftover).
5. **4d Notification capture** (Android, sideloaded APK) — read FIB / FastPay / SuperQi / Qi Card
   notification texts via NotificationListenerService, parse amount/merchant, create "needs
   approval" transactions; per-app parsers with tests on sample texts; opt-in with clear privacy.
6. **4e Quality** — keyboard avoidance on sheets with text fields, transaction templates/
   favourites, split transactions UI polish, attachments (receipt photo), Google sign-in, backup
   to file.

## Parked minors (from reviews)
- Payoff sheet: system keyboard can cover the keypad while the interest field is focused.
- Reports: ~13 passes over data per change; fine at a few thousand rows — memoize if slow.
- Uncategorised spending is excluded from Reports/Forecast.

## Blocker (2026-12-14)
EAS Free plan Android build quota for December is used up (resets 2027-01-01). Options put to the
user: (a) upgrade the Expo plan, (b) let a GitHub Actions workflow run `eas build --local` with an
Expo token stored as a GitHub secret, (c) allow dl.google.com in a new cloud environment so APKs
build inside the session (Expo/Supabase keys must then be re-saved there). Until then: web updates
continue via GitHub Pages; APK-only changes (widgets) wait.
