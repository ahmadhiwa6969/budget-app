package app.budget.capture.core

import java.io.File
import java.io.FileOutputStream

/**
 * Durable evidence that a clear has begun and not finished. SharedPreferences cannot give it: a failed write still
 * changes what the running app reads back, and the old file returns with the next start. While [isSet], nothing may be
 * read, stored or turned on. The caller holds the lock.
 */
class ClearMarker(private val file: File) {
  /** Also covers a marker that could not be written, for as long as the app runs. */
  @Volatile
  private var isPending = false

  val isSet: Boolean get() = isPending || file.exists()

  /** Runs [erase], which returns whether everything is verified gone. True only when that and the marker both worked. */
  fun clear(erase: () -> Boolean): Boolean {
    isPending = true
    val isMarked = attempt { write() }
    val isErased = attempt(erase) // also without a marker: gone is better than evidence
    if (!isMarked || !isErased) return false
    if (!attempt { file.delete() } || file.exists()) return false
    isPending = false
    return true
  }

  /** On the disk itself before anything is erased. */
  private fun write(): Boolean {
    if (!file.exists()) FileOutputStream(file).use { it.fd.sync() }
    return file.exists()
  }

  private fun attempt(step: () -> Boolean): Boolean =
    try {
      step()
    } catch (e: Exception) {
      false
    }
}
