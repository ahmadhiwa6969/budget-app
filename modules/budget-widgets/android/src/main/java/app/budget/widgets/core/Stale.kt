package app.budget.widgets.core

import java.time.Instant

/** The "updated ‹N›h ago" marker of the balance widget: shown only when the snapshot is over 6 h old. */
object Stale {
  const val THRESHOLD_MS = 6L * 60 * 60 * 1000
  private const val HOUR_MS = 60L * 60 * 1000

  /** Whole hours (floor) since [writtenAtIso], or null when the snapshot is fresh (<= 6 h), unreadable or in the future. */
  fun hoursAgo(writtenAtIso: String?, nowMillis: Long): Int? {
    val written = try {
      Instant.parse(writtenAtIso ?: return null).toEpochMilli()
    } catch (e: Exception) {
      return null
    }
    val age = nowMillis - written
    return if (age > THRESHOLD_MS) (age / HOUR_MS).toInt() else null
  }

  fun label(hours: Int): String = "updated ${hours}h ago"
}
