package app.budget.widgets.core

/**
 * The widget keypad: the same rules as the app's src/domain/keypad.ts (tested against vectors generated
 * from it). Digit handling and display grouping only, no money math. Pure Kotlin, no Android imports.
 */
object Keypad {
  const val BACK = "back"
  const val CLEAR = "clear"
  const val DOT = "."
  const val TRIPLE_ZERO = "000"
  private const val MAX_INT_DIGITS = 12

  private fun pushDigit(digits: String, d: Char, decimals: Int): String {
    val dot = digits.indexOf('.')
    if (dot >= 0) return if (digits.length - dot - 1 >= decimals) digits else digits + d
    if (digits == "0") return d.toString() // replace the leading zero
    if (digits.length >= MAX_INT_DIGITS) return digits
    return digits + d
  }

  /** Applies one key ("0".."9", "000", ".", [BACK], [CLEAR]) for a currency with [decimals] decimals. */
  fun applyKey(digits: String, key: String, decimals: Int): String = when (key) {
    BACK -> digits.dropLast(1)
    CLEAR -> ""
    DOT -> if (decimals == 0 || digits.contains('.')) digits else digits + (if (digits.isEmpty()) "0." else ".")
    TRIPLE_ZERO -> if (digits.isEmpty() || digits == "0") digits else (1..3).fold(digits) { d, _ -> pushDigit(d, '0', decimals) }
    else -> if (key.length == 1 && key[0] in '0'..'9') pushDigit(digits, key[0], decimals) else digits
  }

  /** The typed amount in minor units; 0 when empty or not a valid amount (as keypadToMinor). */
  fun toMinor(digits: String, decimals: Int): Long {
    val m = Regex("^(\\d*)(?:\\.(\\d*))?$").matchEntire(digits) ?: return 0
    val int = m.groupValues[1]
    val frac = m.groupValues[2]
    if ((int.isEmpty() && frac.isEmpty()) || frac.length > decimals) return 0
    return (int.ifEmpty { "0" } + frac.padEnd(decimals, '0')).toLongOrNull() ?: 0
  }

  /** Keeps at most [decimals] fraction digits (none, and no '.', when the currency has no decimals). */
  fun fit(digits: String, decimals: Int): String {
    val dot = digits.indexOf('.')
    if (dot < 0) return digits
    return if (decimals == 0) digits.substring(0, dot) else digits.take(dot + 1 + decimals)
  }

  /** Display text for typed digits: thousands commas in the integer part ("1250.50" -> "1,250.50"). */
  fun group(digits: String): String {
    if (digits.isEmpty()) return "0"
    val dot = digits.indexOf('.')
    val int = if (dot < 0) digits else digits.substring(0, dot)
    val rest = if (dot < 0) "" else digits.substring(dot)
    val grouped = int.reversed().chunked(3).joinToString(",").reversed()
    return grouped.ifEmpty { "0" } + rest
  }
}
