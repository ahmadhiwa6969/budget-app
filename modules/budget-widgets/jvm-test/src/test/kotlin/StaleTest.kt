import app.budget.widgets.core.Stale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class StaleTest {
  private val written = "2026-12-11T00:00:00.000Z"
  private val t0 = java.time.Instant.parse(written).toEpochMilli()
  private val h = 3_600_000L

  @Test fun freshWithinSixHours() {
    assertNull(Stale.hoursAgo(written, t0 + 6 * h))
    assertNull(Stale.hoursAgo(written, t0))
  }

  @Test fun staleAfterSixHoursFloors() {
    assertEquals(6, Stale.hoursAgo(written, t0 + 6 * h + 1))
    assertEquals(7, Stale.hoursAgo(written, t0 + 7 * h + 59 * 60_000))
    assertEquals(50, Stale.hoursAgo(written, t0 + 50 * h))
  }

  @Test fun badInputIsNull() {
    assertNull(Stale.hoursAgo(null, t0))
    assertNull(Stale.hoursAgo("nope", t0))
    assertNull(Stale.hoursAgo(written, t0 - h))
  }

  @Test fun label() = assertEquals("updated 7h ago", Stale.label(7))
}
