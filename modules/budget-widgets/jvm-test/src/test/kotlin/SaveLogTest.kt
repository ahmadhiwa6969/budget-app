import app.budget.widgets.core.SaveEvent
import app.budget.widgets.core.SaveLog
import kotlin.test.Test
import kotlin.test.assertEquals

class SaveLogTest {
  @Test
  fun `append keeps the newest events up to the cap, oldest first`() {
    var log = emptyList<SaveEvent>()
    for (i in 1..25) log = SaveLog.append(log, SaveEvent(i.toLong(), "s$i"))
    assertEquals(SaveLog.MAX_EVENTS, log.size)
    assertEquals("s6", log.first().stage)
    assertEquals("s25", log.last().stage)
  }

  @Test
  fun `long stages are trimmed so one exception cannot fill the store`() {
    val log = SaveLog.append(emptyList(), SaveEvent(1, "x".repeat(1000)))
    assertEquals(SaveLog.MAX_STAGE, log.single().stage.length)
  }

  @Test
  fun `an exception is described by its class and message`() {
    assertEquals(
      "service start failed: IllegalStateException: Not allowed to start service",
      SaveLog.failure("service start failed", IllegalStateException("Not allowed to start service")),
    )
    assertEquals("service start failed: RuntimeException", SaveLog.failure("service start failed", RuntimeException()))
  }
}
