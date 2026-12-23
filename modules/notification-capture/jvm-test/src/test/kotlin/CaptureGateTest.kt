import app.budget.capture.core.CaptureGate
import app.budget.capture.core.GateResult
import java.io.File
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.json.JSONObject
import org.junit.jupiter.api.assertTimeoutPreemptively

/** Every text here and in tests/fixtures/capture-gate-vectors.json is invented; none is a real app's wording. */
class CaptureGateTest {
  private val vectors = JSONObject(File(System.getProperty("vectors")).readText()).getJSONArray("vectors")

  @Test
  fun `every vector gives its result`() {
    assertTrue(vectors.length() >= 25)
    val wrong = (0 until vectors.length()).mapNotNull { i ->
      val v = vectors.getJSONObject(i)
      assertTrue(v.has("keep") != v.has("drop"), "vector $i needs exactly one of keep and drop")
      val want = if (v.has("keep")) GateResult.Keep(v.getString("keep")) else GateResult.Drop(v.getString("drop"))
      val got = CaptureGate.check(v.getString("title"), v.getString("body"))
      if (got == want) null else "$i ${v.getString("body")}\n  want $want\n  got  $got"
    }
    assertTrue(wrong.isEmpty(), wrong.joinToString("\n"))
  }

  @Test
  fun `blank title or body`() {
    assertEquals(GateResult.Keep("Paid 5,000 IQD"), CaptureGate.check(null, "Paid 5,000 IQD"))
    assertEquals(GateResult.Keep("Paid 5,000 IQD"), CaptureGate.check("Paid 5,000 IQD", " "))
    assertEquals(GateResult.Drop("no_amount"), CaptureGate.check(" ", ""))
    assertEquals(GateResult.Drop("no_amount"), CaptureGate.check(null, null))
  }

  @Test
  fun `1,001 characters are too long and 1,000 are not`() {
    val amount = "5,000 IQD "
    assertEquals(GateResult.Drop("too_long"), CaptureGate.check(null, amount + "a".repeat(991)))
    assertEquals(GateResult.Keep(amount + "a".repeat(990)), CaptureGate.check(null, amount + "a".repeat(990)))
  }

  @Test
  fun `bidi marks are removed`() {
    assertEquals(GateResult.Keep("٢٥٬٠٠٠ د.ع"), CaptureGate.check(null, "\u200F٢٥٬٠٠٠ د.ع"))
    val marks = "\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069"
    assertEquals(GateResult.Keep("IQD 25,000"), CaptureGate.check(marks, "IQD$marks 25,${marks}000"))
  }

  @Test
  fun `invisible characters do not hide a code word or part of a code`() {
    assertEquals(GateResult.Drop("code"), CaptureGate.check(null, "O\u200BTP for 25,000 IQD"))
    assertEquals(GateResult.Drop("no_amount"), CaptureGate.check(null, "IQD 483\u200B920"))
  }

  @Test
  fun `digits of every script are masked`() {
    // Full-width, Devanagari, mathematical (outside the BMP), superscript and circled digits.
    assertEquals(GateResult.Keep("•• •• •• •• •• IQD 25,000"), CaptureGate.check(null, "４８ ३९ \uD835\uDFCE\uD835\uDFCF ²³ ①② IQD 25,000"))
    assertEquals(GateResult.Drop("no_amount"), CaptureGate.check(null, "IQD 48\uD835\uDFCE\uD835\uDFCF"))
  }

  /** The JVM hides some slow patterns that freeze Android's engine (ICU), so this only guards against the plain cases. */
  @Test
  fun `hostile text of 1,000 characters is checked quickly`() {
    val units = listOf(
      "ل", "لل", "ال", "بال", "و", "كود", "رمز ", "qr ", "code ", "1", "1 ", "1 000 ", "1,", "1,000", "1-", "1\u200B", "\u200B", "\u2009",
      "-", "IQD", "IQD ", "IQD 1 ", "1 IQD ", "د.ع", "(IQD): ", "22 ", "22 Dec ", "Dec ", "22/", "14:05 ", "كانون ", "1ب",
    )
    val texts = units.flatMap { u -> listOf("", "1", "IQD 1").map { (it + u.repeat(1_000)).take(998) + "x" } }
    assertTimeoutPreemptively(Duration.ofSeconds(10)) { texts.forEach { CaptureGate.check(null, it) } }
  }
}
