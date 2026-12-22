package org.navoss.mobile.navigation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechEngineConnectionTest {
  private class FakeEngine(val onStarted: (Boolean) -> Unit) : SpeechEngine {
    var bound = true
    var hasVoice = true
    var isShutDown = false
    val spoken = mutableListOf<String>()

    override fun configure() = hasVoice

    override fun speak(utteranceId: String, text: String): Boolean {
      if (bound) spoken += text
      return bound
    }

    override fun stop() = Unit

    override fun shutdown() {
      isShutDown = true
    }
  }

  private val engines = mutableListOf<FakeEngine>()
  private val done = mutableListOf<String>()
  private var availabilityChanges = 0
  private val connection = SpeechEngineConnection(
    startEngine = { onStarted -> FakeEngine(onStarted).also { engines += it } },
    onDone = { done += it },
    onAvailabilityChanged = { availabilityChanges += 1 },
  )

  @Test
  fun `a prompt waits for the engine to start`() {
    assertTrue(connection.speak("1", "Turn left"))
    assertEquals(emptyList<String>(), engines.single().spoken)
    engines.single().onStarted(true)
    assertEquals(listOf("Turn left"), engines.single().spoken)
  }

  @Test
  fun `guidance continues on a new engine after the bound one was updated`() {
    engines.single().onStarted(true)
    engines.single().bound = false

    assertTrue(connection.speak("1", "Turn left"))
    assertEquals(2, engines.size)
    assertTrue(engines[0].isShutDown)
    engines[1].onStarted(true)
    assertTrue(connection.speak("2", "Turn right"))

    assertEquals(listOf("Turn left", "Turn right"), engines[1].spoken)
    assertEquals(2, engines.size)
    assertTrue(connection.isAvailable)
  }

  @Test
  fun `a prompt the replacement also refuses is dropped without another restart`() {
    engines.single().onStarted(true)
    engines.single().bound = false
    connection.speak("1", "Turn left")
    engines[1].bound = false
    engines[1].onStarted(true)
    assertEquals(listOf("1"), done)
    assertEquals(2, engines.size)
  }

  @Test
  fun `a replacement that cannot start reports speech unavailable`() {
    engines.single().onStarted(true)
    engines.single().bound = false
    connection.speak("1", "Turn left")
    engines[1].onStarted(false)
    assertEquals(listOf("1"), done)
    assertEquals(1, availabilityChanges)
    assertFalse(connection.isAvailable)
    assertFalse(connection.speak("2", "Turn right"))
  }

  @Test
  fun `an engine without an English voice reports speech unavailable`() {
    engines.single().hasVoice = false
    connection.speak("1", "Turn left")
    engines.single().onStarted(true)
    assertEquals(listOf("1"), done)
    assertEquals(1, availabilityChanges)
    assertFalse(connection.isAvailable)
  }

  @Test
  fun `a prompt stopped while the engine starts is not spoken`() {
    connection.speak("1", "Turn left")
    connection.stop()
    engines.single().onStarted(true)
    assertEquals(emptyList<String>(), engines.single().spoken)
  }
}
