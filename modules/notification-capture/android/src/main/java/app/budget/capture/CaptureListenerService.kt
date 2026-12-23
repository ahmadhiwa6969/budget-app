package app.budget.capture

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import app.budget.capture.core.CaptureGate
import app.budget.capture.core.CaptureState
import java.security.MessageDigest

/**
 * Reads the notifications of the apps the owner chose, while capture is on. It only filters and queues: no network,
 * no JS, no logs. In the manifest only in builds made with BUDGET_CAPTURE=1 (plugin/withNotificationCapture.js).
 */
class CaptureListenerService : NotificationListenerService() {
  companion object {
    /** Android has connected the listener. */
    @Volatile
    var connected = false
      private set

    @Volatile
    private var live: CaptureListenerService? = null

    /** Lets go of the listener, if there is one. Call after turning capture off. */
    fun unbind() {
      connected = false // now, not at onDestroy: turning on again at once must ask for a rebind
      try {
        live?.requestUnbind()
      } catch (e: Exception) {
        // Already disconnected. If Android binds it again while capture is off, onListenerConnected unbinds it.
      }
    }
  }

  override fun onListenerConnected() {
    // Set before the check, so a turn-off at the same moment either finds this instance or is seen here.
    live = this
    connected = true
    try {
      if (CaptureStore.read(this).let { !it.enabled || it.clearPending }) {
        unbind()
        return
      }
      // Oldest first: the time of the last message read decides which ones are counted.
      val waiting = activeNotifications.orEmpty().sortedBy { it.postTime }.mapNotNull { read(it, catchUp = true) }
      CaptureStore.update(this) { stored ->
        waiting.fold(stored.expired(System.currentTimeMillis())) { state, change -> change(state) }
      }
    } catch (e: Throwable) {
      // The next notification, or the next connection, tries again.
    }
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    try {
      val change = sbn?.let { read(it, catchUp = false) } ?: return
      CaptureStore.update(this, change)
    } catch (e: Throwable) {
      // Storage failed: this message is lost, the next one tries again.
    }
  }

  override fun onListenerDisconnected() = disconnected()

  override fun onDestroy() {
    disconnected()
    super.onDestroy()
  }

  private fun disconnected() {
    if (live !== this) return // Android may already have connected a new instance
    live = null
    connected = false
  }

  /** What this notification changes in the stored state, or null when it must not be read. */
  private fun read(sbn: StatusBarNotification, catchUp: Boolean): ((CaptureState) -> CaptureState)? {
    try {
      // The text (extras) is not touched until all of these have passed.
      val pkg = sbn.packageName
      if (!CaptureStore.wants(this, pkg, sbn.postTime)) return null
      if (!SmsLookup.defaultSmsApp(this).allows(pkg)) return null
      val notification = sbn.notification
      if (sbn.isOngoing || notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null

      val extras = notification.extras
      fun text(key: String) = extras.getCharSequence(key)?.toString()?.takeIf { it.isNotBlank() }
      val body = text(Notification.EXTRA_BIG_TEXT) ?: text(Notification.EXTRA_TEXT)
      val result = CaptureGate.check(text(Notification.EXTRA_TITLE), body)
      val key = sha256(sbn.key)
      val whenMs = notification.`when`
      val postedAt = sbn.postTime
      return { it.received(pkg, key, whenMs, postedAt, result, System.currentTimeMillis(), catchUp) }
    } catch (e: Throwable) {
      // Dropped without a trace: an error could quote the message, and a crash here would repeat with every payment.
      return null
    }
  }

  private fun sha256(s: String): String =
    MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }
}
