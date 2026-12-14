package app.budget.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Build
import android.widget.ArrayAdapter
import android.widget.ListView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import app.budget.widgets.core.CategoryGroup
import app.budget.widgets.core.CategoryGroups
import app.budget.widgets.core.CategoryTree
import app.budget.widgets.core.SnapCategory
import app.budget.widgets.core.Tab

/**
 * A small dialog over the home screen listing accounts, categories or people from the widget snapshot.
 * Picking one updates the quick add widget and closes; it never launches the full app (except
 * "+ New person", which opens the app where people are created). Categories come in two levels: the
 * groups first, then the picked group's categories (one Activity, swapping adapters).
 */
class PickerActivity : Activity() {
  private val muted by lazy { getColor(R.color.budget_widget_muted) }
  private class Option(val id: String?, val label: String, val link: String? = null)

  private var widgetId = AppWidgetManager.INVALID_APPWIDGET_ID
  private var field: String? = null
  private lateinit var list: ListView

  // The category picker's two levels: [tree] is built once; [openGroup] is the group shown (null = level 1).
  private var tree: CategoryTree? = null
  private var selectedCategory: String? = null
  private var openGroup: CategoryGroup? = null
  private var backCallback: Any? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
    field = intent.getStringExtra(EXTRA_FIELD)
    val snap = QuickAdd.snapshotOrNull(this)
    val state = snap?.let { QuickAdd.state(this, widgetId, it) }
    if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID || snap == null || state == null) return finish()

    list = ListView(this)
    if (field == FIELD_CATEGORY) {
      selectedCategory = state.categoryId
      val t = CategoryGroups.build(state.categoryChoices(snap), state.categoryId)
      tree = t
      if (t.flat) showCategories("Category", t.flatChoices, back = false) else showGroups()
      setContentView(list)
      return
    }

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
      FIELD_PERSON -> {
        setTitle("Person")
        // "Lent to …" people are categories in Money owed; "I owe …" people are liability accounts.
        val create = if (state.loanKind.owesMe) "budgetapp://categories" else "budgetapp://accounts"
        options = state.personChoices(snap).map { Option(it.id, it.name) } + Option(null, "+ New person", create)
        selected = state.personId
      }
      else -> return finish()
    }

    list.choiceMode = ListView.CHOICE_MODE_SINGLE
    list.adapter = ArrayAdapter(this, android.R.layout.simple_list_item_single_choice, options.map { it.label })
    options.indexOfFirst { it.id != null && it.id == selected }.takeIf { it >= 0 }?.let { list.setItemChecked(it, true) }
    list.setOnItemClickListener { _, _, position, _ ->
      val o = options[position]
      if (o.link != null) {
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(o.link)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return@setOnItemClickListener finish()
      }
      pick(o.id)
    }
    setContentView(list)
  }

  /** Saves the pick on the widget and closes. */
  private fun pick(id: String?) {
    val f = field
    val next = QuickAdd.change(this, widgetId) { s ->
      when (f) {
        FIELD_ACCOUNT -> s.withAccount(id)
        FIELD_TO_ACCOUNT -> s.withToAccount(id)
        FIELD_CATEGORY -> s.withCategory(id)
        else -> s.withPerson(id)
      }
    }
    // Paid back with no earlier category for this person: ask for one now.
    if (f == FIELD_PERSON && next?.needsCategoryPick == true) startActivity(PickerActivity.intent(this, widgetId, FIELD_CATEGORY))
    finish()
  }

  /** Level 1: Ready to Assign (when offered), then one row per group with its category count. */
  private fun showGroups() {
    val t = tree ?: return
    openGroup = null
    setBackToGroups(false)
    setTitle("Category")
    val rta = t.rta
    val rows = ArrayList<PickerRow>()
    if (rta != null) rows += PickerRow(rta.name, dot = CategoryDot.color(rta.color, muted), checked = t.rtaChecked)
    t.groups.forEach { g -> rows += PickerRow(g.label, detail = g.count.toString(), dot = CategoryDot.color(g.color, muted), checked = g.checked) }
    list.adapter = PickerRowAdapter(this, rows)
    list.setOnItemClickListener { _, _, position, _ ->
      val i = if (rta != null) position - 1 else position
      if (i < 0) pick(rta?.id) else t.groups.getOrNull(i)?.let { g ->
        openGroup = g
        showCategories(g.name, g.categories, back = true)
      }
    }
    list.setSelection(maxOf(0, if (t.rtaChecked) 0 else t.selectedGroupIndex + if (rta != null) 1 else 0))
  }

  /** Level 2 (or the only level): the categories, with "‹ All groups" first when [back]. */
  private fun showCategories(title: String, categories: List<SnapCategory>, back: Boolean) {
    setBackToGroups(back)
    setTitle(title)
    val offset = if (back) 1 else 0
    val rows = ArrayList<PickerRow>()
    if (back) rows += PickerRow("‹ All groups", checkable = false)
    categories.forEach { c -> rows += PickerRow(c.name, dot = CategoryDot.color(c.color, muted), checked = c.id == selectedCategory) }
    list.adapter = PickerRowAdapter(this, rows)
    list.setOnItemClickListener { _, _, position, _ ->
      if (position < offset) showGroups() else categories.getOrNull(position - offset)?.let { pick(it.id) }
    }
    val sel = categories.indexOfFirst { it.id == selectedCategory }
    list.setSelection(if (sel >= 0) sel + offset else 0)
  }

  /** On Android 13+ with predictive back, Back goes through a callback registered only while a group is open. */
  private fun setBackToGroups(on: Boolean) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val existing = backCallback as OnBackInvokedCallback?
    if (on && existing == null) {
      val cb = OnBackInvokedCallback { showGroups() }
      onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb)
      backCallback = cb
    } else if (!on && existing != null) {
      onBackInvokedDispatcher.unregisterOnBackInvokedCallback(existing)
      backCallback = null
    }
  }

  /** Back from a group returns to the groups; from the groups (or a single list) it closes. */
  @Deprecated("Deprecated in Java")
  @Suppress("DEPRECATION")
  override fun onBackPressed() {
    if (openGroup != null) showGroups() else super.onBackPressed()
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
