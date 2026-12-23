package app.budget.capture

import android.content.Context
import android.provider.Telephony
import android.telephony.TelephonyManager
import app.budget.capture.core.DefaultSmsApp

/** Asks Android for the default SMS app now; it can change after the apps were chosen. Never throws. */
object SmsLookup {
  fun defaultSmsApp(context: Context) = DefaultSmsApp(
    pkg = attempt { Telephony.Sms.getDefaultSmsPackage(context) },
    // Unknown counts as yes, so that a failed lookup never lets an SMS app through.
    canReceiveSms = attempt { context.getSystemService(TelephonyManager::class.java)?.isSmsCapable } ?: true,
  )

  private fun <T> attempt(ask: () -> T?): T? =
    try {
      ask()
    } catch (e: Exception) {
      null
    }
}
