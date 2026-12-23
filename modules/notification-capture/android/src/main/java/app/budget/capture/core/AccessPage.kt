package app.budget.capture.core

/** Android's page for notification access: Budget's own with one switch (Android 11+), or the list of all apps. */
enum class AccessPage(val id: String) {
  OWN("own"),
  LIST("list");

  companion object {
    fun of(sdk: Int, canOpenOwn: Boolean): AccessPage = if (sdk >= 30 && canOpenOwn) OWN else LIST
  }
}
