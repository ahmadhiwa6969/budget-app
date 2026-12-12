package app.budget.widgets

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
import org.json.JSONArray
import org.json.JSONObject

/** JSON for the quick add widget: the app's snapshot in, the widget's own state, entries out. */
internal object QuickAddJson {
  private fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }

  private fun <T> JSONArray?.map(f: (JSONObject) -> T?): List<T> {
    if (this == null) return emptyList()
    return (0 until length()).mapNotNull { optJSONObject(it)?.let(f) }
  }

  private fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optString(it).takeIf { s -> s.isNotEmpty() } }

  /** The snapshot (src/features/widgets/types.ts), or null when there is none or it cannot be read. */
  fun snapshot(json: String?): Snapshot? {
    if (json == null) return null
    return try {
      val o = JSONObject(json)
      val chips = o.optJSONObject("chips")
      val people = o.optJSONObject("people")
      val last = o.optJSONObject("lastCategoryByLiability")
      Snapshot(
        ready = o.optBoolean("ready", false),
        budgetId = o.str("budgetId"),
        showAmounts = o.optBoolean("showAmounts", true),
        accounts = o.optJSONArray("accounts").map { a ->
          val id = a.str("id") ?: return@map null
          SnapAccount(id, a.optString("name"), a.optString("currency", "IQD"), a.optInt("decimals", 0), a.optString("type"))
        },
        categories = o.optJSONArray("categories").map { c ->
          val id = c.str("id") ?: return@map null
          SnapCategory(id, c.optString("name"), c.optString("group"), c.str("systemKey"), c.str("icon"), c.str("color"))
        },
        expenseChips = chips?.optJSONArray("expense").strings(),
        incomeChips = chips?.optJSONArray("income").strings(),
        lentPeople = people?.optJSONArray("lent").map { p -> p.str("categoryId")?.let { SnapPerson(it, p.optString("name")) } },
        owePeople = people?.optJSONArray("owe").map { p -> p.str("accountId")?.let { SnapPerson(it, p.optString("name")) } },
        defaultAccountId = o.str("defaultAccountId"),
        lastCategoryByLiability = if (last == null) emptyMap() else last.keys().asSequence().mapNotNull { k -> last.str(k)?.let { k to it } }.toMap(),
      )
    } catch (e: Exception) {
      null
    }
  }

  fun state(json: String?): WidgetState {
    if (json == null) return WidgetState()
    return try {
      val o = JSONObject(json)
      WidgetState(
        tab = enumOr(o.str("tab"), Tab.EXPENSE),
        digits = o.optString("digits"),
        categoryId = o.str("categoryId"),
        accountId = o.str("accountId"),
        toAccountId = o.str("toAccountId"),
        personId = o.str("personId"),
        loanKind = enumOr(o.str("loanKind"), LoanKind.LENT),
        status = enumOr(o.str("status"), Status.IDLE),
        message = o.str("message"),
        pendingClientId = o.str("pendingClientId"),
        outstanding = o.optJSONArray("outstanding").strings(),
        failed = o.optJSONArray("failed").strings(),
        since = o.optLong("since", 0),
      )
    } catch (e: Exception) {
      WidgetState()
    }
  }

  private inline fun <reified E : Enum<E>> enumOr(name: String?, fallback: E): E =
    enumValues<E>().firstOrNull { it.name == name } ?: fallback

  /** The stored fields; decimals and categoryRequired are recomputed by reconcile. */
  fun stateJson(s: WidgetState): String =
    JSONObject()
      .put("tab", s.tab.name)
      .put("digits", s.digits)
      .putOpt("categoryId", s.categoryId)
      .putOpt("accountId", s.accountId)
      .putOpt("toAccountId", s.toAccountId)
      .putOpt("personId", s.personId)
      .put("loanKind", s.loanKind.name)
      .put("status", s.status.name)
      .putOpt("message", s.message)
      .putOpt("pendingClientId", s.pendingClientId)
      .put("outstanding", JSONArray(s.outstanding))
      .put("failed", JSONArray(s.failed))
      .put("since", s.since)
      .toString()

  /** WidgetEntry in src/features/widgets/entries.ts; optional fields are left out when absent. */
  fun entry(e: WidgetEntry): JSONObject =
    JSONObject()
      .put("clientId", e.clientId)
      .put("budgetId", e.budgetId)
      .put("kind", e.kind)
      .put("amount", e.amount)
      .put("accountId", e.accountId)
      .putOpt("toAccountId", e.toAccountId)
      .putOpt("categoryId", e.categoryId)
      .putOpt("personId", e.personId)
      .put("date", e.date)

  /** EntryResult ({clientId, ok, label} | {clientId, ok:false, error}). */
  fun result(o: JSONObject?): SaveResult? {
    val id = o?.str("clientId") ?: return null
    val ok = o.optBoolean("ok", false)
    return SaveResult(id, ok, (if (ok) o.str("label") else o.str("error")) ?: "")
  }
}
