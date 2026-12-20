# Stage 4a — Scheduled transactions and bill reminders — design

Base: branch `feat/stage4a-scheduled` from `main` after Stage 3d merges. Parent spec §3 goals
("scheduled transactions") and roadmap item 2. User asked: keep building, no interviews; all
choices below are rulings.

## What the user gets

1. **Schedule anything**: in the add/edit transaction form a **Repeat** row: Never (default) ·
   Every week · Every 2 weeks · Every month · Every 3 months · Every year · Custom (every N
   days/weeks/months). Optional **Ends**: never / on a date / after N times. The first date is the
   transaction date. Works for expense, income and transfer (incl. to/from "I owe" accounts).
2. **Coming up** on Plan: a collapsible section above the groups listing the next 30 days of
   scheduled items (date, name, category badge, amount, account), soonest first; tap → edit the
   schedule (change, skip next, or delete); swipe-free buttons "Enter now" and "Skip".
3. **Auto-enter**: when the app opens (and when the headless widget task runs), every occurrence
   whose date ≤ today is created as a real transaction, marked **"needs approval"** (existing
   `approved=false`) with a small "Scheduled" tag, idempotently (occurrence id = schedule id +
   date; never duplicated across devices — the transaction id is derived deterministically, e.g.
   UUIDv5/sha of `scheduleId|YYYY-MM-DD`, so two devices produce the same row and sync dedupes by
   id). Past occurrences older than 60 days are not back-filled on first sync of an old schedule
   (only the latest is created).
4. **Bill reminders**: per schedule a **Remind me** toggle (default on for expenses): a local
   notification at 09:00 the day before ("Rent — IQD 400,000 tomorrow") and on the day if still
   not entered. Uses `expo-notifications` (local only, no push server). Android 13+ asks
   notification permission the first time a reminder is turned on; denied → the toggle shows
   "Notifications are off in Android settings". Notifications are rescheduled whenever schedules
   change or the app opens (cancel-all-then-schedule the next 30 days; cap 50). Tapping a
   notification opens the schedule.
5. **Forecast uses schedules**: the Stage 3c forecast adds known scheduled income/spending per
   future month; the history/target pace then only covers categories that have no schedule (to
   avoid double counting: subtract the monthly-equivalent of scheduled amounts from the pace,
   floor 0). Card basis line gains "+ your scheduled items".
6. **Web**: schedules are visible and editable on web; auto-enter runs on web load too; no
   notifications on web.

## Data

New table `scheduled_transactions` (Supabase migration `0002_scheduled.sql` with RLS identical to
the other budget tables; SQLite via the existing schema/migration mechanism; sync engine includes
it like the other tables; row-level LWW):
`id, budget_id, account_id, transfer_account_id (nullable), category_id (nullable), payee_id
(nullable), name, amount (minor units, account currency, signed like transactions), rule (json:
{freq:'day'|'week'|'month'|'year', every:int≥1}), start_date, end_date (nullable),
max_count (nullable), entered_count, next_date, remind (bool), updated_at, deleted`.
Month rule on the 29th–31st: clamp to the month's last day, keep the original day for later
months (store `anchor_day`).

Applying the Supabase migration: via the Supabase Management API (credential already saved for
api.supabase.com in this environment) — the plan must include the exact SQL and a step that
applies it and verifies RLS (select from another user returns nothing).

## Out of scope
Split scheduled transactions, variable amounts ("about"), calendar month grid (later), reminders
for lent money.

## Rulings
- Auto-entered rows need approval (not silently cleared) — cost: one tap per occurrence.
- Deterministic ids for occurrences — cost: none; prevents duplicates across phone + web.
- Reminders 09:00 local the day before + day-of — cost: fixed time, no per-bill time setting.
- Schedules sync with row-level LWW like every table — cost: an offline device's auto-enter rewrites
  the whole schedule row (counters), so when it pushes it can revert a schedule edit made meanwhile
  on another device; here the losing write is automatic, not a user edit. Accepted for now.
