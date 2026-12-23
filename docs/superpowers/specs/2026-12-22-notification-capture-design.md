# Stage 4d — Notification capture — design

Base: branch `feat/stage4d-notification-capture` from `main` (after 4c). Roadmap item "4d Notification
capture". The owner asked for no interviews, so every choice below is a ruling (§ Rulings).

**What we do not know.** We have no real notification from SuperQi / Qi Card, FIB or FastPay; the owner
has been asked for some. A web search found none either. Every sample text in this document and in the
tests is **invented** and says nothing about how these apps really write. The design therefore depends
on no wording: the app learns each kind of message from the owner's own notifications.

## What the user gets

1. **More → Payment capture** (Android only, off by default). It explains what is read and kept, lets
   the owner pick the payment apps and which account each belongs to, and walks through Android's
   notification-access settings.
2. **From your payment apps**, a card on Plan: `2 to approve · 1 to check`. It opens **Captured**.
3. **Captured** has three parts:
   - **Check these**: messages Budget will not enter alone. The form is prefilled from the message:
     what it was, the amount, who was paid, account, category. **Save** enters it and teaches Budget
     that kind of message.
   - **Ready to approve**: transactions entered because the owner had already taught that kind of
     message and that shop. Each has **Approve**; tapping the row opens it to edit or delete.
   - **Possible duplicates**: captured transactions that also appear by hand, from a schedule, or from
     a Money Lover import.
4. The first message of each kind, and the first from each shop, always asks. After that, spending
   and moves between own accounts enter by themselves and wait for approval.

## Approaches considered

**Who decides what a message means**

- **A. Learn from the owner's own messages (picked).** The first message of a kind goes to Check
  these. Saving it stores the wording with amounts, numbers and the shop's name taken out, plus what
  it meant. Only an exact match of that wording is entered later. It works on day one with unknown
  formats, in any language, and cannot turn a guess into money.
- B. A generic parser that enters whatever it is fairly sure of. It has to guess direction from word
  lists nobody has checked against these apps. We keep the parser, but only to prefill the check form.
- C. Hand-written parsers per app. Best once real samples exist, impossible honestly today. The slot
  for them is built and empty (Ruling 17).

**Where the text is processed while the app is closed**

- **A. Kotlin filters and queues; TypeScript processes the queue when Budget is opened (picked).** The
  owner must open Budget to approve anyway, so nothing is lost by waiting.
- B. Start the headless JS task from the listener, as the widget does. A widget tap is a documented
  exemption for starting a foreground service from the background; receiving a notification as a
  listener is not on that list [A5]. It would also start React for each payment.
- C. Parse and write SQLite in Kotlin. That duplicates the money rules in untested code.

**Where the privacy filter runs**

- **A. A small pure-Kotlin gate before anything is stored (picked)**, tested on the JVM with
  shared vectors, like the widget's keypad core.
- B. Filter in TypeScript. One-time codes would already be on disk when the filter ran.

## Facts and assumptions

Checked on 22 Dec 2026. "Official" means the page itself was read.

| # | Fact | Source |
|---|---|---|
| A1 | A listener is a service protected by `BIND_NOTIFICATION_LISTENER_SERVICE` with the `android.service.notification.NotificationListenerService` action. It should wait for `onListenerConnected()` before doing anything; `requestRebind()` (API 24) is the only call that is safe before that or after a disconnect. Callbacks run on the main thread. `getActiveNotifications()` returns what is still in the shade. Not available on low-RAM phones up to Android 10, or in a work profile. | Official: [NotificationListenerService](https://developer.android.com/reference/android/service/notification/NotificationListenerService) |
| A2 | `isNotificationListenerAccessGranted()` exists from API 27. `ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS` (API 30) opens our own page; `ACTION_NOTIFICATION_LISTENER_SETTINGS` (API 22) opens the list and may be missing on some phones. | Official: [NotificationManager](https://developer.android.com/reference/android/app/NotificationManager), [Settings](https://developer.android.com/reference/android/provider/Settings) |
| A3 | Android 15+ hides the content of notifications in which it detects a one-time code from ordinary listeners. The replacement text in AOSP is "Sensitive notification content hidden". | Official: [Android 15 behaviour changes](https://developer.android.com/about/versions/15/behavior-changes-all); text from [AOSP source](https://github.com/aosp-mirror/platform_frameworks_base/blob/master/core/res/res/values/strings.xml) |
| A4 | From Android 15, a force-stopped app stays stopped until the user opens it (or uses its widget). | Official: same page as A3 |
| A5 | Apps targeting Android 12+ cannot start foreground services from the background except in listed cases. A widget tap is listed; a notification listener event is not. | Official: [Background start restrictions](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start) |
| A6 | Doze suspends network and defers jobs, syncs and alarms. The page does not mention notification listeners. | Official: [Doze and App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby) |
| A7 | In AOSP the system itself binds the listener (`BIND_AUTO_CREATE`, `BIND_FOREGROUND_SERVICE`) and retries once, 10 s after a binding dies. | Read in [ManagedServices.java](https://github.com/aosp-mirror/platform_frameworks_base/blob/master/services/core/java/com/android/server/notification/ManagedServices.java); an implementation detail that phone makers may change |
| A8 | Other apps are invisible to an app targeting Android 11+ unless declared in `<queries>`. | Official: [Package visibility](https://developer.android.com/training/package-visibility/declaring) |
| A9 | Restricted settings: Settings → Apps → the app → More (⋮) → **Allow restricted settings**, then the on-screen steps (Android 13+). | Google's help page [12623953](https://support.google.com/android/answer/12623953), seen **only as a search extract** (the site is blocked in this environment) |
| A10 | Notification access is one of the restricted settings for apps not installed from a store, and **Allow restricted settings** appears only after one blocked attempt. | Third parties, search extracts only: [Kaspersky](https://www.kaspersky.com/blog/android-restricted-settings/49991/), [CleanBrowsing](https://cleanbrowsing.org/support/mobile/disable-restricted-settings-android) |
| A11 | **Play Protect may block installing the APK.** Google's guidance lists the notification listener among the permissions for which it automatically blocks apps installed from a browser, messaging app or file manager. Google reports the feature in 185 markets. Whether Iraq is one is **unknown**. | Search extracts only: [developer guidance](https://developers.google.com/android/play-protect/warning-dev-guidance), [Google blog](https://blog.google/security/keeping-google-play-android-app-ecosystem-safe-2025/) |
| A12 | Android developer verification goes worldwide for all apps on certified phones in 2027. It affects every sideloaded build, not only this stage. | Official: [Developer verification](https://developer.android.com/developer-verification) |

Package names (all from third-party pages in search results; Google Play could not be opened here):
FIB `com.firstiraqibank.personal` ([AppGoblin](https://appgoblin.info/apps/com.firstiraqibank.personal)),
FastPay `com.sslwireless.fastpay` ([AppGoblin](https://appgoblin.info/apps/com.sslwireless.fastpay)),
SuperQi `iq.qicard.qipay.prod` ([Exodus](https://reports.exodus-privacy.eu.org/en/reports/541365)).
They only sort the picker; a wrong one costs nothing (Ruling 6).

Assumptions, all checkable only on the owner's phone: the apps post normal notifications with the
amount in the title or text; a currency word or thousands separator accompanies the amount; the
Arabic and Kurdish word lists fit; Android 15 does not hide ordinary payment messages; the phone maker
does not stop the listener.

## How it works

```
payment app posts → Android → CaptureListenerService (Kotlin)
   app not chosen, capture off, ongoing or group summary → return, text never read
   CaptureGate (pure Kotlin): looks like a code → drop · no money amount → drop · other digits → •
   → private queue (at most 200, 30 days)
Budget opened, after sync and scheduled entries → drain (TypeScript)
   (again on each return, after each sync run, and when Plan or Captured gets focus; runs never overlap)
   → capture_items (local SQLite) → decide():
        taught wording + known name + nothing similar → unapproved transaction
        anything else → Check these
```

## Data

- **Local-only SQLite tables**, like `settings` and `outbox`: not in `TableName`, so never synced or
  exported. A generated migration `0003_capture`.
  - `capture_apps`: package, label, IQD account, USD account.
  - `capture_items`: id, package, time posted, masked text (nullable), status, reason, amount,
    currency, direction, transaction id, whether a duplicate was dismissed.
  - `capture_rules`: package, shape, action, which amount, currency, reading, fixed payee, other account.
  - `capture_names`: a name as written in messages → payee.
- **No Supabase change.** `transactions.category_source` already allows `'captured'` in SQLite and on
  the server; it marks captured rows. `approved = false` already exists.
- **Native**: one private SharedPreferences file with the on/off flag, chosen packages, the queue and
  counters. `allowBackup` is already false.

## Rulings

Privacy
1. **Off by default.** Nothing is read until the owner turns it on in Budget *and* allows it in
   Android. The Budget switch is checked first on every notification, so either one alone stops it.
2. **Order in native code**: on? → chosen app? → posted after turning on? → not ongoing, not a group
   summary? Only then is the text read. Everything else returns at once. Nothing about other apps is
   stored or counted.
3. **Text read** is the title plus the expanded text (else the short text). Over 1,000 characters is
   dropped.
4. **Codes are never stored.** The gate drops a message that contains a code or login word (English,
   Arabic, Kurdish), even when it also has an amount. "QR code" is not a code word when
   both words are on one line. It drops a message
   with no money amount. In what is left it replaces **every digit outside the money amounts** with
   `•`, so a code in wording we do not know, a card number, a phone number or a reference never
   reaches storage. *Reason*: word lists alone will miss something; masking does not depend on them.
   *Limits*: a code written directly beside a currency word, or with thousands commas, would look
   like an amount; a code made only of letters in unknown wording would pass.
5. **A money amount** is a number next to IQD, USD, `$`, `د.ع`, دينار/دینار, دولار/دۆلار, or a number
   grouped in thousands with `,`, `٬` or the Arabic comma `،`, in strict groups of three. A sign (`-`,
   `−` or `+`) may stand between the currency and the number, with or without spaces (`IQD -5000`); it
   stays in the stored text, because it can show the direction. A closing
   bracket and a colon may stand there too (`Amount (IQD): 5000`). A date, a time, or a day with a month
   name (English, or the Arabic and Kurdish names used in Iraq) beside the currency does not compete with
   the amount; its digits are hidden. A month name never takes the amount as its day: in `22 Dec 25 USD`
   the amount is 25, and a message where either number could be the amount is dropped. A day, a month name and a year from
   2020 to 2039 (`22 Dec 2026`, `Dec 22, 2026`) are one date and never an amount. A number split by an unusual space or by invisible characters is
   hidden whole, never stored as a smaller amount. Plain ungrouped numbers without a currency are dropped as "no
   amount". *Reason*: they cannot be told from a code. The settings screen shows how many messages
   were left out and why, so this failure is visible.
6. **Choosing apps**: the picker lists the phone's launcher apps, likely payment apps first (by package
   or label). It uses a launcher `<queries>` entry, not `QUERY_ALL_PACKAGES`. The list is read only
   while the picker is open and never stored. Budget itself and the default SMS app cannot be chosen.
   *Reason*: the owner picking the app is safer than trusting our unconfirmed package names; an SMS
   app would expose all messages and codes. The default can change later, so the service asks Android for
   the default SMS app at every notification of a chosen app, also in the catch-up, before any text is
   read, and does not read that app while it is the default. If Android names none, or the lookup fails,
   nothing is read, except on a device that cannot receive SMS. *Cost*: on a phone where the lookup never
   works, capture reads nothing; the settings screen says so and what to do. A chosen app that was uninstalled, became
   the default SMS app or lost its account is shown there and can be changed.
7. **Text stays on the phone**: never synced, exported, shown in Android notifications or widgets, or
   logged. Capture code logs fixed phrases only, never an error object, because a database error can
   carry the row's text. The **transaction** (amount, date, account, payee, category) syncs like any
   other, and the consent text says so. The memo is left empty; no message text goes in it.
8. **Kept for**: text of a waiting message at most 30 days, then the message is removed. Text of an
   entered one until it is approved or deleted, at most 30 days. Text of an ignored one is erased at
   once. An id without text is kept 90 days, to recognise repeats and duplicates. The learned wording
   (without numbers and names) and the name list stay until forgotten or turned off.
9. **Turning off** deletes the native queue, chosen apps, waiting messages, learned wording and names.
   Transactions stay. Budget also unbinds the listener, and unbinds it again if Android reconnects it
   while off. Android's own permission can only be removed by the owner; a button opens that page.
   If a part cannot be deleted, the screen says
   that capture is not turned off completely and offers **Turn off** again, also when it is opened later. Before capture
   is turned on for the first time, the phone's queue and Budget's own tables are emptied; if that fails, it is not
   turned on. A marker file is written before the phone's part is
   deleted and removed only when the file is really gone. While it is there, also after a restart or in the next budget,
   nothing is read, stored, handed over or turned on. *Reason*: "off" should mean gone, and messages for an earlier budget must not reach this one. The cost is teaching again after turning it back on.
10. **Sign-out**, account switch and every other change to "no signed-in user" do the same, before the
    database is erased. A run in progress is stopped by a generation counter, as widgets do.
11. **App lock**: capture continues while Budget is locked; nothing captured shows until it is
    unlocked. Budget posts no notification of its own about captures. *Reason*: it would repeat
    payment details on the lock screen.

Android
12. **Supported** on Android 8.1+ (API 27), except low-RAM phones on Android 10 or older. Elsewhere
    and on the web the settings screen says so. Rows captured on the phone still sync to the web,
    where they show as `Captured` and can be approved.
13. **While the app is closed** the service only filters and queues. No foreground service, no JS, no
    network. When the listener reconnects it reads what is still in the shade, limited to messages
    posted after capture was turned on. A message dismissed while it was disconnected is lost, and the
    copy says capture can miss payments.
14. **Rebinding**: whenever the budget has loaded, on every return to the app and whenever the settings screen
    opens, if access is granted but the listener is not connected, call `requestRebind`. Android can drop the
    listener, as after an update. Reading the phone's status does this, so the app reads it, only when this budget has chosen
    apps. It never holds up opening, and a failure is silent.
15. **Battery**: no exemption is requested. By A7 the system binds the listener itself. If messages
    stop, the settings screen shows the last time each app was read and tells the owner what to
    change. Force-stopping Budget stops capture until it is opened.
16. **A build without capture must be possible** (A11). `BUDGET_CAPTURE=0` leaves the service out of
    the manifest, and the app then reports capture as unavailable. *Reason*: if Play Protect refuses
    the APK, the owner must still be able to install other updates. The owner should not switch off
    Play Protect for this.

Reading a message
17. **Order**: learned rule, then a per-app parser, then the generic guess. Parsers live in
    `src/domain/capture/parsers/`; the list is empty in 4d. A parser may be added only with a fixture
    file containing at least one text marked `"source": "user"`; a test enforces it. Real samples get
    invented names and amounts before they are committed.
18. **Shape**: the message as normalised words, with each amount as `{IQD}`, `{USD}` or `{?}`, masked
    numbers as `#`, line breaks as `⏎`, and the shop's name as `{name}`. Words are in lower
    case with ASCII digits and without zero-width joiners. Arabic letter forms and vowel marks stay, because
    `إليّ` (to me) and `إلى` (to) are opposites; the 4b search rules are used only for the word lists and for
    comparing names. Signs, symbols and emoji stay, and so do brackets right around an amount (`({IQD})`), because they can mean minus. Brackets
    around only the currency (`Amount (IQD): 5000`) do not count. Each `»`, `«`, `›` and `‹` is a word of its
    own, attached or not, because it can be an arrow (`Ali» Sara`); it is never part of a name, so a name
    in guillemets gives `« {name} »`. So that a wording is taught once and not
    every month: a month name beside a masked number becomes `#` (a name of two words, such as `كانون الأول`,
    becomes one `#`), AM or PM after a masked number is dropped (also ص، م، صباحًا، مساءً، پ.ن، د.ن); a weekday name
    beside a date or time becomes `#` too (`Tue 22 Dec`, full and short, in English, Arabic and Kurdish). It is
    not dropped, because جمعة and خميس are also last names: `علي جمعة` before a date must not be read as `علي`.
    Elsewhere it stays. A reference made only of Latin letters, two or more groups of digits and the joints
    `. _ : / \ -` becomes `#`; with anything else in it, such as `FIB••••→NBI••••`, it stays. In such a reference, words of
    more than three letters, short words such as "to" or "CR", and all Arabic and Kurdish letters stay,
    because they can show the direction. A rule matches only if every other word
    is the same.
19. **Amounts**: Western, Arabic-Indic and Persian digits; `,` `٬` `،` and non-breaking spaces
    group thousands (`،` only in strict groups of three, never as a decimal); `٫` is a decimal. Zero decimals on IQD are dropped (`25,000.000` is 25,000).
    **Uncertain**, so never entered until taught: one dot before exactly three digits (`25.000`), groups
    split by a normal space, `12,50`, an amount with no currency. The form offers each possible reading;
    the chosen reading is remembered with the rule. IQD with real decimals is not read at all.
    **Uncertain every time**, even when the wording is taught, because no reading gives the right amount:
    - groups split by a space right after a date (`•• Dec 26 500 IQD`);
    - a scale word or smaller unit beside the amount or its currency: `25 ألف`, `هەزار`, `مليون`, `thousand`,
      `K`, `million`, "and a half", "and 50 cents"; also before it, as in `•• ألف و 500 دينار`. A lone K, M or
      B counts only on the line of the amount, and not as an initial (`5,000 IQD M. Ali`), but `IQD 25 K.` counts;
    - a number in words joined by "and": `1,000 دينار وخمسمائة`, `و پێنجسەد`;
    - another country's dinar or dollar, by nationality or currency code: `5 دينار كويتي`, `دیناری کوەیتی`,
      `$100 CAD`;
    - a multiple of up to three digits: `5,000 IQD x 3`, `each`. A longer hidden number, as in `x••••`, is the
      end of a card number.
    **Only a certain payment is taught**, because a wrong place would be entered without a question from then on.
    Budget cannot know every word for a balance, so the message has to show that this amount is the payment. Save
    teaches the wording only when the amount stands in the message exactly once, not after a balance or fee word
    (Ruling 23), and one of these holds:
    - **its own clause says so**: it has a word for paying, receiving or refunding (or is `Amount: …`), and no word for a
      balance, a rest or a fee; or
    - **it is the only number of the message**, amounts of zero and the numbers named below aside.

    In both cases no other number may be left that can be the payment, in the whole message: none of those that are
    uncertain every time, none in words or in another currency, and no hidden number. A hidden number is let through only when it is
    recognised as a date or time; a reference (after `ref`, `no.`, `رقم`, `ژمارە` and the like, with letters written onto
    it, or of eight digits and more with no word after it); a card or account ending (`ending ••••`, `****••••`, or four
    digits after a card word); a percentage; or, for the first case only, one or two digits that end a name (`Cafe ••`).
    Four digits after a plain card word are not let through when the payment has four digits too, because `card 5,000`
    looks the same.

    A guard on top: remaining, available, left, total, after, المتبقي, المتاح, المتوفر, المجموع, الباقي, بعد, ماوە, بەردەست,
    کۆی, دوای before an amount, or in its clause, keep it from being taught.

    An amount that was typed counts only at the place the message points at, or when it is the only one; a tap on an amount is a
    clear choice. In all other cases Save enters the payment and teaches nothing. `saveCapture` checks this itself. *Cost*: some
    clear messages ask every time, such as those with `25 ألف`, with an unnamed number (`Purchase •••• at …`) or a
    number word in the shop's name.
20. **Actions** a message can mean: Spent, Money in, Refund, Moved to another account, Moved in from
    another account, Not a payment.
21. **Entered without asking** only if all hold: one matching rule; action Spent or Moved; the amount
    is certain; no stop word; the name (if any) is already known; the app has an open account in that
    currency; nothing similar exists (Rulings 26–30). A move is entered only for its exact wording: a move
    rule with a name in its shape always asks, because money sent to a person must not be entered as a move
    to the owner's own account.
22. **Money in and refunds always ask**, prefilled. *Reason*: an uncategorised or Ready to Assign
    inflow raises Ready to Assign in this app even before approval, so a wrong one would let the owner
    assign money that does not exist.
23. **Stop words** (declined, failed, cancelled, reversed, pending, request, in three languages) force
    a check even for taught wording, unless the rule is Not a payment. The form then has no action chosen, so Save
    cannot record a declined payment by accident. **Balance messages** are
    prefilled as Not a payment, but never when a word for paying, receiving or refunding is present; in
    "spent X, balance Y" the first amount after a balance word in the same clause is not prefilled, and
    neither is one after a fee word. These lists are assumptions; the exact-wording rule is the real protection.
    The stop words, chosen to ask too often rather than miss a decline:
    - English, whole words: declined, failed, rejected, refused, cancelled, canceled, reversed, unsuccessful,
      insufficient, pending, request, requested, unable, reversal, cancellation, failure, denied, decline,
      voided, not completed.
    - Arabic, with any ending (`غير ناجحة`, `غير كافية`): مرفوض، رفض، فشل، ملغي، ملغا، معلق، لم تتم، لم يتم،
      غير ناجح، غير كاف، لم تكتمل، لم يكتمل، غير مكتمل، تعذر. As whole words: إلغاء, إلغاؤه, إلغاؤها, إلغائه, إلغائها, ألغي, ألغيت. All of them also
      with و, ف, ب, ل or ال attached (`وفشل`).
    - Kurdish, with any ending: ڕەتکر، ڕەتدەکر، هەڵوەش، هەڵدەوەش، سەرکەوتوو نەبوو، سەرکەوتوو نییە، سەرنەکەوت،
      ناسەرکەوت، شکستی هێنا، ئەنجام نەدرا; also written as two words (`ڕەت کرایەوە`), as one, or with ر and ل for ڕ and ڵ.
24. **Not a payment** teaches Budget to ignore that exact wording, names included. A rule of this kind with
    a name in its shape does not count and the message asks, because it would hide that wording for every
    name. *Cost*: some messages are dismissed more than once. **Remove** drops one message and teaches nothing.
25. **Captured rows are unapproved** and, like auto-entered schedules, already count in balances.
    **Save** in the check form enters the row approved, because the owner has just reviewed every
    field. Nothing is ever approved without a tap.

Duplicates (the owner decides; nothing is dropped or doubled silently)
26. **Re-posted or updated**: the item id is derived from app, notification key, its time and the
    masked text, so the same post read twice is one item. The same amount from the same app within
    **10 minutes** goes to Check these. *Reason*: two equal coffees and one updated notification look
    alike. A message answered with **Same payment** counts for this too, so in a chain of updates each asks
    when it comes within 10 minutes of any earlier one. It is linked to the row of the message it repeats; when
    that has no row, it keeps its amount. A message that is Not a payment, or was removed, never counts.
27. **Typed by hand, from the widget, or on the web**: a live transaction in the same account with the
    same amount within **1 day** holds the message, offering **Same payment**. Processing waits for the
    session's first sync, so web entries are seen.
28. **Schedules**: a schedule of the same account and amount due within **3 days** holds it, offering
    **It's this bill**, which enters that occurrence on the payment date, unless the payment is there already. An occurrence already entered
    counts as in 27, with 3 days.
29. **Moves between own accounts**: when both apps report one move and both wordings are taught as
    moves between those two accounts, the second is marked done against the first, one to one. If the
    first was entered as a plain payment, the second is held, offering **It was a move**, which
    replaces the row with a transfer in one write. The side in the replaced row's account keeps its flag and
    cleared state, so that account's cleared balance does not change; the other side starts uncleared. The memo
    is kept on both sides, as for any transfer. A reconciled row is refused. A move writes a row in both accounts, so before one is
    entered, Rulings 27 and 28 are checked in the other account too, with the opposite sign. A plain payment
    found there holds the message in the same way, whoever entered it: typed by hand, or from the other app
    however late the second message comes.
30. **Entered later by other means** (typed afterwards, auto-entered, Money Lover import): Possible
    duplicates compares captured rows of the last 90 days, both legs of a captured move included (one pair
    for each message at most), with the ledger by the rules of 27 and 28,
    offering **Remove the captured one** or **Keep both**. The import itself is unchanged.

Accounts, payees, categories
31. **Each app maps to one IQD account and one USD account**, either may be empty. An amount whose
    currency has no open account goes to Check these. Nothing is converted. USD rows use the stored
    rate, as elsewhere; without a rate the message waits under Check these, with the reason, and is decided again
    once a rate is there.
32. **Moves** use another open, on-budget account in the same currency. Others are typed by hand.
33. **Names**: the owner taps the words of the message that are the shop or person. The name in the
    message is remembered for the payee chosen, so `CARREFOUR EBL ••` can become `Carrefour`. A name
    equal to an existing payee is known already. A new name always asks. *Reason*: it needs a category
    anyway, and extra words such as an unknown "was declined" cannot hide in the name's place.
    Budget guesses the words after at/لدى/عند/لای, else after the first to/from/إلى/من/بۆ/لە, and never the owner's own
    card, account or wallet (`your card`, `بطاقتك`). A name that was only guessed is not remembered when the owner typed or picked another payee:
    then the exact wording is taught, and the name is no longer shown as chosen. A tap on the words does teach them.
    *Limit*: digits in a name are masked, so `Cafe 11` and `Cafe 12` are both `Cafe ••` and get the same payee.
34. **Category guess**: the payee's default category, else the category of most of that payee's
    spending in the last 180 days (at least 2 rows), never a system category. Else none, and the row
    shows under Needs a category. An automatic entry never changes a payee's default category.
35. **Date and time** are when the notification was posted, in the phone's time zone.

UI
36. **Plan card** above Needs a category, hidden when empty, `testID="captured-card"`. **More** gains
    an Android-only group Payment capture. Registers show a `Captured` tag on unapproved captured rows. A captured
    move keeps it when it is edited before approval.
    **Save** is finished when its own payment is stored; the messages that it lets Budget decide follow after.
37. Theme tokens only; every control has a role and an accessible name; message text is shown with
    automatic direction so Arabic and Kurdish read correctly.

## Copy (exact)

- More row: `Payment capture` / `Read payments from your bank apps`
- Off: `Add payments automatically` · `Budget can read notifications from the payment apps you choose and add the payments for you to approve.` · button `Set up`
- Consent, title `Before you turn this on`:
  - `Android will let Budget see all notifications. Budget ignores every app except the ones you choose here.`
  - `Messages that look like login or one-time codes are not kept. Other numbers, such as card numbers, are hidden before a message is saved.`
  - `Messages stay on this phone for up to 30 days. They are never synced or exported.`
  - `The payment itself (amount, date, shop, account) is saved to your budget and syncs like any other transaction.`
  - `Capture can miss payments, so keep checking your balances.`
  - button `Choose apps`
- Picker: `Choose your payment apps` · `LIKELY PAYMENT APPS` · `ALL APPS` · `Your messages app can't be chosen, because it receives codes and private messages.`
  - `Search apps` · `No apps match.` · button `Continue` · `CHOSEN BEFORE` with `Not in the app list any more` or `Your messages app now`
  - `The apps on this phone could not be listed.` · button `Try again`
- Accounts: `Which account does {app} use?` · `IQD account` · `USD account` · `None` · button `Turn on` (`Save` when it is on)
  - `Choose at least one account for each app.` · `Add an account in IQD or USD first.`
  - `{account} is closed. Choose another account.` · `The {currency} account was deleted. Choose another account.` · `{account} can't be used. Choose another account.`
  - `Payment capture was not turned on, because old messages could not be deleted from this phone. Free up some space, restart the phone and try again.`
  - `Payment capture could not be turned on. Try again.` · `Your apps could not be changed. Try again.`
- Access: `Allow notification access` · `Find Budget in the list and turn it on.` (when the button opens the list) or `Turn on "Allow notification access" for Budget.` (when it opens Budget's own page, Android 11+) · `Nothing is read until you do.` · button `Open Android settings` · button `Change apps and accounts`
  - `Budget could not open that page. In Android's settings, search for "notification access" and find Budget there.`
  - `Budget could not open that page. In Android's settings, open Apps, then Budget.`
  - Android 13+: `If Android says "Restricted setting"` · `1. Tap OK.` · `2. Tap Open app info below.` · `3. Tap ⋮ at the top right, then Allow restricted settings.` · `4. Come back here and tap Open Android settings again.` · `Android asks this for apps installed outside the Play Store. The wording can differ on your phone.` · button `Open app info`
- On: `Capture is on` / `Waiting for Android` · per app `Last read {date} {time}` or `Nothing read yet. Only payments from now on are read.` · `{n} not kept: looked like a code` · `{n} not kept: no amount found` · `{n} not kept: too long or too many waiting`
  - `Not seeing payments? Check that the app shows notifications, and set Budget's battery use to Unrestricted in Android's app settings.`
  - button `Open app info` · button `Change apps and accounts`
  - Waiting: `Nothing is read until Android connects Budget. If this stays, turn notification access for Budget off and on again.` · button `Open Android settings`
  - `Nothing is being read` instead of `Capture is on` when no chosen app can be read; without a known messages app: `Android doesn't say which app is your messages app, so Budget reads nothing: it must never read that one. Choose a default SMS app in Android's settings, under Apps, Default apps. Then come back here.`
  - per app: `This app is not installed any more.` · `This is your messages app now, so Budget doesn't read it.` · `Budget is not reading this app yet.` · button `Try again`
  - `This phone may still read an app that you took out: {package}` · button `Try again`
  - `LEARNED MESSAGES` · `Forget`
  - `Turn off` → `Turn off payment capture?` · `This deletes waiting messages and everything Budget learned. Your transactions stay.` · `Turn off and delete` · `Cancel`
  - after: `Android still lists Budget under notification access. You can turn that off too.` · button `Open Android settings`
  - failed: `Payment capture could not be turned off completely. Try again.` · `Payment capture is not turned off completely` · `This phone may still read and keep messages from the apps that were chosen before.` or `Nothing is read any more, but some of what Budget kept is still on this phone.`
- State not readable: `Budget could not find out whether payment capture is on.` · buttons `Try again`, `Turn off`
- Unsupported: web `Payment capture works in the Android app.` · build without it `This version of Budget was built without payment capture.` · phone `This phone's Android version doesn't support payment capture.` · in each case `Turn off` when it was on
- Plan card: `From your payment apps` · `{n} to approve`, `{n} to check`, `{n} possible duplicates` (`1 possible duplicate`), joined by ` · `
- Captured: `CHECK THESE` · `READY TO APPROVE` · `POSSIBLE DUPLICATES` · `Nothing to review.` · `Approve` · `Also entered: {title}, {date}` · `Remove the captured one` · `Keep both`
  - title `Captured` · a payment without a category: `Needs a category`
  - when the captured one can't be removed, why, in place of its button: `This was entered as a move between two accounts, and the other payment is only one side of it. Delete the other payment instead.`
  - not readable: `Captured payments could not be read or saved on this phone.`
- Reasons: `New kind of message` · `First time from {name}` · `May not have gone through` · `Check the amount` · `Money coming in` · `No account for {currency}` · `Same amount a few minutes earlier` · `You may have entered this already` · `This looks like {schedule}, due {date}` · `This may be the other side of a move` · `Couldn't be saved: {message}`
  - not decided yet: `Budget has not looked at this yet` · no name in the message: `First time from this shop or person` · a move without its other account: `Choose the other account`
- Form: `What was this?` · `Spent` · `Money in` · `Refund` · `Moved to another account` · `Moved in from another account` · `Not a payment` · `Amount` · `Tap the shop or person in the message` · `Payee` · `Account` · `Other account` · `Category` · `Date` · `Save` · `Remove`
  - `Next time, Budget will enter messages like this for you to approve.` (Spent and Moved) · `Next time, Budget will fill this in and ask you.` (Money in, Refund) · `Budget will ignore messages like this from now on.` (Not a payment)
  - `Next time, Budget will enter messages like this in {account} for you to approve.` when another account than the app's was picked; the "ask you" text when the app has no account in that currency
  - `Next time, Budget will ask about messages like this again.` when Save teaches nothing: the amount is not in the message, or it is not certain to be the payment (Ruling 19)
  - `Same payment` · `It's this bill` · `It was a move` · `Also entered: {title}, {date}` · `Other message: {date} {time}` (it has no payment)
  - every match with an answer is shown, at most three, the strongest first: a repeat, a payment that is there, the other side of a move, a bill. When any message that this one repeats has a payment here, no move is offered.
  - when the payment is in this account already, typed or captured, no bill is offered, and neither is a scheduled transfer whose other side is there: `This payment is entered already. If it is this bill, skip the bill in Coming up.`
  - when the matches do not fit: `{n} possible matches. Scroll to see all.`
  - when no match has an answer: `It is already in {account}. If this is the same money, choose {Spent or Money in} and save, so that it is not counted there twice.` · `If it is this bill, save this and skip the bill in Coming up.`
  - above Save, what it enters: `{action} · {amount} · {account}` or `{amount} from {account} to {account}`
  - `Clear the name` (the ✕ beside the chosen name) · no value yet: `Check the amount`, `Choose`, `Needs a category`, `No account for {currency}` · typing an amount: `Done`
  - gone while open: `This message is no longer here.` · button `Back to the list`

## Out of scope

Reading SMS; sources other than notifications; fees listed beside the amount (the chosen amount is
entered; Reconcile catches the rest); exchange between currencies; repayments to "I owe" accounts;
approving from a notification; syncing learned wording to a second phone; encrypting local data beyond
Android's app sandbox. Android may copy app data when moving to a new phone by cable; that already
applies to the whole budget database.

## What the owner must check on a phone

1. The APK installs. If Play Protect blocks it, stop, keep the installed version and tell us; do not
   turn Play Protect off.
2. The notification-access page opens; note the exact wording and steps of "Allow restricted settings"
   on this phone, and whether an APK update asks for it again.
3. The three payment apps show in the picker under Likely payment apps.
4. A small real payment in each app appears in Check these with the right amount and name; a second
   one is entered on its own. Screenshots of these notifications, with private details hidden, let us
   write parsers.
5. A login code from each app does **not** appear, and the "looked like a code" (or "no amount") count
   goes up. On Android 15+, note whether payments arrive hidden.
6. Capture works with Budget closed for a day, and after a restart of the phone.
7. Turning off empties the list, and a later payment is not captured. Sign-out does the same.
8. Moving money between two of the apps creates one transfer.
9. If one of the chosen apps can be the default SMS app, make it the default: its messages are no longer read.

## Review Focus inputs

1. A one-time code beside an amount, in Arabic or Kurdish, with Arabic digits, or in unknown wording.
2. A declined or pending payment whose text resembles a taught one.
3. The same payment seen twice: updated notification, typed by hand, scheduled, imported.
4. An amount with unusual separators, or a balance beside the amount.
5. Sign-out or turn-off while a queue is being processed.
