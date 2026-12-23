package org.navoss.mobile.navigation

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TripStorageOrderTest {
  private val directory: File = Files.createTempDirectory("trip-storage-order").toFile()
  private val key = "org.navoss.mobile.active-navigation-trip.v2"
  private val progressKey = "$key.progress"

  /** A directory where a record belongs makes only that record's rename fail. */
  private fun block(name: String) {
    File(directory, name).delete()
    File(directory, name).mkdirs()
  }

  @Test
  fun `a rerouted trip lands before a checkpoint that was already waiting`() {
    val storage = TripStorage(directory)
    storage.write(key, "t0")
    storage.write(progressKey, "p0")
    block(progressKey)
    storage.write(progressKey, "p1")

    // The reroute's trip cannot be saved either, while its small checkpoint now could be.
    block(key)
    storage.write(key, "t1")
    File(directory, progressKey).delete()
    storage.write(progressKey, "p2")
    assertNull(TripStorage(directory).read(progressKey))

    File(directory, key).delete()
    storage.write(progressKey, "p3")
    assertTrue(storage.isDurable)
    assertEquals("t1", TripStorage(directory).read(key))
    assertEquals("p3", TripStorage(directory).read(progressKey))
  }
}
