package org.navoss.mobile.navigation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocationAvailabilityTest {
  @Test
  fun `a device without GPS says so whatever the permission and the setting`() {
    // Simulate drive is offered for no GPS, not for a denial: a GPS-less handheld whose driver
    // declined location must still be told it has no GPS.
    for (permission in listOf(true, false)) {
      for (enabled in listOf(true, false)) {
        assertEquals(LocationAvailability.NO_GPS, LocationAvailability.of(hasGps = false, permissionGranted = permission, locationEnabled = enabled))
      }
    }
  }

  @Test
  fun `with GPS a denial comes before Location off`() {
    assertEquals(LocationAvailability.PERMISSION_DENIED, LocationAvailability.of(hasGps = true, permissionGranted = false, locationEnabled = false))
    assertEquals(LocationAvailability.LOCATION_OFF, LocationAvailability.of(hasGps = true, permissionGranted = true, locationEnabled = false))
    assertEquals(LocationAvailability.AVAILABLE, LocationAvailability.of(hasGps = true, permissionGranted = true, locationEnabled = true))
  }

  @Test
  @Test
  fun `last-known fix filtering enforces age and accuracy bounds`() {
    val now = 1_000_000L
    assertTrue(isUsableLastKnown(timeMs = now - 5_000L, accuracyMeters = 12f, nowMs = now, maxAgeMs = 15_000L, requiredAccuracyMeters = 100.0))
    assertFalse(isUsableLastKnown(timeMs = now - 15_001L, accuracyMeters = 12f, nowMs = now, maxAgeMs = 15_000L, requiredAccuracyMeters = 100.0))
    assertFalse(isUsableLastKnown(timeMs = now - 5_000L, accuracyMeters = 120f, nowMs = now, maxAgeMs = 15_000L, requiredAccuracyMeters = 100.0))
    assertFalse(isUsableLastKnown(timeMs = now - 5_000L, accuracyMeters = null, nowMs = now, maxAgeMs = 15_000L, requiredAccuracyMeters = 100.0))
  }

  @Test
  fun `an idle fix carries Android's mock flag to JS, as expo-location does`() {
    // Without it the phone would draw a mock-location app's fix as the vehicle on this path.
    val fix = RawFix(
      latitude = 51.0447,
      longitude = -114.0719,
      timeMs = 1_000_000L,
      horizontalAccuracyMeters = 5f,
      speedMetersPerSecond = null,
      bearingDegrees = 90f,
      isMock = true,
    )
    val map = fix.toIdleLocationMap()
    assertEquals(true, map["mocked"])
    assertEquals(false, fix.copy(isMock = false).toIdleLocationMap()["mocked"])
    // What JS already read is unchanged; what the provider did not report stays null.
    assertEquals(51.0447, map["latitude"])
    assertEquals(-114.0719, map["longitude"])
    assertEquals(5.0, map["accuracy"])
    assertEquals(90.0, map["heading"])
    assertNull(map["speed"])
    assertEquals(1_000_000.0, map["timestamp"])
  }

  @Test
  fun `a trip started or restored with Location off asks for fixes, so they start when it is turned on`() {
    assertEquals(
      listOf(LocationAvailability.AVAILABLE, LocationAvailability.LOCATION_OFF),
      LocationAvailability.entries.filter { it.canRequestUpdates },
    )
  }
}
