package app.budget.capture.core

/** A gated message waiting for Budget to be opened. */
data class QueueEntry(
  val seq: Long,
  val pkg: String,
  val key: String,
  val whenMs: Long,
  val postedAt: Long,
  val text: String,
)

/** What the private queue holds: at most 200 messages, none older than 30 days, each post once. */
object CaptureQueue {
  private const val MAX_ENTRIES = 200
  private const val MAX_AGE_MS = 30L * 24 * 60 * 60 * 1000

  /** The queue with [e] added, and how many messages were dropped for age or space. A repeated post is not a drop. */
  fun add(queue: List<QueueEntry>, e: QueueEntry, now: Long): Pair<List<QueueEntry>, Int> {
    val repeated = queue.any { it.pkg == e.pkg && it.key == e.key && it.whenMs == e.whenMs && it.text == e.text }
    val all = if (repeated) queue else queue + e
    val fresh = all.filter { it.postedAt >= now - MAX_AGE_MS }
    // Oldest by time, not by position: a catch-up can add a message posted before the ones waiting.
    val excess = fresh.sortedWith(compareBy({ it.postedAt }, { it.seq })).take((fresh.size - MAX_ENTRIES).coerceAtLeast(0)).toSet()
    val kept = fresh.filter { it !in excess }
    return kept to all.size - kept.size
  }
}
