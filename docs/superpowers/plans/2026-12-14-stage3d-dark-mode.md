# Stage 3d Dark Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** More → Appearance (System / Light / Dark) that recolours the whole app, its system chrome and web, plus Android widgets that follow the phone's dark theme.

**Architecture:** `theme.color` stays the single object every `StyleSheet.create` reads, but it becomes a mutable copy of the light or dark palette, filled by `applyAppearance()` in a side-effect module imported first by `index.js` (before `expo-router/entry` loads any screen). A change of setting is stored synchronously (expo-sqlite `kv-store` on native, `localStorage` on web) and the JS bundle is reloaded with `reloadAppAsync` from `expo`. Widgets move every colour into `values/colors.xml` with a `values-night/colors.xml` twin.

**Tech Stack:** Expo SDK 58, RN 0.88, expo-router (`expo-router/js-tabs`), TypeScript strict, jest-expo + RNTL 14, Playwright 1.63 (web export with `EXPO_PUBLIC_FAKE_REPO=1`), Android RemoteViews (Kotlin, compiled by EAS).

**Spec:** `docs/superpowers/specs/2026-12-14-dark-mode-design.md`

## Global Constraints

- Branch `feat/stage3d-dark-mode`; no new npm dependencies (everything used is installed: `expo-sqlite/kv-store`, `expo` `reloadAppAsync`, `expo-system-ui`, `expo-status-bar`).
- Storage key `appearance`, values exactly `'system' | 'light' | 'dark'`; default `system`.
- Dark palette values copied verbatim from the spec table (bg #111214, surface #1B1D20, ink #ECEDEF, ink2 #C7CBD1, muted #9BA2AC, line #2B2E33, chip #25282C, accent #3DB57A, fundedBg #163A2A, fundedFg #86DDAE, underBg #3A3014, underFg #F1CD6E, overBg #41201D, overFg #FF8F85).
- Light mode pixel-identical: every light value, including new tokens, equals what the code draws today; existing jest tests and Playwright specs pass unmodified.
- Contrast ≥ 4.5:1 for every dark text/background pair listed in the spec.
- Category swatches (`theme.categoryColors`) unchanged in both modes.
- No hard-coded colour (`#RGB`, `#RRGGBB`, `#RRGGBBAA`, `rgb(`/`rgba(`) in `src/` or `app/` outside `src/ui/theme.ts`.
- Copy: setting title "Appearance"; options "System", "Light", "Dark"; reload-failure message exactly "Restart Budget to apply".
- `app.config.ts` `userInterfaceStyle: 'automatic'`.

**Reload mechanism (decided from what is installed):** `expo-updates` is not installed and `DevSettings.reload()` is dev-only. `expo` re-exports `reloadAppAsync(reason)` from expo-modules-core, documented as working in release and debug builds and reloading the current bundle. On native, `reloadApp()` calls that. On web, `reloadApp()` calls `window.location.reload()` directly instead, because the expo-modules-core web path goes through `globalThis.expo?.reloadAppAsync` and does nothing if that global is missing. If the call rejects, the screen shows "Restart Budget to apply". The choice is already stored, so it takes effect at the next launch.

## Review Focus

1. Stored value missing, unknown (`"Dark"`, `""`), or kv-store throwing at boot (it throws under jest: `NativeDatabase is not a constructor`). The app should start in System and not crash. Owner: Task 1 tests `readAppearanceChoice` returns `system` on garbage/throw.
2. Picking an option that resolves to the scheme already showing (Light while the phone is light, or System ↔ Light). The choice should be stored with no reload, so no in-progress state is lost. Picking the current option should do nothing. Owner: Task 2 `needsReload` tests and screen test.
3. Reload rejects. The user should see "Restart Budget to apply" and the new choice should still be stored. Owner: Task 2 screen test.
4. The phone's theme flips while the choice is Light or Dark. The app should never reload. With System, returning to the foreground with an unchanged scheme should not reload either. Owner: Task 2 `shouldReloadForSystem` tests.
5. Phone in dark theme, widget picker/switch/config dialogs open. The dialog background must be dark, because the row text now uses night colours. Owner: Task 3 test that the plugin uses `@style/BudgetWidgetDialog` and that the style has a `values-night` variant.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/ui/theme.ts` (modify) | `ColorToken`, `Palette`, `lightPalette`, `darkPalette`; `theme.color` becomes a mutable `Palette` initialised from `lightPalette` |
| `src/ui/appearanceStore.ts` (create) | native sync read/write of the choice via `expo-sqlite/kv-store` |
| `src/ui/appearanceStore.web.ts` (create) | same API over `localStorage` |
| `src/ui/appearance.ts` (create) | `resolveScheme`, `applyAppearance`, `activeScheme`, `needsReload`, `shouldReloadForSystem` |
| `src/ui/bootAppearance.ts` (create) | side effect: `applyAppearance()` |
| `index.js` (modify) | imports `./src/ui/bootAppearance` first |
| `src/platform/reload.ts` / `reload.web.ts` (create) | `reloadApp(): Promise<void>` |
| `src/ui/systemChrome.ts` (create) | `useSystemChrome()`: SystemUI background, web `color-scheme`, system-change reload on resume |
| `src/features/settings/AppearanceScreen.tsx`, `app/settings/appearance.tsx` (create) | the setting |
| `src/features/settings/MoreScreen.tsx`, `app/_layout.tsx`, `app.config.ts`, `src/ui/components/{Button,Sheet,CategoryBadge}.tsx`, `src/features/plan/PlanScreen.tsx`, `src/features/accounts/RegisterRow.tsx` (modify) | wiring and token fixes |
| `modules/budget-widgets/android/src/main/res/values{,-night}/colors.xml` (create), `values-night/budget_widgets_styles.xml` (create), layouts/drawables/styles/Kotlin/plugin (modify) | widgets |
| `tests/ui/appearance.test.ts`, `tests/ui/palette.test.ts`, `tests/ui/hexScan.test.ts`, `tests/features/appearance.test.tsx`, `tests/platform/widgetColors.test.ts`, `tests/e2e/dark-mode.spec.ts` (create) | tests |

---

### Task 1: Palettes, stored choice, applyAppearance, index.js boot, hex scan, contrast

**Files:**
- Modify: `src/ui/theme.ts`, `index.js`, `src/ui/components/Sheet.tsx`, `src/ui/components/CategoryBadge.tsx`
- Create: `src/ui/appearanceStore.ts`, `src/ui/appearanceStore.web.ts`, `src/ui/appearance.ts`, `src/ui/bootAppearance.ts`
- Test: `tests/ui/appearance.test.ts`, `tests/ui/palette.test.ts`, `tests/ui/hexScan.test.ts`

**Interfaces:**
- Produces (theme.ts):
  - `type ColorToken = 'bg' | 'surface' | 'ink' | 'ink2' | 'muted' | 'line' | 'chip' | 'accent' | 'fundedBg' | 'fundedFg' | 'underBg' | 'underFg' | 'overBg' | 'overFg' | 'onAccent' | 'onSwatch' | 'scrim'`
  - `type Palette = Record<ColorToken, string>`
  - `const lightPalette: Readonly<Palette>`, `const darkPalette: Readonly<Palette>`
  - `theme.color: Palette`, a mutable object. Keep `as const` on the rest of `theme`, but type `color` as `Palette` so `Object.assign` type-checks.
- Produces (appearanceStore[.web].ts): `type AppearanceChoice = 'system' | 'light' | 'dark'`; `APPEARANCE_KEY = 'appearance'`; `readAppearanceChoice(): AppearanceChoice`, `writeAppearanceChoice(choice: AppearanceChoice): void`. Both are synchronous.
- Produces (appearance.ts): `type ColorScheme = 'light' | 'dark'`; `resolveScheme(choice: AppearanceChoice, system: ColorSchemeName | null | undefined): ColorScheme`; `applyAppearance(): ColorScheme`; `activeScheme(): ColorScheme` (`'light'` until `applyAppearance` runs).

New token values: `onAccent` light `#FFFFFF`, dark `#111214`. `onSwatch` `#FFFFFF` in both. `scrim` light `rgba(21,23,26,0.4)` (today's Sheet value), dark `rgba(0,0,0,0.6)`.

- [ ] **Step 1: Write the failing tests**

`tests/ui/palette.test.ts`:
- `light palette is today's colours`: `expect(lightPalette).toEqual({ bg:'#F6F5F1', surface:'#FFFFFF', ink:'#15171A', ink2:'#3A404A', muted:'#5D6470', line:'#ECEAE4', chip:'#F0EEE8', accent:'#1F7A4D', fundedBg:'#DDF3E6', fundedFg:'#13603A', underBg:'#FBEFC9', underFg:'#6B4F00', overBg:'#FBE0DE', overFg:'#A3261F', onAccent:'#FFFFFF', onSwatch:'#FFFFFF', scrim:'rgba(21,23,26,0.4)' })`.
- `dark palette is the spec table`: `toEqual` with the 14 spec values plus `onAccent:'#111214', onSwatch:'#FFFFFF', scrim:'rgba(0,0,0,0.6)'`.
- `theme.color starts as light`: `expect(theme.color).toEqual(lightPalette)`.
- `dark text contrast ≥ 4.5`: a local `contrast(a, b)` helper using WCAG relative luminance. For each fg in `ink, ink2, muted, accent, fundedFg, underFg, overFg` and each bg in `bg, surface, chip`, expect `>= 4.5`. Also check `fundedFg/fundedBg`, `underFg/underBg`, `overFg/overBg`, `onAccent/accent`, and `surface/ink` (the inverted chips and the Ready to Assign banner).

`tests/ui/appearance.test.ts` mocks `expo-sqlite/kv-store` with an in-memory `Map`: `{ __esModule: true, default: { getItemSync: jest.fn(k => map.get(k) ?? null), setItemSync: jest.fn((k,v) => map.set(k,v)) } }`. It uses `jest.spyOn(Appearance, 'getColorScheme')`, and `beforeEach` runs `Object.assign(theme.color, lightPalette)` and clears the map.
- `resolveScheme`: `test.each` over the 3 choices × system `light`/`dark`/`null`. `system` follows the system value and `null` maps to `light`. `light` and `dark` ignore the system value.
- `applyAppearance` × 6 (choice system/light/dark × system light/dark): after the call, `theme.color` equals the expected palette, the return value equals the expected scheme, and so does `activeScheme()`. Also assert that a reference taken before the call (`const c = theme.color`) is the same object afterwards (`toBe`).
- `stored choice round-trips`: after `writeAppearanceChoice('dark')`, `readAppearanceChoice()` is `'dark'` and the kv map holds `appearance` → `dark`.
- `garbage or a throwing store reads as system`: for map values `'Dark'` and `''`, and for `getItemSync` throwing, `readAppearanceChoice()` is `'system'`, and `applyAppearance()` with system `light` does not throw.
- `index.js boots appearance before anything else`: read `index.js` with `fs`. The first `import` line is `import './src/ui/bootAppearance';`, and it comes before `expo-router/entry`.

`tests/ui/hexScan.test.ts`:
- `no colour literals outside theme.ts`: recursively list `src/**/*.{ts,tsx}` and `app/**/*.{ts,tsx}`, excluding `src/ui/theme.ts`. Match `/#[0-9A-Fa-f]{3,8}\b|rgba?\(/`. Expect the list of `file:line` hits to equal `[]`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest tests/ui`
Expected: FAIL. Imports of `lightPalette`/`appearance`/`appearanceStore` do not resolve, and hexScan lists `src/ui/components/Sheet.tsx` and `src/ui/components/CategoryBadge.tsx`.

- [ ] **Step 3: Implement**

- `theme.ts`: add the palettes and types above. Set `color: { ...lightPalette } as Palette`. Keep `categoryColors`, `radius`, `space` and `font` unchanged. Keep `export type Theme`.
- `appearanceStore.ts`: `import Storage from 'expo-sqlite/kv-store'`. Wrap `getItemSync`/`setItemSync` in try/catch. Any value outside the three choices becomes `'system'`. A write failure is swallowed (the store must never crash boot).
- `appearanceStore.web.ts`: same API on `localStorage`, guarded with `typeof localStorage === 'undefined'`, following the pattern in `src/platform/supabase.ts`.
- `appearance.ts`: `applyAppearance` reads the choice and `Appearance.getColorScheme()`, calls `Object.assign(theme.color, scheme === 'dark' ? darkPalette : lightPalette)`, stores the scheme in a module variable, and returns it.
- `bootAppearance.ts`: `applyAppearance();`
- `index.js`: add `import './src/ui/bootAppearance';` as the first import, with a comment that it must run before any screen module evaluates `StyleSheet.create`.
- `Sheet.tsx`: `scrim` uses `theme.color.scrim`. `CategoryBadge.tsx`: icon colour is `theme.color.onSwatch`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest tests/ui && npm run typecheck && npx jest`
Expected: all PASS, and the full suite stays green unmodified.

- [ ] **Step 5: Commit**

```bash
git add src/ui index.js tests/ui
git commit -m "Dark mode: palettes, stored appearance choice, applied before screens load"
```

---

### Task 2: Appearance setting, reload, system changes, system chrome, token fixes

**Files:**
- Create: `src/platform/reload.ts`, `src/platform/reload.web.ts`, `src/ui/systemChrome.ts`, `src/features/settings/AppearanceScreen.tsx`, `app/settings/appearance.tsx`
- Modify: `src/ui/appearance.ts`, `src/features/settings/MoreScreen.tsx`, `app/_layout.tsx`, `app.config.ts`, `src/ui/components/Button.tsx`, `src/features/plan/PlanScreen.tsx`, `src/features/accounts/RegisterRow.tsx`
- Test: `tests/ui/appearance.test.ts` (extend), `tests/features/appearance.test.tsx`, `tests/appConfig.test.ts` (add tests only)

**Interfaces:**
- Consumes: `readAppearanceChoice`, `writeAppearanceChoice`, `resolveScheme`, `activeScheme`, `AppearanceChoice`, `ColorScheme`, `theme.color.onAccent` (Task 1).
- Produces:
  - `reloadApp(): Promise<void>` (`src/platform/reload.ts`). Native: `reloadAppAsync('Appearance changed')` from `'expo'`. Web: `window.location.reload()`.
  - `needsReload(next: AppearanceChoice, active: ColorScheme, system: ColorSchemeName | null | undefined): boolean`, which is `resolveScheme(next, system) !== active`.
  - `shouldReloadForSystem(choice: AppearanceChoice, active: ColorScheme, system: ColorSchemeName | null | undefined): boolean`, true only when `choice === 'system'` and `resolveScheme('system', system) !== active`.
  - `useSystemChrome(): void` (`src/ui/systemChrome.ts`).
  - `AppearanceScreen` and route `/settings/appearance`.

System-change ruling: an `Appearance` change while the app is visible does nothing. On every `AppState` transition from `background`/`inactive` to `active`, if `shouldReloadForSystem(readAppearanceChoice(), activeScheme(), Appearance.getColorScheme())` then call `reloadApp()`. Otherwise the change applies at next launch, because `applyAppearance` reads the system value at boot.

- [ ] **Step 1: Write the failing tests**

In `tests/ui/appearance.test.ts`:
- `needsReload`, as a `test.each`: `('light','light','light') → false`, `('system','light','light') → false`, `('dark','light','light') → true`, `('system','dark','dark') → false`, `('light','dark','dark') → true`.
- `shouldReloadForSystem`, as a `test.each`: `('system','light','dark') → true`, `('system','dark','dark') → false`, `('light','light','dark') → false`, `('dark','dark','light') → false`, `('system','light',null) → false`.

`tests/features/appearance.test.tsx` uses `jest.mock('../../src/platform/reload', () => ({ reloadApp: jest.fn(async () => undefined) }))`, the kv-store Map mock from Task 1, the `expo-router` `useRouter` mock and the safe-area mock copied from `tests/features/settings.test.tsx`, and `jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('light')`.
- `shows the stored choice checked`: with the map holding `dark`, render `<AppearanceScreen />`. `getByRole('radio', { name: 'Dark' })` has `accessibilityState.checked === true`, and the System and Light radios are unchecked.
- `choosing Dark stores it and reloads`: press the Dark radio. The map holds `dark` and `reloadApp` was called once.
- `choosing Light while showing light stores without reloading`: start from `system` with system `light`, press Light. The map holds `light` and `reloadApp` was not called.
- `choosing the current option does nothing`: `setItemSync` and `reloadApp` are not called.
- `reload failure asks for a restart`: `reloadApp` rejects. After pressing Dark, `findByText('Restart Budget to apply')` is visible and the map holds `dark`.
- `More links to Appearance with the current choice`: render `MoreScreen` with the existing `mount` helper pattern. `getByRole('button', { name: /^Appearance/ })` contains the text `System`, and pressing it calls `mockPush('/settings/appearance')`.

In `tests/appConfig.test.ts`, add:
- `userInterfaceStyle follows the system`: `expect(config.userInterfaceStyle).toBe('automatic')`.
- `dark splash`: the `expo-splash-screen` plugin options `dark.backgroundColor` is `'#111214'`, and `backgroundColor` is still `'#F6F5F1'`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest tests/ui/appearance.test.ts tests/features/appearance.test.tsx tests/appConfig.test.ts`
Expected: FAIL. The new exports, the screen and the route do not exist, and `userInterfaceStyle` is `'light'`.

- [ ] **Step 3: Implement**

- `appearance.ts`: add `needsReload` and `shouldReloadForSystem`.
- `reload.ts` / `reload.web.ts`: as in Interfaces.
- `AppearanceScreen.tsx`:
  - `ScreenHeader title="Appearance"` and `screen` styles from `./styles`, following the `WidgetsScreen` pattern.
  - One `screen.card` holding three `Pressable` rows with `accessibilityRole="radio"`, `accessibilityState={{ checked }}`, labels System / Light / Dark, and a check mark (`Feather "check"`, `theme.color.accent`) on the selected row.
  - A `screen.muted` note under System: "Follows your phone's dark theme setting."
  - On press of a different choice: `writeAppearanceChoice`, then call `reloadApp()` only if `needsReload(choice, activeScheme(), Appearance.getColorScheme())`. A rejection sets the message "Restart Budget to apply", shown in `screen.text`.
- `app/settings/appearance.tsx`: renders `<AppearanceScreen />` with no `DataGate`, because it needs no budget data.
- `MoreScreen.tsx`: add `Group title="Appearance"` after "Budget", holding `ListRow title="Appearance" subtitle={label of readAppearanceChoice()} right={icon('moon')} onPress={() => goto('/settings/appearance')}`.
- `systemChrome.ts` `useSystemChrome()`:
  - In an effect, call `SystemUI.setBackgroundColorAsync(theme.color.bg)`. On web, also set `document.documentElement.style.colorScheme = activeScheme()`.
  - Subscribe to `AppState` with the resume rule above. Track the previous state in a ref.
- `app/_layout.tsx` `RootLayout`: call `useSystemChrome()` before the fonts early return, and use `<StatusBar style={activeScheme() === 'dark' ? 'light' : 'dark'} />`. The `Stack` `contentStyle` and the `Tabs` `sceneStyle`/`tabBarStyle` already read `theme.color` at render, so leave them unchanged (verified: `app/_layout.tsx`, `app/(tabs)/_layout.tsx`).
- `app.config.ts`:
  - Set `userInterfaceStyle: 'automatic'`.
  - Add `dark: { backgroundColor: '#111214', image: './assets/images/splash-icon.png' }` to the `expo-splash-screen` plugin options. The splash and the native window follow the phone, because the app choice is unknown before JS runs.
- White-on-accent fixes, with the light value unchanged:
  - `Button.tsx` `primary.fg`: change to `theme.color.onAccent`.
  - `PlanScreen.tsx:255`: the FAB plus icon uses `theme.color.onAccent`.
  - `RegisterRow.tsx:47`: the cleared check uses `theme.color.onAccent`.
- Leave the ink-background + surface-text pairs (Chip, the `parts.tsx` tabs, DatePickerSheet, IconPicker, ReplacementPicker, AccountsScreen total, RtaBanner) alone: they invert, which the spec accepts.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest && npm run typecheck`
Expected: all PASS, and `tests/features/settings.test.tsx` is unmodified and green.

- [ ] **Step 5: Commit**

```bash
git add src app app.config.ts tests
git commit -m "Dark mode: Appearance setting with reload, system-change handling, status bar and system UI"
```

---

### Task 3: Widgets follow the phone's dark theme

**Files:**
- Create: `modules/budget-widgets/android/src/main/res/values/colors.xml`, `.../values-night/colors.xml`, `.../values-night/budget_widgets_styles.xml`
- Modify:
  - `.../res/values/budget_widgets_styles.xml`
  - `.../res/layout/{widget_quick_add,widget_balance,widget_quick_add_empty,picker_row}.xml`
  - `.../res/drawable/{budget_widget_bg,bal_add,qa_chip,qa_chip_selected,qa_tab_selected,qa_key,qa_dot,qa_save}.xml`
  - `.../res/color/qa_save_text.xml`
  - `.../java/app/budget/widgets/{QuickAddRenderer,CategoryDot,PickerActivity}.kt`
  - `modules/budget-widgets/plugin/withBudgetWidgets.js`
- Test: `tests/platform/widgetColors.test.ts`, `tests/platform/widgetsPlugin.test.ts` (add a test)

**Interfaces:**
- Produces colour resources, as name → light / dark:
  - `budget_widget_surface` #FFFFFF / #1B1D20
  - `budget_widget_ink` #15171A / #ECEDEF
  - `budget_widget_muted` #5D6470 / #9BA2AC
  - `budget_widget_chip` #F0EEE8 / #25282C
  - `budget_widget_line` #ECEAE4 / #2B2E33
  - `budget_widget_accent` #1F7A4D / #3DB57A
  - `budget_widget_accent_pressed` #18603C / #2F9A64
  - `budget_widget_on_accent` #FFFFFF / #111214
  - `budget_widget_on_ink` #FFFFFF / #1B1D20
  - `budget_widget_dot_base` #FFFFFF / #FFFFFF
- Produces style `BudgetWidgetDialog`: parent `@android:style/Theme.DeviceDefault.Light.Dialog` in `values`, and `@android:style/Theme.DeviceDefault.Dialog` in `values-night`.
- Kotlin: `CategoryDot.color(hex: String?, fallback: Int): Int`. Callers pass `context.getColor(R.color.budget_widget_muted)`.

- [ ] **Step 1: Write the failing tests**

`tests/platform/widgetColors.test.ts` parses the files with regexes over `fs` text (`<color name="(\w+)">(#\w+)</color>`):
- `day colours are today's`: `values/colors.xml` parses to exactly the light map above.
- `night colours are the dark palette`: `values-night/colors.xml` parses to exactly the dark map above, with the same key set.
- `no colour literals in widget resources`: every file under `res/layout`, `res/drawable`, `res/color` and `res/values*/budget_widgets_styles.xml` matches `/#[0-9A-Fa-f]{3,8}\b/` nowhere. The one exempt file is `res/drawable/budget_widget_notification.xml` (a notification small icon must be white; the system tints it).
- `no colour literals in Kotlin`: the `.kt` files under `java/app/budget/widgets` (not `core/`) contain no `/0x[Ff]{2}[0-9A-Fa-f]{6}/`. `Color.parseColor` appears only in `CategoryDot.kt`.
- `dialog style has a night variant`: both `values/budget_widgets_styles.xml` and `values-night/budget_widgets_styles.xml` contain `<style name="BudgetWidgetDialog" parent=...>` with the parents above.

`tests/platform/widgetsPlugin.test.ts`, new test:
- `widget dialogs use the day/night dialog style`: the three activities from `plugin.addComponents(manifest())` all have `'android:theme': '@style/BudgetWidgetDialog'`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest tests/platform/widgetColors.test.ts tests/platform/widgetsPlugin.test.ts`
Expected: FAIL. `colors.xml` is missing and the literal scans list the current hex values.

- [ ] **Step 3: Implement**

- Write both `colors.xml` files.
- Replace each literal with `@color/…`, following today's mapping:
  - `#FFFFFF` backgrounds → surface.
  - `#15171A` → ink. `#5D6470` → muted. `#F0EEE8` → chip. `#ECEAE4` → line. `#1F7A4D` → accent. `#18603C` → accent_pressed.
  - `#FFFFFF` text on `bal_add`, and in `qa_save_text`, → on_accent. `qa_dot` → dot_base.
  - `qa_tab_selected` → ink. `#00000000` in `qa_key` → `@android:color/transparent`.
- Add `BudgetWidgetDialog` to `values/budget_widgets_styles.xml` and create `values-night/budget_widgets_styles.xml` holding only that style.
- `QuickAddRenderer.kt`:
  - Delete `INK`/`MUTED`/`WHITE`. In `full()`, read `context.getColor(R.color.budget_widget_ink|muted|on_ink|on_accent)`.
  - Selected tab text → on_ink. Unselected tab → muted. Selected chip text and dot filter → on_accent. Unselected chip text → ink.
- `CategoryDot.kt`: drop `FALLBACK` and take a `fallback` parameter. Update the callers in `QuickAddRenderer` and `PickerActivity`.
- Plugin: the three `'android:theme'` values become `'@style/BudgetWidgetDialog'`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx jest tests/platform && npx jest`
Expected: all PASS. There is no local Gradle; EAS compiles the Kotlin, so the next `eas build` is the compile check. Note this in the PR.

- [ ] **Step 5: Commit**

```bash
git add modules/budget-widgets tests/platform
git commit -m "Widgets: colours in resources with values-night dark palette; day/night dialogs"
```

---

### Task 4: Playwright dark-mode run with screenshots

**Files:**
- Create: `tests/e2e/dark-mode.spec.ts`

**Interfaces:**
- Consumes: the `appearance` localStorage key (Task 1), the radios on the Appearance screen and the "Appearance" More row (Task 2), the `offline`/`onboard` helpers in `tests/e2e/helpers.ts`, and the `body` background set by `useSystemChrome` (Task 2).

Both tests start with `test.skip(info.project.name !== 'phone-390')`. Each collects `pageerror` and ends with `expect(errors).toEqual([])`. Screenshots go to `info.outputPath(...)` with `fullPage: true`, as in `reports.spec.ts`.

- [ ] **Step 1: Write the test**

`dark choice: Plan, a sheet and Reports render dark; switching to Light reloads light`:
1. Run `offline`, then `goto('/')`, `page.evaluate(() => localStorage.setItem('appearance', 'dark'))` and `page.reload()`.
2. `expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))` is `'rgb(17, 18, 20)'`. Then call `onboard(page)`.
3. Screenshot `plan-dark.png`.
4. Click the `Ready to Assign, IQD 0` button. Expect `getByTestId('wmm-rta')` to be visible. Screenshot `sheet-dark.png`. Close it with `getByLabel('Close sheet').click({ position: { x: 5, y: 5 } })`.
5. Click the `Reports` tab. Expect `getByTestId('spending-total')` to be visible. Screenshot `reports-dark.png`.
6. Click the `More` tab, then the `/^Appearance/` button. `getByRole('radio', { name: 'Dark' })` is checked.
7. Click `Light`. `expect(page).toHaveURL(/\/onboarding/)`, because the fake repo is empty after the reload. The body background polls to `'rgb(246, 245, 241)'`.

`system choice follows the browser's dark preference`:
- Inside a `test.describe` with `test.use({ colorScheme: 'dark' })`. No stored choice.
- After `goto('/')`, the body background is `'rgb(17, 18, 20)'`. Screenshot `onboarding-system-dark.png`.

- [ ] **Step 2: Run it**

Run: `npx playwright test tests/e2e/dark-mode.spec.ts --project=phone-390 --trace off`
Expected: 2 passed. Open the screenshots under `test-results/` and check by eye that no white panels or unreadable text remain. Fix any hard-coded colour you find through a token in Task 2's files, keeping the light value unchanged.

- [ ] **Step 3: Run the whole web suite and jest**

Run: `npx playwright test --trace off && npx jest && npm run typecheck`
Expected: all existing specs pass unmodified in both projects (light by default). The dark tests are skipped on desktop-1280.

- [ ] **Step 4: Commit**

```bash
git add tests/e2e/dark-mode.spec.ts
git commit -m "Web smoke: dark-mode run with screenshots"
```
