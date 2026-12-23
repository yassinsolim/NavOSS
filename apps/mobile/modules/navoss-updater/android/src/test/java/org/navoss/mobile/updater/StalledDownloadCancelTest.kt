package org.navoss.mobile.updater

import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The user cancels while the connection is stalled: the blocked call ends in a timeout. */
class StalledDownloadCancelTest {
  @get:Rule val folder = TemporaryFolder()

  private val cancelled = AtomicBoolean(false)
  private val target by lazy { File(folder.root, "updates/navoss-102.apk") }
  private val part by lazy { File(target.path + ".part") }

  /** Sends [sent] bytes, runs [onStall], then times out. With [sent] below 0 the connect stalls. */
  private fun stallingConnection(sent: Int, onStall: () -> Unit) =
    object : HttpURLConnection(URL("http://127.0.0.1/navoss.apk")) {
      override fun connect() = Unit
      override fun disconnect() = Unit
      override fun usingProxy() = false
      override fun getResponseCode(): Int {
        if (sent >= 0) return HTTP_OK
        onStall()
        throw SocketTimeoutException("connect timed out")
      }
      override fun getHeaderField(name: String?): String? = null
      override fun getInputStream(): InputStream =
        object : InputStream() {
          private var left = sent
          override fun read(): Int = throw UnsupportedOperationException()
          override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (left == 0) {
              onStall()
              throw SocketTimeoutException("Read timed out")
            }
            val count = minOf(left, length)
            left -= count
            return count
          }
        }
    }

  private fun errorCode(sent: Int, onStall: () -> Unit): String =
    try {
      ApkDownloader(openConnection = { stallingConnection(sent, onStall) })
        .download("http://127.0.0.1/navoss.apk", target, 1_000, cancelled) { _, _ -> }
      fail("expected the download to stop")
      ""
    } catch (error: DownloadException) {
      error.code
    }

  @Test
  fun cancellingDuringAStalledReadIsACancelAndKeepsNothing() {
    assertEquals("cancelled", errorCode(sent = 400) { cancelled.set(true) })
    assertFalse(part.exists())
  }

  @Test
  fun cancellingDuringAStalledConnectIsACancelAndKeepsNothing() {
    part.parentFile.mkdirs()
    part.writeBytes(ByteArray(400))
    assertEquals("cancelled", errorCode(sent = -1) { cancelled.set(true) })
    assertFalse(part.exists())
  }

  @Test
  fun aStallWithoutACancelIsStillANetworkFailureThatCanResume() {
    assertEquals("network", errorCode(sent = 400) {})
    assertTrue(part.exists())
    assertEquals(400L, part.length())
  }
}
