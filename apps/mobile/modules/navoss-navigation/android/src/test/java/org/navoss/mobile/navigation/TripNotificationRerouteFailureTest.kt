package org.navoss.mobile.navigation

import org.junit.Assert.assertEquals
import org.junit.Test

class TripNotificationRerouteFailureTest {
  private fun offRoute(fields: String) =
    """{"phase":"tracking","isOffRoute":true,"routeStatus":"reroute-failed",$fields"guidance":{"instruction":"Turn left onto 9 Ave SW","distanceToManeuverMeters":300}}"""

  @Test
  fun `a failed reroute never shows the maneuver of the route that was left`() {
    assertEquals(
      TripNotificationContent("Route paused", "Route update unavailable. Check your connection."),
      TripNotificationContent.from(offRoute(""), simulating = false),
    )
    assertEquals("Route paused (simulation)", TripNotificationContent.from(offRoute(""), simulating = true).title)
  }

  @Test
  fun `a restored trip keeps its own pause reason when its reroute failed`() {
    assertEquals(
      TripNotificationContent("Off route", "Finding a way back to your route."),
      TripNotificationContent.from(offRoute(""""tripPause":"proceed-to-route","""), simulating = false),
    )
  }
}
