import app.budget.widgets.core.CategoryGroups
import app.budget.widgets.core.SnapCategory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CategoryGroupsTest {
  private val rta = SnapCategory("rta", "Ready to Assign", "Hidden", "rta")
  private val food = SnapCategory("food", "Food", "Everyday", null, color = "#AA0000")
  private val taxi = SnapCategory("taxi", "Taxi", "Everyday", null, color = "#00AA00")
  private val out = SnapCategory("out", "Eating out", "Fun", null, color = "#0000AA")
  private val games = SnapCategory("games", "Games", "Fun", null)
  private val rent = SnapCategory("rent", "Rent", "Bills", null, color = "#123456")
  private val gifts = SnapCategory("gifts", "Gifts", "Everyday", null)

  @Test
  fun `groups in first-appearance order with counts and the first category's colour`() {
    val t = CategoryGroups.build(listOf(food, out, taxi, rent, games, gifts), null)
    assertFalse(t.flat)
    assertNull(t.rta)
    assertEquals(listOf("Everyday", "Fun", "Bills"), t.groups.map { it.name })
    assertEquals(listOf(3, 2, 1), t.groups.map { it.count })
    assertEquals(listOf("#AA0000", "#0000AA", "#123456"), t.groups.map { it.color })
    assertEquals(listOf(food, taxi, gifts), t.groups[0].categories)
    assertEquals(listOf("Everyday", "Fun", "Bills"), t.groups.map { it.label })
    assertTrue(t.groups.none { it.checked })
  }

  @Test
  fun `the group holding the selection is checked and names it`() {
    val t = CategoryGroups.build(listOf(food, out, taxi, games), "out")
    val fun_ = t.groups.single { it.name == "Fun" }
    assertTrue(fun_.checked)
    assertEquals(out, fun_.selected)
    assertEquals("Fun · Eating out", fun_.label)
    assertFalse(t.groups.single { it.name == "Everyday" }.checked)
    assertEquals(1, t.groups.indexOfFirst { it.checked })
    assertEquals(1, t.selectedGroupIndex)
  }

  @Test
  fun `a selection that is not among the choices checks nothing`() {
    val t = CategoryGroups.build(listOf(food, out), "nope")
    assertTrue(t.groups.none { it.checked })
    assertEquals(-1, t.selectedGroupIndex)
  }

  @Test
  fun `Ready to Assign is its own top-level row, not a group`() {
    val t = CategoryGroups.build(listOf(rta, food, out), "rta")
    assertEquals(rta, t.rta)
    assertTrue(t.rtaChecked)
    assertEquals(listOf("Everyday", "Fun"), t.groups.map { it.name })
    assertTrue(t.groups.none { it.checked })
    assertFalse(CategoryGroups.build(listOf(rta, food, out), "food").rtaChecked)
  }

  @Test
  fun `a single group skips level one and lists its categories directly`() {
    val t = CategoryGroups.build(listOf(food, taxi), "taxi")
    assertTrue(t.flat)
    assertEquals(listOf(food, taxi), t.flatChoices)
  }

  @Test
  fun `a single group with Ready to Assign stays flat and keeps Ready to Assign first`() {
    val t = CategoryGroups.build(listOf(food, rta, taxi), null)
    assertTrue(t.flat)
    assertEquals(listOf(rta, food, taxi), t.flatChoices)
  }

  @Test
  fun `no choices is flat and empty`() {
    val t = CategoryGroups.build(emptyList(), null)
    assertTrue(t.flat)
    assertEquals(emptyList(), t.flatChoices)
  }
}
