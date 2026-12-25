# A virtual phone checks the app (tooling)

**Goal:** the features that only exist on Android are tried on a real Android system before the owner installs an APK.

## Rulings
1. **Where:** an emulator on GitHub's own Linux machines (they offer KVM; the repository is public, so it costs nothing). Not in the session's container.
2. **What runs:** a **test build** of the same code, for x86_64, release mode, signed with a throwaway debug key, with another application id
   (`…​.devicetest`), without Supabase settings, so that it is local-only. It never talks to the live project, holds no secret, and is never published
   as a release.
3. **Safety:** its own workflow with `contents: read`, no secrets and no EXPO_TOKEN. Everything it makes is public: invented data only.
4. **When:** by hand, and on pushes to `feat/**` that touch it. It isn't yet a condition for an APK; that comes when it has proved steady.
5. **First journeys,** each from a fresh or known state, each step with a screenshot kept as an artifact:
   a. first start, budget made, the main tabs open; a payment with the keypad and with the system keyboard (Save can be reached)
   b. split 47,250 with Rest
   c. a payment typed, the app killed, `Unfinished payment`, Continue, Save: one payment
   d. a photo from the emulator's camera and one from the picker on a payment: shown after a restart; the merged permissions
   e. Export JSON to the phone's files, choose it again, compare, Cancel; then a real Replace, and back from the copy
   f. the app lock's cover and Back, with the emulator's PIN, if this can be driven steadily
   g. a home-screen widget, if this can be driven steadily
6. **A failure is a finding,** written down with its screenshot and log; the app is changed only in a separate commit, test first.
7. A journey that isn't steady (3 runs in a row) is left out and listed, not repeated until it passes.
8. An Android version near the owner's phone (15 or 16), 1080x2340, 3-button navigation; one short run at 720x1280 with large text.
