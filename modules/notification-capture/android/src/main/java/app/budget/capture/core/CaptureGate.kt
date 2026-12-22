package app.budget.capture.core

import java.text.Normalizer
import java.util.Locale

sealed interface GateResult {
  data class Keep(val text: String) : GateResult

  /** [reason] is `code`, `no_amount` or `too_long`. */
  data class Drop(val reason: String) : GateResult
}

/**
 * Decides whether a notification's text may be stored. Drops anything that looks like a login code or holds no
 * money amount, and replaces every digit outside the money amounts with `•`. When unsure it masks.
 */
object CaptureGate {
  private const val MAX_LENGTH = 1_000
  private const val MASK = '•'

  fun check(title: String?, body: String?): GateResult {
    val text = listOfNotNull(title, body).map { BIDI_MARKS.replace(it, "").trim() }.filter { it.isNotEmpty() }.joinToString("\n")
    if (text.length > MAX_LENGTH) return GateResult.Drop("too_long")
    if (hasCodeWord(text)) return GateResult.Drop("code")
    val amounts = moneyAmounts(text) ?: return GateResult.Drop("code")
    if (amounts.isEmpty()) return GateResult.Drop("no_amount")
    return GateResult.Keep(maskOutside(text, amounts))
  }

  private val BIDI_MARKS = Regex("[\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]")

  // ---------- Code words ----------

  /** The letter map of src/domain/search.ts, plus Kurdish ە, which is also typed as ه. */
  private val LETTERS = mapOf(
    'أ' to 'ا', 'إ' to 'ا', 'آ' to 'ا', 'ة' to 'ه', 'ى' to 'ي', 'ی' to 'ي', 'ک' to 'ك', 'ە' to 'ه',
  )
  private val INVISIBLE = Regex("[\\p{M}\\p{Cf}\\u0640]") // tashkeel, zero-width characters, tatweel
  private val DASHES = Regex("\\p{Pd}")
  private val SPACES = Regex("[\\s\\p{Z}]+")

  /** One spelling for matching words only; its length differs from the text's. */
  private fun normalise(s: String): String {
    val folded = INVISIBLE.replace(Normalizer.normalize(s, Normalizer.Form.NFKC), "").lowercase(Locale.ROOT)
    val letters = String(CharArray(folded.length) { LETTERS[folded[it]] ?: folded[it] })
    return SPACES.replace(DASHES.replace(letters, "-"), " ")
  }

  // The patterns below are written in normalised letters (ك ي ه).
  /** "QR code" in either order; paying by QR is not a login code. */
  private val QR_CODE = Regex(
    "(?<!\\p{L})qr[ -]?(?:codes?|كۆد\\p{L}*|كود\\p{L}*|رمز)(?!\\p{L})" +
      "|(?<!\\p{L})(?:code|(?:به|ب?ال)?(?:كۆد|كود|رمز)\\p{L}*) (?:ال ?)?qr(?![\\p{L}\\p{N}])" +
      "|رمز الاستجابه السريعه",
  )

  private val CODE_WORDS = listOf(
    Regex(
      "(?<!\\p{L})(?:otp|codes?|passcode|password|pin|verification|verify|login|log[ -]in|sign[ -]in|signin|one[ -]time|activation)(?!\\p{L})",
    ),
    Regex(
      listOf(
        "كلمة المرور", "كلمة مرور", "كلمة السر", "رقم سري", "الرقم السري", "تحقق", "تسجيل الدخول",
        "وشەی نهێنی", "وشەی تێپەڕ", "وشەی تێپەر", "ژمارەی نهێنی",
      ).joinToString("|") { normalise(it) },
    ),
    // Kurdish: "code" with any ending, also after "with", "from" or "and".
    Regex("(?<!\\p{L})(?:و|به|له)?كۆد"),
    // Arabic: "code" with its prefixes and possessives. رمزي is left out because Ramzi is a name.
    Regex("(?<!\\p{L})(?:و|ف|ب|ل|ال|لل)*(?:(?:رمز|كود)(?:ك|كم|ه)?|كود(?:ي|ه\\p{L}*))(?!\\p{L})"),
  )

  private fun hasCodeWord(text: String): Boolean {
    val words = QR_CODE.replace(normalise(text), "qr")
    return CODE_WORDS.any { it.containsMatchIn(words) }
  }

  // ---------- Money amounts ----------

  // [0-9], never \d: Android's regex engine also matches other scripts' digits with \d, the JVM's does not.

  private const val SPACE = "[ \\u00A0\\u202F]"
  private const val SEPARATOR = "[.,٬،٫'\\u00A0\\u202F]"
  private const val DECIMALS = "[.٫](?:[0-9]{1,2}|000)" // three decimals only as zeros, so no code hides there
  private const val WHOLE = "(?:0|[1-9][0-9]{0,11})" // up to 12 digits, like the keypad; never a card number

  /** A run of digits with its separators, or groups of three split by single spaces. */
  private val NUMBER = Regex(
    "[0-9]{1,3}(?: [0-9]{3}(?![0-9]))+(?:$DECIMALS)?(?!$SEPARATOR?[0-9])|[0-9]+(?:$SEPARATOR[0-9]+)*",
  )
  private val GROUPED = Regex("[1-9][0-9]{0,2}(?:(?:,[0-9]{3}){1,3}|(?:٬[0-9]{3}){1,3}|(?:،[0-9]{3}){1,3})(?:$DECIMALS)?")
  private val PLAIN = Regex(WHOLE)
  private val SPACED = Regex("[1-9][0-9]{0,2}(?:$SPACE[0-9]{3}){1,2}(?:$DECIMALS)?")
  private val OTHER_AMOUNT = Regex("$WHOLE[.٫][0-9]{1,2}|$WHOLE[.٫]000|[1-9][0-9]{0,2}(?:\\.[0-9]{3}){1,3}|[1-9][0-9]{0,2},[0-9]{2}")

  private const val LATIN = "[A-Za-z\\u00C0-\\u024F]"
  private val MARKER = Regex(
    "(?<!$LATIN)(?:IQD|USD|US\\$|\\$|د\\.ع\\.?|دينار|دینار|دولار|دۆلار)(?!$LATIN)",
    RegexOption.IGNORE_CASE,
  )
  private val LATIN_END = Regex("$LATIN\\z")
  private val LATIN_START = Regex("\\A$LATIN")

  private val BEFORE_MARKER = Regex("$SPACE?")
  /** Also a sign, which stays in the stored text: `IQD -5000`. */
  private val AFTER_MARKER = Regex("[ \\u00A0\\u202F:]{0,2}(?:[-−+]$SPACE{0,2})?")

  /** Between two parts of one longer number: `483-920`, `22/12`, digits split by invisible characters. */
  private const val JOINT = "(?:[\\p{Pd}−/\\\\_.:#*+~•·,٬٫،'’\\p{M}\\p{Cf}]{1,3})"
  private val JOINED_BEFORE = Regex("(?:\\p{N}$JOINT|\\p{N})\\z")
  private val JOINED_AFTER = Regex("\\A$JOINT?\\p{N}")

  /** Between two numbers that may be one code written in parts: `48 39 20`, `483 - 920`. */
  private val PART_GAP = Regex("[ \\u00A0\\u202F\\t]{1,3}|[ \\u00A0\\u202F]{0,2}[\\p{Pd}−/][ \\u00A0\\u202F]{0,2}")

  private val DATE_OR_TIME = Regex(
    "(?<![0-9/.:-])(?:(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?" +
      "|(?:0?[1-9]|[12][0-9]|3[01])([/.-])(?:0?[1-9]|[12][0-9]|3[01])\\1(?:20)?[0-9]{2}" +
      "|20[0-9]{2}([/.-])(?:0?[1-9]|1[0-2])\\2(?:0?[1-9]|[12][0-9]|3[01]))(?![/:-]?[0-9])",
  )

  private enum class Form { GROUPED, UNGROUPED, SEPARATED, NOT_AN_AMOUNT }

  private class Num(val range: IntRange, val form: Form, val isDateOrTime: Boolean)

  /** The ranges of the money amounts; null when a currency word stands between two numbers that could each be a code. */
  private fun moneyAmounts(text: String): List<IntRange>? {
    val ascii = asciiDigits(text)
    val markers = MARKER.findAll(ascii).map { it.range }.toList()
    val dates = DATE_OR_TIME.findAll(ascii).map { it.range }.toList()
    val numbers = NUMBER.findAll(ascii).map { m ->
      Num(m.range, formOf(text, ascii, m.range, markers), dates.any { m.range.first in it })
    }.toList()

    val kept = numbers.filter { it.form == Form.GROUPED }.toMutableSet()
    for (marker in markers) {
      // A date or time beside the marker is not a rival for the amount.
      val left = numbers.find { it.range.last < marker.first && BEFORE_MARKER.matches(ascii.substring(it.range.last + 1, marker.first)) }
        ?.takeUnless { it.isDateOrTime }
      val right = numbers.find { it.range.first > marker.last && AFTER_MARKER.matches(ascii.substring(marker.last + 1, it.range.first)) }
        ?.takeUnless { it.isDateOrTime }
      if (left != null && right != null) {
        if (left.form != Form.GROUPED && right.form != Form.GROUPED) return null
        continue // the grouped ones are kept already
      }
      val amount = left ?: right ?: continue
      if (amount.form == Form.NOT_AN_AMOUNT) continue
      if (amount.form == Form.UNGROUPED && hasOtherPart(ascii, numbers, numbers.indexOf(amount))) continue
      kept += amount
    }
    return kept.map { it.range }
  }

  private fun formOf(text: String, ascii: String, range: IntRange, markers: List<IntRange>): Form {
    val before = ascii.substring(0, range.first)
    val after = ascii.substring(range.last + 1)
    val number = ascii.substring(range)
    return when {
      // Only the digits the app can read as an amount.
      text.substring(range).any { it.isDigit() && it !in '0'..'9' && it !in '٠'..'٩' && it !in '۰'..'۹' } -> Form.NOT_AN_AMOUNT
      JOINED_BEFORE.containsMatchIn(before) || JOINED_AFTER.containsMatchIn(after) -> Form.NOT_AN_AMOUNT
      LATIN_END.containsMatchIn(before) && markers.none { it.last == range.first - 1 } -> Form.NOT_AN_AMOUNT
      LATIN_START.containsMatchIn(after) && markers.none { it.first == range.last + 1 } -> Form.NOT_AN_AMOUNT
      GROUPED.matches(number) -> Form.GROUPED
      PLAIN.matches(number) || SPACED.matches(number) -> Form.UNGROUPED
      OTHER_AMOUNT.matches(number) -> Form.SEPARATED
      else -> Form.NOT_AN_AMOUNT
    }
  }

  /** Whether the number at [i] has another next to it, so the two may be one code written in parts. */
  private fun hasOtherPart(ascii: String, numbers: List<Num>, i: Int): Boolean {
    fun isPart(n: Num) = !n.isDateOrTime && (n.form == Form.UNGROUPED || n.form == Form.NOT_AN_AMOUNT)
    val previous = numbers.getOrNull(i - 1)
    val next = numbers.getOrNull(i + 1)
    return (previous != null && isPart(previous) && PART_GAP.matches(ascii.substring(previous.range.last + 1, numbers[i].range.first))) ||
      (next != null && isPart(next) && PART_GAP.matches(ascii.substring(numbers[i].range.last + 1, next.range.first)))
  }

  /** The text with the digits of every script as 0–9 and the same length. */
  private fun asciiDigits(text: String): String = String(
    CharArray(text.length) { i ->
      val digit = if (text[i].isDigit()) Character.digit(text[i], 10) else -1
      if (digit >= 0) '0' + digit else text[i]
    },
  )

  private fun maskOutside(text: String, amounts: List<IntRange>): String = buildString(text.length) {
    var i = 0
    while (i < text.length) {
      val c = text.codePointAt(i)
      if (isNumeral(c) && amounts.none { i in it }) append(MASK) else appendCodePoint(c)
      i += Character.charCount(c)
    }
  }

  /** Digits of any script, also outside the BMP, and forms such as ² and ④. */
  private fun isNumeral(codePoint: Int): Boolean = when (Character.getType(codePoint).toByte()) {
    Character.DECIMAL_DIGIT_NUMBER, Character.LETTER_NUMBER, Character.OTHER_NUMBER -> true
    else -> false
  }
}
