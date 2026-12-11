import app.budget.widgets.core.Uuid7
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class Uuid7Test {
  private val shape = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

  @Test
  fun `version nibble is 7 and variant bits are 10`() {
    repeat(200) {
      val id = Uuid7.generate()
      assertTrue(shape.matches(id), id)
      assertEquals('7', id[14])
      assertTrue(id[19] in "89ab", id)
    }
  }

  @Test
  fun `carries the millisecond timestamp in the first 48 bits`() {
    val id = Uuid7(clock = { 0x0189_ABCD_EF01L }).next()
    assertTrue(id.startsWith("0189abcd-ef01-7"), id)
  }

  @Test
  fun `monotonic across 1000 calls in the same millisecond`() {
    val gen = Uuid7(clock = { 1_765_400_000_000L })
    val ids = List(1000) { gen.next() }
    assertEquals(ids.sorted(), ids)
    assertEquals(1000, ids.toSet().size)
    ids.forEach { assertTrue(shape.matches(it), it) }
  }

  @Test
  fun `monotonic when the clock steps back`() {
    var now = 1_765_400_000_500L
    val gen = Uuid7(clock = { now })
    val a = gen.next()
    now -= 400
    val b = gen.next()
    assertTrue(b > a, "$a then $b")
  }
}
