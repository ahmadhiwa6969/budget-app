import app.budget.capture.core.DefaultSmsApp
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Every package here is invented. */
class DefaultSmsAppTest {
  @Test
  fun theDefaultSmsAppIsNeverRead() {
    assertFalse(DefaultSmsApp("a.b", canReceiveSms = true).allows("a.b"))
    assertTrue(DefaultSmsApp("x.sms", canReceiveSms = true).allows("a.b"))
    // Named is enough, whatever the device says about itself.
    assertFalse(DefaultSmsApp("a.b", canReceiveSms = false).allows("a.b"))
  }

  @Test
  fun whenItIsUnknownNothingIsReadOnADeviceThatReceivesSms() {
    assertFalse(DefaultSmsApp(null, canReceiveSms = true).allows("a.b"))
    assertTrue(DefaultSmsApp(null, canReceiveSms = false).allows("a.b"))
  }

  @Test
  fun theScreenIsToldWhenNothingCanBeReadBecauseItIsUnknown() {
    assertTrue(DefaultSmsApp(null, canReceiveSms = true).isUnknown)
    assertFalse(DefaultSmsApp(null, canReceiveSms = false).isUnknown)
    assertFalse(DefaultSmsApp("x.sms", canReceiveSms = true).isUnknown)
    assertFalse(DefaultSmsApp("x.sms", canReceiveSms = false).isUnknown)
  }
}
