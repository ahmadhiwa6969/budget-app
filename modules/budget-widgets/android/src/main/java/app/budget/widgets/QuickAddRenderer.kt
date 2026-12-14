package app.budget.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import app.budget.widgets.core.Keypad
import app.budget.widgets.core.LoanKind
import app.budget.widgets.core.Snapshot
import app.budget.widgets.core.Status
import app.budget.widgets.core.Tab
import app.budget.widgets.core.WidgetState

/** RemoteViews for the quick add widget from its state and the app's snapshot. Display only. */
internal object QuickAddRenderer {
  const val SAVING = "Saving…"
  const val FAILED = "Couldn't save — tap to open"
  const val QUEUED = "Queued — saves when Budget opens"
  const val STALLED = "Couldn't start saving — open Budget to finish"


  private val TABS = intArrayOf(R.id.qa_tab_0, R.id.qa_tab_1, R.id.qa_tab_2, R.id.qa_tab_3)
  private val CHIP_FRAMES = intArrayOf(R.id.qa_chipf_0, R.id.qa_chipf_1, R.id.qa_chipf_2, R.id.qa_chipf_3)
  private val DOTS = intArrayOf(R.id.qa_dot_0, R.id.qa_dot_1, R.id.qa_dot_2, R.id.qa_dot_3)
  private val CHIPS = intArrayOf(R.id.qa_chip_0, R.id.qa_chip_1, R.id.qa_chip_2, R.id.qa_chip_3)
  private val PICKS = intArrayOf(R.id.qa_pick_0, R.id.qa_pick_1, R.id.qa_pick_2)
  private val KEYS = listOf(
    R.id.qa_key_0 to "0", R.id.qa_key_1 to "1", R.id.qa_key_2 to "2", R.id.qa_key_3 to "3", R.id.qa_key_4 to "4",
    R.id.qa_key_5 to "5", R.id.qa_key_6 to "6", R.id.qa_key_7 to "7", R.id.qa_key_8 to "8", R.id.qa_key_9 to "9",
    R.id.qa_key_000 to Keypad.TRIPLE_ZERO, R.id.qa_key_dot to Keypad.DOT,
    R.id.qa_key_back to Keypad.BACK, R.id.qa_key_clear to Keypad.CLEAR,
  )

  // PendingIntent request codes: one per (widget id, control).
  private const val SLOT_KEY = 0 // + key index (14)
  private const val SLOT_TAB = 16 // + tab (4)
  private const val SLOT_CHIP = 20 // + chip (5)
  private const val SLOT_PICK = 26 // + pick (3)
  private const val SLOT_SAVE = 30
  private const val SLOT_STATUS = 31
  private const val SLOT_OPEN = 32
  private const val SLOTS = 40

  private fun dp(context: Context, v: Int) = (v * context.resources.displayMetrics.density).toInt()

  private fun code(widgetId: Int, slot: Int) = widgetId * SLOTS + slot

  private fun action(context: Context, widgetId: Int, slot: Int, action: String, arg: String? = null): PendingIntent {
    val intent = Intent(context, QuickAddActionReceiver::class.java)
      .setAction(action)
      // A distinct data URI per control as well, so no two controls ever share a PendingIntent.
      .setData(Uri.parse("budgetwidget://quickadd/$widgetId/$slot"))
      .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
      .putExtra(QuickAddActionReceiver.EXTRA_ARG, arg)
    return PendingIntent.getBroadcast(context, code(widgetId, slot), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun picker(context: Context, widgetId: Int, slot: Int, field: String): PendingIntent =
    PendingIntent.getActivity(
      context,
      code(widgetId, slot),
      PickerActivity.intent(context, widgetId, field).setData(Uri.parse("budgetwidget://picker/$widgetId/$slot")),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  internal fun openApp(context: Context, widgetId: Int, slot: Int, uri: String?): PendingIntent {
    val intent = if (uri != null) {
      Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(context.packageName)
    } else {
      context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(context, code(widgetId, slot), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** "Open Budget to get started": signed out, not set up, or no snapshot. A tap opens the app. */
  fun empty(context: Context, widgetId: Int): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_quick_add_empty).apply {
      setOnClickPendingIntent(R.id.qa_empty_root, openApp(context, widgetId, SLOT_OPEN, null))
    }

  /** The amount text: the currency code, then the typed digits with thousands commas ("IQD 25,000"). */
  private fun amountText(state: WidgetState, snap: Snapshot): String {
    val currency = snap.account(state.amountAccountId())?.currency ?: snap.account(state.accountId)?.currency ?: ""
    return "$currency ${Keypad.group(state.digits)}".trim()
  }

  /** Only what a key press changes: the amount and whether Save is enabled. For partiallyUpdateAppWidget. */
  fun keys(context: Context, state: WidgetState, snap: Snapshot): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_quick_add).apply {
      setTextViewText(R.id.qa_amount, amountText(state, snap))
      setBoolean(R.id.qa_save, "setEnabled", state.canSave)
    }

  private class Chip(val text: String, val selected: Boolean, val click: PendingIntent, val dot: Int? = null)

  fun full(context: Context, widgetId: Int, state: WidgetState, snap: Snapshot, options: Bundle?): RemoteViews {
    val v = RemoteViews(context.packageName, R.layout.widget_quick_add)
    val ink = context.getColor(R.color.budget_widget_ink)
    val muted = context.getColor(R.color.budget_widget_muted)
    val onInk = context.getColor(R.color.budget_widget_on_ink)
    val onAccent = context.getColor(R.color.budget_widget_on_accent)
    val compact = (options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT) ?: 0).let { it in 1 until 250 }
    val narrow = (options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) ?: 0).let { it in 1 until 250 }

    // Tabs
    Tab.entries.forEachIndexed { i, tab ->
      val on = tab == state.tab
      v.setInt(TABS[i], "setBackgroundResource", if (on) R.drawable.qa_tab_selected else 0)
      v.setTextColor(TABS[i], if (on) onInk else muted)
      v.setOnClickPendingIntent(TABS[i], action(context, widgetId, SLOT_TAB + i, QuickAddActionReceiver.ACTION_TAB, tab.name))
    }

    // Chip row and picks
    val name = { id: String? -> snap.category(id)?.name }
    val account = snap.account(state.accountId)
    val accountChip = account?.let { "${it.name} · ${it.currency} ›" } ?: "Account ›"
    val chips = ArrayList<Chip>()
    val picks = ArrayList<Pair<String, PendingIntent>>()
    var more = false
    when (state.tab) {
      Tab.EXPENSE, Tab.INCOME -> {
        val ids = (if (state.tab == Tab.EXPENSE) snap.expenseChips else snap.incomeChips)
          .filter { id -> state.categoryChoices(snap).any { it.id == id } }
        // A category picked with → stays visible as the first chip.
        val picked = state.categoryId
        val shown = if (picked != null && picked !in ids) listOf(picked) + ids else ids
        shown.take(4).forEachIndexed { i, id ->
          chips += Chip(name(id) ?: "", id == state.categoryId, action(context, widgetId, SLOT_CHIP + i, QuickAddActionReceiver.ACTION_CHIP, id), CategoryDot.color(snap.category(id)?.color, muted))
        }
        more = true
        picks += accountChip to picker(context, widgetId, SLOT_PICK, PickerActivity.FIELD_ACCOUNT)
      }
      Tab.TRANSFER -> {
        // In the picks row, so the status line (over the chip row) never hides the accounts.
        picks += "From ${account?.name ?: "…"} ›" to picker(context, widgetId, SLOT_PICK, PickerActivity.FIELD_ACCOUNT)
        picks += "To ${snap.account(state.toAccountId)?.name ?: "…"} ›" to picker(context, widgetId, SLOT_PICK + 1, PickerActivity.FIELD_TO_ACCOUNT)
        if (state.categoryRequired) {
          picks += "${name(state.categoryId) ?: "Category"} ›" to picker(context, widgetId, SLOT_PICK + 2, PickerActivity.FIELD_CATEGORY)
        }
      }
      Tab.LOAN -> {
        LoanKind.entries.forEachIndexed { i, k ->
          chips += Chip(k.label, k == state.loanKind, action(context, widgetId, SLOT_CHIP + i, QuickAddActionReceiver.ACTION_LOAN_KIND, k.name))
        }
        val person = state.personChoices(snap).firstOrNull { it.id == state.personId }?.name
        picks += "${person ?: "Person"} ›" to picker(context, widgetId, SLOT_PICK, PickerActivity.FIELD_PERSON)
        picks += accountChip to picker(context, widgetId, SLOT_PICK + 1, PickerActivity.FIELD_ACCOUNT)
        if (state.loanKind == LoanKind.BORROWED || state.loanKind == LoanKind.PAID_BACK) {
          picks += "${name(state.categoryId) ?: "Category"} ›" to picker(context, widgetId, SLOT_PICK + 2, PickerActivity.FIELD_CATEGORY)
        }
      }
    }
    CHIPS.forEachIndexed { i, id ->
      val chip = chips.getOrNull(i)
      if (chip == null || (narrow && i == 3)) {
        v.setViewVisibility(CHIP_FRAMES[i], View.GONE)
      } else {
        v.setViewVisibility(CHIP_FRAMES[i], View.VISIBLE)
        v.setViewVisibility(DOTS[i], if (chip.dot == null) View.GONE else View.VISIBLE)
        // A selected chip is filled with the accent green, which is also a category colour
        // (Everyday, Goals): invert the dot to white there so it never disappears into the fill.
        if (chip.dot != null) v.setInt(DOTS[i], "setColorFilter", if (chip.selected) onAccent else chip.dot)
        // Room for the dot before the centred name.
        v.setViewPadding(id, if (chip.dot == null) dp(context, 6) else dp(context, 19), 0, dp(context, 6), 0)
        v.setTextViewText(id, chip.text)
        v.setInt(id, "setBackgroundResource", if (chip.selected) R.drawable.qa_chip_selected else R.drawable.qa_chip)
        v.setTextColor(id, if (chip.selected) onAccent else ink)
        v.setOnClickPendingIntent(id, chip.click)
      }
    }
    v.setViewVisibility(R.id.qa_chip_more, if (more) View.VISIBLE else View.GONE)
    if (more) v.setOnClickPendingIntent(R.id.qa_chip_more, picker(context, widgetId, SLOT_CHIP + 4, PickerActivity.FIELD_CATEGORY))
    PICKS.forEachIndexed { i, id ->
      val pick = picks.getOrNull(i)
      v.setViewVisibility(id, if (pick == null) View.GONE else View.VISIBLE)
      if (pick != null) {
        v.setTextViewText(id, pick.first)
        v.setOnClickPendingIntent(id, pick.second)
      }
    }

    // Amount, keypad, Save
    v.setTextViewText(R.id.qa_amount, amountText(state, snap))
    v.setTextViewTextSize(R.id.qa_amount, TypedValue.COMPLEX_UNIT_SP, if (compact) 18f else 22f)
    KEYS.forEachIndexed { i, (id, key) ->
      v.setOnClickPendingIntent(id, action(context, widgetId, SLOT_KEY + i, QuickAddActionReceiver.ACTION_KEY, key))
      v.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, if (compact) 16f else 20f)
    }
    v.setViewVisibility(R.id.qa_key_dot, if (state.decimals > 0) View.VISIBLE else View.INVISIBLE)
    v.setBoolean(R.id.qa_save, "setEnabled", state.canSave)
    v.setOnClickPendingIntent(R.id.qa_save, action(context, widgetId, SLOT_SAVE, QuickAddActionReceiver.ACTION_SAVE))

    // Status line over the chip row: it never covers the amount or the account pick.
    val status = when (state.shownStatus) {
      Status.IDLE -> null
      Status.SAVING -> SAVING
      Status.SAVED -> WidgetState.savedText(state.message ?: "", snap.showAmounts)
      Status.FAILED -> FAILED
      Status.QUEUED -> QUEUED
      Status.STALLED -> STALLED
    }
    v.setViewVisibility(R.id.qa_status, if (status == null) View.GONE else View.VISIBLE)
    if (status != null) {
      v.setTextViewText(R.id.qa_status, status)
      v.setOnClickPendingIntent(
        R.id.qa_status,
        when (state.shownStatus) {
          Status.FAILED -> openApp(context, widgetId, SLOT_STATUS, addLink(state))
          // Opening Budget applies the queue.
          Status.QUEUED, Status.STALLED -> openApp(context, widgetId, SLOT_STATUS, null)
          else -> action(context, widgetId, SLOT_STATUS, QuickAddActionReceiver.ACTION_DISMISS)
        },
      )
    }
    return v
  }

  /** budgetapp://add?mode=…&accountId=… for "Couldn't save — tap to open". */
  private fun addLink(state: WidgetState): String {
    val mode = when (state.tab) {
      Tab.EXPENSE -> "expense"
      Tab.INCOME -> "income"
      Tab.TRANSFER -> "transfer"
      Tab.LOAN -> when (state.loanKind) {
        LoanKind.LENT -> "expense"
        LoanKind.REPAID -> "income"
        LoanKind.BORROWED, LoanKind.PAID_BACK -> "transfer"
      }
    }
    val b = Uri.Builder().scheme("budgetapp").authority("add").appendQueryParameter("mode", mode)
    state.accountId?.let { b.appendQueryParameter("accountId", it) }
    return b.build().toString()
  }
}
