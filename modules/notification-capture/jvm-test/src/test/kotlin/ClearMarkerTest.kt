import app.budget.capture.core.ClearMarker
import java.io.File
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A new ClearMarker on the same file stands for the next start of the app. */
class ClearMarkerTest {
  private val dir: File = Files.createTempDirectory("marker").toFile()
  private val file = File(dir, "clearing")
  private val marker = ClearMarker(file)

  @AfterTest
  fun tidy() {
    dir.deleteRecursively()
  }

  @Test
  fun theMarkerIsOnDiskBeforeAnythingIsErasedAndGoneAfterwards() {
    var seen: Boolean? = null
    assertTrue(marker.clear { ClearMarker(file).isSet.also { seen = it } })
    assertEquals(true, seen)
    assertFalse(marker.isSet)
    assertFalse(ClearMarker(file).isSet)
  }

  @Test
  fun aFailedClearStaysMarkedAlsoAfterARestartUntilOneSucceeds() {
    assertFalse(marker.clear { false })
    assertTrue(marker.isSet)
    val next = ClearMarker(file)
    assertTrue(next.isSet)
    assertFalse(next.clear { throw IllegalStateException("storage") })
    assertTrue(ClearMarker(file).isSet)
    assertTrue(next.clear { true })
    assertFalse(ClearMarker(file).isSet)
  }

  @Test
  fun aMarkerThatCannotBeWrittenIsAFailedClearButEverythingIsStillErased() {
    val unwritable = ClearMarker(File(dir, "missing/clearing"))
    var erased = false
    assertFalse(unwritable.clear { true.also { erased = true } })
    assertTrue(erased)
    assertTrue(unwritable.isSet) // for as long as the app runs, nothing is read
  }

  @Test
  fun aMarkerThatCannotBeRemovedIsAFailedClear() {
    // A folder with something in it cannot be deleted.
    assertTrue(File(file, "x").mkdirs())
    assertFalse(marker.clear { true })
    assertTrue(marker.isSet)
  }
}
