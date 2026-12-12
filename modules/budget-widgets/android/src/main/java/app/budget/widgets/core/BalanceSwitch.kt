package app.budget.widgets.core

/** What a balance widget shows: Ready to Assign (null), or one account. */
data class BalanceChoice(val accountId: String?)

/** An open account as the balance widget reads it; [balanceText] already respects the hide-amounts setting. */
data class BalanceAccount(val id: String, val name: String, val balanceText: String)

/** A row of the balance widget's "Show on widget" switcher; [accountId] null = Ready to Assign. */
data class BalanceRow(val accountId: String?, val label: String, val amount: String, val checked: Boolean)

object BalanceSwitch {
  const val RTA_NAME = "Ready to Assign"

  /** Ready to Assign first, then the open accounts in snapshot order; the current [choice] is checked. */
  fun rows(rtaText: String, accounts: List<BalanceAccount>, choice: BalanceChoice?): List<BalanceRow> =
    listOf(BalanceRow(null, RTA_NAME, rtaText, choice != null && choice.accountId == null)) +
      accounts.map { BalanceRow(it.id, it.name, it.balanceText, choice != null && choice.accountId == it.id) }
}
