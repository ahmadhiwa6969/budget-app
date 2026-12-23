package app.budget.capture.core

/**
 * The phone's default SMS app, which capture must never read: it receives login codes and private messages.
 * [pkg] is null when Android names none.
 */
data class DefaultSmsApp(val pkg: String?, val canReceiveSms: Boolean) {
  /** With no name on a device that receives SMS, any app could be the one: nothing is read. */
  val isUnknown: Boolean get() = pkg == null && canReceiveSms

  /** Whether [other] may be read. */
  fun allows(other: String): Boolean = !isUnknown && other != pkg
}
