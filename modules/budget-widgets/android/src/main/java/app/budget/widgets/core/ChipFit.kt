package app.budget.widgets.core

/** What the quick add widget's chips say. A name never breaks inside a word: there is room for it, or it ends in dots. */
object ChipFit {
  const val MAX = 4
  private const val MIN = 2

  /** One word on one line, more on two, broken where that is narrowest. */
  fun lines(name: String, width: (String) -> Float): String {
    val words = name.trim().split(Regex("\\s+"))
    return (1 until words.size)
      .map { words.take(it).joinToString(" ") to words.drop(it).joinToString(" ") }
      .minByOrNull { (first, second) -> maxOf(width(first), width(second)) }
      ?.let { (first, second) -> "$first\n$second" } ?: words[0]
  }

  /**
   * The categories side by side in [room], with their texts: as many as show their names whole, but at least two. [around] is what a
   * chip needs beside its text. The [picked] one is always among them, first if it wouldn't be otherwise.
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
    val longest = room / MIN - around
    var left = room
    return ids.take(MAX)
      .map { id -> id to lines(name(id), width).lines().joinToString("\n") { shorten(it, longest, width) } }
      .filterIndexed { i, (_, text) ->
        left -= text.lines().maxOf(width) + around
        i < MIN || left >= 0 // once below 0 it stays there
      }
  }

  private fun shorten(line: String, longest: Float, width: (String) -> Float): String {
    if (width(line) <= longest) return line
    var kept = line
    while (kept.isNotEmpty() && width("$kept…") > longest) kept = kept.dropLast(if (kept.last().isLowSurrogate()) 2 else 1)
    return "${kept.trimEnd()}…"
  }
}
