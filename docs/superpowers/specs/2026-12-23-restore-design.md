# Restore a budget from a backup file (Stage 4e)

**Goal:** the owner can load a file made with `Export budget (JSON)` and get that budget back, without ever being left with half of
one or losing the present one by accident.

**When it is used:** something was deleted or imported wrongly; a new account; the old data is only in a file.

## Rulings

1. **Restore replaces the whole budget; it never merges.** Afterwards the live rows are exactly those of the file. Merging would
   count money twice in ways nobody can check.
2. **Rows keep their ids when the file is from this budget** (`budget.id` is the current one). Every row in the file is written with a
   new `updatedAt`, so it wins on other devices; every live row that isn't in the file is soft-deleted.
   A row that is equal already is left alone, to keep the sync small.
3. **A file from another budget gets new ids**: `uuidv5(currentBudgetId + '|' + oldId)`, in every reference too, since the server refuses
   another budget's ids. Deterministic, so restoring twice gives the same rows. `budget_settings` ids and assignment rows follow
   their own rules (`budgetSettingId`; one live row per category and month). Ids inside values are remapped as well: favourites (`accountId`, `payeeId`,
   `categoryId`). Dismissed bills whose key contains an id: remap it when the format is known, else leave the setting out.
4. **All or nothing on the phone:** one SQLite transaction. An error leaves the budget as it was.
   **Android only in this version.** The web writes straight to the server, row by row, and can't undo: there the card says
   `Restore works in the Android app.`
5. **The file is outside data and is checked completely before anything is written.** The app's own export of a real budget is never
   refused; what the app can't have written is.
   - **The file:** version 1; every table a list; known columns only, each with the right type; allowed enum values; exactly one budget, the same
     as `budget`, and every row in it; live rows only; at most 50 MB.
   - **One row:** ids are uuids in small letters (as every client writes them) and unique in their table; whole numbers that are safe, also added
     up, and that fit the server's column; days, months and times that exist; a dinar value that belongs to the amount, the rate and the
     account's currency; the sides and category a row of its kind has; a schedule whose next date follows from its rule and count; one
     assignment per category and month; settings under their own id. A row is written and synced whole, so these always hold.
   - **Rows that don't fit together are accepted,** because the app itself can hold and export them: rows sync one by one, the last write wins.
     They are counted, by kind, and stay as they are, so the app treats them after the restore as it did before:
     a transaction in a deleted account (in no account, but in the budget's sums) · in a deleted category (`Needs a category`; an
     assignment there is ignored) · without its payee · a category without its group (not in Plan) · a transfer whose other side was deleted
     or says something else (each side counts in its own account) · a split whose parts don't add up (the rest needs a category).
     Not counted, since one device alone leaves them behind: a deleted account in shortcuts, favourites and schedules, a deleted schedule
     in the payments it entered, and parts of a deleted split.
   - **System categories:** at least one Ready to Assign. Two devices that set up at once give two; the other two may be missing in a
     budget set up only half, and the app adds them at its next start (`repairSystemCategories`).
   - **Characters the server refuses** in a name or memo (0, half an emoji) are taken out.
   - **Unknown** tables or columns come from a newer app: refuse. **Missing** ones because the file is older: `scheduled_transactions` and
     `budget_settings` are empty; a column that no row has gets the default of the schema (`schedule_id`: none), else refuse. Missing in some
     rows only is damage.
   Messages: `This file isn't a Budget backup.` · `This backup is from a newer version of Budget. Update the app first.` ·
   `This backup is damaged, so nothing was changed.` · `This file is too big to restore (over 50 MB).` No file content goes to a log or an error.
6. **Show first, then ask.** After choosing a file, the screen shows both sides: `In the file` and `In the app now`, each with the budget's name, the
   date of the export or `Today`, the number of accounts, categories and transactions, the date of the latest transaction, and the total
   money on hand. A warning when the app has transactions later than the file's last one:
   `{n} transactions in the app are newer than this backup. They will be removed.`
   Another when rows of the file don't fit together (Ruling 5), since a rare kind of damage looks the same:
   `{n} rows in this backup don't fit together. Check the numbers before you replace your budget.`
   Transactions are counted as in a register (no revaluations, both sides of a transfer), categories without Ready to Assign and Rate change;
   money on hand is the Total of the Accounts screen.
7. **A copy of the present budget comes first.** Before writing, the present budget is exported to a file in the app's own documents
   folder (`before-restore-<date>-<time>.json`), read back and compared. When that fails, nothing is restored: `Your present budget couldn't be saved
   first, so nothing was changed.` The last 3 are kept. They are listed as `Copies made before a restore`, each with `Restore` and `Share`.
   They hold financial data: deleted on sign-out like the rest of the local data, and said so on the sign-out sheet when any exist.
8. **Confirm:** a sheet, `Replace your budget?` · `Everything in the app now is replaced by the backup, on all your devices. A copy of the present
   budget is kept on this phone.` · `Replace budget` · `Cancel`.
9. **Sync:** on a device that syncs, a sync run must end cleanly first (as for import, `syncBeforeImport`), so the copy and the deletions
   include what other devices wrote. The summary and the copy are made after it. No sync run and no other writer (payment capture, schedules, the widget's
   save, rates) may write between the copy and the commit; a change found then cancels: `Your budget changed meanwhile. Look at it again.`
   The outbox carries the result; if the app closes after the commit, the next sync sends the rest.
10. **After it:** schedules that are due are entered as on any app start, not in bulk without notice: when the file has due occurrences the summary says
    `{n} scheduled payments since then will be entered for you to approve.` Payment capture keeps running; its chosen accounts
    that no longer exist are handled as for a deleted account; its links to transactions that went away are cleared, and an
    entered payment that the restore removed isn't entered again. Widgets and reminders refresh.
11. **Where:** `More → Export` becomes `Backup and export`, with a card `Restore a backup` below the export cards, button `Choose a file`. The import
    screen isn't changed.
12. **The export states what it holds.** `exportJson` stays version 1 and readable by the versions that made it; a test restores
    a file made by the present export of a budget that uses every table, and gets equal rows.

## Out of scope
Encrypted backups, automatic or cloud backups, restoring parts, restore on the web.

## Tasks
1. **Read and check** (`src/domain/backup.ts`, pure): parse, validate, summary, remap (Rulings 3, 5, 6, 12).
2. **Write** (`src/data/restore.ts`): the plan of rows to write and delete, the transaction, the copy beforehand, sync and other writers
   (Rulings 1, 2, 4, 7, 9, 10).
3. **Screens** (Rulings 6, 7, 8, 11), sign-out, roadmap.
