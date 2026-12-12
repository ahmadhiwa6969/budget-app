import app.budget.widgets.core.BalanceAccount
import app.budget.widgets.core.BalanceChoice
import app.budget.widgets.core.BalanceSwitch
import kotlin.test.Test
import kotlin.test.assertEquals

class BalanceSwitchTest {
  private val accounts = listOf(
    BalanceAccount("cash", "Cash", "125,000 IQD"),
    BalanceAccount("usd", "Dollars", "−12.50 USD"),
  )

  @Test
  fun `Ready to Assign first, then accounts, with their texts`() {
    val rows = BalanceSwitch.rows("40,000 IQD", accounts, BalanceChoice(null))
    assertEquals(listOf(null, "cash", "usd"), rows.map { it.accountId })
    assertEquals(listOf("Ready to Assign", "Cash", "Dollars"), rows.map { it.label })
    assertEquals(listOf("40,000 IQD", "125,000 IQD", "−12.50 USD"), rows.map { it.amount })
    assertEquals(listOf(true, false, false), rows.map { it.checked })
  }

  @Test
  fun `the chosen account is checked`() {
    val rows = BalanceSwitch.rows("•••••", accounts, BalanceChoice("usd"))
    assertEquals(listOf(false, false, true), rows.map { it.checked })
    assertEquals("•••••", rows[0].amount)
  }

  @Test
  fun `no choice or a missing account checks nothing`() {
    assertEquals(listOf(false, false, false), BalanceSwitch.rows("1", accounts, null).map { it.checked })
    assertEquals(listOf(false, false, false), BalanceSwitch.rows("1", accounts, BalanceChoice("gone")).map { it.checked })
  }
}
