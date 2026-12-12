# Stage 3a — Distinguishable categories, grouped picking, Set balance: design

Status: approved by the user in chat, 2026-12-12 · Builds on: `2026-12-09-budget-app-design.md`, `2026-12-11-widgets-design.md`

## Intent

The user finds the category list hard to scan: every row is plain text in one long list (Plan
screenshot, 2026-12-11). They want what Money Lover gave them:
- each category recognisable at a glance, with an icon in a coloured circle;
- picking that goes through groups, not one long list: "when I press Fun it shows a bunch, and if I
  press Bills it shows the rest".

They also want to **set an account's balance directly** (for example, after counting wallet cash),
without the ceremony of Reconcile.

## Decided with the user

1. **Category looks.** Every category shows an icon in a coloured circle wherever it appears: Plan
   rows, transaction lists (register), the category picker, and the widget's category chips.
   - Existing and starter categories get a fitting icon and colour automatically, by name.
   - Unknown names get a tag-style fallback icon and a colour.
   - The user can change both on the category edit screen, which already has icon and colour pickers.
2. **Grouped picker.**
   - The category picker (add/edit transaction, set balance, and the widget's "→" picker) first
     shows **group tiles**. Tapping a tile shows that group's categories, and "‹" returns to the
     tiles.
   - A **most-used row** sits on top: the same 60-day ranking the widget chips use, up to 4.
3. **Collapsible Plan groups.**
   - Tapping a group heading on the Plan folds or unfolds it.
   - A folded heading shows the group's total Available.
   - Which groups are folded is remembered on the device.
4. **Set balance.**
   - A ✎ next to the account balance on the account screen opens "Set balance". It shows the actual
     amount (keypad), the difference, and "Take it from" / "Put it in" (a category, default **Ready
     to Assign**).
   - Save writes **one** transaction:
     - kind `adjustment`, name "Balance adjustment", amount = actual − current working balance;
     - the chosen category;
     - `cleared: 'cleared'`. It does **not** lock other transactions, which is the difference from
       Reconcile.
   - "I owe" (liability) accounts skip the category (null), as Reconcile does.
   - A difference of 0 → Save is disabled.
   - Foreign-currency accounts use the effective rate.

## Goals, non-goals, anti-goals

- **Goals:** scanning the Plan and picking a category feel like Money Lover; correcting a wallet
  balance takes under 10 seconds.
- **Non-goals:**
  - reports, forecasting and dark mode (later Stage 3 parts);
  - custom uploaded icons;
  - emoji icons;
  - reordering groups by drag.
- **Anti-goals:**
  - Set balance silently changing Ready to Assign when the user picked a category;
  - an adjustment that breaks the budget invariant (Σ on-budget IQD = RTA + Σ available);
  - icon backfill overwriting a look the user chose.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Reuse the existing `icon`/`color` columns and the Feather icon set. Defaults come from a name → look table, applied when categories are created, plus a one-time backfill of rows whose icon or colour is null. | No schema change, syncs as-is, and user choices are never overwritten. |
| B | Compute the look on the fly from the name and store nothing | Nothing to sync, but the user can't override it, and the web and the widget would each need the same table. |
| C | Emoji instead of Feather icons | Looks like Money Lover, but clashes with the Paper style and renders inconsistently across phones. |

One sensible way: A, Claude's call. The user approved the outcome, not the mechanism.

## Builder notes

- **Backfill.**
  - The backfill runs on budget load, where the existing seed repair runs. It is idempotent and
    writes only rows with a null icon or null colour, through the normal synced write.
  - System categories (RTA, Rate change) get a look too (they show in pickers and lists), but they
    stay hidden where they are hidden today.
- **Colours.** From `theme.categoryColors`. The circle is the category colour; the icon is white.
  Size: 32 in lists, 44 in picker tiles.
- **Widget.** The snapshot categories gain `color` and `icon`. Android widgets cannot draw Feather
  glyphs in RemoteViews without bundling the font. Builder's call: the chip shows a small coloured
  dot before the name. The Feather glyph is drawn only if it can be done by rendering the vector
  icon to a bitmap in Kotlin without new dependencies.
- **Set balance.** The working balance is the sum of all non-deleted rows of the account, matching
  what the account screen shows. Reuse the reconcile adjustment row shape. The category choice uses
  the new grouped picker.

## Left to the builder

- The exact name → icon/colour table (cover every starter category; group-based fallback).
- Tile layout and grid size.
- Where the folded-groups set is stored (the same device storage the tips use).
