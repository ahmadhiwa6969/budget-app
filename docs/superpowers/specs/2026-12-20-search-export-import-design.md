# Stage 4b — Search, payee report, CSV export and Money Lover import — design

Base: branch `feat/stage4b-search` from `main` (after 4a). Roadmap item "4b Search and filters". The
owner asked for no interviews, so every choice below is a ruling (§ Rulings).

## What the user gets

1. **Search** (`/search`), opened from a search icon on the Accounts tab header and from More →
   Budget → Search. A text box plus filter chips; results are newest first, grouped by day, with a
   count and a net total in IQD at the top. Tapping a row opens the existing edit flow (`/add?id=`).
   The last-used filters are remembered on the device; there are no saved filters in 4b.
2. **Spending by payee** card on Reports. It shows the top payees for the selected report period,
   using the Spending card's period and exclusions. Tapping a payee opens Search filtered to that
   payee and period.
3. **CSV export** in a new spreadsheet-friendly format: "Export these results" on Search and
   "Export all transactions as CSV" on More → Data → Export.
4. **Import from Money Lover** (More → Data → Import from Money Lover). The steps are: pick a CSV,
   preview it (rows, date range, per-wallet totals, bad rows), map wallets to accounts, map
   categories, then import with progress. Re-importing the same file never creates duplicates.

## Approaches considered

**Search filtering: where the work happens**

- **A. In memory over the rows the app already holds (picked).** Every data hook already loads
  whole tables (`useRows` → `repo.list`; `useLedger` and `useReportInput` hold every transaction),
  on SQLite and on the web (paged Supabase reads). Search reuses `useLedger`. It builds a
  per-row search key once per data change (memoised) and runs one linear pass per keystroke,
  debounced 150 ms. With 20k rows this is a few ms of string `includes` and needs no new query
  layer. The same code runs on both stores, which gives web parity for free.
- B. SQL on SQLite (`LIKE` / FTS5) plus PostgREST filters on the web. That means two query
  implementations to keep in sync, Arabic normalisation in SQL is awkward, and the web would need
  a new RPC or index (a server schema change). It is faster only for data the app has already
  loaded anyway.
- C. A prebuilt inverted index. Over-engineered at 20k rows, and it must be kept in sync on every
  write.

**Import writing**

- **A. Pure planner + a repo-level chunked write (picked).** A pure domain module parses the file
  and builds every row (ids, amounts, IQD values, transfers, adjustments). A thin service checks
  which ids already exist and writes the rest in chunks of 500 with `upsertMany`. On SQLite all the
  chunks run inside one `repo.transaction` (atomic). On the web each chunk is one statement and
  deterministic ids make a re-run resume safely.
- B. Calling `addTransaction` per row reuses validation, but it does one payee lookup and one
  account read per row (20k round trips on the web) and cannot use deterministic transfer ids
  without new options.
- C. A server-side import (Edge Function). It needs a deploy and a schema/API change, and the
  device stays offline-first without it.

**CSV format parsing**

- **A. A tolerant parser with header aliases and whole-file detection (picked).** The Money Lover
  format could only be partly confirmed (see Money Lover format below), so this approach reads any
  reasonable variant and pins the variants with fixtures.
- B. A strict parser for one header. It is brittle against Money Lover's selectable delimiter and
  localised exports.

## Money Lover format (research, 2026-12-20)

Confirmed from secondary sources:
- Money Lover's help centre (search snippet) says the export delimiter is user-selectable: comma,
  semicolon or tab.
- An open-source importer (`mygogocash/jotbun`, `apps/api/src/imports/parsers/table.ts`)
  recognises a Money Lover layout with header set `Id, Display Name, Category, Amount, Currency,
  Account, Note, Date, Exclude Report`. It treats amounts as signed (expense negative, income
  positive) and dates as day-first numeric. It says there is no transfer-destination column (a
  transfer is one row per wallet).

Assumed, not confirmed (the official pages, `moneylover.zendesk.com` and `note.moneylover.me`, were
not reachable from this environment):
- Some app versions name the wallet column `Wallet` rather than `Account`, and the payee/person
  column `With` rather than `Display Name`. An `Event` column may also appear.
- Dates are `dd/MM/yyyy` by default but follow the phone locale, so `MM/dd/yyyy` and ISO also
  occur.
- Amounts may use `,` or `.` as the thousands separator depending on locale, and may carry a
  currency symbol.
- A transfer appears as two rows, `Outgoing Transfer` (negative) in one wallet and
  `Incoming Transfer` (positive) in the other, on the same date. Older and localised versions may
  name them `Transfer`, `Chuyển tiền đi` or `Chuyển tiền đến`.
- Files are UTF-8, sometimes with a BOM; Excel round-trips may produce UTF-16LE with a BOM.

The parser therefore detects everything (see Rulings 22–30), and `tests/fixtures/moneylover/` pins
five variants.

## Data

There is no server schema change and no SQLite migration. Everything fits the existing tables:
- Imported rows are ordinary `transactions` (kind `normal` or `transfer`, plus `adjustment` for the
  balance-keeping row), `approved = true`, `cleared = 'cleared'`, `categorySource = 'manual'`.
- New accounts, groups, categories and payees are created through the existing services and
  writers.
- `Repository` gains one read method, `existingIds(table, ids)`. It returns ids that exist live
  *or* soft-deleted, scoped to the budget. It uses existing columns on all three stores, chunked
  `.in('id', …)` on Supabase.
- `BudgetLine` gains `payeeId` (in memory only), which the payee report uses.

## Budget impact of an import (stated for the owner)

- Imported income on a budget account is categorised "Ready to Assign" by default (Ruling 33), so
  it lands in Ready to Assign in its own month, as normal income does.
- Imported spending lands in its categories in its month. Past months have no assignments, so those
  categories are overspent there. The budget's existing rule folds past cash overspending into
  Ready to Assign, so the history nets out and the past is not something to fix.
- With "Keep my current balances" on (the default), each target account that already had data gets
  one "Balance adjustment before import" row (category Ready to Assign on a budget account, none on
  an "I owe" account) dated the day before its earliest imported row. Its amount is the negative of
  the imported net, so today's account balances are unchanged; Ready to Assign moves by the
  imported months' categorised activity, which was never budgeted.
- A brand-new account gets no adjustment. Its balance becomes the imported net, and Ready to Assign
  grows by that amount, like a starting balance.
- Current-month imported spending shows as this month's activity, as if typed in today.

## Out of scope

Saved filters, Money Lover `.xlsx` or backup (`.mlx`) files, other apps' CSVs (the parser is
tolerant, but only Money Lover is mapped and tested), importing budgets/events/"Exclude Report",
undoing an import as one action (rows can be found with Search and deleted), historical exchange
rates, and payee guessing from notes.

## Rulings

Search
1. **Filtering is in memory** over `useLedger()` data (Approach A). A per-row search key (payee,
   name, category and group names, account name, transfer peer account name, split parts' names and
   categories) is built in a `useMemo` keyed on the ledger. Queries are debounced 150 ms.
2. **Text matching is case-insensitive and Arabic-normalised.** The key and the query both strip
   tashkeel and tatweel, map أ/إ/آ→ا, ة→ه, ى/ی→ي and ک→ك (Persian/Kurdish forms to Arabic), and map Arabic-Indic and
   Persian digits to ASCII. Whitespace splits the query into tokens, and **every token must match**
   (AND).
3. **Amount matching**: a token that is a number after removing `,` and `٬` (e.g. `25000`,
   `25,000`, `12.5`, `٢٥٠٠٠`) also matches a row whose absolute amount, in major units of its own
   currency, **equals** it. `25000` matches IQD 25,000 and `12.5` matches USD 12.50. A numeric token
   still matches text too, so `2026` finds a memo containing "2026". Amount matching is exact, not
   substring, to keep 20k-row results short (unlike the per-account register search).
4. **Rows searched**: live rows, excluding `revaluation`. A **transfer shows once**, as its
   from-leg. When an account filter includes only the to-side account, the to-leg shows instead.
5. **Filters**:
   - Date: `All time` (default) · `This month` · `Last month` · `Last 3 months` (this month and
     the two before, like Reports' `3m`) · `This year` (1 Jan–31 Dec of today's year) · `Custom`
     (from/to dates picked with `DatePickerSheet`, both inclusive).
   - Accounts: multi-select; none selected means all.
   - Category or group: one choice, either a category or a whole group. A split row matches when
     any part matches.
   - Type: `Expense` (amount < 0, not a transfer), `Income` (amount > 0, not a transfer) or
     `Transfer`; adjustments count as expense or income by sign.
   - `Needs approval` (`approved = false`).
   - A **Payee** chip appears only when Search is opened from Reports; it can be removed and is not
     remembered.
6. **Net total** = Σ `amountIqd` of the shown rows (the stored, booked IQD value, the same basis as
   Reports and the payee card; `amountIqd` was computed with `toIqd` at the row's rate). A transfer
   counts 0 unless exactly one side is inside the account filter, in which case its shown leg's
   `amountIqd` counts. With a category filter, a split counts only its matching parts. The header
   reads `{n} transactions · net IQD −1,250,000`, with U+2212 for minus.
7. **Remembered filters**: date preset (and custom dates), accounts, category/group, type and
   needs-approval are saved as JSON under device key `search.filters` (TipStore, like
   `reports.period`). The query text and the Payee chip are not saved. Unknown or stale ids
   (deleted accounts or categories) are dropped on load.
8. **List**: one `FlatList` of day headers and rows (`dateLabel` for the header, `RegisterRow` for
   rows with `running: null`), with `initialNumToRender` 30 and a stable `keyExtractor`. Rows open
   `editHref(tx.id)`, and the cleared toggle works as in the register. Empty state:
   `No transactions match.`
9. **Entry points**: on the Accounts header, a 44×44 search icon labelled `Search transactions`;
   in More → Budget, a row titled `Search`. Route `app/search.tsx` inside `DataGate`. Route params:
   `payee`, `from`, `to` (all optional).

Payee report
10. **`spendingByPayee(input, payees, from, to)`** uses exactly the Spending card's line filter (row
    categories outside Money owed; normal/split parts, adjustment and liability transfers; refunds
    net; nets ≤ 0 left out). It groups by the parent transaction's payee and returns the top **10**,
    largest first (ties by name). Lines with no payee are summed into `noPayee`, shown as a muted
    footnote `Without a payee: IQD 300,000` when > 0.
11. **Tap** → `/search?payee={id}&from={YYYY-MM-01}&to={last day}` built from `periodRange`. Search
    shows it as a `Custom` date range plus the Payee chip. Because Search's type filter is not set,
    refunds from that payee show too, and the net total may differ from the card (the card counts
    spending only). This is accepted and noted under the card: `Tap a payee to see its
    transactions`.

CSV export
12. **One CSV format** replaces the Stage 1 transactions CSV. Header, exactly:
    `Date,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved`.
13. Encoding: a UTF-8 BOM (`\uFEFF`) first, comma separator, RFC 4180 quoting (quote fields with
    `,` `"` CR or LF; double inner quotes), **CRLF** line ends, and a CRLF after the last line.
14. Values:
    - `Date` is ISO `YYYY-MM-DD`.
    - `Amount` is a signed decimal in the account currency with an ASCII `-` (machine-readable;
      U+2212 stays a display rule), e.g. `-12.50`, `-350000`.
    - `Amount IQD` is the stored `amountIqd` as an integer.
    - `Approved` is `yes` or `no`.
    - `Memo` is the row name.
    - `Category`: Ready to Assign shows as `Ready to Assign`.
    - Transfers: `Transfer account` is the other account's name, and `Category` is empty unless it
      is a liability transfer with a category.
15. Rows:
    - Export-all writes every live non-revaluation row, oldest first, **both legs of a transfer**
      (each from its own account), and splits as one line per part (part memo, else the parent's).
    - Export-results writes the search hits in the order shown (newest first), one leg per
      transfer, and with a category filter only the matching split parts. Both use the same pure
      builder.
16. File names: `transactions-YYYY-MM-DD.csv` and `search-YYYY-MM-DD.csv`. Delivery reuses
    `shareFile`: on Android, the cache dir plus the `expo-sharing` share sheet (both modules are
    already installed); on the web, a Blob download. MIME `text/csv`.
17. The Data screen's CSV button is relabelled `Export all transactions as CSV`. The JSON backup is
    unchanged.

Import
18. **Entry**: More → Data → `Import from Money Lover` → route `app/settings/import.tsx`. File pick:
    Android uses `expo-document-picker` (new; `npx expo install expo-document-picker`; native, so
    the next APK build on GitHub Actions is needed), `type: ['text/*', 'application/*']`,
    `copyToCacheDirectory: true`, and reads the bytes with `expo-file-system` `File.bytes()`. The web
    uses a hidden `<input type=file accept=".csv,text/csv">` and `File.arrayBuffer()`. Platform files
    `src/platform/pickFile.ts` / `pickFile.web.ts`. Files over **10 MB** are refused with
    `This file is too big to import (over 10 MB).`
19. **Decoding** in pure TS (no `TextDecoder` dependency): UTF-16LE/BE when a BOM says so, else
    UTF-8 (BOM stripped; invalid bytes → U+FFFD).
20. **Steps** (one screen, step state): `Pick` → `Preview` → `Wallets` → `Categories` → `Importing`
    → `Done`. Back is allowed until Importing.
21. **Preview** shows: rows read, rows to import, date range (`1 Jan 2024 – 19 Dec 2026`), per
    wallet (name, currency, rows, net in that currency), and **bad rows** (up to 50 listed, then
    `and N more`) as `Line 17: unreadable date "31/02/2024"`. Bad rows are skipped, never fatal. A
    file with zero good rows cannot continue.
22. **CSV tokenising**: RFC 4180, with quoted fields that may hold separators, quotes and line
    breaks. Line numbers are physical lines (1-based, header = line 1), so a record spanning lines
    reports its first line. Empty lines are skipped. An Excel `sep=;` first line sets the separator
    and is skipped.
23. **Separator detection**: count `,`, `;` and tab outside quotes in the header line and pick the
    most frequent. Ties prefer `;`, then `,`, then tab, since Money Lover's European/VN default is
    `;`.
24. **Header mapping**, after trim, lowercase and collapsed spaces:
    - date: `date`, `ngày`, `التاريخ`
    - amount: `amount`, `số tiền`, `المبلغ`
    - category: `category`, `danh mục`, `الفئة`
    - wallet: `wallet`, `account`, `ví`, `المحفظة`
    - currency: `currency`, `tiền tệ`, `العملة`
    - note: `note`, `notes`, `memo`, `description`, `ghi chú`, `ملاحظة`
    - payee: `with`, `display name`, `payee`, `merchant`, `với`
    - ignored: `id`, `no`, `#`, `event`, `exclude report`
    Required: date and amount. Without them the file is refused with
    `This doesn't look like a Money Lover export: it has no Date or Amount column.` With no wallet
    column, every row goes to one wallet named `Money Lover`. With no currency column, the currency
    is IQD.
25. **Date parsing** accepts:
    - numeric `a/b/yyyy` with `/`, `-` or `.` separators, an optional time after a space (ignored),
      and 2-digit years (meaning 20yy);
    - ISO `yyyy-MM-dd`;
    - `d MMM yyyy` with English month abbreviations.
    **Order is decided once for the whole file**: if any numeric date has first part > 12, the file
    is day-first; else if any has second part > 12, it is month-first; else day-first (Money
    Lover's default). If both kinds occur, the order that parses more rows wins, and the others are
    bad rows. Impossible dates (31/02) are bad rows.
26. **Amount parsing**:
    - Strip spaces, NBSP, currency codes and symbols. A leading `-`, U+2212 or `+` sets the sign,
      and `(…)` means negative. Arabic-Indic digits are mapped.
    - With both `,` and `.` present, the **last** one is the decimal mark.
    - With one kind only: if it occurs more than once, it is a thousands mark. If once and followed
      by exactly 3 digits, it is a thousands mark (both for 0-decimal IQD and because no 2-decimal
      currency has 3 decimals). Otherwise it is a decimal mark.
    - More fraction digits than the currency allows → bad row
      `too many decimals for {CUR} "{text}"`. An amount of 0 → bad row `zero amount`.
27. **Currencies**: a currency code outside the app's list (`IQD USD EUR GBP TRY AED`) is a bad
    row. A wallet's currency is the most common currency among its rows. Rows in another currency
    are bad rows: `currency USD differs from wallet "Cash" (IQD)`.
28. **Transfers**:
    - A row whose normalised category is one of `outgoing transfer`, `incoming transfer`,
      `transfer`, `chuyển tiền đi`, `chuyển tiền đến` or `تحويل` is a transfer candidate.
    - Pairing is greedy in file order: an outgoing (negative) candidate pairs with the first
      unpaired incoming (positive) candidate on the **same date**, with the **same absolute amount**,
      in a **different wallet of the same currency**. Each pair becomes one real transfer
      (`buildTransfer`, fee 0).
    - An unpaired candidate imports as a plain row with **no category** (it shows under Needs a
      category on a budget account).
    - A pair where one side maps to an "I owe" account also gets no category.
    - Transfer candidates are left out of category mapping.
29. **Deterministic ids**: `uuidv5('ml|' + budgetId + '|' + rowKey, IMPORT_NAMESPACE)` with
    `IMPORT_NAMESPACE = '9b2f7c4e-1d3a-4e8b-a6f0-5c7d2e9b1a43'`.
    - `rowKey = wallet|date|amountMinor|currency|category|note|payee|#n`, where `n` counts earlier
      identical tuples in the file (so two real coffees of the same price on one day stay two rows).
    - The budget id is included because ids are global primary keys on Supabase.
    - The Money Lover `Id` column is ignored (it may be a row number that changes between exports).
    - The same rows in a later, overlapping export get the same ids, so they do not duplicate.
    - Each leg of a paired transfer keeps its own row's id, and the legs link as `transferPeerId`.
30. **Never overwrite**: rows whose id already exists, live or soft-deleted (`existingIds`), are
    skipped and counted as `already imported`. A row the user edited or deleted after an import
    stays that way. A transfer pair is written only if neither leg exists.
31. **Wallet mapping**: each wallet maps to either an existing open account **of the same currency**
    (auto-selected when the names match case- and space-insensitively) or `Create new account`
    (name = wallet name, currency = wallet currency, type `cash` if the name contains `cash` or
    `نقد`, else `wallet`). "I owe" accounts are offered too, and rows into them carry no category.
32. **Category mapping**:
    - Each Money Lover category, with its row count, maps to an existing live category, matched by
      case- and space-insensitive name with Arabic normalisation; Ready to Assign is matchable as
      `ready to assign`.
    - An unmatched category defaults to `Create "{name}" in Imported`, under a group `Imported`
      (found by name, else created).
    - Any mapping can be changed with the existing `CategoryPicker` (`allowReadyToAssign`).
    - Money Lover debt categories (`Debt`, `Loan`, `Repayment`, `Debt Collection`) get no special
      handling: the owner maps them, e.g. `Loan` → a "Lent to X" category.
33. **Income default**: an unmatched category whose good rows are all positive defaults to
    `Ready to Assign` instead of a new category, so income behaves like income (see Budget impact).
34. **Imported rows are approved history**: `approved = true`, `cleared = 'cleared'`,
    `time = null`, `name = note || null`.
    - Payees are found or created by case-insensitive name, once per distinct name, with no default
      category learned.
    - `rateMilli` is the current `effectiveRate` for non-IQD wallets (no historical rates), and
      `amountIqd = toIqd(amount, currency, rateMilli)`.
    - A missing USD rate blocks the import at the Wallets step:
      `No exchange rate for USD. Set one in Settings → Rates.`
35. **Keep my current balances** (switch, on by default):
    - For every target account that has live rows **not from this file** (ids outside this file's
      id set), add a row named `Balance adjustment before import`, kind `adjustment`, dated the day
      before the account's earliest newly-imported row. Its amount is −Σ of the newly written rows
      into that account. Its category is Ready to Assign on a budget account and none on an "I owe"
      account.
    - Its id is `uuidv5('ml-adj|' + budgetId + '|' + accountId + '|' + fileDigest, IMPORT_NAMESPACE)`,
      with `fileDigest = uuidv5(decodedText, IMPORT_NAMESPACE)`. It is written **in the first chunk,
      before any imported row**, and skipped if its id exists. A resumed web import therefore never
      double-adjusts, and a fresh account whose earlier partial run was this same file gets none.
    - A new account gets none, and neither does an account with no new rows. Turning the switch off
      means balances change by the imported net.
36. **Writing**:
    - Setup steps (create the `Imported` group, categories, accounts and payees) run first, outside
      the big write. A re-run finds them by name, so it creates no duplicates.
    - Then rows are written in **chunks of 500** with `upsertMany`, progress
      `Importing… 1,500 of 20,000`.
    - SQLite and memory: all chunks run inside one `repo.transaction` (atomic; onChange fires once
      at the end).
    - Web: each chunk is one PostgREST statement. A failure stops with
      `Import stopped after 1,500 of 20,000 rows. Run the import again with the same file to finish
      — nothing will be duplicated.`
    - The import never fails silently: errors show on the Importing step.
37. **Done** step: `Imported 19,950 transactions (50 bad rows skipped, 0 already imported).` with
    buttons `Search imported` (opens Search with date `Custom` spanning the file) and `Done`.
38. **Sync**: imported rows go through the normal outbox (SQLite) and push in the engine's 200-row
    batches. Nothing new is needed.

Global
39. Theme tokens only, from `src/ui/theme.ts` (no hex in feature code). Every Pressable, chip,
    switch and input gets an `accessibilityLabel`/role. Sheets reuse `Sheet`.
40. Web parity: everything works on the web except the native picker and share sheet, which use
    the web file input and Blob download. A Playwright smoke test covers search, filter, export
    download and a small Money Lover import on the web (fake repo).
41. No Supabase migration (none is needed). If an implementer finds one is needed, it must be
    additive and re-runnable (`if not exists`), with the 4a apply-and-verify steps.

## Review Focus inputs

1. A Money Lover file the owner actually has (unknown locale): `;`-separated, `dd/MM/yyyy`, `.`
   thousands, Arabic notes, BOM. It must preview correctly, and the date order must be decided per
   file, not per row.
2. Re-importing the same file, or a later overlapping export, after editing and deleting some
   imported rows. There must be no duplicates, no resurrection and no second balance adjustment.
3. A web import interrupted half-way, then run again. Balances must be correct at the end, with
   exactly one adjustment per pre-existing account.
4. Search over 20k rows on a mid-range Android phone. Typing must stay responsive, and the
   memoised key must not be rebuilt per keystroke.
5. Transfers in search and export. A transfer shows once in search, both legs appear in
   export-all, and the net total over "all accounts" is unaffected by transfers.
