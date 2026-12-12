package app.budget.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.os.Bundle
import android.widget.ListView
import app.budget.widgets.core.BalanceSwitch

/**
 * The balance widget's ▾ switcher: a small dialog over the home screen, Ready to Assign then the open
 * accounts with their balances. Picking one saves the widget's choice, redraws it and closes; it never
 * opens the app. Separate from BalanceConfigActivity, so the placement flow (and its result) is untouched.
 */
class BalanceSwitchActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    val snap = Balance.snapshot(this)
    if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID || snap == null) return finish()

    val rows = BalanceSwitch.rows(snap.rtaText, snap.accounts, Balance.choice(this, widgetId))
    setTitle("Show on widget")
    val list = ListView(this)
    list.adapter = PickerRowAdapter(this, rows.map { PickerRow(it.label, detail = it.amount, checked = it.checked) })
    list.setOnItemClickListener { _, _, position, _ ->
      Balance.saveChoice(this, widgetId, rows[position].accountId)
      Balance.redraw(this, widgetId)
      finish()
    }
    rows.indexOfFirst { it.checked }.takeIf { it > 0 }?.let { list.setSelection(it) }
    setContentView(list)
  }
}
