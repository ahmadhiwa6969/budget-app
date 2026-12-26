package app.budget.widgets

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import app.budget.widgets.core.LoanKind
import app.budget.widgets.core.Snapshot
import app.budget.widgets.core.Status
import app.budget.widgets.core.Tab
import app.budget.widgets.core.Uuid7
import app.budget.widgets.core.WidgetState
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The quick add widget's provider (exported: the system and the app's refresh broadcast reach it).
 * Taps go to [QuickAddActionReceiver], which is not exported.
 */
class QuickAddWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
    appWidgetIds.forEach { QuickAdd.redraw(context, it) }
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, appWidgetId: Int, newOptions: Bundle) {
    QuickAdd.redraw(context, appWidgetId)
  }

  override fun onDeleted(context: Context, appWidgetIds: IntArray) {
    appWidgetIds.forEach { WidgetStore.removeWidgetState(context, it) }
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == WidgetStore.ACTION_REFRESH) QuickAdd.redrawAll(context) else super.onReceive(context, intent)
  }
}

/** Key, tab, chip, Save and status taps from the widget, and the status timeout tick. Not exported. */
class QuickAddActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == ACTION_TICK) return QuickAdd.redrawAll(context)
    val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    if (id == AppWidgetManager.INVALID_APPWIDGET_ID) return
    val arg = intent.getStringExtra(EXTRA_ARG)
    when (intent.action) {
      ACTION_KEY -> if (arg != null) QuickAdd.key(context, id, arg)
      ACTION_TAB -> Tab.entries.firstOrNull { it.name == arg }?.let { t -> QuickAdd.change(context, id) { it.withTab(t) } }
      ACTION_CHIP -> QuickAdd.change(context, id) { it.withCategory(if (it.categoryId == arg) null else arg) }
      ACTION_LOAN_KIND -> LoanKind.entries.firstOrNull { it.name == arg }?.let { k -> QuickAdd.change(context, id) { it.withLoanKind(k) } }
      ACTION_SAVE -> QuickAdd.save(context, id)
      // Only "Saved" is dismissed: a queued entry's digits stay (and keep Save blocked) until its result.
      ACTION_DISMISS -> QuickAdd.change(context, id) { if (it.status == Status.SAVED) it.copy(status = Status.IDLE, message = null) else it }
    }
  }

  companion object {
    const val ACTION_KEY = "app.budget.widgets.quickadd.KEY"
    const val ACTION_TAB = "app.budget.widgets.quickadd.TAB"
    const val ACTION_CHIP = "app.budget.widgets.quickadd.CHIP"
    const val ACTION_LOAN_KIND = "app.budget.widgets.quickadd.LOAN_KIND"
    const val ACTION_SAVE = "app.budget.widgets.quickadd.SAVE"
    const val ACTION_DISMISS = "app.budget.widgets.quickadd.DISMISS"
    const val ACTION_TICK = "app.budget.widgets.quickadd.TICK"
    const val EXTRA_ARG = "arg"
  }
}

/** Loads, changes, stores and draws quick add widget state. All on the main thread (receivers, picker). */
internal object QuickAdd {
  private const val TAG = "BudgetWidgets"
  private val main = Handler(Looper.getMainLooper())

  private fun manager(context: Context) = AppWidgetManager.getInstance(context)

  /** The snapshot when the app is signed in and set up; null shows "Open Budget to get started". */
  fun snapshotOrNull(context: Context): Snapshot? =
    QuickAddJson.snapshot(WidgetStore.snapshot(context))?.takeIf { it.ready && it.budgetId != null }

  private fun load(context: Context, id: Int): WidgetState = QuickAddJson.state(WidgetStore.widgetState(context, id))

  private fun store(context: Context, id: Int, s: WidgetState) = WidgetStore.setWidgetState(context, id, QuickAddJson.stateJson(s))

  /** Settles [s] against the recorded results of its outstanding entries and the status timeouts. */
  private fun settled(context: Context, s: WidgetState): WidgetState =
    s.settle({ id: String -> QuickAddJson.result(WidgetStore.resultFor(context, id)) }, System.currentTimeMillis())

  /** The stored state, reconciled with the snapshot and settled. */
  fun state(context: Context, id: Int, snap: Snapshot): WidgetState = current(context, id, snap)

  private fun current(context: Context, id: Int, snap: Snapshot): WidgetState =
    settled(context, load(context, id).reconcile(snap))

  fun widgetIds(context: Context): IntArray =
    manager(context).getAppWidgetIds(ComponentName(context, QuickAddWidget::class.java))

  fun redrawAll(context: Context) = widgetIds(context).forEach { redraw(context, it) }

  fun redraw(context: Context, id: Int) {
    val snap = snapshotOrNull(context) ?: return manager(context).updateAppWidget(id, QuickAddRenderer.empty(context, id))
    val s = current(context, id, snap)
    store(context, id, s)
    draw(context, id, s, snap)
  }

  private fun draw(context: Context, id: Int, s: WidgetState, snap: Snapshot) {
    val m = manager(context)
    m.updateAppWidget(id, QuickAddRenderer.full(context, id, s, snap, m.getAppWidgetOptions(id)))
    when (s.status) {
      Status.SAVING -> scheduleTick(context, WidgetState.QUEUED_MS - (System.currentTimeMillis() - s.since))
      Status.SAVED -> scheduleTick(context, WidgetState.SAVED_MS - (System.currentTimeMillis() - s.since))
      else -> Unit
    }
  }

  /** A pick or tab change: reconcile, store and redraw the whole widget. Returns the new state. */
  fun change(context: Context, id: Int, f: (WidgetState) -> WidgetState): WidgetState? {
    val snap = snapshotOrNull(context) ?: run {
      manager(context).updateAppWidget(id, QuickAddRenderer.empty(context, id))
      return null
    }
    val s = f(current(context, id, snap)).reconcile(snap)
    store(context, id, s)
    draw(context, id, s, snap)
    return s
  }

  /** A keypad press: no JS, and only the amount and Save are sent to the launcher unless the status line changes. */
  fun key(context: Context, id: Int, key: String) {
    val snap = snapshotOrNull(context) ?: return redraw(context, id)
    val reconciled = load(context, id).reconcile(snap)
    val before = settled(context, reconciled)
    val s = before.withKey(key)
    store(context, id, s)
    if (before == reconciled && s.shownStatus == before.shownStatus) {
      val m = manager(context)
      m.partiallyUpdateAppWidget(id, QuickAddRenderer.keys(context, s, snap, m.getAppWidgetOptions(id)))
    } else {
      draw(context, id, s, snap)
    }
  }

  /**
   * Save: queue the entry (idempotent by its UUIDv7 clientId), show "Saving…" and start the headless save
   * task. Ignored while this widget's last entry is still saving, or while the entry is incomplete. If
   * Android refuses to start the task, the entry stays queued and the line says to open Budget.
   */
  fun save(context: Context, id: Int) {
    val snap = snapshotOrNull(context) ?: return redraw(context, id)
    val budgetId = snap.budgetId ?: return
    val s = current(context, id, snap)
    if (!s.canSave) return draw(context, id, s, snap)
    val clientId = Uuid7.generate()
    val entry = s.toEntry(clientId, budgetId, today()) ?: return
    WidgetStore.enqueue(context, QuickAddJson.entry(entry))
    WidgetStore.logSave(context, "enqueued ${shortId(clientId)} (widget $id)")
    val saving = s.saving(clientId, System.currentTimeMillis())
    store(context, id, saving)
    draw(context, id, saving, snap)
    if (!SaveTaskStarter.start(context)) markStalled(context)
  }

  private fun today(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())

  /** The clientId's last 8 characters, enough to match log lines to one entry. */
  fun shortId(clientId: String): String = clientId.takeLast(8)

  /**
   * The background save could not run (start refused, or the task ended with entries still queued):
   * every widget whose "Saving…" / "Queued" entry is still queued shows "Couldn't start saving — open
   * Budget to finish". Nothing leaves the queue; the app applies it when opened.
   */
  fun markStalled(context: Context) {
    val snap = snapshotOrNull(context) ?: return
    val queued = WidgetStore.pendingIds(context)
    val now = System.currentTimeMillis()
    widgetIds(context).forEach { id ->
      val before = current(context, id, snap)
      val after = before.stalled(now) { it in queued }
      if (after != before) {
        store(context, id, after)
        draw(context, id, after, snap)
      }
    }
  }

  /**
   * Redraws all quick add widgets after [delayMs] so "Saved" and "Saving…" time out. A main-thread
   * Handler is exact while the process runs; the inexact alarm covers a frozen or killed process.
   */
  private fun scheduleTick(context: Context, delayMs: Long) {
    val delay = delayMs.coerceAtLeast(0) + 50
    val app = context.applicationContext
    main.postDelayed({ redrawAll(app) }, delay)
    val intent = Intent(app, QuickAddActionReceiver::class.java).setAction(QuickAddActionReceiver.ACTION_TICK)
    val pi = PendingIntent.getBroadcast(app, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    try {
      (app.getSystemService(Context.ALARM_SERVICE) as AlarmManager).set(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + delay, pi)
    } catch (e: Exception) {
      Log.w(TAG, "Could not set the widget timeout alarm", e)
    }
  }
}
