import app.budget.capture.core.CaptureQueue
import app.budget.capture.core.QueueEntry
import kotlin.test.Test
import kotlin.test.assertEquals

/** Every text here is invented. */
class CaptureQueueTest {
  private val day = 24L * 60 * 60 * 1000
  private val now = 1_000 * day

  private fun entry(seq: Long, postedAt: Long = now, key: String = "k$seq", text: String = "Paid 5,000 IQD", pkg: String = "a.b") =
    QueueEntry(seq, pkg, key, whenMs = 7, postedAt = postedAt, text = text)

  @Test
  fun sameKeyWhenAndTextIsAddedOnce() {
    val first = entry(1, key = "k")
    assertEquals(listOf(first) to 0, CaptureQueue.add(listOf(first), entry(2, key = "k"), now))
    // Any difference makes it another message.
    for (other in listOf(entry(2, key = "k", text = "Paid 6,000 IQD"), entry(2, key = "k", pkg = "c.d"), entry(2, key = "k").copy(whenMs = 8))) {
      assertEquals(listOf(first, other) to 0, CaptureQueue.add(listOf(first), other, now))
    }
  }

  @Test
  fun entriesOver30DaysOldAreRemoved() {
    val old = entry(1, postedAt = now - 30 * day - 1)
    val edge = entry(2, postedAt = now - 30 * day)
    val new = entry(3)
    assertEquals(listOf(edge, new) to 1, CaptureQueue.add(listOf(old, edge), new, now))
    assertEquals(listOf(new) to 1, CaptureQueue.add(listOf(new), old, now))
  }

  @Test
  fun keepsTheNewest200() {
    val full = (1L..200).map { entry(it, postedAt = now - 1000 + it) }
    val e = entry(201)
    assertEquals(full.drop(1) + e to 1, CaptureQueue.add(full, e, now))
    // A catch-up can add a message older than everything waiting.
    assertEquals(full to 1, CaptureQueue.add(full, entry(202, postedAt = now - 5000), now))
  }

  @Test
  fun aRepeatOfAnExpiredMessageIsAdded() {
    val old = entry(1, postedAt = now - 31 * day, key = "k")
    val again = entry(2, key = "k")
    assertEquals(listOf(again) to 1, CaptureQueue.add(listOf(old), again, now))
  }

  @Test
  fun aFuturePostedAtBecomesNow() {
    val (queue, dropped) = CaptureQueue.add(emptyList(), entry(1, postedAt = now + 400 * day), now)
    assertEquals(listOf(entry(1)) to 0, queue to dropped)
    assertEquals(listOf(entry(2, postedAt = now + 31 * day)) to 1, CaptureQueue.add(queue, entry(2, postedAt = now + 31 * day), now + 31 * day))
    // Stored while the phone's clock was ahead, then the clock was corrected.
    assertEquals(listOf(entry(1), entry(2)) to 0, CaptureQueue.add(listOf(entry(1, postedAt = now + day)), entry(2), now))
  }
}
