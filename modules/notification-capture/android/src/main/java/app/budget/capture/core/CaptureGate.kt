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
 *
 * Android runs these patterns in ICU, which backtracks where the JVM does not: a repeated group whose alternatives
 * can split the same letters in two ways takes exponential time there and would freeze the app. The JVM tests cannot
 * show it. So no pattern here repeats an ambiguous group, and repeats of a group are bounded or start with a
 * character that the group before cannot match.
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

  /** The letter map of src/domain/search.ts, plus letters that Kurdish keyboards mix: ە ھ as ه, and ؤ as ۆ. */
  private val LETTERS = mapOf(
    'أ' to 'ا', 'إ' to 'ا', 'آ' to 'ا', 'ة' to 'ه', 'ى' to 'ي', 'ی' to 'ي', 'ک' to 'ك', 'ە' to 'ه',
    'ھ' to 'ه', 'ؤ' to 'ۆ',
  )
  private val INVISIBLE = Regex("[\\p{M}\\p{Cf}\\u0640]") // tashkeel, zero-width characters, tatweel
  private val DASHES = Regex("\\p{Pd}")
  private val LINE_BREAKS = Regex("[\\n\\r\\u000B\\u000C\\u0085\\u2028\\u2029]")
  private val SPACES = Regex("[\\s\\p{Z}]+")

  /** One spelling for matching words only; its length differs from the text's. */
  private fun normalise(s: String): String {
    val folded = INVISIBLE.replace(Normalizer.normalize(s, Normalizer.Form.NFKC), "").lowercase(Locale.ROOT)
    val letters = String(CharArray(folded.length) { LETTERS[folded[it]] ?: folded[it] })
    return SPACES.replace(DASHES.replace(letters, "-"), " ")
  }

  // The patterns below are written in normalised letters (ك ي ه).
  /** "QR code" in either order on one line; paying by QR is not a login code. */
  private val QR_CODE = Regex(
    "(?<!\\p{L})qr[ -]?(?:codes?|كۆد\\p{L}*|كود\\p{L}*|رمز)(?!\\p{L})" +
      "|(?<!\\p{L})(?:code|(?:به|ب?ال)?(?:كۆد|كود|رمز)\\p{L}*) (?:ال ?)?qr(?![\\p{L}\\p{N}])" +
      "|رمز الاستجابه السريعه",
  )

  private val CODE_WORDS = listOf(
    Regex(
      "(?<!\\p{L})(?:otps?|o\\.t\\.p|codes?|passcodes?|passwords?|pins?|pincodes?|verification|verify|login|log[ -]in|sign[ -]in|signin|one[ -]time|activation)(?!\\p{L})",
    ),
    Regex(
      listOf(
        "كلمة المرور", "كلمة مرور", "كلمة السر", "كلمة سر", "رقم التعريف الشخصي", "تحقق", "تسجيل الدخول",
        "وشەی نهێنی", "وشەی تێپەڕ", "وشەی تێپەر", "ژمارەی نهێنی",
      ).joinToString("|") { normalise(it) } + "|رقم(?:ك|كم|ه)? (?:ال)?سري",
    ),
    // Kurdish: "code" with any ending, also after "with", "from" or "and".
    Regex("(?<!\\p{L})(?:و|به|له)?كۆد"),
    // Arabic: "code" with its prefixes and possessives. رمزي is left out because Ramzi is a name.
    // Bounded, and without لل (two ل cover it): with both, ICU needed seconds for 36 ل in a row.
    Regex("(?<!\\p{L})(?:و|ف|ب|ل|ال){0,6}(?:(?:رمز|رموز|كود)(?:ك|كم|ه|ها)?|كود(?:ي|ه\\p{L}*))(?!\\p{L})"),
  )

  private fun hasCodeWord(text: String): Boolean {
    val words = text.split(LINE_BREAKS).joinToString(" ") { QR_CODE.replace(normalise(it), "qr") }
    return CODE_WORDS.any { it.containsMatchIn(words) }
  }

  // ---------- Money amounts ----------

  // [0-9], never \d: Android's regex engine also matches other scripts' digits with \d, the JVM's does not.

  private const val SPACE = "[ \\u00A0\\u202F]"
  private const val SEPARATOR = "[.,٬،٫'\\u00A0\\u202F]"
  private const val DECIMALS = "[.٫](?:[0-9]{1,2}|000)" // three decimals only as zeros, so no code hides there
  private const val WHOLE = "(?:0|[1-9][0-9]{0,11})" // up to 12 digits, like the keypad; never a card number

  /** A run of digits with its separators, or groups of three split by single spaces (not from inside `14:05 500`). */
  private val NUMBER = Regex(
    "(?<![0-9][:/-])[0-9]{1,3}(?: [0-9]{3}(?![0-9]))+(?:$DECIMALS)?(?!$SEPARATOR?[0-9])|[0-9]+(?:$SEPARATOR[0-9]+)*",
  )
  private val GROUPED = Regex("[1-9][0-9]{0,2}(?:(?:,[0-9]{3}){1,3}|(?:٬[0-9]{3}){1,3}|(?:،[0-9]{3}){1,3})(?:$DECIMALS)?")
  private val PLAIN = Regex(WHOLE)
  private val SPACED = Regex("[1-9][0-9]{0,2}(?:$SPACE[0-9]{3}){1,2}(?:$DECIMALS)?")
  private const val DOT_GROUPS = "[1-9][0-9]{0,2}(?:\\.[0-9]{3}){1,3}"
  private val DOT_GROUPED = Regex(DOT_GROUPS)
  private val OTHER_AMOUNT = Regex("$WHOLE[.٫][0-9]{1,2}|$WHOLE[.٫]000|$DOT_GROUPS|[1-9][0-9]{0,2},[0-9]{2}")

  private const val SEPARATORS = ".,٬،٫'"

  private const val LATIN = "[A-Za-z\\u00C0-\\u024F]"
  private val MARKER = Regex(
    "(?<!$LATIN)(?:IQD|USD|US\\$|\\$|د\\.ع\\.?|دينار|دینار|دولار|دۆلار)(?!$LATIN)",
    RegexOption.IGNORE_CASE,
  )

  private val BEFORE_MARKER = Regex("$SPACE?")
  /** Also a sign, which stays in the stored text: `IQD -5000`. */
  private const val SIGN = "(?:[-−+]$SPACE{0,2})?"
  private val AFTER_MARKER = Regex("[ \\u00A0\\u202F:]{0,2}$SIGN")

  /** `Amount (IQD): 5000`; then a number before the bracket counts as one beside the marker. */
  private val AFTER_BRACKETED_MARKER = Regex("[)\\]]$SPACE?:$SPACE{0,2}$SIGN")
  private val BEFORE_BRACKETED_MARKER = Regex("$SPACE?[(\\[]")

  /** Between two parts of one longer number, as in `483-920` or `22/12`; at most three, besides invisible characters. */
  private const val JOINTS = "−/\\_.:#*+~•·,٬،٫'’"

  private val DATE_OR_TIME = Regex(
    "(?<![0-9/.:-])(?:(?:[01]?[0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?" +
      "|(?:0?[1-9]|[12][0-9]|3[01])([/.-])(?:0?[1-9]|[12][0-9]|3[01])\\1(?:20)?[0-9]{2}" +
      "|20[0-9]{2}([/.-])(?:0?[1-9]|1[0-2])\\2(?:0?[1-9]|[12][0-9]|3[01]))(?![/:-]?[0-9])",
  )

  /** English, and the Arabic and Kurdish names used in Iraq, in the letters of [foldLetters]. */
  private const val MONTH =
    "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?" +
      "|nov(?:ember)?|dec(?:ember)?" +
      "|(?:كانون|تشرين)(?: ال(?:اول|ثاني))?|شباط|اذار|نيسان|ايار|حزيران|تموز|اب|ايلول" +
      "|يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر" +
      "|(?:كانوو?ني|تشريني)(?: (?:يهكهم|دوو?هم))?|شوبات|ئازار|ئادار|مارت|ئايار|حوزهيران|تهموو?ز|ئاب|ئهيلوو?ل)(?![\\p{L}\\p{N}])"
  private val MONTH_NAME = Regex("(?<!\\p{L})$MONTH")

  /** Month names that are also ordinary words: "may", and the Arabic for "father". */
  private val MONTHS_ALSO_WORDS = setOf("may", "mar", "اب")

  private val DAY = Regex("0?[1-9]|[12][0-9]|3[01]")
  private val DAY_THEN_AMOUNT = Regex("\\A(?:0?[1-9]|[12][0-9]|3[01])$SPACE")
  private val DAY_THEN_MONTH = Regex("(?:st|nd|rd|th|ي)?(?:$SPACE{0,2}|[-/.])")
  private val MONTH_THEN_DAY = Regex("\\.?$SPACE{1,2}|-")
  private val YEAR = Regex("20[23][0-9]") // not 2000, a common amount in dinars
  private val YEAR_THEN_AMOUNT = Regex("\\A[23][0-9]$SPACE(?!000)")
  private val YEAR_GAP = Regex("[,،]?$SPACE{1,2}|-")
  private val TIME_AFTER = Regex("\\A$SPACE{1,2}[0-9]{1,2}:[0-9]{2}")

  private enum class Form { GROUPED, UNGROUPED, SEPARATED, NOT_AN_AMOUNT }

  private class Num(val range: IntRange, val digits: String, val form: Form, val isDateOrTime: Boolean)

  /** The numbers beside a currency marker, on each side. */
  private class Sides(val marker: IntRange, val left: Num?, val right: Num?)

  /** The ranges of the money amounts; null when a currency word stands between two numbers that could each be a code. */
  private fun moneyAmounts(text: String): List<IntRange>? {
    val ascii = asciiDigits(text)
    val markers = MARKER.findAll(ascii).map { it.range }.toList()
    val numericDates = DATE_OR_TIME.findAll(ascii).map { it.range }.toList()
    val read = NUMBER.findAll(ascii).map { m ->
      Num(m.range, m.value, formOf(text, ascii, m.range, markers), numericDates.any { m.range.first in it && m.range.last in it })
    }.toList()
    val dates = datesWithMonth(ascii, read, markers.map { sidesOf(ascii, it, read) }) ?: return emptyList()
    val found = read.map { if (it in dates) Num(it.range, it.digits, it.form, isDateOrTime = true) else it }
    val numbers = found.mapIndexed { i, n ->
      val split = (i > 0 && isSplit(ascii, found[i - 1], n, markers)) || (i < found.lastIndex && isSplit(ascii, n, found[i + 1], markers))
      if (split) Num(n.range, n.digits, Form.NOT_AN_AMOUNT, n.isDateOrTime) else n
    }

    val kept = numbers.filter { it.form == Form.GROUPED }.toMutableSet()
    for (marker in markers) {
      // A date or time beside the marker is not a rival for the amount.
      val sides = sidesOf(ascii, marker, numbers)
      val left = sides.left?.takeUnless { it.isDateOrTime }
      val right = sides.right?.takeUnless { it.isDateOrTime }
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

  private fun sidesOf(ascii: String, marker: IntRange, numbers: List<Num>): Sides {
    val previous = numbers.lastOrNull { it.range.last < marker.first }
    val next = numbers.firstOrNull { it.range.first > marker.last }
    val gapBefore = previous?.let { ascii.substring(it.range.last + 1, marker.first) }.orEmpty()
    val gapAfter = next?.let { ascii.substring(marker.last + 1, it.range.first) }.orEmpty()
    val bracketed = next != null && AFTER_BRACKETED_MARKER.matches(gapAfter)
    return Sides(
      marker,
      left = previous?.takeIf { BEFORE_MARKER.matches(gapBefore) || (bracketed && BEFORE_BRACKETED_MARKER.matches(gapBefore)) },
      right = next?.takeIf { bracketed || AFTER_MARKER.matches(gapAfter) },
    )
  }

  /**
   * The days and years written with a month name: `22 Dec`, `22nd December 2026`, `Dec 22`. Null when a number beside
   * a currency could be either the day or the amount: masking the wrong one would leave another number as the amount.
   */
  private fun datesWithMonth(ascii: String, numbers: List<Num>, sides: List<Sides>): Set<Num>? {
    val dates = mutableSetOf<Num>()
    val letters = foldLetters(ascii)
    fun gap(from: Int, to: Int) = letters.substring(from, to)
    fun isDay(n: Num) = !n.isDateOrTime && DAY.matches(n.digits) &&
      ascii.getOrNull(n.range.first - 1).let { it == null || (it !in SEPARATORS && it !in "/:-") } &&
      ascii.getOrNull(n.range.last + 1) != ':'
    fun isMarked(n: Num) = sides.any { it.left === n || it.right === n }

    for (month in MONTH_NAME.findAll(letters)) {
      val at = month.range
      val previous = numbers.lastOrNull { it.range.last < at.first }?.takeIf { DAY_THEN_MONTH.matches(gap(it.range.last + 1, at.first)) }
      val next = numbers.firstOrNull { it.range.first > at.last }
      val gapAfter = next?.let { gap(at.last + 1, it.range.first) }.orEmpty()
      val before = previous?.takeIf(::isDay)
      val isShortYear = before != null && gapAfter == "-" && letters[at.first - 1] == '-' && next?.digits?.length == 2
      val after = next?.takeIf { !isShortYear && MONTH_THEN_DAY.matches(gapAfter) && (isDay(it) || startsWithDay(it)) }

      // `Dec 22 500 IQD` is 500 on the 22nd, or 22 500.
      if (before == null && after != null && !isDay(after)) {
        if (isMarked(after)) return null
        continue
      }
      if (before != null && after != null && startsWithYear(after) && isMarked(after)) return null
      // With a number on each side, the one beside the currency is the amount: `22 Dec 25 USD`, `$20 May 14`.
      val twoDays = before != null && after != null && isDay(after)
      if (twoDays && isMarked(before!!) && isMarked(after!!)) return null
      val day = if (twoDays && isMarked(before!!)) after!! else before ?: after ?: continue
      if (twoDays && !isMarked(before!!) && !isMarked(after!!)) dates += after

      val yearAt = if (day === before) next else numbers.getOrNull(numbers.indexOf(day) + 1)
      val yearGap = yearAt?.let { gap((if (day === before) at.last else day.range.last) + 1, it.range.first) }.orEmpty()
      val year = yearAt?.takeIf { (isShortYear && day === before) || (YEAR.matches(it.digits) && YEAR_GAP.matches(yearGap)) }

      for (side in sides) {
        val taken = listOfNotNull(day, year).find { side.left === it || side.right === it } ?: continue
        val rival = (if (side.left === taken) side.right else side.left)?.takeUnless { it.isDateOrTime }
        if (rival?.form == Form.GROUPED) continue
        // `Cafe 11 $20 May`: the currency is written onto the number.
        if (taken === day && side.marker.last + 1 == day.range.first) return null
        // `22 Dec 2026` is one date. A short year, as in `22-Dec-26`, could still be an amount.
        if (year != null && !isShortYear) continue
        if (rival == null) return null
        // `Dec 5 USD 4839`, `22-Dec-26 USD 4839`: nothing says that 5 or 26 is not the amount.
        if (day !== before || taken === year) return null
        // `Cafe 11 USD 20 may be refunded`, but not `25 USD 22 May 14:05`.
        val isConfirmed = isShortYear || TIME_AFTER.containsMatchIn(letters.substring(at.last + 1))
        if (month.value in MONTHS_ALSO_WORDS && DAY.matches(rival.digits) && !isConfirmed) return null
      }
      dates += listOfNotNull(day, year)
    }
    return dates
  }

  /** `22 500`, which can be a day followed by an amount. */
  private fun startsWithDay(n: Num) = DAY_THEN_AMOUNT.containsMatchIn(n.digits)

  /** `26 500` after `22 Dec`, which can be a year followed by an amount; `25 000` cannot. */
  private fun startsWithYear(n: Num) = SPACED.matches(n.digits) && YEAR_THEN_AMOUNT.containsMatchIn(n.digits)

  private fun formOf(text: String, ascii: String, range: IntRange, markers: List<IntRange>): Form {
    val number = ascii.substring(range)
    return when {
      // Only the digits the app can read as an amount.
      text.substring(range).any { it.isDigit() && it !in '0'..'9' && it !in '٠'..'٩' && it !in '۰'..'۹' } -> Form.NOT_AN_AMOUNT
      isPartOfMore(ascii, range.first - 1, -1, markers) || isPartOfMore(ascii, range.last + 1, 1, markers) -> Form.NOT_AN_AMOUNT
      GROUPED.matches(number) -> Form.GROUPED
      PLAIN.matches(number) || SPACED.matches(number) -> Form.UNGROUPED
      OTHER_AMOUNT.matches(number) -> Form.SEPARATED
      else -> Form.NOT_AN_AMOUNT
    }
  }

  /**
   * Whether the digits that end before [start] go on in direction [step]: more digits after a joint (`483-920`) or
   * after letters (`4839ب20`), or a Latin letter (`4839F`, `4839-F2`). A currency marker ends the number.
   */
  private fun isPartOfMore(s: String, start: Int, step: Int, markers: List<IntRange>): Boolean {
    fun at(i: Int): Int? = if (i !in s.indices) null else if (step > 0) s.codePointAt(i) else s.codePointBefore(i + 1)
    fun next(i: Int, c: Int) = i + step * Character.charCount(c)
    fun skip(from: Int, accept: (Int) -> Boolean): Int {
      var i = from
      while (true) i = next(i, at(i)?.takeIf(accept) ?: return i)
    }

    // Numerals the app cannot read may stand apart: they are not in the list that hasOtherPart looks at.
    if (at(skip(start, ::isBlank))?.let { isNumeral(it) && it !in '0'.code..'9'.code } == true) return true

    var joints = 0
    var dashes = 0
    val i = skip(start) { c ->
      val isDash = Character.getType(c).toByte() == Character.DASH_PUNCTUATION || c == '−'.code
      if (isDash) dashes++
      isInvisible(c) || ((isDash || c.toChar() in JOINTS) && ++joints <= 3)
    }
    val c = at(i) ?: return false
    if (isNumeral(c)) return true
    if (joints != dashes || joints > 1 || !Character.isLetter(c) || markers.any { i in it }) return false
    // `G-4839` stays a number of its own; `4839-F` does not.
    if (isLatin(c) && (joints == 0 || step > 0)) return true
    var p = i
    while (true) {
      val letter = at(p) ?: return false
      if (isNumeral(letter)) return true
      if (!(Character.isLetter(letter) || isInvisible(letter)) || markers.any { p in it }) return false
      p = next(p, letter)
    }
  }

  /** Whether [a] and [b], which follow each other, may be one amount cut in two: `25 000` with an unusual space, `1 250,000`, `12 .50`. */
  private fun isSplit(ascii: String, a: Num, b: Num, markers: List<IntRange>): Boolean {
    if (a.isDateOrTime || b.isDateOrTime) return false
    val gap = ascii.substring(a.range.last + 1, b.range.first)
    val marks = gap.filterNot { isBlank(it.code) }
    if (gap.isEmpty() || marks.length > 1 || (marks.isNotEmpty() && marks[0] !in SEPARATORS)) return false
    val before = a.digits.takeLastWhile { it in '0'..'9' }
    val after = b.digits.takeWhile { it in '0'..'9' }
    val isNextGroup = after.length == 3 && (before.length == 3 || (before.length < 3 && before == a.digits))
    if (marks.isEmpty()) {
      // Separate numbers are written with ordinary spaces, as in `Cafe 11 5,000 IQD`.
      if (gap.any { it != ' ' }) return true
      // `IQD 2 5,000`: the currency belongs to one amount, and which part it is cannot be told.
      val isAfterMarker = markers.any { it.last < a.range.first && AFTER_MARKER.matches(ascii.substring(it.last + 1, a.range.first)) }
      if (isAfterMarker && a.form == Form.UNGROUPED && b.form != Form.UNGROUPED) return true
      val joined = a.digits + b.digits
      return isNextGroup || (a.form != Form.GROUPED && b.form != Form.GROUPED && (GROUPED.matches(joined) || DOT_GROUPED.matches(joined)))
    }
    // `IQD 500, 250 left` is punctuation; `IQD 25, 000` is not.
    if (gap[0] == marks[0] && gap.drop(1).all { it == ' ' }) return isNextGroup && after == "000"
    return isNextGroup || after.length < 3
  }

  /** Whether the number at [i] has another next to it, so the two may be one code in parts: `48 39 20`, `483 - 920`. */
  private fun hasOtherPart(ascii: String, numbers: List<Num>, i: Int): Boolean {
    fun isPart(n: Num) = !n.isDateOrTime && (n.form == Form.UNGROUPED || n.form == Form.NOT_AN_AMOUNT)
    fun isPartGap(from: Num, to: Num): Boolean {
      val marks = ascii.substring(from.range.last + 1, to.range.first).filterNot { isBlank(it.code) }
      return marks.isEmpty() || (marks.length == 1 && (marks[0] in "−/" || marks[0].category == CharCategory.DASH_PUNCTUATION))
    }
    val previous = numbers.getOrNull(i - 1)
    val next = numbers.getOrNull(i + 1)
    return (previous != null && isPart(previous) && isPartGap(previous, numbers[i])) ||
      (next != null && isPart(next) && isPartGap(numbers[i], next))
  }

  private fun isLatin(c: Int) = c in 'A'.code..'Z'.code || c in 'a'.code..'z'.code || c in 0xC0..0x24F

  /** Combining marks and format characters such as zero-width spaces. */
  private fun isInvisible(c: Int): Boolean = when (Character.getType(c).toByte()) {
    Character.NON_SPACING_MARK, Character.ENCLOSING_MARK, Character.COMBINING_SPACING_MARK, Character.FORMAT -> true
    else -> false
  }

  /** Every space and invisible character except a line break, and the letters and symbols that look like a space. */
  private fun isBlank(c: Int): Boolean = when (Character.getType(c).toByte()) {
    Character.SPACE_SEPARATOR, Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR -> true
    Character.CONTROL -> c != '\n'.code && c != '\r'.code
    else -> isInvisible(c) || c in BLANK_SYMBOLS
  }

  private val BLANK_SYMBOLS = setOf(0x2800, 0x115F, 0x1160, 0x3164, 0xFFA0)

  /** Lowercase letters in one spelling, at the same positions. */
  private fun foldLetters(s: String): String =
    String(CharArray(s.length) { i -> s[i].lowercaseChar().let { LETTERS[it] ?: it } })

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
