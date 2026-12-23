import app.budget.capture.core.AccessPage
import kotlin.test.Test
import kotlin.test.assertEquals

class AccessPageTest {
  @Test
  fun budgetsOwnPageOnlyFromAndroid11AndWhenItCanBeOpened() {
    assertEquals(AccessPage.OWN, AccessPage.of(sdk = 30, canOpenOwn = true))
    assertEquals(AccessPage.LIST, AccessPage.of(sdk = 29, canOpenOwn = true))
    assertEquals(AccessPage.LIST, AccessPage.of(sdk = 35, canOpenOwn = false))
  }

  @Test
  fun theNamesAreThoseOfTheJsBridge() {
    assertEquals(listOf("own", "list"), AccessPage.entries.map { it.id })
  }
}
