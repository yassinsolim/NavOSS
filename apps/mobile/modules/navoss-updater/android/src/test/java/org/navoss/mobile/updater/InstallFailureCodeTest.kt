package org.navoss.mobile.updater

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class InstallFailureCodeTest {
  @Test
  fun `a copy that runs out of space is reported as storage`() {
    val file = File.createTempFile("navoss", ".apk").apply { writeText("apk") }
    var abandoned = false
    val full =
      object : InstallSession {
        override fun openWrite(length: Long): OutputStream = throw IOException("No space left on device")

        override fun fsync(output: OutputStream) = Unit

        override fun commit() = Unit

        override fun abandon() {
          abandoned = true
        }
      }
    try {
      val error =
        assertThrows(IOException::class.java) {
          UpdateInstaller.copyAndCommit(file, "0".repeat(64), full, InstallGate())
        }
      assertEquals("storage", installFailureCode(error))
      assertTrue(abandoned)
      assertTrue("the verified download is kept for the retry", file.isFile)
    } finally {
      file.delete()
    }
  }

  @Test
  fun `a refusal that is not about space stays a general failure`() {
    assertEquals("failed", installFailureCode(SecurityException("Not allowed")))
  }
}
