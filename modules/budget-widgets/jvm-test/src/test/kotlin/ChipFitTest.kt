import app.budget.widgets.core.ChipFit
import kotlin.test.Test
import kotlin.test.assertEquals

class ChipFitTest {
  /** Every letter is 1 wide. */
  private val width = { s: String -> s.length.toFloat() }
  private val names = mapOf("r" to "Rent", "g" to "Generator", "n" to "National electricity", "w" to "Water", "i" to "Internet")

  private fun fit(ids: String, picked: String?, room: Float) =
    ChipFit.fit(ids.map { it.toString() }, picked, room, 4f, { names.getValue(it) }, width).map { (id, text) -> id to text }

  @Test fun oneWordStaysOnOneLine() = assertEquals("Generator", ChipFit.lines("Generator", width))

  @Test fun moreWordsBreakBetweenThemWhereItIsNarrowest() {
    assertEquals("National\nelectricity", ChipFit.lines("National electricity", width))
    assertEquals("Eating out\nwith friends", ChipFit.lines("Eating out  with friends", width))
    assertEquals("Got paid\nback", ChipFit.lines("Got paid back", width))
  }

  @Test fun asManyAsFitWhole() {
    val all = listOf("r" to "Rent", "g" to "Generator", "n" to "National\nelectricity", "w" to "Water")
    assertEquals(all, fit("rgnw", null, 45f)) // 4 + 9 + 11 + 5, and 4 beside each
    assertEquals(all.take(3), fit("rgnw", null, 44f))
  }

  @Test fun neverMoreThanFour() = assertEquals(4, fit("rgnwi", null, 1000f).size)

  @Test fun atLeastTwoAndWhatIsTooLongForThatEndsInDots() =
    assertEquals(listOf("g" to "Gene…", "n" to "Nati…\nelec…"), fit("gnw", null, 18f))

  @Test fun aLongNameTakesWhatItsShortNeighbourLeaves() {
    assertEquals(listOf("r" to "Rent", "g" to "Generator"), fit("rg", null, 21f)) // 4 + 9, and 4 beside each
    assertEquals(listOf("g" to "Generator", "r" to "Rent"), fit("gr", null, 21f))
    assertEquals(listOf("r" to "Rent", "g" to "Generat…"), fit("rgi", null, 20f))
    assertEquals(listOf("g" to "Generator"), fit("g", null, 13f)) // alone
  }

  @Test fun twoLinesFitTheRowAtAnyTextSize() {
    assertEquals(11f, ChipFit.textSize(11f, 14f, 30f)) // 2 x 14 is less than 30
    assertEquals(15f, ChipFit.textSize(22f, 22f, 30f)) // each line can be 15 high
  }

  @Test fun lettersHigherOrLowerThanTheLineGetRoom() {
    assertEquals(0f, ChipFit.beyond(10f, 3f, listOf(8f to 2f, 10f to 3f)))
    assertEquals(2f, ChipFit.beyond(10f, 3f, listOf(8f to 2f, 9f to 5f))) // a tail
    assertEquals(1f, ChipFit.beyond(10f, 3f, listOf(11f to 3f))) // a hat
    assertEquals(0f, ChipFit.beyond(10f, 3f, emptyList()))
  }

  @Test fun theChosenOneIsAlwaysThere() {
    assertEquals(listOf("r", "g", "n"), fit("rgnw", "g", 44f).map { it.first }) // it shows: nothing moves
    assertEquals(listOf("w", "r", "g"), fit("rgnw", "w", 40f).map { it.first })
    assertEquals(listOf("i", "r", "g"), fit("rgnw", "i", 40f).map { it.first }) // picked from the list, not one of the usual ones
  }

  @Test fun fewOrNone() {
    assertEquals(emptyList(), fit("", null, 40f))
    assertEquals(listOf("r" to "Rent"), fit("r", null, 40f))
    assertEquals(listOf("g" to "…"), fit("g", null, 2f))
  }

  @Test
  fun oneLineIsAsLargeAsTheLongestNameAllows() {
    assertEquals(13f, ChipFit.oneLine(13f, widest = 50f, room = 60f))
    assertEquals(10f, ChipFit.oneLine(13f, widest = 78f, room = 60f), 0.01f)
  }

  @Test
  fun thePicksLeaveTheAmountItsRoom() {
    val card = ChipFit.Pick("Qi Card", " · IQD")
    val person = ChipFit.Pick("Person")
    // One unit a letter, and 2 around each.
    fun shown(room: Int, least: Float, vararg picks: ChipFit.Pick) =
      ChipFit.picks(picks.toList(), room.toFloat(), 2f, least) { it.length.toFloat() }.let { it.scale to it.texts }
    assertEquals(1f to listOf("Person ›", "Qi Card · IQD ›"), shown(27, 0.5f, person, card))
    // The currency also stands before the amount, so it goes first.
    assertEquals(1f to listOf("Person ›", "Qi Card ›"), shown(26, 0.5f, person, card))
    // Then the text gets smaller, then the arrows go: 17 letters with them, 13 without.
    assertEquals(9f / 17 to listOf("Person ›", "Qi Card ›"), shown(13, 0.5f, person, card))
    assertEquals(listOf("Person", "Qi Card"), shown(17, 0.9f, person, card).second)
    // At last the longest names end in dots, not the short ones.
    assertEquals(1f to listOf("Ali", "Qi C…", "Elec…"), shown(19, 1f, ChipFit.Pick("Ali"), card, ChipFit.Pick("Electricity")))
  }
}
