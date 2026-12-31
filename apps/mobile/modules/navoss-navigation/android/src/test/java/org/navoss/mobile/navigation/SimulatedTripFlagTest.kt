package org.navoss.mobile.navigation

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SimulatedTripFlagTest {
  @Test
  fun `a simulated trip stays simulated after its simulation stops, until End, Done or a live route`() {
    val flag = SimulatedTripFlag()
    assertFalse(flag.isSet)
    flag.simulationStarted()
    // The simulation stopping at arrival does not touch the flag: only the route does.
    assertTrue(flag.isSet)
    flag.routeEnded()
    assertFalse(flag.isSet)

    flag.simulationStarted()
    flag.liveRouteSet()
    assertFalse(flag.isSet)
  }

  @Test
  fun `the core is given a simulated drive's trip marked simulated, otherwise unchanged`() {
    // The core keeps the mark with the trip and writes it into every snapshot of it, so a
    // snapshot that reaches JS after End still says it came from a simulation.
    val trip = """{"id":"t","distanceMeters":1112,"geometry":[{"latitude":51.0,"longitude":-114.0},{"latitude":51.01,"longitude":-114.0}],"steps":[]}"""
    val marked = JSONObject(NavigationRuntime.simulatedTripJson(JSONObject(trip)))
    assertTrue(marked.getBoolean("simulated"))
    assertEquals(5, marked.length())
    assertEquals("t", marked.getString("id"))
    assertEquals(1112, marked.getInt("distanceMeters"))
    assertEquals(51.01, marked.getJSONArray("geometry").getJSONObject(1).getDouble("latitude"), 0.0)
    assertEquals(0, marked.getJSONArray("steps").length())
  }
}
