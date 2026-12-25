# More of the app on the virtual phone

**Goal:** what the roadmap lists as "not yet checked on a phone" is tried on the virtual phone where that is possible, and the faults it finds are fixed.

## New journeys, by worth
1. **update:** the app as released in APK 17 (commit caf1e43), with a budget, a payment, a split, a photo, a placed widget and an unfinished payment, is updated
   to the present one by installing over it. Everything is still there, and the widget works.
2. **capture:** payment capture is switched on through Android's own page; notifications with invented payments are posted by a small app of the test's own that
   stands for a payment app (built by the workflow, or Android's shell if capture can take it). A new wording asks, a
   taught one enters for approval, a login code never appears, turning off ends it.
3. **chaos:** some thousand random presses and swipes (Android's `monkey`, only on our app, with fixed seeds), with the app sent away and killed in between,
   on a budget with data. No crash, no "not responding", and afterwards the balances still add up to the listed payments.
4. **everyday:** a transfer with a fee, IQD to USD, a loan lent and paid back, a favourite saved and used, a payment edited and deleted with Undo, each with the
   keyboard open at some point; the amounts on Accounts and Plan.
5. **bill:** a repeating bill: Android's question about notifications, the reminder at its time (by moving the phone's clock), a tap on it opens the bill; entered once.
6. **looks:** dark mode, gesture navigation, text at 1.3, on the main screens and both widgets; the balance widget's account chooser. Pictures, and the checks of whole words.

## Rulings
- As in 2026-12-25-device-tests-design.md: invented data, no secrets, steady or left out, each check seen failing once.
- The large-text minors of the widget (4g in the roadmap) are fixed here: a name isn't shortened while its neighbour leaves room, and a second line isn't cut.
- The faults found are fixed in their own commits, test first, when they are small and clear. Anything that would change money, sync or stored data in a way
  that isn't obvious is reported instead.
- A run stays under 30 minutes, with more jobs side by side rather than longer ones.
- The roadmap's device checks that a journey now covers are taken off its lists, precisely: what isn't covered stays.
