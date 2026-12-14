# Stage 3d — Dark mode — design

Base: `feat/stage3d-dark-mode` from `main` (Stage 3c merged). Parent spec §6 Stage 3: "dark mode".
The user asked to keep going without interviews; decisions below are rulings.

## What the user gets

More → Settings → **Appearance**: three options — **System** (default), **Light**, **Dark**.
- System follows the phone's dark-theme setting.
- The whole app (Plan, Accounts, Reports, sheets, keypads, pickers, onboarding, auth, status bar,
  navigation bars, web) uses the chosen palette.
- Android home-screen widgets follow the phone's dark theme (they cannot read the app setting
  cheaply; `values-night` resources).

## Approach (ruling)

The app reads colours from the static `theme` object (`src/ui/theme.ts`) inside ~65
`StyleSheet.create` calls evaluated at module load. Rewriting every screen to a reactive hook is a
large, risky refactor, so:

1. `theme.color` becomes the active palette chosen **before** any screen module loads: `index.js`
   calls `applyAppearance()` first, which reads the stored choice synchronously (expo-sqlite
   `kv-store` `getItemSync`, key `appearance`; web: `localStorage`) and the system scheme
   (`Appearance.getColorScheme()`), then copies the light or dark palette into `theme.color`
   (mutating the object in place, so existing imports see it).
2. Changing the setting stores it and reloads the app (`DevSettings.reload()` in dev,
   `expo-updates` `reloadAsync()` if available, else `window.location.reload()` on web; on native
   without a reload API: show "Restart Budget to apply" and apply next launch). Pick whichever
   reload API is actually available in this Expo SDK; document it.
3. System changes while the app runs (`Appearance.addChangeListener`) when the choice is System:
   apply on next launch, and if the app is in the foreground reload when it returns from background
   (only if the scheme actually changed).
4. `app.config.ts` `userInterfaceStyle: 'automatic'`; `expo-system-ui` background colour and
   `StatusBar` style follow the palette; react-navigation/`Tabs`/`Stack` `contentStyle` and tab bar
   already read `theme.color` at render — verify.
5. Every hard-coded colour outside `theme.ts` in app code is moved into the palette (a jest test
   scans `src/` and `app/` for `#RRGGBB` literals outside `theme.ts` and fails on new ones; the
   category swatch list and widget Kotlin are exempt).

## Dark palette (copy exactly; contrast ≥ 4.5:1 for text on bg/surface — the plan must verify with
a contrast test)

| token | light (unchanged) | dark |
|---|---|---|
| bg | #F6F5F1 | #111214 |
| surface | #FFFFFF | #1B1D20 |
| ink | #15171A | #ECEDEF |
| ink2 | #3A404A | #C7CBD1 |
| muted | #5D6470 | #9BA2AC |
| line | #ECEAE4 | #2B2E33 |
| chip | #F0EEE8 | #25282C |
| accent | #1F7A4D | #3DB57A |
| fundedBg | #DDF3E6 | #163A2A |
| fundedFg | #13603A | #86DDAE |
| underBg | #FBEFC9 | #3A3014 |
| underFg | #6B4F00 | #F1CD6E |
| overBg | #FBE0DE | #41201D |
| overFg | #A3261F | #FF8F85 |

Add tokens if a screen needs one the palette lacks (e.g. `onAccent` for text on accent buttons,
`scrim`) — light values must equal what the screen uses today, so Light mode is pixel-identical.

Category swatches stay the same (they are fills behind white icons). The Ready to Assign banner
(ink background, surface text) inverts naturally in dark mode — acceptable.

## Widgets

`modules/budget-widgets/android/src/main/res`: move layout/drawable colours into
`values/colors.xml` and add `values-night/colors.xml` with the dark palette above (bg/surface,
ink, muted, chip, accent). Kotlin code that sets colours programmatically uses
`context.getColor(R.color.…)`. EAS compiles it.

## Tests / checks

- Light mode unchanged: existing tests and Playwright pass unmodified.
- Unit tests for `applyAppearance` (system light/dark × choice system/light/dark), for the stored
  choice, and the hex-literal scan.
- Contrast test over the dark palette pairs actually used (ink/ink2/muted/accent/fundedFg/underFg/
  overFg on bg and surface and their own Bg tokens) ≥ 4.5 (muted ≥ 4.5 on bg and surface).
- Playwright: a dark-mode run at 390 (set the stored choice, reload) with screenshots of Plan,
  Reports and a sheet, no page errors.
