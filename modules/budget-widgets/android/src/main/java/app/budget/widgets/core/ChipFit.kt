package app.budget.widgets.core

/** What the quick add widget's chips say. A name never breaks inside a word: there is room for it, or it ends in dots. */
object ChipFit {
  const val MAX = 4
  private const val MIN = 2
  private const val ARROW = " ›"

  /** The size of the text: large text grows only as far as two lines, each [line] high at [size], fit into [height]. */
  fun textSize(size: Float, line: Float, height: Float): Float = if (2 * line <= height) size else size * height / (2 * line)

  /** The size of names on one line each, when the [widest] of them, measured at [size], has [room]. */
  fun oneLine(size: Float, widest: Float, room: Float): Float = if (widest <= room) size else size * room / widest

  /** A choice beside the amount, like the account; [extra] is said only where there is room. */
  class Pick(val name: String, val extra: String = "")

  /**
   * The texts of the [picks] side by side in [room], where [around] is what each needs beside its text. Without room for all, the extras
   * go; then the longest names end in dots, and a short one stays whole.
   */
  fun picks(picks: List<Pick>, room: Float, around: Float, width: (String) -> Float): List<String> {
    val full = picks.map { it.name + it.extra + ARROW }
    if (full.sumOf { (width(it) + around).toDouble() } <= room) return full
    val texts = arrayOfNulls<String>(picks.size)
    var left = room
    picks.indices.sortedBy { width(picks[it].name) }.forEachIndexed { done, i ->
      val share = left / (picks.size - done)
      texts[i] = shorten(picks[i].name, share - around - width(ARROW), width) + ARROW
      left -= width(texts[i]!!) + around
    }
    return texts.map { it!! }
  }

  /** One word on one line, more on two, broken where that is narrowest. */
  fun lines(name: String, width: (String) -> Float): String {
    val words = name.trim().split(Regex("\\s+"))
    return (1 until words.size)
      .map { words.take(it).joinToString(" ") to words.drop(it).joinToString(" ") }
      .minByOrNull { (first, second) -> maxOf(width(first), width(second)) }
      ?.let { (first, second) -> "$first\n$second" } ?: words[0]
  }

  /**
   * The categories side by side in [room], with their texts: as many as show their names whole, but at least two, and of these a long one
   * gets what a short one leaves. [around] is what a chip needs beside its text. The [picked] one is always among them, first if it
   * wouldn't be otherwise.
   */
  fun fit(
    ids: List<String>,
    picked: String?,
    room: Float,
    around: Float,
    name: (String) -> String,
    width: (String) -> Float,
  ): List<Pair<String, String>> {
    val shown = row(ids, room, around, name, width)
    if (picked == null || shown.any { it.first == picked }) return shown
    return row(listOf(picked) + (ids - picked), room, around, name, width)
  }

  private fun row(ids: List<String>, room: Float, around: Float, name: (String) -> String, width: (String) -> Float): List<Pair<String, String>> {
    val whole = ids.take(MAX).map { it to lines(name(it), width) }
    val widths = whole.map { (_, text) -> text.lines().maxOf(width) + around }
    val always = minOf(MIN, whole.size)
    val half = room / MIN
    var left = room
    return whole
      .mapIndexed { i, (id, text) ->
        if (i >= always) return@mapIndexed id to text
        val longest = if (always == 1) room else maxOf(half, room - widths[1 - i])
        id to text.lines().joinToString("\n") { shorten(it, longest - around, width) }
      }
      .filterIndexed { i, _ ->
        left -= widths[i]
        i < always || left >= 0 // once below 0 it stays there
      }
  }

  private fun shorten(line: String, longest: Float, width: (String) -> Float): String {
    if (width(line) <= longest) return line
    var kept = line
    while (kept.isNotEmpty() && width("$kept…") > longest) kept = kept.dropLast(if (kept.last().isLowSurrogate()) 2 else 1)
    return "${kept.trimEnd()}…"
  }
}
