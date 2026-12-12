# Stage 3a — Category Looks, Grouped Picker, Set Balance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every category gets an icon in a coloured circle, picking goes through group tiles, Plan groups fold, and accounts get a direct "Set balance".

**Architecture:**
- **Looks.** A pure name → look table fills the existing `icon`/`color` columns when categories are created, and through an idempotent backfill on load. A shared `CategoryBadge` renders the look everywhere.
- **Picker.** The picker becomes two-level: a most-used row, then group tiles, then that group's categories.
- **Set balance.** A new rate-services call writes one `adjustment` transaction in the chosen category.

**Tech Stack:** Existing app: Expo SDK 58, RN 0.88, TypeScript, Drizzle/expo-sqlite, Supabase, Jest + RNTL 14, the Kotlin widget module (Task 5 only), EAS Build.

**Spec:** `docs/superpowers/specs/2026-12-12-categories-look-and-set-balance-design.md`

## Global Constraints

- Stage 1 and 2a constraints still bind:
  - integer minor units; U+2212 minus; `IQD 350,000` / `$420.00`;
  - UUIDv7 ids; local `YYYY-MM-DD` dates;
  - Paper colours (bg `#F6F5F1`, surface `#FFFFFF`, ink `#15171A`, muted `#5D6470`, line `#ECEAE4`, chip `#F0EEE8`, accent `#1F7A4D`);
  - Inter; touch targets ≥ 44×44;
  - no secrets in files; `EXPO_PUBLIC_FAKE_REPO` never in release config.
- Icons are **Feather** names from `CATEGORY_ICONS` (`src/features/categories/icons.ts`). Colours come from `theme.categoryColors`. The badge is a filled circle in the category colour with a white icon: 32 in lists, 44 in tiles.
- The backfill only writes rows whose `icon` is null or whose `color` is null. A user-chosen value is never overwritten.
- Budget invariant: Σ on-budget IQD = RTA + Σ available, and it holds after every Set balance.
- No schema or migration change, on SQLite or on Supabase.
- Copy, verbatim from the spec:
  - "Set balance"
  - "Balance adjustment"
  - "Take it from" (actual < current)
  - "Put it in" (actual > current)
  - Default category **Ready to Assign**

## Review Focus

1. **A user who already changed a category's icon or colour.** Backfill leaves it untouched, including a category with only a colour set (just the icon gets filled). → Task 1 test.
2. **Set balance on a USD account or an "I owe" account.** USD uses the effective rate, and amount_iqd is consistent. "I owe" has a null category and doesn't touch RTA. A missing USD rate gives a visible error. → Task 4 tests.
3. **Set balance to the same amount.** Save is disabled and nothing is written. → Task 4 test.
4. **A group with no visible categories, or a folded group that holds an overspent category.** Empty groups don't appear as tiles. A folded overspent group still shows its total in the overspent colour, and the Overspent filter unfolds or ignores folding. → Tasks 2 and 3 tests.
5. **Category deleted or hidden while it is in the most-used row.** It doesn't appear. → Task 3 test.

---

### Task 1: Default looks + backfill + CategoryBadge

**Files:**
- Create: `src/domain/categoryLooks.ts`, `src/ui/components/CategoryBadge.tsx` (and export it from `src/ui/components/index.ts`)
- Modify: `src/data/categoryServices.ts` (apply looks when creating starter, system and user categories that have no explicit look; add `fillMissingLooks()`)
- Modify: `src/features/data.tsx` (call `fillMissingLooks()` once on load, after the existing seed repair; failures logged, not thrown)
- Modify: `src/features/categories/CategoryIcon.tsx` usages in `CategoryListScreen` → `CategoryBadge`
- Test: `tests/domain/categoryLooks.test.ts`, extend `tests/data/categoryServices.test.ts`

**Interfaces:**
- Produces: `defaultLook(name: string, groupName: string | null): { icon: CategoryIconName; color: string }`
  - Every `STARTER_CATEGORIES` name and every `SYSTEM_CATEGORIES` name maps to a deliberate icon.
  - Unknown names fall back to a per-group icon, else `'tag'`. `'tag'` is added to `CATEGORY_ICONS` if it's missing.
  - The colour is chosen per group so that categories in one group share a colour family.
  - Fully deterministic.
- Produces: `fillMissingLooks(): Promise<number>` on category services (returns the rows updated).
- Produces: `<CategoryBadge icon={string|null} color={string|null} size={32|44} name={string} />`. A null icon or colour renders the `defaultLook` fallback, so a not-yet-backfilled row still looks right.

- [ ] **Step 1: Failing tests:**
  - `every starter and system category gets a non-fallback icon`
  - `unknown name → group fallback; unknown group → 'tag'`
  - `deterministic`
  - `fillMissingLooks fills only null icon/colour fields and returns the count; second run returns 0; a category with a user colour keeps it and gets an icon`
  - `new starter categories are created with looks`
- [ ] **Step 2: Run** `npx jest tests/domain/categoryLooks.test.ts tests/data/categoryServices.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command, then `npx jest && npx tsc --noEmit`. Expected: PASS, clean.
- [ ] **Step 5: Commit** `feat(categories): default icons and colours, backfill, CategoryBadge`

---

### Task 2: Badges in lists + collapsible Plan groups

**Files:**
- Modify: `src/features/plan/CategoryRow.tsx`, `src/features/plan/PlanScreen.tsx`, `src/features/accounts/RegisterRow.tsx`
- Create: `src/features/plan/useFoldedGroups.ts` (a set of group ids stored with the same device storage the TipStore uses, key `plan.folded`; web uses the same mechanism)
- Test: extend `tests/features/plan.test.tsx`, `tests/features/accounts.test.tsx`

**Behaviour:**
- Plan category rows and register rows (normal and split rows that carry a category) show a 32 badge left of the name.
- Tapping a Plan group heading folds or unfolds it.
  - A folded heading shows `▸`, the group name and the group's Σ available. The total is coloured with the overspent colour when it is below 0.
  - An unfolded heading shows `▾`. The first heading keeps its "AVAILABLE" column label.
- Folding persists across restarts.
- While a filter (Underfunded or Overspent) or search is active, folding is ignored and all matching rows show.

- [ ] **Step 1: Failing tests:**
  - `category rows render a badge with the category's icon`
  - `tapping a group heading hides its rows and shows the group total; tapping again shows them`
  - `folded state survives remount`
  - `Overspent filter shows rows of a folded group`
  - `register row shows the category badge`
- [ ] **Step 2: Run** `npx jest tests/features/plan.test.tsx tests/features/accounts.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command, then `npx jest && npx tsc --noEmit && npx playwright test --trace off`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(plan): category badges and collapsible groups`

---

### Task 3: Two-level category picker

**Files:**
- Modify: `src/features/transactions/CategoryPicker.tsx` (all current callers keep their props)
- Create: `src/features/transactions/mostUsedCategories.ts`. Move the 60-day ranking here from `src/features/widgets/snapshot.ts` and import it in both places, so the logic isn't duplicated.
- Test: `tests/features/transactions/categoryPicker.test.tsx`, plus the existing widget snapshot tests still passing

**Behaviour:**
- First view:
  - **Most used:** up to 4 badges with names, from the same ranking as the widget expense chips, excluding deleted and hidden categories. Tapping one picks it.
  - Then **group tiles** in a 3-column grid: a 44 badge with the group's first category's look and the group name. Only groups with ≥1 pickable category appear.
  - When the caller allows Ready to Assign (income and set balance), a "Ready to Assign" tile comes first.
- Tapping a tile shows `‹ <Group>` and that group's categories as rows (32 badge, name, available). `‹` goes back.
- When search text is typed, results are a flat filtered list, as today.

- [ ] **Step 1: Failing tests:**
  - `shows most-used row and group tiles`
  - `tapping a tile lists only that group's categories; back returns`
  - `empty groups have no tile`
  - `hidden/deleted category never in most-used`
  - `search shows a flat list`
  - `existing callers (expense, income, split) still pick correctly`
- [ ] **Step 2: Run** `npx jest tests/features/transactions`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx jest && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(transactions): grouped category picker with most-used row`

---

### Task 4: Set balance

**Files:**
- Create: `src/domain/setBalance.ts`, `src/features/accounts/SetBalanceSheet.tsx`
- Modify: `src/data/rateServices.ts` (add `setBalance`), `src/features/accounts/RegisterScreen.tsx` (✎ next to the balance opens the sheet)
- Test: `tests/domain/setBalance.test.ts`, extend `tests/data/rateServices.test.ts` (or wherever `reconcileAccount` is tested), `tests/features/accounts.test.tsx`

**Interfaces:**
- `balanceAdjustment(account: Account, transactions: Transaction[], actualMinor: number, date: string, rateMilli: number, categoryId: string | null): RevaluationRow | null`. It returns the same row shape as `reconcile`'s adjustment, with:
  - name `'Balance adjustment'`, kind `'adjustment'`, cleared `'cleared'`;
  - amount = actual − working balance, where the working balance is Σ amount of all non-deleted rows of the account, `revaluation` rows excluded the way `reconcile` excludes them;
  - category = `categoryId` for on-budget accounts, null for liability accounts;
  - null when the difference is 0.
- `rateServices.setBalance(accountId: string, actualMinor: number, categoryId: string | null, date: string): Promise<Transaction | null>`. `categoryId` null means Ready to Assign for on-budget accounts. It never changes other rows' `cleared` state.

**Sheet:**
- Title "Set balance"; the current balance; a keypad amount using the app's existing Keypad rules.
- The difference, with U+2212 when it is negative.
- A category row: "Take it from" when the difference is < 0, "Put it in" when it is > 0. It defaults to Ready to Assign and opens the Task 3 picker with Ready to Assign allowed. It is hidden for liability accounts.
- Save is disabled when the difference is 0.

- [ ] **Step 1: Failing tests:**
  - `lower actual → negative adjustment in the chosen category; RTA unchanged when a category is chosen`
  - `default category is RTA`
  - `higher actual → positive adjustment`
  - `same amount → null / nothing written`
  - `USD account uses effective rate; missing rate throws "No exchange rate for USD"`
  - `liability account → null category, budget unaffected`
  - `invariant Σ on-budget IQD = RTA + Σ available holds after setBalance`
  - `other rows' cleared state unchanged`
  - `sheet: Save disabled at zero difference; label switches Take it from / Put it in; saves through the service`
- [ ] **Step 2: Run** `npx jest tests/domain/setBalance.test.ts tests/data tests/features/accounts.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx jest && npx tsc --noEmit && npx playwright test --trace off`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): set balance with a category for the difference`

---

### Task 5: Looks on the widget

**Files:**
- Modify: `src/features/widgets/types.ts` + `snapshot.ts` (categories gain `icon: string | null; color: string`, with the colour resolved through `defaultLook` when null)
- Modify: the Kotlin Quick add renderer, picker and layouts in `modules/budget-widgets/android/...`. Chips and picker rows show a coloured dot (a tinted circle drawable) before the name.
- Test: extend `tests/features/widgets/snapshot.test.ts`; Kotlin parse change covered by existing JVM tests if the parser is in `core/` (add a case)

- [ ] **Step 1: Failing test:** `snapshot categories carry icon and resolved colour`.
- [ ] **Step 2: Implement** the TS change, then the Kotlin rendering (tint a circle drawable with `setInt(id, "setColorFilter", color)` or `setColorStateList` where the API allows).
- [ ] **Step 3: Run** `npx jest && npx tsc --noEmit && /opt/gradle/bin/gradle -q -p modules/budget-widgets/jvm-test test`. Expected: PASS.
- [ ] **Step 4: Compile check:** `EXPO_TOKEN=proxy-injected EXPO_NO_TELEMETRY=1 eas build -p android --profile preview --non-interactive --no-wait`, then poll `eas build:view <id> --json` in ≤9-min calls. Expected: `FINISHED`. Record the APK URL.
- [ ] **Step 5: Commit** `feat(widgets): category colours on widget chips`
