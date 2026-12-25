# What the virtual phone found

**Goal:** the faults seen on the virtual phone are gone, and the virtual phone would notice if they came back.

1. **Icon and start screen.** The app had Expo's placeholder icon, and a white logo on a near-white start screen. Done in the first commit
   (assets/images/make-icons.js); the widget journey and first_start show it.
2. **Scrolling from a text field.** In a form, a swipe that starts on a one-line field that isn't left-aligned doesn't scroll. Cause: for these,
   Android's TextView gives the width of its (endless) layout as what can be scrolled sideways, and React Native's ReactEditText then keeps the
   touch. Preferred cure: on Android a small shared `LineInput` that is `multiline` with `submitBehavior="blurAndSubmit"` and drops line breaks
   from what is typed or pasted; the look stays (right or centred), long names wrap. Web and iOS keep the plain field. Use it for every right or centred
   field within something that scrolls. Focus, the keyboard's action key, a hardware Enter, suggestions, labels and testIDs stay as they are.
   If multiline turns out worse on the phone, left alignment is the fallback.
3. **The crash behind the app lock.** The View around the app in ReadyShell always exists (`collapsable={false}`). Not proven to be the cause;
   say so in the comment, in one line. Look for other places where a View around much of the app comes and goes in the same way.
4. **Quick add widget's chips** never break inside a word: one line with an ellipsis for a single word, two lines only between words, and as much room for the
   name as can be had (smaller dot margins, fewer chips when the widget is narrow). The names in the picture must be recognisable:
   "Generator" whole at the default size.
5. **Large text on a small screen:** the tabs of Add and Edit don't break inside words (shrink to fit on one line, down to a readable size), nor does the bottom
   tab "Accounts" end in dots. With the keyboard open, onboarding's "Step 2 of 6" doesn't lie half under the status bar.
6. **Permission:** `SYSTEM_ALERT_WINDOW` is blocked in release builds, if nothing in the app needs it. The `permissions` journey names every
   permission it expects, so that a new one is noticed.
7. **The lost first press on Continue** (4 of some 150 first starts): look for a cause within the app for a bounded time (what is mounted over or anew in the first second: the start
   screen, fonts, seeding, session, router redirect). Fix only what is shown; else write down what was ruled out.
8. The driver's swipes start on a text field at least once, in `small_phone`. Actions in the device workflow are pinned to commit ids.
