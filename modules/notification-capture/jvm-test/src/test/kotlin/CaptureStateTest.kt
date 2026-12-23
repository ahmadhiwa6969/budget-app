import app.budget.capture.core.AppStats
import app.budget.capture.core.CaptureState
import app.budget.capture.core.GateResult
import app.budget.capture.core.GateResult.Drop
import app.budget.capture.core.GateResult.Keep
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** Every text and package here is invented. */
class CaptureStateTest {
  private val day = 24L * 60 * 60 * 1000
  private val start = 1_000 * day
  private val on = CaptureState().enabled(setOf("a.b", "c.d"), start)

  private fun CaptureState.receive(
    result: GateResult = Keep("Paid 5,000 IQD"),
    pkg: String = "a.b",
    key: String = "k",
    whenMs: Long = 7,
    at: Long = start + 1,
    now: Long = at,
    catchUp: Boolean = false,
  ) = received(pkg, key, whenMs, at, result, now, catchUp)

  @Test
  fun offByDefaultAndReadsOnlyChosenAppsPostedAfterTurningOn() {
    assertFalse(CaptureState().wants("a.b", start))
    assertTrue(on.wants("a.b", start))
    assertFalse(on.wants("a.b", start - 1))
    assertFalse(on.wants("x.y", start))
  }

  @Test
  fun changingTheAppsWhileOnKeepsTheStartTime() {
    val changed = on.enabled(setOf("e.f"), start + day)
    assertEquals(start, changed.enabledAt)
    assertEquals(setOf("e.f"), changed.packages)
    assertEquals(start + day, CaptureState().enabled(setOf("e.f"), start + day).enabledAt)
  }

  @Test
  fun aMessageStillBeingHandledIsNotStoredAfterTurnOffOrTurningOnAgain() { // C3
    val off = CaptureState()
    assertSame(off, off.receive())
    assertSame(off, off.receive(Drop("code")))
    val again = off.enabled(setOf("a.b"), start + 10)
    assertSame(again, again.receive(at = start + 9))
    val otherApps = on.enabled(setOf("c.d"), start + 10)
    assertSame(otherApps, otherApps.receive())
  }

  @Test
  fun aKeptMessageIsQueuedAndDatesTheApp() {
    val s = on.receive()
    val e = s.queue.single()
    assertEquals(listOf("a.b", "k", 7L, start + 1, "Paid 5,000 IQD"), listOf(e.pkg, e.key, e.whenMs, e.postedAt, e.text))
    assertEquals(mapOf("a.b" to AppStats(lastAt = start + 1)), s.stats)
  }

  @Test
  fun aNotificationWithoutATimeUsesWhenItWasPosted() { // C14
    assertEquals(start + 1, on.receive(whenMs = 0).queue.single().whenMs)
    assertEquals(start + 1, on.receive(whenMs = -5).queue.single().whenMs)
  }

  @Test
  fun aDroppedMessageIsOnlyCounted() {
    val s = on.receive(Drop("code")).receive(Drop("no_amount")).receive(Drop("no_amount")).receive(Drop("too_long"))
    assertEquals(emptyList(), s.queue)
    assertEquals(mapOf("a.b" to AppStats(start + 1, code = 1, noAmount = 2, other = 1)), s.stats)
  }

  @Test
  fun theCatchUpCountsOnlyMessagesNewerThanTheLastOneRead() { // C20
    val s = on.receive(Drop("code"), at = start + 5)
    assertEquals(s, s.receive(Drop("code"), at = start + 5, catchUp = true))
    assertEquals(s, s.receive(Drop("code"), at = start + 4, catchUp = true))
    assertEquals(AppStats(start + 6, code = 2), s.receive(Drop("code"), at = start + 6, catchUp = true).stats["a.b"])
    // Another app's last read says nothing about this one.
    assertEquals(AppStats(start + 4, code = 1), s.receive(Drop("code"), pkg = "c.d", at = start + 4, catchUp = true).stats["c.d"])
    // A post that arrives now is always counted.
    assertEquals(2, s.receive(Drop("code"), at = start + 5).stats["a.b"]?.code)
  }

  @Test
  fun theCatchUpStillQueuesAMessageItMissed() {
    val s = on.receive(at = start + 5).receive(key = "k2", at = start + 4, catchUp = true)
    assertEquals(listOf("k", "k2"), s.queue.map { it.key })
    assertEquals(start + 5, s.stats["a.b"]?.lastAt)
  }

  @Test
  fun aMessagePushedOutOfTheQueueCountsForItsOwnApp() {
    var s = on.receive(pkg = "c.d", key = "first")
    repeat(200) { s = s.receive(key = "k$it", at = start + 2 + it) }
    assertEquals(200, s.queue.size)
    assertEquals(1, s.stats["c.d"]?.other)
    assertEquals(0, s.stats["a.b"]?.other)
    // Older than everything waiting: it is the one left out, and a catch-up has counted it before.
    assertEquals(1, s.receive(key = "late", at = start + 1, now = start + 300).stats["a.b"]?.other)
    assertEquals(0, s.receive(key = "late", at = start + 1, now = start + 300, catchUp = true).stats["a.b"]?.other)
  }

  @Test
  fun acknowledgedMessagesLeaveTheQueueAndTheirNumbersAreNotReused() {
    val s = on.receive(key = "1").receive(key = "2")
    val (first, second) = s.queue.map { it.seq }
    val acked = s.acknowledged(setOf(first))
    assertEquals(listOf(second), acked.queue.map { it.seq })
    assertTrue(acked.receive(key = "3").queue.last().seq > second)
    // A late acknowledgement from before a turn-off must not remove a message queued after it.
    val later = CaptureState().enabled(setOf("a.b"), start + day).receive(at = start + day)
    assertEquals(later.queue, later.acknowledged(setOf(first, second)).queue)
  }

  @Test
  fun messagesOver30DaysOldExpireWithoutANewOne() {
    val s = on.receive()
    assertSame(s, s.expired(start + 1 + 30 * day))
    val gone = s.expired(start + 2 + 30 * day)
    assertEquals(emptyList(), gone.queue)
    assertEquals(1, gone.stats["a.b"]?.other)
  }

  @Test
  fun aTimeAheadOfTheClockIsNotKeptAsTheLastRead() {
    assertEquals(start + 1, on.receive(at = start + 400 * day, now = start + 1).stats["a.b"]?.lastAt)
  }

  @Test
  fun whileAClearIsUnfinishedNothingIsReadStoredHandedOverOrTurnedOn() {
    val pending = on.receive().copy(clearPending = true)
    assertFalse(pending.wants("a.b", start + 2))
    assertSame(pending, pending.receive(key = "k2", at = start + 2))
    assertSame(pending, pending.receive(Drop("code"), at = start + 2))
    assertEquals(emptyList(), pending.readable)
    assertFailsWith<IllegalStateException> { pending.enabled(setOf("a.b"), start + 3) }
    assertEquals(on.receive().queue, on.receive().readable)
  }
}
