package org.navoss.mobile.updater

import android.content.pm.PackageManager
import org.junit.Assert.assertEquals
import org.junit.Test

@Suppress("DEPRECATION")
class PackageInspectorTest {
  @Test
  fun aDownloadedFileIsReadWithBothSigningFlagsFromAndroid9() {
    val both = PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
    for (sdk in 28..36) assertEquals("API $sdk", both, archiveSigningFlags(sdk))
    assertEquals(PackageManager.GET_SIGNATURES, archiveSigningFlags(27))
  }

  @Test
  fun theInstalledAppIsReadWithTheCurrentFlagOnly() {
    assertEquals(PackageManager.GET_SIGNING_CERTIFICATES, signingFlags(28))
    assertEquals(PackageManager.GET_SIGNATURES, signingFlags(27))
  }
}
