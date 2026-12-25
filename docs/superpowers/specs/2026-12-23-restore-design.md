# Restore a budget from a backup file (Stage 4e)

**Goal:** the owner can load a file made with `Export budget (JSON)` and get that budget back, without ever being left with half of
one or losing the present one by accident.

**When it is used:** something was deleted or imported wrongly; a new account; the old data is only in a file.

## Rulings

1. **Restore replaces the whole budget; it never merges.** Afterwards the live rows are exactly those of the file. Merging would
   count money twice in ways nobody can check.
2. **Rows keep their ids when the file is from this budget** (`budget.id` is the current one). Every row in the file is written with a
   new `updatedAt`, so it wins on other devices; every live row that isn't in the file is soft-deleted.
   - **All rows of the budget get the same new time**, later than every time that is stored: also rows that are equal already, and rows
     that were deleted before. A device that was offline may hold an older edit of any of them. It would win on a row left alone and lose on the
     next, which tears a transfer. The price is one upload of the whole budget.
   - **An assignment keeps the id of the row that is there now** for its category and month, so a push never deletes one and adds another for the
     same place, which the server's unique index could refuse. Its id in the file counts only when there is none.
   - **Order of the upload:** over the whole restore, all rows, then all deletions, then the schedules. A stage goes out only when the server took all of
     the one before. Cut off anywhere, the server has rows too many for a while; it is not emptied, and no other device gets a schedule before it can know
     what became of the payments. What the owner does before the upload is complete goes with it in the same order. A deleted assignment goes with
     the row that takes its place.
   - **Download:** on every sync, schedules are asked for first and stored last, so a device never has a schedule without the payments it
     counts, also when the download is cut off.
   - **Schedules that another device moved on** before the upload was complete lose against the restored ones: they count from the old state. The payments
     it entered stay.
   - **Limits:** a new row that another device made while it was offline arrives after the restore, since nobody could know of it. An edit made there
     after the restore, or with a clock that runs ahead, wins; when it is a schedule that entered what was due, an occurrence that the restore still
     had to bring can be missing.
   - **Older app versions on other devices:** they don't know the mark of undone payments (Ruling 10). On the day of an occurrence that was
     entered early and then undone, the first device that is opened decides: an older version counts it as entered and syncs that, so it is missing on all
     devices. They also say that the rows of an undone import are already imported. Update the app on all devices before a restore.
3. **A file from another budget gets new ids**: `uuidv5(currentBudgetId + '|' + oldId)`, in every reference too, since the server refuses
   another budget's ids. Deterministic, so restoring twice gives the same rows. `budget_settings` ids and assignment rows follow
   their own rules (`budgetSettingId`; one live row per category and month). Ids inside values are remapped as well: favourites (`accountId`, `payeeId`,
   `categoryId`). Dismissed bills whose key contains an id: remap it when the format is known, else leave the setting out.
   **Limit:** ids that the app derives from other ids no longer match afterwards. Importing the same Money Lover file again would add its rows
   twice, and moving a schedule's start back could enter an occurrence again.
4. **All or nothing on the phone:** one SQLite transaction. An error leaves the budget as it was.
   **Android only in this version.** The web writes straight to the server, row by row, and can't undo: there the card says
   `Restore works in the Android app.`
5. **The file is outside data and is checked completely before anything is written.** The app's own export of a real budget is never
   refused; what the app can't have written is.
   - **The file:** version 1; every table a list; known columns only, each with the right type; allowed enum values; every row in one budget, which
     is in the file; `budget` equal to a row of `budgets`; live rows only; at most 50 MB.
   - **The checksum** (Ruling 12) matches, else the file is damaged. A file without one comes from an older app: it is accepted, and the
     screen says so (Ruling 6).
   - **More than one row in `budgets`:** setting up writes the budget, then remembers its id; when that fails and is tried again, a second row
     stays. The app uses the one it remembered, which all its other rows belong to, and never reads the other again. So the present budget is the one
     that the categories belong to, and the other rows are left out. Older exports may name the wrong one in `budget`.
   - **One row:** ids are uuids in small letters (as every client writes them) and unique in their table; whole numbers that are safe, also added
     up, and that fit the server's column; days, months and times that exist; a dinar value that belongs to the amount, the rate and the
     account's currency; the sides and category a row of its kind has; a schedule whose next date follows from its rule and count; one
     assignment per category and month; settings under their own id. A row is written and synced whole, so these always hold.
     A category's target may be 0: `Make it a plan` rounds a small payment to dinars. Months of assignments and targets begin with the year
     1000, which no screen goes before; the date of a transaction may be earlier, since an import takes the dates of its file.
     Only the balance adjustment of an import, known by its name and the kind of its id, may be off by the rounding of the rows it sums up.
   - **Rows that don't fit together are accepted,** because the app itself can hold and export them: rows sync one by one, the last write wins.
     They are counted, by kind, and stay as they are, so the app treats them after the restore as it did before:
     a transaction in a deleted account (in no account, but in the budget's sums) · in a deleted category (`Needs a category`; an
     assignment there is ignored) · without its payee · a category without its group (not in Plan) · a transfer whose other side was deleted
     or says something else (each side counts in its own account) · a split whose parts don't add up (the rest needs a category).
     Not counted, since no sum changes or one device alone leaves them behind: a deleted account in shortcuts, favourites and schedules; a
     deleted category in favourites, schedules and the default of a payee; a deleted payee in favourites and schedules; a deleted schedule in the
     payments it entered; and parts of a deleted split.
   - **System categories:** at least one Ready to Assign. Two devices that set up at once give two; the other two may be missing in a
     budget set up only half, and the app adds them at its next start (`repairSystemCategories`).
   - **Characters the server refuses** in a name or memo (0, half an emoji) are taken out. In a setting, half an emoji becomes a replacement
     character, which breaks no JSON and keeps the key's id. A setting with a character 0 is left out and counted (`leftOut`).
   - **Unknown** tables or columns come from a newer app: refuse. **Missing** ones because the file is older: `scheduled_transactions` and
     `budget_settings` are empty; a column that no row has gets the default of the schema (`schedule_id`: none), else refuse. Missing in some
     rows only is damage.
   Messages: `This file isn't a Budget backup.` · `This backup is from a newer version of Budget. Update the app first.` ·
   `This backup is damaged, so nothing was changed.` · `This file is too big to restore (over 50 MB).` No file content goes to a log or an error.
   The bytes are decoded by the app's own strict UTF-8 decoder (`src/domain/utf8.ts`), since Hermes isn't sure to have a `TextDecoder`; a file with a
   wrong byte is damaged, or no backup. The size is checked before reading. A file that can't be opened:
   `This file couldn't be opened. Save it on this phone first, then choose it again.` Anything unforeseen: `Something went wrong, so nothing was changed. Try again.`
6. **Show first, then ask.** After choosing a file, the screen shows both sides: `In the file` and `In the app now`, each with the budget's name, the
   date of the export or `Today`, the number of accounts, categories and transactions, the date of the latest transaction, and the total
   money on hand. A warning when the app has transactions later than the file's last one:
   `{n} transactions in the app are newer than this backup. They will be removed.`
   It goes by the date: a payment entered after the backup with that date or an earlier one brings no warning, only other numbers. Left as it is.
   Another when rows of the file don't fit together (Ruling 5), since a rare kind of damage looks the same:
   `{n} rows in this backup don't fit together. Check the numbers before you replace your budget.`
   Another when the file has no checksum:
   `This backup was made by an older version, so Budget can't tell whether something is missing from it.`
   Transactions are counted as in a register (no revaluations, both sides of a transfer), categories without Ready to Assign and Rate change;
   money on hand is the Total of the Accounts screen.
   Rows that differ are marked, and read out as `different` (the date isn't marked, since it always differs). When none does: `Both sides show the same numbers.`
   With large text the two sides stand under each other. With a balance that has no rate: `Some foreign balances have no exchange rate.` Settings left out
   (Ruling 5): `{n} settings in this backup can't be restored. Your money isn't affected.` The warnings stand above `Use this backup` and `Cancel`.
7. **A copy of the present budget comes first.** Before writing, the present budget is exported to a file in the app's own documents
   folder (`before-restore-<date>-<time>.json`), read back and compared. When that fails, nothing is restored: `Your present budget couldn't be saved
   first, so nothing was changed.` It gets its name only after it was read back, checked with `readBackup` and found equal. No file is ever written
   over. The last 3 are kept; older ones are deleted only after the restore, those of a restore that isn't uploaded yet last. A copy is deleted when the owner cancels before the database was asked. They are listed as `Copies on this phone`, each with `Restore` and `Share`.
   `Restore` goes through the same summary and question.
   They hold financial data: deleted on sign-out like the rest of the local data, and said so on the sign-out sheet when any exist:
   `Sign out?` · `The {n} copies of your budget on this phone will be deleted.` When one can't be deleted, `Some data couldn't be deleted from this phone. Try
   again.` stays with `Retry`. While a restored budget isn't uploaded completely, the sheet about changes that haven't synced also says:
   `Your restored budget isn't uploaded completely. If you sign out now, your account keeps a mix of the old and the restored budget.`
   **When the session ends on its own, the copies stay,** since the server may hold half of a restore. The database on the phone, which stays too,
   keeps whose they are (the user id). If changes wait to be sent then, the present budget is saved as a copy first (`before-sign-out-<date>-<time>.json`),
   unless the newest copy already holds it. It takes the place of older ones of this kind once it is whole; one with a later time than its own (the clock was
   set back) is left, and counts like any other. There are never more than 3 copies in all, apart from the moment before a restore. A copy made for a
   restore that isn't uploaded yet (noted in the phone's settings) never goes for it; when there are 3 such, no other is made. Nothing shows without a sign-in that copies exist. The same user finds them again; they are deleted when another user takes the phone over
   (after `Erase`, if changes wait) or when that user signs out.
   **Sharing** a copy or an export writes it to the app's cache. The share sheet opens only after the write has ended and the file has the expected size;
   else `The file couldn't be saved on this phone, so nothing was shared. Free some space and try again.` (for a copy: `This copy couldn't be shared.`)
   The other app may still read the file, so it stays then. An export deletes those that are older than an hour, a sign-out all of them.
8. **Confirm:** a sheet, `Replace your budget?` · `Everything in the app now is replaced by the backup, on all your devices. A copy of the present
   budget is kept on this phone.` · `Replace budget` · `Cancel`. The copy is made before the sheet opens. Back, closing the sheet, leaving the screen and
   the end of the session all cancel. `Syncing your budget first…` can still be left with Back. From
   the moment that the database is asked the screen says `Replacing your budget…`: nothing can be tapped and Back does nothing. An error returns to the comparison.
   After it, `Your budget was replaced.` says which backup the app has, that other devices follow once they have synced, and where the copy is. All other
   open screens are closed and the tabs start again at Plan, so that no form or address holds a row of the old budget.
9. **Sync:** on a device that syncs, a sync run must end cleanly first (as for import, `syncBeforeImport`), so the copy and the deletions
   include what other devices wrote. The summary and the copy are made after it. No sync run and no other writer (payment capture, schedules, the widget's
   save, rates) may write between the copy and the commit; a change found then cancels: `Your budget changed meanwhile. Look at it again.`
   Inside the transaction every live row is compared with what was copied, its time too, so a write by anyone is noticed. The app syncs once more
   just before the transaction. Messages: `Connect to the internet to restore, so this phone has your latest data first.` · `Your budget couldn't be synced
   first, so nothing was changed. Try again in a moment.` · `Your budget couldn't be replaced, so nothing was changed.`
   The phone sets no time limit when a server stops answering, so the app does: three minutes for the first sync, 100 seconds for each of the two just before
   the transaction (a minute and half a minute until Stage 4f). Then the message about the sync comes and nothing was changed. The run itself isn't stopped; when it ends late nothing follows from it.
   A second row in `budgets` (Ruling 5) was refused by the server at every sync, so none ended cleanly: the sync engine no longer sends it.
   The outbox carries the result; if the app closes after the commit, the next sync sends the rest.
10. **After it:** schedules that are due are entered as on any app start, not in bulk without notice: when the file has due occurrences the summary says
    `{n} scheduled payments since then will be entered for you to approve.` They are entered in the transaction of the restore, by the same code
    as on an app start, so that the number is right and closing the app loses none; missing system categories are added there too. They are the only
    rows that aren't in the file.
    **Undone, not deleted:** a transaction that was live and isn't in the file is deleted with the `flag` `undone`. To an import and a schedule it counts as
    never entered: importing the same file again works, and an occurrence comes again on its day. One that the owner deleted by hand has no such
    mark and stays deleted, except when its turn in the file's schedule is still to come: then it was deleted after the backup, which is undone too. The mark
    is on the deleted row, so all devices and the web agree, and no live row differs from the file. The widget and payment capture don't
    enter an undone payment again. Settling before a restore waits at most 8 seconds for new rates. Payment capture keeps running; its chosen accounts
    that no longer exist are handled as for a deleted account; its links to transactions that went away are cleared, and an
    entered payment that the restore removed isn't entered again. Widgets and reminders refresh.
11. **Where:** `More → Export` becomes `Backup and export`, with a card `Restore a backup` below the export cards, button `Choose a file`. On the web the card says
    `Restore works in the Android app.` The import screen isn't changed.
12. **The export states what it holds.** `exportJson` stays version 1 and readable by the versions that made it; a test restores
    a file made by the present export of a budget that uses every table, and gets equal rows.
    It has a `checksum` (`src/domain/checksum.ts`) over all rows and over `version`, `exportedAt` and `budget`, so that a missing row or a changed
    value is noticed: 32 bits, 8 hexadecimal digits, against accidents and not against tampering. It is made from the content, not the text: white
    space, line ends, the order of the names in an object and the way a character is escaped don't count; the order of the rows does. An
    editor may save the file again. Half an emoji and the replacement character don't count either, since engines write them differently.
    How it is made must never change, or existing backups would be refused; a test holds a fixed value.

## Out of scope
Encrypted backups, automatic or cloud backups, restoring parts, restore on the web.

## Tasks
1. **Read and check** (`src/domain/backup.ts`, pure): parse, validate, summary, remap (Rulings 3, 5, 6, 12).
2. **Write** (`src/data/restore.ts`, `src/platform/restoreCopies.ts`, `src/features/restore/restore.ts`): the plan of rows to write and delete, the transaction, the copy beforehand, sync and other writers
   (Rulings 1, 2, 4, 7, 9, 10).
3. **Screens** (Rulings 6, 7, 8, 11), sign-out, roadmap.
