package app.budget.widgets.core

/**
 * How a widget writes an amount in the room it has. An amount without some of its digits is another amount: so the text gets smaller,
 * below [least] the currency code goes, and if that isn't enough it gets as small as it must. Widths are those at the full [size].
 */
class AmountFit(private val size: Float, private val least: Float, private val width: (String) -> Float) {
  class Amount(val text: String, val size: Float)

  class Row(val picks: ChipFit.Picks, val amount: Amount)

  fun amount(text: String, room: Float): Amount {
    val whole = if (atLeast(text) <= room) text else text.replaceFirst(CODE, "")
    return Amount(whole, ChipFit.oneLine(size, width(whole), room))
  }

  private fun atLeast(text: String) = width(text) * least / size

  /** The [picks] and the amount side by side in [room]: the picks leave the whole amount its room, and [usual] also to a short one. */
  fun row(
    text: String,
    room: Float,
    usual: Float,
    picks: List<ChipFit.Pick>,
    around: Float,
    leastPick: Float,
    pickWidth: (String) -> Float,
  ): Row {
    val shown = ChipFit.picks(picks, room - maxOf(usual, atLeast(text)), around, leastPick, pickWidth)
    val taken = shown.texts.map { pickWidth(it) * shown.scale + around }.sum()
    return Row(shown, amount(text, room - taken))
  }

  private companion object {
    val CODE = Regex("[A-Z]{3}\\s")
  }
}
