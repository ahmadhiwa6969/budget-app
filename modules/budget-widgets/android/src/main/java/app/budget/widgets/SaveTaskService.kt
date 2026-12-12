package app.budget.widgets

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import app.budget.widgets.core.SaveLog
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Starts [SaveTaskService] from the widget's Save tap (QuickAddActionReceiver).
 *
 * A plain startService from a widget broadcast is refused once the app has been in the background for
 * about a minute (Android 8+ background service limits: IllegalStateException /
 * BackgroundServiceStartNotAllowedException) — a widget tap does not put the app on the temporary
 * allowlist. A foreground service start from the same tap is allowed: the launcher (the visible app)
 * sends the PendingIntent, which lets the receiver start a foreground service while it handles the
 * broadcast ("the user performs an action on a UI element related to your app ... a widget"). So: a
 * foreground (shortService) start first, then a plain start for older phones or if that is refused.
 */
internal object SaveTaskStarter {
  private const val TAG = "BudgetWidgets"

  /** True when the service is on its way; false when Android refused both starts (the entry stays queued). */
  fun start(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      try {
        context.startForegroundService(intent(context, foreground = true))
        WidgetStore.logSave(context, "service start ok (foreground)")
        HeadlessJsTaskService.acquireWakeLockNow(context)
        return true
      } catch (e: Exception) {
        Log.w(TAG, "Foreground start of the save task refused", e)
        WidgetStore.logSave(context, SaveLog.failure("foreground service start failed", e))
      }
    }
    return try {
      context.startService(intent(context, foreground = false))
      WidgetStore.logSave(context, "service start ok (background)")
      HeadlessJsTaskService.acquireWakeLockNow(context)
      true
    } catch (e: Exception) {
      Log.w(TAG, "Could not start the save task; the entry stays queued", e)
      WidgetStore.logSave(context, SaveLog.failure("service start failed", e))
      false
    }
  }

  private fun intent(context: Context, foreground: Boolean) =
    Intent(context, SaveTaskService::class.java).putExtra(SaveTaskService.EXTRA_FOREGROUND, foreground)
}

/**
 * Runs the JS task `BudgetWidgetSave` (registered in index.js) without opening the UI, so a widget
 * save is written by the TS services. Uses the app's ReactHost (Expo's MainApplication is a
 * ReactApplication), starting React if it is not running.
 *
 * Started as a foreground service (type shortService on Android 14+) with a quiet, low-importance
 * notification, so Android lets it start from a widget tap and does not freeze the process mid-save.
 * It stops itself when the task finishes, and after [SAFETY_MS] at the latest. If it ends with this
 * run's entries still queued, the widgets say "Couldn't start saving — open Budget to finish".
 */
class SaveTaskService : HeadlessJsTaskService() {
  private val main = Handler(Looper.getMainLooper())

  /**
   * The latest start command. Every stop is stopSelf(lastStartId): a Save tapped while this run is ending
   * has a newer startId, so the stop is ignored and that start's own task stops the service later. A
   * no-arg stopSelf() would destroy the service before the new start's startForeground and Android
   * would then crash the app ("startForegroundService() did not then call startForeground()").
   */
  private var lastStartId = 0

  /** JS tasks running in this service (ids from HeadlessJsTaskContext), tracked here, not by the base class. */
  private val runningTasks = HashSet<Int>()

  /** Set when a JS task actually starts in React, so the safety stop can tell "React did not start" apart. */
  private var anyTaskStarted = false

  private val safetyStop = Runnable {
    WidgetStore.logSave(
      this,
      if (anyTaskStarted) "service stopped: JS task too slow (still running after ${SAFETY_MS / 1000}s)"
      else "service stopped: React did not start (JS task never began within ${SAFETY_MS / 1000}s)",
    )
    stopSelf(lastStartId)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.getBooleanExtra(EXTRA_FOREGROUND, false) == true) enterForeground()
    lastStartId = startId
    WidgetStore.logSave(this, "service running")
    main.removeCallbacks(safetyStop)
    main.postDelayed(safetyStop, SAFETY_MS)
    try {
      startTask(getTaskConfig(intent))
      WidgetStore.logSave(this, "JS task requested")
    } catch (e: Exception) {
      Log.w(TAG, "Could not start the JS save task", e)
      WidgetStore.logSave(this, SaveLog.failure("JS task start failed", e))
      stopSelf(startId)
    }
    // Not redelivered: the queue is in SharedPreferences and the app applies it when opened.
    return START_NOT_STICKY
  }

  /**
   * Must run within seconds of startForegroundService, or Android crashes the app. The catch only logs:
   * a failure here (e.g. the manifest's shortService type missing — tests/platform/widgetsPlugin.test.ts
   * guards it) still ends in that crash, so it must not happen.
   */
  private fun enterForeground() {
    try {
      val notification = notification()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Could not enter the foreground", e)
      WidgetStore.logSave(this, SaveLog.failure("startForeground failed", e))
    }
  }

  private fun notification(): Notification {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      if (manager.getNotificationChannel(CHANNEL_ID) == null) {
        manager.createNotificationChannel(
          NotificationChannel(CHANNEL_ID, "Widget saves", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown briefly while an entry from the home-screen widget is saved"
            setShowBadge(false)
          },
        )
      }
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    return builder
      .setSmallIcon(R.drawable.budget_widget_notification)
      .setContentTitle("Saving your entry…")
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
      .build()
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    HeadlessJsTaskConfig(
      TASK_NAME,
      Arguments.fromBundle(intent?.extras ?: Bundle()),
      TIMEOUT_MS,
      true, // allowed while the app is in the foreground
    )

  override fun onHeadlessJsTaskStart(taskId: Int) {
    runningTasks.add(taskId)
    anyTaskStarted = true
  }

  /** Replaces the base class's version, whose no-arg stopSelf() can race a newer start (see [lastStartId]). */
  override fun onHeadlessJsTaskFinish(taskId: Int) {
    WidgetStore.logSave(this, "JS task finished")
    runningTasks.remove(taskId)
    if (runningTasks.isEmpty()) stopSelf(lastStartId)
  }

  /** Android 14+: a shortService gets about 3 minutes; stop rather than be stopped. */
  override fun onTimeout(startId: Int) {
    WidgetStore.logSave(this, "service timed out (shortService)")
    stopSelf(lastStartId)
  }

  override fun onDestroy() {
    main.removeCallbacks(safetyStop)
    super.onDestroy()
    // Whatever this run left in the queue was not saved: say so instead of a lasting "Saving…".
    val left = WidgetStore.pendingIds(this).size
    WidgetStore.logSave(this, if (left == 0) "service done" else "service done; $left entr${if (left == 1) "y" else "ies"} still queued")
    try {
      if (left > 0) QuickAdd.markStalled(this)
      QuickAdd.redrawAll(this)
    } catch (e: Exception) {
      Log.w(TAG, "Could not redraw the widgets", e)
    }
  }

  companion object {
    private const val TAG = "BudgetWidgets"
    const val TASK_NAME = "BudgetWidgetSave"
    const val EXTRA_FOREGROUND = "app.budget.widgets.FOREGROUND"
    const val TIMEOUT_MS = 30_000L
    const val SAFETY_MS = 60_000L
    private const val CHANNEL_ID = "budget_widget_save"
    private const val NOTIFICATION_ID = 0x5A7E
  }
}
