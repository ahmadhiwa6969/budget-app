import app.budget.widgets.core.LoanKind
import app.budget.widgets.core.SaveResult
import app.budget.widgets.core.SnapAccount
import app.budget.widgets.core.SnapCategory
import app.budget.widgets.core.SnapPerson
import app.budget.widgets.core.Snapshot
import app.budget.widgets.core.Status
import app.budget.widgets.core.Tab
import app.budget.widgets.core.WidgetEntry
import app.budget.widgets.core.WidgetState
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WidgetStateTest {
  private val snap = Snapshot(
    ready = true,
    budgetId = "b1",
    showAmounts = true,
    accounts = listOf(
      SnapAccount("cash", "Cash", "IQD", 0, "cash"),
      SnapAccount("usd", "Dollars", "USD", 2, "cash"),
      SnapAccount("qi", "SuperQi", "IQD", 0, "wallet"),
      SnapAccount("oweAli", "I owe Ali", "IQD", 0, "liability"),
      SnapAccount("oweSam", "I owe Sam", "USD", 2, "liability"),
    ),
    categories = listOf(
      SnapCategory("rta", "Ready to Assign", "Hidden", "rta"),
      SnapCategory("food", "Food", "Everyday", null),
      SnapCategory("taxi", "Taxi", "Everyday", null),
      SnapCategory("salary", "Salary", "Income", null),
      SnapCategory("lentBob", "Lent to Bob", "Money owed", null),
    ),
    expenseChips = listOf("food", "taxi"),
    incomeChips = listOf("rta", "salary"),
    lentPeople = listOf(SnapPerson("lentBob", "Bob")),
    owePeople = listOf(SnapPerson("oweAli", "I owe Ali"), SnapPerson("oweSam", "I owe Sam")),
    defaultAccountId = "cash",
    lastCategoryByLiability = mapOf("oweAli" to "food"),
  )

  private fun state(tab: Tab = Tab.EXPENSE, block: WidgetState.() -> WidgetState = { this }) =
    WidgetState().withTab(tab).reconcile(snap).block().reconcile(snap)

  // The widget reconciles after every pick (account, person...), so tests that change the currency do too.
  private fun WidgetState.type(vararg keys: String) = keys.fold(this) { s, k -> s.withKey(k) }

  private fun WidgetState.entry(): WidgetEntry? = toEntry("c1", "b1", "2026-12-11")

  @Test
  fun `incomplete states give null entry`() {
    // no amount
    assertNull(state(Tab.EXPENSE) { withCategory("food") }.entry())
    assertNull(state(Tab.EXPENSE) { withCategory("food").type("0") }.entry())
    // Transfer without a to-account
    assertNull(state(Tab.TRANSFER) { type("5") }.entry())
    // Paid back without a category (Sam has no last category)
    val paidBack = state(Tab.LOAN) { withLoanKind(LoanKind.PAID_BACK).withPerson("oweSam").type("5") }
    assertNull(paidBack.categoryId)
    assertTrue(paidBack.needsCategoryPick)
    assertNull(paidBack.entry())
    // Loan without a person
    for (kind in LoanKind.entries) assertNull(state(Tab.LOAN) { withLoanKind(kind).type("5") }.entry(), kind.name)
    // Transfer cash -> liability without the category it needs
    val toDebt = state(Tab.TRANSFER) { withToAccount("oweAli").type("5") }
    assertTrue(toDebt.categoryRequired)
    assertNull(toDebt.entry())
  }

  @Test
  fun `complete states give the TS WidgetEntry`() {
    assertEquals(
      WidgetEntry("c1", "b1", "expense", 25000, "cash", null, "food", null, "2026-12-11"),
      state(Tab.EXPENSE) { withCategory("food").type("2", "5", "000") }.entry(),
    )
    // Income defaults to the first income chip (Ready to Assign).
    assertEquals(
      WidgetEntry("c1", "b1", "income", 7, "cash", null, "rta", null, "2026-12-11"),
      state(Tab.INCOME) { type("7") }.entry(),
    )
    // A plain transfer carries no category.
    assertEquals(
      WidgetEntry("c1", "b1", "transfer", 5, "cash", "qi", null, null, "2026-12-11"),
      state(Tab.TRANSFER) { withCategory("food").withToAccount("qi").type("5") }.entry(),
    )
    // USD account: the amount is in cents.
    assertEquals(
      4250L,
      state(Tab.EXPENSE) { withAccount("usd").reconcile(snap).type("4", "2", ".", "5") }.entry()?.amount,
    )
  }

  @Test
  fun `each loan kind maps to the TS kind name`() {
    val lent = state(Tab.LOAN) { withLoanKind(LoanKind.LENT).withPerson("lentBob").type("9") }.entry()
    assertEquals(WidgetEntry("c1", "b1", "lent", 9, "cash", null, null, "lentBob", "2026-12-11"), lent)
    val repaid = state(Tab.LOAN) { withLoanKind(LoanKind.REPAID).withPerson("lentBob").type("9") }.entry()
    assertEquals("repaid", repaid?.kind)
    val borrowed = state(Tab.LOAN) { withLoanKind(LoanKind.BORROWED).withPerson("oweAli").type("9") }.entry()
    assertEquals(WidgetEntry("c1", "b1", "borrowed", 9, "cash", null, "rta", "oweAli", "2026-12-11"), borrowed)
    // Paid back preselects the last category used for that liability.
    val paidBack = state(Tab.LOAN) { withLoanKind(LoanKind.PAID_BACK).withPerson("oweAli").type("9") }.entry()
    assertEquals(WidgetEntry("c1", "b1", "paidBack", 9, "cash", null, "food", "oweAli", "2026-12-11"), paidBack)
  }

  @Test
  fun `borrowed amounts are typed in the liability's currency`() {
    val s = state(Tab.LOAN) { withLoanKind(LoanKind.BORROWED).withPerson("oweSam").reconcile(snap).type("1", ".", "5") }
    assertEquals(2, s.decimals)
    assertEquals(150L, s.entry()?.amount)
  }

  @Test
  fun `reconcile replaces a closed or missing account with snapshot defaultAccountId and a missing category with null`() {
    val stale = WidgetState(tab = Tab.EXPENSE, accountId = "closed", categoryId = "deleted", digits = "5")
    val r = stale.reconcile(snap)
    assertEquals("cash", r.accountId)
    assertNull(r.categoryId)
    assertEquals("5", r.digits)
    // The stale account never reaches an entry.
    assertEquals("cash", r.entry()?.accountId)

    val transfer = WidgetState(tab = Tab.TRANSFER, accountId = "cash", toAccountId = "gone", digits = "5").reconcile(snap)
    assertNull(transfer.toAccountId)
    assertNull(transfer.entry())

    val person = WidgetState(tab = Tab.LOAN, loanKind = LoanKind.LENT, personId = "lentGone").reconcile(snap)
    assertNull(person.personId)

    // Default account gone too: the first open on-budget account.
    val noDefault = snap.copy(defaultAccountId = "gone", accounts = snap.accounts.drop(1))
    assertEquals("usd", stale.reconcile(noDefault).accountId)
  }

  @Test
  fun `reconcile drops system categories from expense and Ready to Assign from debt payments`() {
    assertNull(WidgetState(tab = Tab.EXPENSE, categoryId = "rta").reconcile(snap).categoryId)
    val payDebt = WidgetState(tab = Tab.TRANSFER, accountId = "cash", toAccountId = "oweAli", categoryId = "rta").reconcile(snap)
    assertNull(payDebt.categoryId)
    val borrowIn = WidgetState(tab = Tab.TRANSFER, accountId = "oweAli", toAccountId = "cash", categoryId = "rta").reconcile(snap)
    assertEquals("rta", borrowIn.categoryId)
    val paidBack = WidgetState(tab = Tab.LOAN, loanKind = LoanKind.PAID_BACK, personId = "oweAli", categoryId = "rta").reconcile(snap)
    assertEquals("food", paidBack.categoryId) // RTA dropped, then the liability's last category
  }

  @Test
  fun `reconcile trims a fraction the account's currency cannot hold`() {
    val s = state(Tab.EXPENSE) { withAccount("usd").reconcile(snap).type("1", "2", ".", "5") }
    assertEquals("12.5", s.digits)
    assertEquals("12", s.withAccount("cash").reconcile(snap).digits)
  }

  @Test
  fun `switching tabs keeps the account and clears digits`() {
    val s = state(Tab.EXPENSE) { withAccount("usd").reconcile(snap).withCategory("food").type("4", "2") }
    val income = s.withTab(Tab.INCOME).reconcile(snap)
    assertEquals(Tab.INCOME, income.tab)
    assertEquals("usd", income.accountId)
    assertEquals("", income.digits)
    assertEquals("rta", income.categoryId)
    val transfer = income.withTab(Tab.TRANSFER).reconcile(snap)
    assertEquals("usd", transfer.accountId)
    assertNull(transfer.categoryId)
  }

  @Test
  fun `save flow - saving, saved for 2 s, then reset keeping tab and account`() {
    val ready = state(Tab.EXPENSE) { withAccount("qi").withCategory("food").type("5") }
    assertTrue(ready.canSave)
    val saving = ready.saving("c1", now = 1_000)
    assertEquals(Status.SAVING, saving.status)
    assertFalse(saving.canSave) // double-tap guard
    assertEquals(saving, saving.withKey("7")) // keys wait until the save settles
    assertEquals(Status.SAVING, saving.withTab(Tab.INCOME).status) // still guarded on another tab
    assertEquals(saving, saving.settle(null, now = 5_000))

    val saved = saving.settle(SaveResult("c1", true, "IQD 5 · Food"), now = 2_000)
    assertEquals(Status.SAVED, saved.status)
    assertEquals("IQD 5 · Food", saved.message)
    assertEquals("", saved.digits)
    assertNull(saved.pendingClientId)
    assertEquals(saved, saved.settle(null, now = 3_999))
    val idle = saved.settle(null, now = 4_000)
    assertEquals(Status.IDLE, idle.status)
    assertEquals(Tab.EXPENSE, idle.tab)
    assertEquals("qi", idle.accountId)
  }

  @Test
  fun `save flow - error keeps the digits, timeout shows queued`() {
    val saving = state(Tab.EXPENSE) { type("5") }.saving("c1", now = 0)
    val failed = saving.settle(SaveResult("c1", false, "Account not found"), now = 100)
    assertEquals(Status.FAILED, failed.status)
    assertEquals("5", failed.digits)
    assertTrue(failed.canSave)
    assertEquals(Status.IDLE, failed.withKey("1").status)

    val queued = saving.settle(null, now = 10_000)
    assertEquals(Status.QUEUED, queued.status)
    assertEquals("c1", queued.pendingClientId) // a later result is still shown
    assertEquals(Status.SAVED, queued.settle(SaveResult("c1", true, "IQD 5"), now = 20_000).status)
  }

  @Test
  fun `a result for another clientId is ignored`() {
    val saving = state(Tab.EXPENSE) { type("5") }.saving("c1", now = 0)
    assertEquals(saving, saving.settle(SaveResult("other", true, "x"), now = 10))
  }

  @Test
  fun `pickers offer only what the tab allows`() {
    val ids = { s: WidgetState -> s.categoryChoices(snap).map { it.id } }
    assertEquals(listOf("food", "taxi", "salary", "lentBob"), ids(state(Tab.EXPENSE)))
    assertEquals(listOf("rta", "food", "taxi", "salary", "lentBob"), ids(state(Tab.INCOME)))
    assertEquals(emptyList(), ids(state(Tab.TRANSFER) { withToAccount("qi") }))
    assertFalse("rta" in ids(state(Tab.TRANSFER) { withToAccount("oweAli") }))
    assertTrue("rta" in ids(state(Tab.TRANSFER) { withAccount("oweAli").withToAccount("cash") }))
    assertTrue("rta" in ids(state(Tab.LOAN) { withLoanKind(LoanKind.BORROWED) }))
    assertFalse("rta" in ids(state(Tab.LOAN) { withLoanKind(LoanKind.PAID_BACK) }))
    assertEquals(listOf("cash", "usd", "qi"), state(Tab.EXPENSE).accountChoices(snap).map { it.id })
    assertEquals(5, state(Tab.TRANSFER).accountChoices(snap).size)
    assertEquals(listOf("lentBob"), state(Tab.LOAN).personChoices(snap).map { it.id })
    assertEquals(listOf("oweAli", "oweSam"), state(Tab.LOAN) { withLoanKind(LoanKind.PAID_BACK) }.personChoices(snap).map { it.id })
  }

  @Test
  fun `saved text hides the amount when amounts are hidden`() {
    assertEquals("Saved ✓ IQD 25,000 · Food", WidgetState.savedText("IQD 25,000 · Food", true))
    assertEquals("Saved ✓ ••••• · Food", WidgetState.savedText("IQD 25,000 · Food", false))
    assertEquals("Saved ✓ ••••• · Cash → SuperQi", WidgetState.savedText("IQD 5 · Cash → SuperQi", false))
    assertEquals("Saved ✓ •••••", WidgetState.savedText("IQD 5", false))
  }
}
