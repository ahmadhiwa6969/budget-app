package app.budget.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import app.budget.widgets.core.BalanceAccount
import app.budget.widgets.core.BalanceChoice
import app.budget.widgets.core.BalanceSwitch
import app.budget.widgets.core.Stale
import org.json.JSONObject

/** The balance widget's provider (exported). Redraws on the app's refresh broadcast and the hourly system update. */
class BalanceWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
    appWidgetIds.forEach { Balance.redraw(context, it) }
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, appWidgetId: Int, newOptions: Bundle) {
    Balance.redraw(context, appWidgetId)
  }

  override fun onDeleted(context: Context, appWidgetIds: IntArray) {
    appWidgetIds.forEach { WidgetStore.removeWidgetState(context, it) }
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == WidgetStore.ACTION_REFRESH) Balance.redrawAll(context) else super.onReceive(context, intent)
  }
}

/** The parts of the snapshot the balance widget reads. */
internal class BalanceSnapshot(val showAmounts: Boolean, val rtaText: String, val writtenAt: String?, val accounts: List<BalanceAccount>)

internal object Balance {
  private const val RTA_NAME = BalanceSwitch.RTA_NAME
  // PendingIntent slots, after QuickAddRenderer's; request codes are widgetId * 40 + slot (ids are unique across providers).
  private const val SLOT_BODY = 33
  private const val SLOT_ADD = 34
  private const val SLOT_SWITCH = 35

  // Sizes in dp, as in widget_balance.xml and balance_widget_info.xml.
  private const val AMOUNT_TEXT_SP = 20f
  private const val AMOUNT_TEXT_LEAST = 14
  private const val BESIDE_AMOUNT = 16 + 8 + 40 + 1 // the padding, +, and 1 for what the launcher rounds
  private const val LEAST_WIDTH = 110

  /** The snapshot when the app is signed in and set up; null shows "Open Budget to get started". */
  fun snapshot(context: Context): BalanceSnapshot? {
    val json = WidgetStore.snapshot(context) ?: return null
    return try {
      val o = JSONObject(json)
      if (!o.optBoolean("ready", false) || o.isNull("budgetId")) return null
      val arr = o.optJSONArray("accounts")
      val accounts = ArrayList<BalanceAccount>()
      if (arr != null) for (i in 0 until arr.length()) {
        val a = arr.optJSONObject(i) ?: continue
        val id = a.optString("id").takeIf { it.isNotEmpty() } ?: continue
        accounts.add(BalanceAccount(id, a.optString("name"), a.optString("balanceText", "•••••")))
      }
      BalanceSnapshot(o.optBoolean("showAmounts", true), o.optString("rtaText", "•••••"), o.optString("writtenAt").takeIf { it.isNotEmpty() }, accounts)
    } catch (e: Exception) {
      null
    }
  }

  fun choice(context: Context, widgetId: Int): BalanceChoice? {
    val json = WidgetStore.widgetState(context, widgetId) ?: return null
    return try {
      val o = JSONObject(json)
      when (o.optString("kind")) {
        "rta" -> BalanceChoice(null)
        "account" -> o.optString("accountId").takeIf { it.isNotEmpty() }?.let { BalanceChoice(it) }
        else -> null
      }
    } catch (e: Exception) {
      null
    }
  }

  fun saveChoice(context: Context, widgetId: Int, accountId: String?) {
    val o = JSONObject().put("kind", if (accountId == null) "rta" else "account")
    if (accountId != null) o.put("accountId", accountId)
    WidgetStore.setWidgetState(context, widgetId, o.toString())
  }

  fun widgetIds(context: Context): IntArray =
    AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, BalanceWidget::class.java))

  fun redrawAll(context: Context) = widgetIds(context).forEach { redraw(context, it) }

  fun redraw(context: Context, id: Int) {
    val m = AppWidgetManager.getInstance(context)
    m.updateAppWidget(id, views(context, id, m.getAppWidgetOptions(id)))
  }

  private fun views(context: Context, id: Int, options: Bundle?): RemoteViews {
    val snap = snapshot(context)
    val choice = choice(context, id)
    // A deleted or closed account is missing from the snapshot's open accounts: fall back to Ready to Assign (keeps the switcher reachable).
    val account = choice?.accountId?.let { aid -> snap?.accounts?.firstOrNull { it.id == aid } }
    if (snap == null || choice == null) return QuickAddRenderer.empty(context, id)

    val v = RemoteViews(context.packageName, R.layout.widget_balance)
    v.setTextViewText(R.id.bal_name, account?.name ?: RTA_NAME)
    val room = (QuickAddRenderer.leastWidth(options, LEAST_WIDTH) - BESIDE_AMOUNT) * context.resources.displayMetrics.density
    val amount = QuickAddRenderer.amountFit(context, AMOUNT_TEXT_SP, AMOUNT_TEXT_LEAST).amount(account?.balanceText ?: snap.rtaText, room)
    v.setTextViewText(R.id.bal_amount, amount.text)
    v.setTextViewTextSize(R.id.bal_amount, TypedValue.COMPLEX_UNIT_PX, amount.size)
    val hours = Stale.hoursAgo(snap.writtenAt, System.currentTimeMillis())
    if (hours != null) {
      v.setTextViewText(R.id.bal_stale, Stale.label(hours))
      v.setViewVisibility(R.id.bal_stale, View.VISIBLE)
    } else {
      v.setViewVisibility(R.id.bal_stale, View.GONE)
    }
    val body = if (account != null) "budgetapp://accounts/${account.id}" else "budgetapp://plan"
    val add = if (account != null) "budgetapp://add?accountId=${account.id}" else "budgetapp://add"
    v.setOnClickPendingIntent(R.id.bal_root, QuickAddRenderer.openApp(context, id, SLOT_BODY, body))
    v.setOnClickPendingIntent(R.id.bal_add, QuickAddRenderer.openApp(context, id, SLOT_ADD, add))
    v.setOnClickPendingIntent(R.id.bal_switch, switcher(context, id))
    return v
  }

  /** The name + ▾ tap: the "Show on widget" chooser over the home screen (never the app). */
  private fun switcher(context: Context, id: Int): PendingIntent {
    val intent = Intent(context, BalanceSwitchActivity::class.java)
      .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
      .setData(Uri.parse("budgetwidget://balance/$id/$SLOT_SWITCH"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(context, id * 40 + SLOT_SWITCH, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}
