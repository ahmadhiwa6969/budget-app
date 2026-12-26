package app.budget.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import app.budget.widgets.core.AmountFit
import app.budget.widgets.core.ChipFit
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
  private val TAB_NAMES = listOf("Expense", "Income", "Transfer", "Loan")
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

  private const val AMOUNT_TEXT_LEAST = 10 // dp; smaller only when the currency code is gone already
  private const val LEAST_WIDTH = 250 // minResizeWidth

  // Sizes in dp, as in budget_widgets_styles.xml and widget_quick_add.xml.
  private const val CHIP_TEXT_SP = 11f
  private const val CHIP_HEIGHT = 30
  private const val CHIP_EDGE = 1 // free, above and below together
  private const val CHIP_PADDING = 6
  private const val DOT_CHIP_START = 16 // 5 + the dot's 8 + 3
  private const val DOT_CHIP_END = 5
  private const val CHIP_GAP = 3
  private const val PADDING = 20
  private const val BESIDE_CHIPS = PADDING + 33 // → with its margin
  private const val TAB_TEXT_SP = 13f
  private const val TAB_PADDING = 6 // so that the names don't touch each other
  private const val PICK_TEXT_SP = 12f
  private const val PICK_TEXT_LEAST = 10
  private const val AROUND_PICK = 12 + 4 + 1 // its padding and margin, and 1 for what the launcher rounds
  private const val AMOUNT_MARGIN = 6 + 1 // and 1 for what the launcher rounds
  private const val AMOUNT_USUAL = 70 // "IQD 250,000" at its least size; a longer one takes more from the names
  private const val AMOUNT_TEXT_SP = 22f

  private fun dp(context: Context, v: Int) = (v * context.resources.displayMetrics.density).toInt()

  private fun textPaint(context: Context, sp: Float) =
    Paint().apply { textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, context.resources.displayMetrics) }

  /**
   * For an amount in bold, [sp] large at most; below [least] dp the currency code goes. Android 7 can't fit a text by itself, so the size
   * is always sent; later versions ignore it and do the same themselves.
   */
  internal fun amountFit(context: Context, sp: Float, least: Int): AmountFit {
    val paint = textPaint(context, sp).apply {
      typeface = Typeface.DEFAULT_BOLD
      fontFeatureSettings = "tnum"
    }
    return AmountFit(paint.textSize, minOf(paint.textSize, dp(context, least).toFloat())) { paint.measureText(it) }
  }

  /** The narrowest a widget is on this phone, in dp; else [least], the least it can be made. */
  internal fun leastWidth(options: Bundle?, least: Int): Int =
    (options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) ?: 0).takeIf { it > 0 } ?: least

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

  /** The names beside the amount: account, person and category, each with the field that a tap on it chooses. */
  private fun picks(state: WidgetState, snap: Snapshot): List<Pair<ChipFit.Pick, String>> {
    val account = snap.account(state.accountId)
    val accountPick = (account?.let { ChipFit.Pick(it.name, " · ${it.currency}") } ?: ChipFit.Pick("Account")) to PickerActivity.FIELD_ACCOUNT
    val categoryPick = ChipFit.Pick(snap.category(state.categoryId)?.name ?: "Category") to PickerActivity.FIELD_CATEGORY
    return when (state.tab) {
      Tab.EXPENSE, Tab.INCOME -> listOf(accountPick)
      // In the picks row, so the status line (over the chip row) never hides the accounts.
      Tab.TRANSFER -> listOfNotNull(
        ChipFit.Pick("From ${account?.name ?: "…"}") to PickerActivity.FIELD_ACCOUNT,
        ChipFit.Pick("To ${snap.account(state.toAccountId)?.name ?: "…"}") to PickerActivity.FIELD_TO_ACCOUNT,
        categoryPick.takeIf { state.categoryRequired },
      )
      Tab.LOAN -> listOfNotNull(
        ChipFit.Pick(state.personChoices(snap).firstOrNull { it.id == state.personId }?.name ?: "Person") to PickerActivity.FIELD_PERSON,
        accountPick,
        categoryPick.takeIf { state.loanKind == LoanKind.BORROWED || state.loanKind == LoanKind.PAID_BACK },
      )
    }
  }

  /** The texts of the amount and the [picks] beside it: a longer amount takes its room from the names. */
  private fun setAmountRow(v: RemoteViews, context: Context, state: WidgetState, snap: Snapshot, picks: List<ChipFit.Pick>, width: Int) {
    val paint = textPaint(context, PICK_TEXT_SP)
    val row = amountFit(context, AMOUNT_TEXT_SP, AMOUNT_TEXT_LEAST).row(
      amountText(state, snap),
      dp(context, width - PADDING - AMOUNT_MARGIN).toFloat(),
      dp(context, AMOUNT_USUAL).toFloat(),
      picks,
      dp(context, AROUND_PICK).toFloat(),
      minOf(1f, dp(context, PICK_TEXT_LEAST) / paint.textSize),
    ) { paint.measureText(it) }
    row.picks.texts.forEachIndexed { i, text ->
      v.setTextViewText(PICKS[i], text)
      v.setTextViewTextSize(PICKS[i], TypedValue.COMPLEX_UNIT_PX, paint.textSize * row.picks.scale)
    }
    v.setTextViewText(R.id.qa_amount, row.amount.text)
    v.setTextViewTextSize(R.id.qa_amount, TypedValue.COMPLEX_UNIT_PX, row.amount.size)
  }

  /** Only what a key press changes: the amount with the names beside it, and whether Save is enabled. For partiallyUpdateAppWidget. */
  fun keys(context: Context, state: WidgetState, snap: Snapshot, options: Bundle?): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_quick_add).apply {
      setAmountRow(this, context, state, snap, picks(state, snap).map { it.first }, leastWidth(options, LEAST_WIDTH))
      setBoolean(R.id.qa_save, "setEnabled", state.canSave)
    }

  private class Chip(val name: String, val text: String, val selected: Boolean, val click: PendingIntent, val dot: Int? = null)

  fun full(context: Context, widgetId: Int, state: WidgetState, snap: Snapshot, options: Bundle?): RemoteViews {
    val v = RemoteViews(context.packageName, R.layout.widget_quick_add)
    val ink = context.getColor(R.color.budget_widget_ink)
    val muted = context.getColor(R.color.budget_widget_muted)
    val onInk = context.getColor(R.color.budget_widget_on_ink)
    val onAccent = context.getColor(R.color.budget_widget_on_accent)
    val compact = (options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT) ?: 0).let { it in 1 until 250 }
    val width = leastWidth(options, LEAST_WIDTH)

    // Tabs: large text grows only as far as the longest name stays whole.
    val tabPaint = textPaint(context, TAB_TEXT_SP)
    val tabRoom = dp(context, (width - PADDING) / Tab.entries.size - TAB_PADDING).toFloat()
    val tabSize = ChipFit.oneLine(tabPaint.textSize, TAB_NAMES.maxOf { tabPaint.measureText(it) }, tabRoom)
    Tab.entries.forEachIndexed { i, tab ->
      val on = tab == state.tab
      v.setInt(TABS[i], "setBackgroundResource", if (on) R.drawable.qa_tab_selected else 0)
      v.setTextColor(TABS[i], if (on) onInk else muted)
      v.setTextViewText(TABS[i], TAB_NAMES[i])
      v.setTextViewTextSize(TABS[i], TypedValue.COMPLEX_UNIT_PX, tabSize)
      v.setOnClickPendingIntent(TABS[i], action(context, widgetId, SLOT_TAB + i, QuickAddActionReceiver.ACTION_TAB, tab.name))
    }

    // Chip row
    val name = { id: String? -> snap.category(id)?.name }
    val chips = ArrayList<Chip>()
    var more = false
    val paint = textPaint(context, CHIP_TEXT_SP)
    // Every chip the same, also those with one line.
    // Kurdish and Arabic tails go below a Latin line. The two lines stand in the middle, so half of what is added is below them.
    val names = (snap.expenseChips + snap.incomeChips + listOfNotNull(state.categoryId)).mapNotNull { name(it) }.filter { ' ' in it }
    val beyond = ChipFit.beyond(-paint.ascent(), paint.descent(), names.map { text ->
      Rect().also { paint.getTextBounds(text, 0, text.length, it) }.let { -it.top.toFloat() to it.bottom.toFloat() }
    })
    val chipSize = ChipFit.textSize(paint.textSize, paint.descent() - paint.ascent() + beyond, dp(context, CHIP_HEIGHT - CHIP_EDGE).toFloat())
    paint.textSize = chipSize
    val textWidth = { text: String -> paint.measureText(text) }
    when (state.tab) {
      Tab.EXPENSE, Tab.INCOME -> {
        val ids = (if (state.tab == Tab.EXPENSE) snap.expenseChips else snap.incomeChips)
          .filter { id -> state.categoryChoices(snap).any { it.id == id } }
        val room = dp(context, width - BESIDE_CHIPS).toFloat()
        val around = dp(context, DOT_CHIP_START + DOT_CHIP_END + CHIP_GAP + 1).toFloat() // 1 for what the launcher rounds
        ChipFit.fit(ids, state.categoryId, room, around, { name(it) ?: "" }, textWidth).forEachIndexed { i, (id, text) ->
          chips += Chip(name(id) ?: "", text, id == state.categoryId, action(context, widgetId, SLOT_CHIP + i, QuickAddActionReceiver.ACTION_CHIP, id), CategoryDot.color(snap.category(id)?.color, muted))
        }
        more = true
      }
      Tab.TRANSFER -> Unit
      Tab.LOAN -> {
        LoanKind.entries.forEachIndexed { i, k ->
          chips += Chip(k.label, ChipFit.lines(k.label, textWidth), k == state.loanKind, action(context, widgetId, SLOT_CHIP + i, QuickAddActionReceiver.ACTION_LOAN_KIND, k.name))
        }
      }
    }
    CHIPS.forEachIndexed { i, id ->
      val chip = chips.getOrNull(i)
      if (chip == null) {
        v.setViewVisibility(CHIP_FRAMES[i], View.GONE)
      } else {
        v.setViewVisibility(CHIP_FRAMES[i], View.VISIBLE)
        v.setViewVisibility(DOTS[i], if (chip.dot == null) View.GONE else View.VISIBLE)
        // A selected chip is filled with the accent green, which is also a category colour
        // (Everyday, Goals): invert the dot to white there so it never disappears into the fill.
        if (chip.dot != null) v.setInt(DOTS[i], "setColorFilter", if (chip.selected) onAccent else chip.dot)
        // Room for the dot before the centred name.
        if (chip.dot == null) v.setViewPadding(id, dp(context, CHIP_PADDING), 0, dp(context, CHIP_PADDING), 0)
        else v.setViewPadding(id, dp(context, DOT_CHIP_START), 0, dp(context, DOT_CHIP_END), 0)
        v.setTextViewText(id, chip.text)
        v.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_PX, chipSize)
        v.setContentDescription(id, chip.name)
        // If it gets narrower than it was measured, a single word ends in dots instead of breaking.
        v.setInt(id, "setMaxLines", chip.text.lines().size)
        v.setInt(id, "setBackgroundResource", if (chip.selected) R.drawable.qa_chip_selected else R.drawable.qa_chip)
        v.setTextColor(id, if (chip.selected) onAccent else ink)
        v.setOnClickPendingIntent(id, chip.click)
      }
    }
    v.setViewVisibility(R.id.qa_chip_more, if (more) View.VISIBLE else View.GONE)
    if (more) v.setOnClickPendingIntent(R.id.qa_chip_more, picker(context, widgetId, SLOT_CHIP + 4, PickerActivity.FIELD_CATEGORY))

    // Names, amount, keypad, Save
    val picks = picks(state, snap)
    PICKS.forEachIndexed { i, id ->
      val pick = picks.getOrNull(i)
      v.setViewVisibility(id, if (pick == null) View.GONE else View.VISIBLE)
      if (pick != null) {
        v.setContentDescription(id, pick.first.name + pick.first.extra)
        v.setOnClickPendingIntent(id, picker(context, widgetId, SLOT_PICK + i, pick.second))
      }
    }
    setAmountRow(v, context, state, snap, picks.map { it.first }, width)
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

  /** budgetapp://add?mode=…&accountId=… (and &loan=… on the Loan tab) for "Couldn't save — tap to open". */
  private fun addLink(state: WidgetState): String {
    val mode = when (state.tab) {
      Tab.EXPENSE -> "expense"
      Tab.INCOME -> "income"
      Tab.TRANSFER -> "transfer"
      Tab.LOAN -> "loan"
    }
    val b = Uri.Builder().scheme("budgetapp").authority("add").appendQueryParameter("mode", mode)
    if (state.tab == Tab.LOAN) b.appendQueryParameter("loan", state.loanKind.kind)
    state.accountId?.let { b.appendQueryParameter("accountId", it) }
    return b.build().toString()
  }
}
