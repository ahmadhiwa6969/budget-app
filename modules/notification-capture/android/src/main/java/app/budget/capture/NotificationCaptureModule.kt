package app.budget.capture

import android.app.ActivityManager
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.service.notification.NotificationListenerService
import app.budget.capture.core.AccessPage
import app.budget.capture.core.AppStats
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject

/** JS bridge (src/platform/notificationCapture.ts). In every Android build, also one without the listener service. */
class NotificationCaptureModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val listener: ComponentName
    get() = ComponentName(context, CaptureListenerService::class.java)

  override fun definition() = ModuleDefinition {
    Name("NotificationCapture")

    /** CaptureStatus as JSON. Asks Android to reconnect the listener when it should be connected and isn't. */
    AsyncFunction<String>("getStatus") {
      status()
    }

    AsyncFunction("enableCapture") { packages: List<String> ->
      val apps = packages.toSet() - neverRead()
      CaptureStore.update(context) { it.enabled(apps, System.currentTimeMillis()) }
      Unit
    }

    /** The waiting messages, a JSON array of QueuedNotification. */
    AsyncFunction<String>("readQueue") {
      CaptureStore.queueJson(CaptureStore.update(context) { it.expired(System.currentTimeMillis()) }.readable).toString()
    }

    AsyncFunction("ackQueue") { seqs: List<Long> ->
      CaptureStore.update(context) { it.acknowledged(seqs.toSet()) }
      Unit
    }

    /** A JSON array of LauncherApp. Read for the picker; never stored. */
    AsyncFunction<String>("listLauncherApps") {
      launcherApps()
    }

    /** The id of the AccessPage that opened, or null. */
    AsyncFunction<String?>("openNotificationAccess") {
      openAccessSettings()?.id
    }

    AsyncFunction("clearAll") {
      try {
        CaptureStore.clear(context)
      } finally {
        CaptureListenerService.unbind()
      }
    }
  }

  private fun status(): String {
    // Through update, so that a change whose write failed is written now.
    val state = try {
      CaptureStore.update(context) { it }
    } catch (e: IllegalStateException) {
      CaptureStore.read(context)
    }
    val unsupported = unsupported()
    val granted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1 &&
      context.getSystemService(NotificationManager::class.java)?.isNotificationListenerAccessGranted(listener) == true
    val connected = CaptureListenerService.connected
    if (unsupported == null && state.enabled && !state.clearPending && granted && !connected) requestRebind()

    val apps = JSONArray()
    state.packages.sorted().forEach {
      apps.put(CaptureStore.statsJson(state.stats[it] ?: AppStats()).put("pkg", it).put("installed", isInstalled(it)))
    }
    // Asked only while capture is on: before that, nobody needs it.
    val sms = if (state.enabled) SmsLookup.defaultSmsApp(context) else null
    return JSONObject()
      .put("unsupported", unsupported ?: JSONObject.NULL)
      .put("enabled", state.enabled) // also when unsupported: a normal build over a capture build must offer Turn off
      .put("granted", granted)
      .put("connected", connected)
      .put("sdk", Build.VERSION.SDK_INT)
      .put("smsApp", sms?.pkg ?: JSONObject.NULL)
      .put("smsAppUnknown", sms?.isUnknown == true)
      .put("clearPending", state.clearPending)
      .put("accessPage", accessPage().id)
      .put("apps", apps)
      .toString()
  }

  /** `phone`: Android can't do it here. `build`: this APK was made without the listener service. */
  private fun unsupported(): String? {
    val sdk = Build.VERSION.SDK_INT
    val lowRam = context.getSystemService(ActivityManager::class.java)?.isLowRamDevice == true
    if (sdk < Build.VERSION_CODES.O_MR1 || (lowRam && sdk <= Build.VERSION_CODES.Q)) return "phone"
    return try {
      context.packageManager.getServiceInfo(listener, 0)
      null
    } catch (e: PackageManager.NameNotFoundException) {
      "build"
    }
  }

  /** Asked only about chosen apps. The launcher `<queries>` entry makes them visible. */
  private fun isInstalled(pkg: String): Boolean =
    try {
      context.packageManager.getApplicationInfo(pkg, 0)
      true
    } catch (e: PackageManager.NameNotFoundException) {
      false
    }

  private fun requestRebind() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
    try {
      NotificationListenerService.requestRebind(listener)
    } catch (e: Exception) {
      // The status shows "not connected"; the next status call asks again.
    }
  }

  /** Budget itself, and the default SMS app. The service asks again for every notification: the default can change. */
  private fun neverRead(): Set<String> = setOfNotNull(context.packageName, SmsLookup.defaultSmsApp(context).pkg)

  private fun launcherApps(): String {
    val pm = context.packageManager
    val hidden = neverRead()
    val out = JSONArray()
    pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
      .distinctBy { it.activityInfo.packageName }
      .filter { it.activityInfo.packageName !in hidden }
      .map { it.activityInfo.packageName to it.loadLabel(pm).toString() }
      .sortedBy { (_, label) -> label.lowercase() }
      .forEach { (pkg, label) -> out.put(JSONObject().put("pkg", pkg).put("label", label)) }
    return out.toString()
  }

  private fun ownPage() = Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, listener.flattenToString())

  /** Android refused Budget's own page once, whatever it said before. */
  @Volatile
  private var isOwnPageRefused = false

  /** The page that [openAccessSettings] opens, so that the screen can describe it. */
  private fun accessPage(): AccessPage {
    val sdk = Build.VERSION.SDK_INT
    return AccessPage.of(sdk, sdk >= Build.VERSION_CODES.R && !isOwnPageRefused && isOpenable(ownPage()))
  }

  /** Visible through the plugin's `<queries>` entry. Some phone makers protect the page. */
  private fun isOpenable(intent: Intent): Boolean =
    context.packageManager.resolveActivity(intent, 0)?.activityInfo?.let {
      it.exported && (it.permission == null || context.checkSelfPermission(it.permission) == PackageManager.PERMISSION_GRANTED)
    } == true

  /** Null when neither page can be opened. */
  private fun openAccessSettings(): AccessPage? {
    if (accessPage() == AccessPage.OWN) {
      if (open(ownPage())) return AccessPage.OWN
      isOwnPageRefused = true
    }
    return if (open(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))) AccessPage.LIST else null
  }

  private fun open(intent: Intent): Boolean =
    try {
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      true
    } catch (e: ActivityNotFoundException) {
      false
    } catch (e: SecurityException) {
      false
    }
}
