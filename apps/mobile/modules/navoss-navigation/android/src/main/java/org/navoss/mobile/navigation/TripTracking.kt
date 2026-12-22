package org.navoss.mobile.navigation

/**
 * Starts and stops what a trip needs while it is driven: fixes ([startLocation]) and the guidance
 * service. Android ends the app when a service is stopped between `startForegroundService` and
 * its `startForeground`, so a stop in between waits for [onServiceInForeground]. All calls run on
 * the navigation thread.
 */
internal class TripTracking(
  private val startLocation: () -> Boolean,
  /** Returns `false` when Android refused the start. */
  private val startService: () -> Boolean,
  private val stopService: () -> Unit,
) {
  /** The trip wants the service; also read from other threads. */
  @Volatile var isServiceRequested = false
    private set
  private var isServiceInForeground = false

  fun start() {
    if (!startLocation() || isServiceRequested) return
    isServiceRequested = startService()
  }

  /**
   * The app is in the foreground again: starts what could not start before (location was not
   * allowed yet, or Android refused a start from the background).
   */
  fun retry(isTripDriven: () -> Boolean) {
    if (!isServiceRequested && isTripDriven()) start()
  }

  /** Promotes a running service again. When Android refuses, it keeps running as it was. */
  fun promoteAgain() {
    if (isServiceRequested) isServiceRequested = startService() || isServiceInForeground
  }

  fun stop() {
    isServiceRequested = false
    stopServiceInForeground()
  }

  /** Also reported by a service a late End started after the trip ended: it stops at once. */
  fun onServiceInForeground() {
    isServiceInForeground = true
    if (!isServiceRequested) stopServiceInForeground()
  }

  private fun stopServiceInForeground() {
    if (!isServiceInForeground) return
    isServiceInForeground = false
    stopService()
  }
}
