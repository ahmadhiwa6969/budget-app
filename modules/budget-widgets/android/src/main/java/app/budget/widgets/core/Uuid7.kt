package app.budget.widgets.core

import java.security.SecureRandom

/**
 * UUIDv7 (RFC 9562): 48-bit Unix ms timestamp, version 7, a 12-bit counter in rand_a, variant 10 and
 * 62 random bits. Ids from one generator are strictly increasing, even within one millisecond or when
 * the clock steps back. Pure Kotlin (java.security only).
 */
class Uuid7(
  private val clock: () -> Long = System::currentTimeMillis,
  private val random: SecureRandom = SecureRandom(),
) {
  private var lastMs = -1L
  private var counter = 0

  @Synchronized
  fun next(): String {
    val now = clock()
    if (now > lastMs) {
      lastMs = now
      counter = random.nextInt(0x800) // start in the lower half: room to count up within the ms
    } else if (++counter > 0xFFF) {
      lastMs++ // counter exhausted (or clock went back): borrow the next millisecond
      counter = 0
    }
    val msb = (lastMs and 0xFFFF_FFFF_FFFFL shl 16) or (0x7L shl 12) or counter.toLong()
    val lsb = (random.nextLong() and 0x3FFF_FFFF_FFFF_FFFFL) or Long.MIN_VALUE // variant 10
    return hex(msb ushr 32, 8) + "-" + hex(msb ushr 16, 4) + "-" + hex(msb, 4) + "-" +
      hex(lsb ushr 48, 4) + "-" + hex(lsb, 12)
  }

  private fun hex(v: Long, digits: Int): String {
    val mask = if (digits == 16) -1L else (1L shl (digits * 4)) - 1
    return java.lang.Long.toHexString(v and mask).padStart(digits, '0')
  }

  companion object {
    private val shared = Uuid7()

    fun generate(): String = shared.next()
  }
}
