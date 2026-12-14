package app.budget.widgets

import android.graphics.Color

/** A category's stored colour as an Int; [fallback] (the muted widget colour) when it is missing or malformed. */
internal object CategoryDot {
  fun color(hex: String?, fallback: Int): Int =
    if (hex.isNullOrEmpty()) fallback else try { Color.parseColor(hex) } catch (e: IllegalArgumentException) { fallback }
}
