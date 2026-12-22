package org.navoss.mobile.updater

import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build

/**
 * Receives the installer session's status. A pending confirmation opens the system's own install
 * prompt; every other status goes to the module as a code.
 */
class InstallResultReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      if (InstallGate.shared.shouldDeferPrompt(isAppVisible())) {
        // A trip started, or the driver left NavOSS, after the install began: never open the
        // prompt over guidance, or from the background, where Android blocks it. The verified
        // file stays; the driver installs it from the notice later.
        val session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        if (session >= 0) runCatching { context.packageManager.packageInstaller.abandonSession(session) }
        listener?.invoke(DEFERRED)
        return
      }
      val confirm: Intent? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
          @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
        }
      if (confirm == null) {
        listener?.invoke("failed")
        return
      }
      confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        context.startActivity(confirm)
        listener?.invoke("pending-user-action")
      } catch (_: RuntimeException) {
        listener?.invoke("failed")
      }
      return
    }
    listener?.invoke(installStatusCode(status))
  }

  /** A process kept alive only by this receiver or by the trip service has neither importance. */
  private fun isAppVisible(): Boolean {
    val process = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(process)
    return process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
      process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
  }

  companion object {
    const val ACTION = "org.navoss.mobile.updater.INSTALL_STATUS"

    /** Set by the module while JavaScript is running. */
    @Volatile var listener: ((String) -> Unit)? = null
  }
}
