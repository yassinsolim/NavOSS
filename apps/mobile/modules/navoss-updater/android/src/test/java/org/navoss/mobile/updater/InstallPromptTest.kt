package org.navoss.mobile.updater

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InstallPromptTest {
  @Test
  fun thePromptWaitsWhenTheAppLeftTheScreenDuringTheDownload() {
    // Android blocks the prompt silently there; the update card stayed on "Installing" for good.
    val gate = InstallGate()
    assertTrue(gate.shouldDeferPrompt(isAppVisible = false))
    assertFalse(gate.shouldDeferPrompt(isAppVisible = true))
  }

  @Test
  fun aTripDefersThePromptEvenOnScreen() {
    val gate = InstallGate()
    gate.setTripActive(true)
    assertTrue(gate.shouldDeferPrompt(isAppVisible = true))
  }
}
