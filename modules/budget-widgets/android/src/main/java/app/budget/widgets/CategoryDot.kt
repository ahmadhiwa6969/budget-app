package app.budget.widgets

import android.graphics.Color

/** A category's stored colour as an Int; the muted Paper grey when it is missing or malformed. */
internal object CategoryDot {
  const val FALLBACK = 0xFF5D6470.toInt()

  fun color(hex: String?): Int =
    if (hex.isNullOrEmpty()) FALLBACK else try { Color.parseColor(hex) } catch (e: IllegalArgumentException) { FALLBACK }
}
