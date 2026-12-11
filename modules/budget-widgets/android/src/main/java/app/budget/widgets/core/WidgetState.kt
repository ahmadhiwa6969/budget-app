package app.budget.widgets.core

enum class Tab { EXPENSE, INCOME, TRANSFER, LOAN }

/** The Loan tab's choices; [kind] is the WidgetEntryKind name in src/features/widgets/entries.ts. */
enum class LoanKind(val kind: String, val label: String) {
  LENT("lent", "Lent"),
  REPAID("repaid", "Got paid back"),
  BORROWED("borrowed", "Borrowed"),
  PAID_BACK("paidBack", "Paid back");

  /** Lent / Got paid back pick a "Lent to …" category; Borrowed / Paid back an "I owe …" account. */
  val owesMe: Boolean get() = this == LENT || this == REPAID
}

enum class Status { IDLE, SAVING, SAVED, FAILED, QUEUED }

/** Mirrors WidgetEntry in src/features/widgets/entries.ts (field names and kinds). */
data class WidgetEntry(
  val clientId: String,
  val budgetId: String,
  val kind: String,
  val amount: Long,
  val accountId: String,
  val toAccountId: String?,
  val categoryId: String?,
  val personId: String?,
  val date: String,
)

/** The result the app recorded for an entry (WidgetStore.resultFor): ok with a label, or an error. */
data class SaveResult(val clientId: String, val ok: Boolean, val text: String)

/**
 * One quick add widget's state, stored per widget id so it survives process death. Pure: the widget
 * reconciles it with the latest snapshot before showing or saving it. No money math beyond the keypad.
 */
data class WidgetState(
  val tab: Tab = Tab.EXPENSE,
  val digits: String = "",
  /** The selected chip or picked category (the transfer / paid back / borrowed category on those tabs). */
  val categoryId: String? = null,
  /** The user's account; the from-account on Transfer. */
  val accountId: String? = null,
  val toAccountId: String? = null,
  val personId: String? = null,
  val loanKind: LoanKind = LoanKind.LENT,
  val status: Status = Status.IDLE,
  /** The saved label while [Status.SAVED]. */
  val message: String? = null,
  val pendingClientId: String? = null,
  /** When [status] was set (ms), for the 2 s "Saved" and 10 s "Queued" timeouts. */
  val since: Long = 0,
  /** Set by [reconcile]: decimals of the currency the amount is typed in. */
  val decimals: Int = 0,
  /** Set by [reconcile]: the tab needs a category (a transfer with exactly one liability side, paid back). */
  val categoryRequired: Boolean = false,
) {
  /** Keeps the account; clears the amount and the tab's picks. A save in flight stays guarded. */
  fun withTab(t: Tab): WidgetState =
    copy(
      tab = t, digits = "", categoryId = null, toAccountId = null, personId = null,
      status = if (status == Status.SAVING) status else Status.IDLE, message = null,
    )

  /** Keys are ignored while saving (the status line covers the amount); any other status clears. */
  fun withKey(key: String): WidgetState =
    if (status == Status.SAVING) this else copy(digits = Keypad.applyKey(digits, key, decimals), status = Status.IDLE, message = null)

  fun withLoanKind(k: LoanKind): WidgetState =
    copy(loanKind = k, personId = if (k.owesMe == loanKind.owesMe) personId else null, categoryId = null)

  fun withCategory(id: String?): WidgetState = copy(categoryId = id)

  fun withAccount(id: String?): WidgetState = copy(accountId = id)

  fun withToAccount(id: String?): WidgetState = copy(toAccountId = id)

  /** A new person also drops the category, so Paid back picks up that liability's last category. */
  fun withPerson(id: String?): WidgetState = copy(personId = id, categoryId = if (id == personId) categoryId else null)

  /** The account whose currency the amount is in: the liability for Borrowed, else [accountId]. */
  fun amountAccountId(): String? = if (tab == Tab.LOAN && loanKind == LoanKind.BORROWED) personId else accountId

  /** Paid back with a person but no category: the widget opens the category picker. */
  val needsCategoryPick: Boolean
    get() = tab == Tab.LOAN && loanKind == LoanKind.PAID_BACK && personId != null && categoryId == null

  /** Accounts the account chip offers: any open account on Transfer (the from side), else on-budget ones. */
  fun accountChoices(s: Snapshot): List<SnapAccount> = if (tab == Tab.TRANSFER) s.accounts else s.accounts.filter { !it.isLiability }

  /** Transfer destinations: any open account but the from-account. */
  fun toAccountChoices(s: Snapshot): List<SnapAccount> = s.accounts.filter { it.id != accountId }

  /** "Lent to …" people for Lent / Got paid back, "I owe …" accounts for Borrowed / Paid back. */
  fun personChoices(s: Snapshot): List<SnapPerson> = if (loanKind.owesMe) s.lentPeople else s.owePeople

  /** Categories the category picker offers on this tab (call on a reconciled state). */
  fun categoryChoices(s: Snapshot): List<SnapCategory> = s.categories.filter { categoryAllowed(s, it) }

  private fun categoryAllowed(s: Snapshot, c: SnapCategory): Boolean = when {
    tab == Tab.LOAN && loanKind.owesMe -> false // the person is the category
    tab == Tab.TRANSFER && !categoryRequired -> false
    // Ready to Assign fits only money coming in (income, borrowing); spending needs a spending category.
    c.isRta -> when (tab) {
      Tab.INCOME -> true
      Tab.TRANSFER -> s.account(accountId)?.isLiability == true
      Tab.LOAN -> loanKind == LoanKind.BORROWED
      Tab.EXPENSE -> false
    }
    else -> c.systemKey == null
  }

  /**
   * Drops whatever the snapshot no longer has (closed or deleted accounts, categories, people), falls back
   * to the snapshot's defaults, and fills the tab's default category. Never selects a closed account.
   */
  fun reconcile(s: Snapshot): WidgetState {
    val usable = accountChoices(s)
    val account = s.account(accountId)?.takeIf { it in usable }
      ?: s.account(s.defaultAccountId)?.takeIf { it in usable }
      ?: usable.firstOrNull()
    val to = s.account(toAccountId)?.takeIf { tab == Tab.TRANSFER && it.id != account?.id }
    val person = personId?.takeIf { id -> tab == Tab.LOAN && personChoices(s).any { it.id == id } }
    val required = when (tab) {
      Tab.TRANSFER -> account != null && to != null && account.isLiability != to.isLiability
      Tab.LOAN -> loanKind == LoanKind.PAID_BACK
      else -> false
    }
    val picked = copy(accountId = account?.id, toAccountId = to?.id, personId = person, categoryRequired = required)
    val allowed = { id: String? -> s.category(id)?.takeIf { picked.categoryAllowed(s, it) }?.id }
    val category = allowed(categoryId) ?: when {
      tab == Tab.INCOME -> allowed(s.incomeChips.firstOrNull())
      tab == Tab.LOAN && loanKind == LoanKind.BORROWED && person != null -> allowed(s.rtaId)
      tab == Tab.LOAN && loanKind == LoanKind.PAID_BACK && person != null -> allowed(s.lastCategoryByLiability[person])
      else -> null
    }
    val next = picked.copy(categoryId = category)
    val decimals = s.account(next.amountAccountId())?.decimals ?: account?.decimals ?: 0
    return next.copy(decimals = decimals, digits = Keypad.fit(digits, decimals))
  }

  /** The entry to queue, or null while the amount is 0 or a required pick is missing. */
  fun toEntry(clientId: String, budgetId: String, date: String): WidgetEntry? {
    val amount = Keypad.toMinor(digits, decimals)
    val account = accountId
    if (amount <= 0 || account == null) return null
    if (categoryRequired && categoryId == null) return null
    fun entry(kind: String, to: String? = null, category: String? = null, person: String? = null) =
      WidgetEntry(clientId, budgetId, kind, amount, account, to, category, person, date)
    return when (tab) {
      Tab.EXPENSE -> entry("expense", category = categoryId)
      Tab.INCOME -> entry("income", category = categoryId)
      Tab.TRANSFER -> toAccountId?.let { entry("transfer", to = it, category = if (categoryRequired) categoryId else null) }
      Tab.LOAN -> personId?.let { entry(loanKind.kind, category = if (loanKind.owesMe) null else categoryId, person = it) }
    }
  }

  /** Save is accepted when the entry is complete and no save from this widget is in flight. */
  val canSave: Boolean get() = status != Status.SAVING && toEntry("-", "-", "-") != null

  fun saving(clientId: String, now: Long): WidgetState =
    copy(status = Status.SAVING, pendingClientId = clientId, since = now, message = null)

  /**
   * Applies the recorded [result] for [pendingClientId] (ignored for another id) and the timeouts:
   * "Saved" shows for [SAVED_MS] then returns to idle; with no result after [QUEUED_MS] the entry stays
   * queued for the app and the widget is free again. Digits reset on success (tab and account kept) and
   * on "Queued"; an error keeps them.
   */
  fun settle(result: SaveResult?, now: Long): WidgetState {
    if (pendingClientId != null && result != null && result.clientId == pendingClientId) {
      val wasSaving = status == Status.SAVING
      return if (result.ok) {
        copy(status = Status.SAVED, message = result.text, digits = if (wasSaving) "" else digits, pendingClientId = null, since = now)
      } else {
        copy(status = Status.FAILED, message = null, pendingClientId = null, since = now)
      }
    }
    return when {
      status == Status.SAVING && now - since >= QUEUED_MS -> copy(status = Status.QUEUED, digits = "", since = now)
      status == Status.SAVED && now - since >= SAVED_MS -> copy(status = Status.IDLE, message = null)
      else -> this
    }
  }

  companion object {
    const val SAVED_MS = 2_000L
    const val QUEUED_MS = 10_000L
    const val HIDDEN_AMOUNT = "•••••"

    /**
     * The "Saved ✓" text for the app's label ("‹amount› · ‹category or account›"). With amounts hidden the
     * amount becomes •••••, so no amount shows on the home screen.
     */
    fun savedText(label: String, showAmounts: Boolean): String {
      if (showAmounts) return "Saved ✓ $label"
      val sep = label.indexOf(" · ")
      return "Saved ✓ " + if (sep < 0) HIDDEN_AMOUNT else HIDDEN_AMOUNT + label.substring(sep)
    }
  }
}
