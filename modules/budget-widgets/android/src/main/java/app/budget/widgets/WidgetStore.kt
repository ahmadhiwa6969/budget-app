package app.budget.widgets

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import app.budget.widgets.core.SaveEvent
import app.budget.widgets.core.SaveLog
import org.json.JSONArray
import org.json.JSONObject

/**
 * Widget storage in SharedPreferences `budget_widgets`: the snapshot JSON written by the app, the
 * queue of pending widget entries, the last save result per clientId, and each widget's own state.
 * Holds no money logic: entries and results are opaque JSON produced and consumed by the TS services.
 */
object WidgetStore {
  const val PREFS = "budget_widgets"
  /** App-internal broadcast (restricted to this package) asking widget providers to redraw. */
  const val ACTION_REFRESH = "app.budget.widgets.REFRESH"

  private const val KEY_SNAPSHOT = "snapshot"
  private const val KEY_PENDING = "pending"
  private const val KEY_RESULTS = "results"
  private const val KEY_WIDGET_PREFIX = "widget."
  private const val KEY_SAVE_LOG = "saveLog"
  private const val MAX_RESULTS = 20

  private val lock = Any()

  private fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun array(prefs: SharedPreferences, key: String): JSONArray =
    try {
      JSONArray(prefs.getString(key, null) ?: "[]")
    } catch (e: Exception) {
      JSONArray()
    }

  private fun clientIdOf(o: JSONObject?): String? = o?.optString("clientId")?.takeIf { it.isNotEmpty() }

  // Snapshot

  fun setSnapshot(context: Context, json: String) {
    synchronized(lock) { prefs(context).edit().putString(KEY_SNAPSHOT, json).commit() }
  }

  /** The snapshot JSON, or null when there is none (never set, or signed out). */
  fun snapshot(context: Context): String? = prefs(context).getString(KEY_SNAPSHOT, null)

  // Pending queue

  /** Adds a widget entry to the queue unless an entry with the same clientId is already there. */
  fun enqueue(context: Context, entry: JSONObject) {
    synchronized(lock) {
      val p = prefs(context)
      val pending = array(p, KEY_PENDING)
      val id = clientIdOf(entry) ?: return
      for (i in 0 until pending.length()) if (clientIdOf(pending.optJSONObject(i)) == id) return
      pending.put(entry)
      p.edit().putString(KEY_PENDING, pending.toString()).commit()
    }
  }

  /** The queued entries that have no result yet, as a JSON array. */
  fun pending(context: Context): String = synchronized(lock) { array(prefs(context), KEY_PENDING).toString() }

  /**
   * Applies results ({clientId, ok, label} or {clientId, ok:false, error}): every entry with a result
   * leaves the queue (errors are reported to the widget, not retried), and the result is recorded as
   * the last result for its clientId. Keeps the most recent [MAX_RESULTS] results.
   */
  fun completeEntries(context: Context, resultsJson: String) {
    val incoming = JSONArray(resultsJson)
    synchronized(lock) {
      val p = prefs(context)
      val done = LinkedHashMap<String, JSONObject>()
      for (i in 0 until incoming.length()) {
        val r = incoming.optJSONObject(i) ?: continue
        val id = clientIdOf(r) ?: continue
        done[id] = r
      }
      if (done.isEmpty()) return

      val pending = array(p, KEY_PENDING)
      val remaining = JSONArray()
      for (i in 0 until pending.length()) {
        val e = pending.optJSONObject(i) ?: continue
        val id = clientIdOf(e)
        if (id == null || !done.containsKey(id)) remaining.put(e)
      }

      val kept = ArrayList<JSONObject>()
      val old = array(p, KEY_RESULTS)
      for (i in 0 until old.length()) {
        val r = old.optJSONObject(i) ?: continue
        val id = clientIdOf(r)
        if (id != null && !done.containsKey(id)) kept.add(r)
      }
      kept.addAll(done.values)
      val results = JSONArray()
      kept.takeLast(MAX_RESULTS).forEach { results.put(it) }

      p.edit()
        .putString(KEY_PENDING, remaining.toString())
        .putString(KEY_RESULTS, results.toString())
        .commit()
    }
  }

  /** The clientIds still in the queue. */
  fun pendingIds(context: Context): Set<String> {
    val pending = synchronized(lock) { array(prefs(context), KEY_PENDING) }
    return (0 until pending.length()).mapNotNull { clientIdOf(pending.optJSONObject(it)) }.toSet()
  }

  /** The last recorded result for a clientId, or null when it has none (still queued, or unknown). */
  fun resultFor(context: Context, clientId: String): JSONObject? {
    val results = synchronized(lock) { array(prefs(context), KEY_RESULTS) }
    for (i in 0 until results.length()) {
      val r = results.optJSONObject(i)
      if (clientIdOf(r) == clientId) return r
    }
    return null
  }

  // Per-widget state (selected account, category, keypad digits...), owned by the widget providers.

  fun widgetState(context: Context, appWidgetId: Int): String? =
    prefs(context).getString(KEY_WIDGET_PREFIX + appWidgetId, null)

  fun setWidgetState(context: Context, appWidgetId: Int, json: String) {
    synchronized(lock) { prefs(context).edit().putString(KEY_WIDGET_PREFIX + appWidgetId, json).commit() }
  }

  fun removeWidgetState(context: Context, appWidgetId: Int) {
    synchronized(lock) { prefs(context).edit().remove(KEY_WIDGET_PREFIX + appWidgetId).commit() }
  }

  // Save log (diagnostics the app shows under More → Widgets; kept across sign-out)

  /** Appends a save step ("enqueued …", "service start failed: …", "JS done …") to the capped log. */
  fun logSave(context: Context, stage: String, at: Long = System.currentTimeMillis()) {
    try {
      synchronized(lock) {
        val p = prefs(context)
        val log = SaveLog.append(saveEvents(p), SaveEvent(at, stage))
        val out = JSONArray()
        log.forEach { out.put(JSONObject().put("at", it.at).put("stage", it.stage)) }
        p.edit().putString(KEY_SAVE_LOG, out.toString()).commit()
      }
    } catch (e: Exception) {
      // Diagnostics never break a save.
    }
  }

  private fun saveEvents(p: SharedPreferences): List<SaveEvent> {
    val a = array(p, KEY_SAVE_LOG)
    return (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let { SaveEvent(it.optLong("at"), it.optString("stage")) } }
  }

  /** The save log as a JSON array of {at, stage}, oldest first. */
  fun saveLog(context: Context): String = synchronized(lock) { array(prefs(context), KEY_SAVE_LOG).toString() }

  // Sign-out

  /** Empty snapshot (widgets show "Open Budget to get started"); drops the queue and the results. */
  fun clearAll(context: Context) {
    synchronized(lock) {
      prefs(context).edit().remove(KEY_SNAPSHOT).remove(KEY_PENDING).remove(KEY_RESULTS).commit()
    }
  }

  /** Tells this app's widget providers to redraw. A no-op until a provider listens for it. */
  fun broadcastRefresh(context: Context) {
    context.sendBroadcast(Intent(ACTION_REFRESH).setPackage(context.packageName))
  }
}
