package app.budget.widgets.core

/** One group in the category picker's first level: its categories in snapshot order. */
data class CategoryGroup(val name: String, val categories: List<SnapCategory>, val selected: SnapCategory?) {
  val count: Int get() = categories.size

  /** The colour of the group's first category (the row's dot). */
  val color: String? get() = categories.firstOrNull()?.color

  val checked: Boolean get() = selected != null

  /** "Fun", or "Fun · Eating out" when the selected category is in this group. */
  val label: String get() = if (selected == null) name else "$name · ${selected.name}"
}

/**
 * The category picker's two levels. Ready to Assign (when offered) is its own top-level row. With at most
 * one group the picker skips the group level and lists [flatChoices] directly.
 */
data class CategoryTree(val rta: SnapCategory?, val rtaChecked: Boolean, val groups: List<CategoryGroup>) {
  val flat: Boolean get() = groups.size <= 1

  /** The single-level list: Ready to Assign first, then the one group's categories. */
  val flatChoices: List<SnapCategory> get() = listOfNotNull(rta) + groups.flatMap { it.categories }

  /** Index in [groups] of the group holding the selection, or -1. */
  val selectedGroupIndex: Int get() = groups.indexOfFirst { it.checked }
}

object CategoryGroups {
  /** Groups [choices] (WidgetState.categoryChoices) by group name in first-appearance order. */
  fun build(choices: List<SnapCategory>, selectedId: String?): CategoryTree {
    val rta = choices.firstOrNull { it.isRta }
    val byGroup = LinkedHashMap<String, MutableList<SnapCategory>>()
    choices.filter { !it.isRta }.forEach { byGroup.getOrPut(it.group) { mutableListOf() }.add(it) }
    val groups = byGroup.map { (name, cats) -> CategoryGroup(name, cats, cats.firstOrNull { it.id == selectedId }) }
    return CategoryTree(rta, rta != null && rta.id == selectedId, groups)
  }
}
