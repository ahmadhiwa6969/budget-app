package app.budget.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.CheckedTextView
import android.widget.ImageView
import android.widget.ListView
import app.budget.widgets.core.Tab

/**
 * A small dialog over the home screen listing accounts, categories or people from the widget snapshot.
 * Picking one updates the quick add widget and closes; it never launches the full app (except
 * "+ New person", which opens the app where people are created).
 */
class PickerActivity : Activity() {
  private class Option(val id: String?, val label: String, val link: String? = null, val color: Int? = null)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    val field = intent.getStringExtra(EXTRA_FIELD)
    val snap = QuickAdd.snapshotOrNull(this)
    val state = snap?.let { QuickAdd.state(this, widgetId, it) }
    if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID || snap == null || state == null) return finish()

    val selected: String?
    val options: List<Option>
    when (field) {
      FIELD_ACCOUNT -> {
        setTitle(if (state.tab == Tab.TRANSFER) "From account" else "Account")
        options = state.accountChoices(snap).map { Option(it.id, "${it.name} · ${it.currency}") }
        selected = state.accountId
      }
      FIELD_TO_ACCOUNT -> {
        setTitle("To account")
        options = state.toAccountChoices(snap).map { Option(it.id, "${it.name} · ${it.currency}") }
        selected = state.toAccountId
      }
      FIELD_CATEGORY -> {
        setTitle("Category")
        options = state.categoryChoices(snap).map { Option(it.id, it.name, null, CategoryDot.color(it.color)) }
        selected = state.categoryId
      }
      FIELD_PERSON -> {
        setTitle("Person")
        // "Lent to …" people are categories in Money owed; "I owe …" people are liability accounts.
        val create = if (state.loanKind.owesMe) "budgetapp://categories" else "budgetapp://accounts"
        options = state.personChoices(snap).map { Option(it.id, it.name) } + Option(null, "+ New person", create)
        selected = state.personId
      }
      else -> return finish()
    }

    val list = ListView(this)
    list.choiceMode = ListView.CHOICE_MODE_SINGLE
    list.adapter = if (field == FIELD_CATEGORY) {
      object : ArrayAdapter<Option>(this, R.layout.picker_category_row, R.id.picker_text, options) {
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
          val row = super.getView(position, convertView, parent)
          val o = options[position]
          row.findViewById<CheckedTextView>(R.id.picker_text).apply {
            text = o.label
            // The row is not Checkable, so ListView will not tick it for us.
            isChecked = (parent as ListView).isItemChecked(position)
          }
          row.findViewById<ImageView>(R.id.picker_dot).apply {
            visibility = if (o.color == null) View.INVISIBLE else View.VISIBLE
            if (o.color != null) setColorFilter(o.color)
          }
          return row
        }
      }
    } else {
      ArrayAdapter(this, android.R.layout.simple_list_item_single_choice, options.map { it.label })
    }
    options.indexOfFirst { it.id != null && it.id == selected }.takeIf { it >= 0 }?.let { list.setItemChecked(it, true) }
    list.setOnItemClickListener { _, _, position, _ ->
      val o = options[position]
      if (o.link != null) {
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(o.link)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return@setOnItemClickListener finish()
      }
      val next = QuickAdd.change(this, widgetId) { s ->
        when (field) {
          FIELD_ACCOUNT -> s.withAccount(o.id)
          FIELD_TO_ACCOUNT -> s.withToAccount(o.id)
          FIELD_CATEGORY -> s.withCategory(o.id)
          else -> s.withPerson(o.id)
        }
      }
      // Paid back with no earlier category for this person: ask for one now.
      if (field == FIELD_PERSON && next?.needsCategoryPick == true) startActivity(PickerActivity.intent(this, widgetId, FIELD_CATEGORY))
      finish()
    }
    setContentView(list)
  }

  companion object {
    const val EXTRA_FIELD = "field"
    const val FIELD_ACCOUNT = "account"
    const val FIELD_TO_ACCOUNT = "toAccount"
    const val FIELD_CATEGORY = "category"
    const val FIELD_PERSON = "person"

    fun intent(context: Context, widgetId: Int, field: String): Intent =
      Intent(context, PickerActivity::class.java)
        .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
        .putExtra(EXTRA_FIELD, field)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  }
}
