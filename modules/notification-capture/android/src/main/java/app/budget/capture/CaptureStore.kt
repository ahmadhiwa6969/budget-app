package app.budget.capture

import android.content.Context
import android.content.SharedPreferences
import app.budget.capture.core.AppStats
import app.budget.capture.core.CaptureState
import app.budget.capture.core.QueueEntry
import org.json.JSONArray
import org.json.JSONObject

/**
 * Capture's private storage: SharedPreferences `notification_capture`. Every read and write is under one lock, so
 * nothing is added after [clear]. The rules are in [CaptureState]; nothing here logs, because the queue is message text.
 */
object CaptureStore {
  private const val PREFS = "notification_capture"
  private const val KEY_ENABLED = "enabled"
  private const val KEY_ENABLED_AT = "enabledAt"
  private const val KEY_PACKAGES = "packages"
  private const val KEY_QUEUE = "queue"
  private const val KEY_NEXT_SEQ = "nextSeq"
  private const val KEY_STATS = "stats"

  private val lock = Any()

  private fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun read(context: Context): CaptureState = synchronized(lock) { load(prefs(context)) }

  /** [CaptureState.wants] without parsing the queue: it runs for every notification on the phone. */
  fun wants(context: Context, pkg: String, postedAt: Long): Boolean =
    synchronized(lock) { settings(prefs(context)) }.wants(pkg, postedAt)

  /** Applies [change] to the stored state and returns the result. */
  fun update(context: Context, change: (CaptureState) -> CaptureState): CaptureState = synchronized(lock) {
    val p = prefs(context)
    val before = load(p)
    val after = change(before)
    if (after != before) save(p, after)
    after
  }

  /** Off first, then empty. Both are tried before a failure is reported. */
  fun clear(context: Context): Unit = synchronized(lock) {
    val p = prefs(context)
    val off = p.edit().putBoolean(KEY_ENABLED, false).commit()
    val empty = p.edit().clear().commit()
    checkWritten(off && empty)
  }

  private fun checkWritten(written: Boolean) = check(written) { "Payment capture storage could not be written" }

  private fun settings(p: SharedPreferences) = CaptureState(
    enabled = p.getBoolean(KEY_ENABLED, false),
    enabledAt = p.getLong(KEY_ENABLED_AT, 0),
    packages = p.getStringSet(KEY_PACKAGES, null)?.toSet() ?: emptySet(),
  )

  private fun load(p: SharedPreferences): CaptureState {
    val stats = parsed(JSONObject()) { JSONObject(p.getString(KEY_STATS, null) ?: "{}") }
    return settings(p).copy(
      queue = parsed(emptyList()) { queueFrom(JSONArray(p.getString(KEY_QUEUE, null) ?: "[]")) },
      nextSeq = p.getLong(KEY_NEXT_SEQ, 1),
      stats = stats.keys().asSequence().mapNotNull { pkg -> stats.optJSONObject(pkg)?.let { pkg to statsFrom(it) } }.toMap(),
    )
  }

  private fun save(p: SharedPreferences, s: CaptureState) {
    val stats = JSONObject()
    s.stats.forEach { (pkg, app) -> stats.put(pkg, statsJson(app)) }
    checkWritten(
      p.edit()
        .putBoolean(KEY_ENABLED, s.enabled)
        .putLong(KEY_ENABLED_AT, s.enabledAt)
        .putStringSet(KEY_PACKAGES, s.packages)
        .putString(KEY_QUEUE, queueJson(s.queue).toString())
        .putLong(KEY_NEXT_SEQ, s.nextSeq)
        .putString(KEY_STATS, stats.toString())
        .commit(),
    )
  }

  private fun <T> parsed(fallback: T, read: () -> T): T =
    try {
      read()
    } catch (e: Exception) {
      fallback
    }

  /** The queue as the JS bridge reads it (QueuedNotification). */
  fun queueJson(queue: List<QueueEntry>): JSONArray {
    val out = JSONArray()
    for (e in queue) {
      out.put(
        JSONObject().put("seq", e.seq).put("pkg", e.pkg).put("key", e.key)
          .put("when", e.whenMs).put("postedAt", e.postedAt).put("text", e.text),
      )
    }
    return out
  }

  /** The readable entries: a damaged one is skipped, not the whole queue. */
  private fun queueFrom(a: JSONArray): List<QueueEntry> = (0 until a.length()).mapNotNull { i ->
    parsed(null) {
      val e = a.getJSONObject(i)
      QueueEntry(
        e.getLong("seq"), e.getString("pkg"), e.getString("key"),
        e.getLong("when"), e.getLong("postedAt"), e.getString("text"),
      )
    }
  }

  /** One app's counts as the JS bridge reads them (CaptureAppStats, without `pkg`). */
  fun statsJson(s: AppStats): JSONObject =
    JSONObject().put("lastAt", s.lastAt ?: JSONObject.NULL)
      .put("code", s.code).put("noAmount", s.noAmount).put("other", s.other)

  private fun statsFrom(o: JSONObject) = AppStats(
    lastAt = if (o.isNull("lastAt")) null else o.optLong("lastAt"),
    code = o.optInt("code"),
    noAmount = o.optInt("noAmount"),
    other = o.optInt("other"),
  )
}
