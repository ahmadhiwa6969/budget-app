package app.budget.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.widget.ArrayAdapter
import android.widget.ListView
import android.widget.TextView

/**
 * Shown when a balance widget is placed: Ready to Assign first, then the open accounts. The choice is
 * stored per widget id. Without a ready snapshot it only says "Open Budget to get started" and cancels.
 */
class BalanceConfigActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setResult(RESULT_CANCELED)
    val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) return finish()

    val snap = Balance.snapshot(this)
    if (snap == null) {
      val text = TextView(this)
      text.text = getString(R.string.budget_widget_open_app)
      text.textSize = 16f
      text.setPadding(48, 48, 48, 48)
      text.setOnClickListener { finish() }
      setContentView(text)
      return
    }

    // Ready to Assign first (null id), then accounts in snapshot order.
    val ids: List<String?> = listOf<String?>(null) + snap.accounts.map { it.id }
    val labels = listOf("Ready to Assign") + snap.accounts.map { it.name }
    setTitle("Show on widget")
    val list = ListView(this)
    list.adapter = ArrayAdapter(this, android.R.layout.simple_list_item_1, labels)
    list.setOnItemClickListener { _, _, position, _ ->
      Balance.saveChoice(this, widgetId, ids[position])
      Balance.redraw(this, widgetId)
      setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))
      finish()
    }
    setContentView(list)
  }
}
