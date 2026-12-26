import app.budget.widgets.core.AmountFit
import app.budget.widgets.core.ChipFit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class AmountFitTest {
  // A letter is as wide as half the size of the text.
  private val fit = AmountFit(size = 20f, least = 10f) { it.length * 10f }

  private fun shown(text: String, room: Float) = fit.amount(text, room).let { it.text to it.size }

  @Test
  fun anAmountGetsSmallerBeforeItLosesAnything() {
    assertEquals("IQD 487,500" to 20f, shown("IQD 487,500", 110f))
    assertEquals("IQD 487,500" to 10f, shown("IQD 487,500", 55f))
  }

  @Test
  fun theCodeGoesBeforeADigit() {
    assertEquals("487,500" to 20f * 54 / 70, shown("IQD 487,500", 54f))
    assertEquals("−487,500" to 20f * 54 / 80, shown("IQD −487,500", 54f))
    // A sign isn't a code, and nothing else can go.
    assertEquals("−$1,234.56" to 10f, shown("−$1,234.56", 50f))
  }

  @Test
  fun withoutRoomItIsAsSmallAsItMust() {
    assertEquals("12,250,000" to 8f, shown("IQD 12,250,000", 40f))
  }

  @Test
  fun thePicksLeaveALongAmountItsRoom() {
    val picks = listOf("Abdulrahman Mohammed", "Savings account", "Household repairs").map { ChipFit.Pick(it, " · IQD") }
    val around = 17f
    val room = 224f
    val longest = "IQD 999,999,999,999"
    val row = fit.row(longest, room, 70f, picks, around, 0.9f) { it.length * 6f }
    val taken = row.picks.texts.sumOf { (it.length * 6f * row.picks.scale + around).toDouble() }
    assertEquals(longest, row.amount.text)
    assertTrue(row.amount.size >= 10f, "${row.amount.size}")
    assertTrue(taken + longest.length * 10f * row.amount.size / 20f <= room + 0.01, "$taken for $longest")
  }

  @Test
  fun aShortAmountHasTheRoomThePicksLeave() {
    val row = fit.row("IQD 0", 224f, 70f, listOf(ChipFit.Pick("FIB")), 17f, 0.9f) { it.length * 6f }
    assertEquals(listOf("FIB ›"), row.picks.texts)
    assertEquals(20f, row.amount.size)
  }
}
