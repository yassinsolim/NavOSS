package org.navoss.mobile.navigation

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean
/** Whether this device can give driving-grade fixes right now (the JS `getLocationAvailability`). */
enum class LocationAvailability(val raw: String) {
  AVAILABLE("available"),
  /** No GPS receiver (`FEATURE_LOCATION_GPS`): Wi-Fi positions cannot follow a moving car. */
  NO_GPS("no-gps"),
  /** Location is turned off in system settings. */
  LOCATION_OFF("location-off"),
  /** Precise location permission is not granted. */
  PERMISSION_DENIED("permission-denied");

  /** Updates can be requested: with Location off, fixes start when the driver turns it on. */
  val canRequestUpdates: Boolean
    get() = this == AVAILABLE || this == LOCATION_OFF

  companion object {
    /**
     * No GPS is reported first, whatever the permission: a GPS-less handheld cannot follow a
     * drive even with location allowed, and its driver is offered Simulate drive, not told to
     * allow location.
     */
    fun of(hasGps: Boolean, permissionGranted: Boolean, locationEnabled: Boolean): LocationAvailability = when {
      !hasGps -> NO_GPS
      !permissionGranted -> PERMISSION_DENIED
      !locationEnabled -> LOCATION_OFF
      else -> AVAILABLE
    }
  }
}

/**
 * Answers every callback: on Android 10 and older only `onLocationChanged` may be left to a
 * lambda, the others have no default there and the platform's call to them ends the app.
 */
internal class FixListener(private val onFix: (Location) -> Unit) : LocationListener {
  override fun onLocationChanged(location: Location) = onFix(location)

  override fun onProviderEnabled(provider: String) = Unit

  override fun onProviderDisabled(provider: String) = Unit

  @Deprecated("Deprecated in Java")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
}

/**
 * Trip location from the platform `LocationManager`, about once a second: the fused provider on
 * Android 12+ (AOSP's, no Google Play services), GPS otherwise. Fixes arrive on [handler]'s thread.
 */
internal class NavigationLocationProvider(
  private val context: Context,
  private val handler: Handler,
  private val onFix: (RawFix) -> Unit,
) {
  private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
  private val listener = FixListener { location -> onFix(location.toRawFix()) }
  private var running = false

  fun availability(): LocationAvailability = LocationAvailability.of(
    hasGps = context.packageManager.hasSystemFeature(PackageManager.FEATURE_LOCATION_GPS) && provider() != null,
    permissionGranted = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED,
    locationEnabled = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      manager.isLocationEnabled
    } else {
      manager.isProviderEnabled(LocationManager.GPS_PROVIDER)
    },
  )

  /** Starts updates; `false` without GPS or permission, or when the platform refuses. */
  @SuppressLint("MissingPermission")
  fun start(): Boolean {
    if (running) return true
    if (!availability().canRequestUpdates) return false
    val provider = provider() ?: return false
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val request = LocationRequest.Builder(UPDATE_INTERVAL_MS)
          .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
          .setMinUpdateDistanceMeters(0f)
          .setMinUpdateIntervalMillis(UPDATE_INTERVAL_MS / 2)
          .build()
        manager.requestLocationUpdates(provider, request, Executor { handler.post(it) }, listener)
      } else {
        manager.requestLocationUpdates(provider, UPDATE_INTERVAL_MS, 0f, listener, handler.looper)
      }
    } catch (_: SecurityException) {
      return false
    } catch (_: IllegalArgumentException) {
      return false
    }
    running = true
    return true
  }

  fun stop() {
    if (!running) return
    running = false
    manager.removeUpdates(listener)
  }

  private fun provider(): String? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && manager.hasProvider(LocationManager.FUSED_PROVIDER)) {
      return LocationManager.FUSED_PROVIDER
    }
    return LocationManager.GPS_PROVIDER.takeIf { it in manager.allProviders }
  }

  companion object {
    const val UPDATE_INTERVAL_MS = 1_000L
  }
}

internal fun Location.toRawFix(): RawFix = RawFix(
  latitude = latitude,
  longitude = longitude,
  timeMs = time,
  horizontalAccuracyMeters = if (hasAccuracy()) accuracy else null,
  speedMetersPerSecond = if (hasSpeed()) speed else null,
  bearingDegrees = if (hasBearing()) bearing else null,
  isMock = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) isMock else {
    @Suppress("DEPRECATION")
    isFromMockProvider
  },
)

internal fun Location.toIdleLocationMap(): Map<String, Any?> = toRawFix().toIdleLocationMap()

/**
 * The JS `NativeIdleLocationFix`: `null` for what the provider did not report, and `mocked`
 * (`Location.isMock`, `isFromMockProvider` before API 31) as `expo-location` reports it, so the
 * phone never draws a mock-location app's fix as the vehicle.
 */
internal fun RawFix.toIdleLocationMap(): Map<String, Any?> = mapOf(
  "accuracy" to horizontalAccuracyMeters?.toDouble(),
  "heading" to bearingDegrees?.toDouble(),
  "latitude" to latitude,
  "longitude" to longitude,
  "mocked" to isMock,
  "speed" to speedMetersPerSecond?.toDouble(),
  "timestamp" to timeMs.toDouble(),
)

internal fun isUsableLastKnown(
  timeMs: Long,
  accuracyMeters: Float?,
  nowMs: Long,
  maxAgeMs: Long,
  requiredAccuracyMeters: Double,
): Boolean {
  if (maxAgeMs >= 0 && nowMs - timeMs > maxAgeMs) return false
  if (requiredAccuracyMeters > 0 && (accuracyMeters == null || accuracyMeters > requiredAccuracyMeters)) {
    return false
  }
  return true
}

/**
 * Watches system location provider/mode broadcasts so Quick Settings toggles while the app stays
 * foregrounded update availability immediately without waiting for an AppState transition.
 */
internal class LocationAvailabilityObserver(
  private val context: Context,
  private val readAvailability: () -> LocationAvailability,
  private val onChanged: (LocationAvailability) -> Unit,
) {
  private var registered = false
  private var lastAvailability: LocationAvailability? = null
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      val current = readAvailability()
      if (current != lastAvailability) {
        lastAvailability = current
        onChanged(current)
      }
    }
  }

  fun start() {
    if (registered) return
    lastAvailability = readAvailability()
    val filter = IntentFilter().apply {
      addAction(LocationManager.PROVIDERS_CHANGED_ACTION)
      addAction(LocationManager.MODE_CHANGED_ACTION)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      context.registerReceiver(receiver, filter)
    }
    registered = true
  }

  fun stop() {
    if (!registered) return
    registered = false
    try {
      context.unregisterReceiver(receiver)
    } catch (_: IllegalArgumentException) {
      // Already unregistered.
    }
  }
}

/**
 * Idle map location from the platform `LocationManager`, used on AOSP devices without Google Play
 * services where `expo-location` has no fallback.
 */
internal class IdleLocationSource(
  private val context: Context,
  private val onFix: (Map<String, Any?>) -> Unit,
) {
  private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
  private val handler = Handler(Looper.getMainLooper())
  private val executor = Executor { handler.post(it) }
  private val watchListener = LocationListener { location -> onFix(location.toIdleLocationMap()) }
  private var watching = false

  private fun hasPermission(): Boolean =
    context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
      context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

  private fun isLocationEnabled(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      manager.isLocationEnabled
    } else {
      manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
        manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    }

  private fun candidateProviders(): List<String> {
    val available = manager.allProviders
    val providers = ArrayList<String>(3)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && manager.hasProvider(LocationManager.FUSED_PROVIDER)) {
      providers.add(LocationManager.FUSED_PROVIDER)
    }
    if (LocationManager.GPS_PROVIDER in available) providers.add(LocationManager.GPS_PROVIDER)
    if (LocationManager.NETWORK_PROVIDER in available) providers.add(LocationManager.NETWORK_PROVIDER)
    return providers
  }

  private fun primaryProvider(): String? {
    val candidates = candidateProviders()
    return candidates.firstOrNull {
      try {
        manager.isProviderEnabled(it)
      } catch (_: IllegalArgumentException) {
        false
      }
    } ?: candidates.firstOrNull()
  }

  @SuppressLint("MissingPermission")
  fun lastKnown(maxAgeMs: Long, requiredAccuracyMeters: Double): Map<String, Any?>? {
    if (!hasPermission()) return null
    val nowMs = System.currentTimeMillis()
    var best: Location? = null
    for (provider in candidateProviders()) {
      val candidate = try {
        manager.getLastKnownLocation(provider)
      } catch (_: SecurityException) {
        null
      } catch (_: IllegalArgumentException) {
        null
      } ?: continue
      val accuracy = if (candidate.hasAccuracy()) candidate.accuracy else null
      if (!isUsableLastKnown(candidate.time, accuracy, nowMs, maxAgeMs, requiredAccuracyMeters)) {
        continue
      }
      if (best == null || candidate.time > best.time) {
        best = candidate
      }
    }
    return best?.toIdleLocationMap()
  }

  @SuppressLint("MissingPermission")
  fun currentLocation(timeoutMs: Long, onResult: (Map<String, Any?>?) -> Unit) {
    if (!hasPermission() || !isLocationEnabled()) {
      onResult(null)
      return
    }
    val provider = primaryProvider()
    if (provider == null) {
      onResult(null)
      return
    }
    val settled = AtomicBoolean(false)
    val boundedTimeoutMs = timeoutMs.coerceIn(1_000L, 30_000L)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val cancellation = CancellationSignal()
      val timeoutTask = Runnable {
        if (settled.compareAndSet(false, true)) {
          cancellation.cancel()
          onResult(null)
        }
      }
      handler.postDelayed(timeoutTask, boundedTimeoutMs)
      try {
        manager.getCurrentLocation(provider, cancellation, executor) { location ->
          handler.removeCallbacks(timeoutTask)
          if (settled.compareAndSet(false, true)) {
            onResult(location?.toIdleLocationMap())
          }
        }
      } catch (_: SecurityException) {
        handler.removeCallbacks(timeoutTask)
        if (settled.compareAndSet(false, true)) onResult(null)
      } catch (_: IllegalArgumentException) {
        handler.removeCallbacks(timeoutTask)
        if (settled.compareAndSet(false, true)) onResult(null)
      }
    } else {
      lateinit var oneShotListener: LocationListener
      val timeoutTask = Runnable {
        if (settled.compareAndSet(false, true)) {
          manager.removeUpdates(oneShotListener)
          onResult(null)
        }
      }
      oneShotListener = LocationListener { location ->
        handler.removeCallbacks(timeoutTask)
        manager.removeUpdates(oneShotListener)
        if (settled.compareAndSet(false, true)) {
          onResult(location.toIdleLocationMap())
        }
      }
      handler.postDelayed(timeoutTask, boundedTimeoutMs)
      try {
        manager.requestLocationUpdates(provider, 0L, 0f, oneShotListener, handler.looper)
      } catch (_: SecurityException) {
        handler.removeCallbacks(timeoutTask)
        if (settled.compareAndSet(false, true)) onResult(null)
      } catch (_: IllegalArgumentException) {
        handler.removeCallbacks(timeoutTask)
        if (settled.compareAndSet(false, true)) onResult(null)
      }
    }
  }

  @SuppressLint("MissingPermission")
  fun startWatch(): Boolean {
    if (watching) return true
    if (!hasPermission()) return false
    val provider = primaryProvider() ?: return false
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val request = LocationRequest.Builder(IDLE_WATCH_INTERVAL_MS)
          .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
          .setMinUpdateDistanceMeters(IDLE_WATCH_DISTANCE_METERS)
          .setMinUpdateIntervalMillis(IDLE_WATCH_INTERVAL_MS / 2)
          .build()
        manager.requestLocationUpdates(provider, request, executor, watchListener)
      } else {
        manager.requestLocationUpdates(
          provider,
          IDLE_WATCH_INTERVAL_MS,
          IDLE_WATCH_DISTANCE_METERS,
          watchListener,
          handler.looper,
        )
      }
    } catch (_: SecurityException) {
      return false
    } catch (_: IllegalArgumentException) {
      return false
    }
    watching = true
    return true
  }

  fun stopWatch() {
    if (!watching) return
    watching = false
    manager.removeUpdates(watchListener)
  }

  companion object {
    private const val IDLE_WATCH_INTERVAL_MS = 2_000L
    private const val IDLE_WATCH_DISTANCE_METERS = 5f
  }
}
