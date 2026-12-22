package org.navoss.mobile.navigation

/** What guidance uses of one text-to-speech engine instance. */
internal interface SpeechEngine {
  /** Prepares a started engine; false when it cannot speak guidance (no English voice). */
  fun configure(): Boolean

  /** False when the engine did not take the prompt. */
  fun speak(utteranceId: String, text: String): Boolean

  fun stop()

  fun shutdown()
}

/**
 * Keeps guidance attached to a working engine. Prompts that arrive while the engine starts wait
 * for it. Android never reconnects a `TextToSpeech` whose engine app was updated while bound: it
 * refuses every later prompt. So a started engine that refuses a prompt is replaced once, and the
 * prompt waits for the replacement.
 */
internal class SpeechEngineConnection(
  /** Creates an engine; the callback must come later, on the caller's thread, with its result. */
  private val startEngine: (onStarted: (Boolean) -> Unit) -> SpeechEngine,
  private val onDone: (String) -> Unit,
  private val onAvailabilityChanged: () -> Unit,
) : SpeechSynthesizer {
  private enum class State { STARTING, READY, FAILED }

  @Volatile private var state = State.STARTING
  private var waiting: Pair<String, String>? = null
  private var engine = startEngine(::started)

  /** False once an engine failed to start or has no English voice: prompts are not spoken. */
  override val isAvailable: Boolean
    get() = state != State.FAILED

  override fun speak(utteranceId: String, text: String): Boolean = when (state) {
    State.FAILED -> false
    State.STARTING -> {
      waiting = utteranceId to text
      true
    }
    State.READY -> {
      if (!engine.speak(utteranceId, text)) {
        engine.shutdown()
        state = State.STARTING
        waiting = utteranceId to text
        engine = startEngine(::started)
      }
      true
    }
  }

  override fun stop() {
    waiting = null
    if (state == State.READY) engine.stop()
  }

  private fun started(success: Boolean) {
    val pending = waiting
    waiting = null
    if (!success || !engine.configure()) {
      state = State.FAILED
      pending?.let { (id, _) -> onDone(id) }
      onAvailabilityChanged()
      return
    }
    state = State.READY
    // Straight to the engine: a prompt refused by a fresh engine is dropped, not retried again.
    if (pending != null && !engine.speak(pending.first, pending.second)) onDone(pending.first)
  }
}
