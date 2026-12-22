package org.navoss.mobile.navigation

import android.location.LocationListener
import org.junit.Test

class FixListenerTest {
  @Test
  @Suppress("DEPRECATION")
  fun `answers the provider callbacks itself, as Android 10 and older have no default for them`() {
    // The test android.jar's own defaults throw, so an inherited one fails here.
    val listener: LocationListener = FixListener { error("no fix was sent") }
    listener.onProviderDisabled("gps")
    listener.onProviderEnabled("gps")
    listener.onStatusChanged("gps", 1, null)
  }
}
