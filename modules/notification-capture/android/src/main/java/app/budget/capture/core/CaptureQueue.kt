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

  /** The messages of [queue] that are not past their age. */
  fun fresh(queue: List<QueueEntry>, now: Long): List<QueueEntry> = queue.filter { it.postedAt >= now - MAX_AGE_MS }

  /** The queue with [e] added, and how many messages were dropped for age or space. A repeated post is not a drop. */
  fun add(queue: List<QueueEntry>, e: QueueEntry, now: Long): Pair<List<QueueEntry>, Int> {
    // A time ahead of the clock would never expire and would always be evicted last.
    fun clamped(x: QueueEntry) = if (x.postedAt > now) x.copy(postedAt = now) else x
    val waiting = fresh(queue.map(::clamped), now)
    // Only a copy that is still waiting makes this one a repeat.
    val repeated = waiting.any { it.pkg == e.pkg && it.key == e.key && it.whenMs == e.whenMs && it.text == e.text }
    val fresh = if (repeated) waiting else waiting + fresh(listOf(clamped(e)), now)
    // Oldest by time, not by position: a catch-up can add a message posted before the ones waiting.
    val excess = fresh.sortedWith(compareBy({ it.postedAt }, { it.seq })).take((fresh.size - MAX_ENTRIES).coerceAtLeast(0)).toSet()
    val kept = fresh.filter { it !in excess }
    return kept to queue.size + (if (repeated) 0 else 1) - kept.size
  }
}
