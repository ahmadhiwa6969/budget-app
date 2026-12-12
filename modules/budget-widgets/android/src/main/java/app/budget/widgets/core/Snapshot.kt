package app.budget.widgets.core

/**
 * The parts of the app's widget snapshot (src/features/widgets/types.ts, WidgetSnapshot) the quick add
 * widget uses, as plain Kotlin. JSON parsing lives on the Android side (QuickAddJson.kt).
 */
data class SnapAccount(val id: String, val name: String, val currency: String, val decimals: Int, val type: String) {
  val isLiability: Boolean get() = type == "liability"
}

data class SnapCategory(val id: String, val name: String, val group: String, val systemKey: String?, val icon: String? = null, val color: String? = null) {
  val isRta: Boolean get() = systemKey == "rta"
}

/** A loan person: a "Lent to …" category (id = category id) or an "I owe …" account (id = account id). */
data class SnapPerson(val id: String, val name: String)

data class Snapshot(
  val ready: Boolean,
  val budgetId: String?,
  val showAmounts: Boolean,
  val accounts: List<SnapAccount>, // open accounts
  val categories: List<SnapCategory>, // includes the hidden Ready to Assign
  val expenseChips: List<String>,
  val incomeChips: List<String>,
  val lentPeople: List<SnapPerson>,
  val owePeople: List<SnapPerson>,
  val defaultAccountId: String?,
  val lastCategoryByLiability: Map<String, String>,
) {
  fun account(id: String?): SnapAccount? = id?.let { i -> accounts.firstOrNull { it.id == i } }

  fun category(id: String?): SnapCategory? = id?.let { i -> categories.firstOrNull { it.id == i } }

  val rtaId: String? get() = categories.firstOrNull { it.isRta }?.id
}
