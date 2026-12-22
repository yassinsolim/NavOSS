package org.navoss.mobile.navigation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TripTrackingTest {
  private var locationAllowed = true
  private var serviceAllowed = true
  private var starts = 0
  private var stops = 0
  private val tracking = TripTracking(
    startLocation = { locationAllowed },
    startService = {
      if (serviceAllowed) starts += 1
      serviceAllowed
    },
    stopService = { stops += 1 },
  )

  @Test
  fun `a trip starts the service once and its end stops it once`() {
    tracking.start()
    tracking.start()
    tracking.onServiceInForeground()
    assertTrue(tracking.isServiceRequested)
    assertEquals(1 to 0, starts to stops)
    tracking.stop()
    tracking.stop()
    assertFalse(tracking.isServiceRequested)
    assertEquals(1 to 1, starts to stops)
  }

  @Test
  fun `a trip that ends before the service is in the foreground stops it only then`() {
    tracking.start()
    tracking.stop()
    assertEquals(0, stops)
    tracking.onServiceInForeground()
    assertEquals(1, stops)
  }

  @Test
  fun `a trip started again before the service is in the foreground keeps it`() {
    tracking.start()
    tracking.stop()
    tracking.start()
    tracking.onServiceInForeground()
    tracking.onServiceInForeground()
    assertEquals(0, stops)
    tracking.stop()
    assertEquals(1, stops)
  }

  @Test
  fun `a service started by a late End stops at once`() {
    tracking.start()
    tracking.onServiceInForeground()
    tracking.stop()
    tracking.onServiceInForeground()
    assertEquals(2, stops)
  }

  @Test
  fun `a simulated drive that ends in the background stops the service Android refused to promote again`() {
    tracking.start()
    tracking.onServiceInForeground()
    serviceAllowed = false
    tracking.promoteAgain()
    assertTrue(tracking.isServiceRequested)
    tracking.stop()
    assertEquals(1, stops)
  }

  @Test
  fun `a trip restored without location starts when the app is opened again with it allowed`() {
    locationAllowed = false
    tracking.start()
    assertFalse(tracking.isServiceRequested)
    locationAllowed = true
    tracking.retry { true }
    assertTrue(tracking.isServiceRequested)
    assertEquals(1, starts)
  }

  @Test
  fun `opening the app starts nothing without a trip being driven or when it already runs`() {
    tracking.retry { false }
    assertEquals(0, starts)
    tracking.start()
    tracking.retry { true }
    assertEquals(1, starts)
  }
}
