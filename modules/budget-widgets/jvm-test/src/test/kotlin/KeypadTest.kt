import app.budget.widgets.core.Keypad
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.json.JSONObject

/** The widget keypad must give exactly the digits src/domain/keypad.ts gives (tests/fixtures/keypad-vectors.json). */
class KeypadTest {
  private val vectors = JSONObject(File(System.getProperty("vectors")).readText())

  @Test
  fun `every step vector matches the TS keypad`() {
    val steps = vectors.getJSONArray("steps")
    assertTrue(steps.length() > 200)
    for (i in 0 until steps.length()) {
      val v = steps.getJSONObject(i)
      val got = Keypad.applyKey(v.getString("start"), v.getString("key"), v.getInt("decimals"))
      assertEquals(v.getString("digits"), got, "${v.getString("currency")} '${v.getString("start")}' + ${v.getString("key")}")
    }
  }

  @Test
  fun `every key sequence gives the TS digits and minor units`() {
    val seqs = vectors.getJSONArray("sequences")
    for (i in 0 until seqs.length()) {
      val v = seqs.getJSONObject(i)
      val keys = v.getJSONArray("keys")
      var digits = ""
      for (k in 0 until keys.length()) digits = Keypad.applyKey(digits, keys.getString(k), v.getInt("decimals"))
      assertEquals(v.getString("digits"), digits, "${v.getString("currency")} $keys")
      assertEquals(v.getLong("minor"), Keypad.toMinor(digits, v.getInt("decimals")), "${v.getString("currency")} $keys minor")
    }
  }

  @Test
  fun `C clears`() {
    assertEquals("", Keypad.applyKey("12.5", Keypad.CLEAR, 2))
  }

  @Test
  fun `toMinor pads the fraction and reads an empty amount as 0`() {
    assertEquals(0L, Keypad.toMinor("", 0))
    assertEquals(0L, Keypad.toMinor("0.", 2))
    assertEquals(125050L, Keypad.toMinor("1250.5", 2))
    assertEquals(999_999_999_999L, Keypad.toMinor("999999999999", 0))
  }

  @Test
  fun `group adds thousands commas to the integer part only`() {
    assertEquals("0", Keypad.group(""))
    assertEquals("0", Keypad.group("0"))
    assertEquals("250", Keypad.group("250"))
    assertEquals("25,000", Keypad.group("25000"))
    assertEquals("1,250.50", Keypad.group("1250.50"))
    assertEquals("0.", Keypad.group("0."))
    assertEquals("999,999,999,999", Keypad.group("999999999999"))
  }
}
