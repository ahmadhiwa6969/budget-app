package app.budget.widgets.core

/** One step of a widget save, for the in-app "Widget save log" (no adb on users' phones). */
data class SaveEvent(val at: Long, val stage: String)

/** The capped save log. Pure: WidgetStore persists it, the app shows it under More → Widgets. */
object SaveLog {
  const val MAX_EVENTS = 20
  const val MAX_STAGE = 300

  /** [log] plus [e], oldest first, keeping the newest [MAX_EVENTS]; a long stage is trimmed. */
  fun append(log: List<SaveEvent>, e: SaveEvent): List<SaveEvent> =
    (log + e.copy(stage = e.stage.take(MAX_STAGE))).takeLast(MAX_EVENTS)

  /** "‹what›: ‹ExceptionClass›: ‹message›", so the log names what Android refused and why. */
  fun failure(what: String, e: Throwable): String {
    val msg = e.message?.takeIf { it.isNotBlank() }
    return "$what: ${e.javaClass.simpleName}" + (if (msg != null) ": $msg" else "")
  }
}
