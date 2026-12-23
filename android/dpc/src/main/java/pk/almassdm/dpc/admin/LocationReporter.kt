package pk.almassdm.dpc.admin

import android.Manifest
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.HandlerThread
import android.util.Log
import pk.almassdm.dpc.R
import pk.almassdm.dpc.data.Prefs
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** One location fix, as reported to the server. */
data class LocationFix(val lat: Double, val lng: Double, val accuracy: Float?, val capturedAt: Long)

/**
 * Takes one location fix, only when the server has asked for it.
 *
 * The server asks only for a phone that is locked or overdue, whose customer
 * signed an agreement allowing it, and only when a shop owner requested it.
 * This class keeps the phone's side of that bargain:
 *
 *  - the location permission is granted for this one request and taken away
 *    again once the request is answered or closes, so the app cannot read
 *    location at any other time. Android kills an app the moment a permission
 *    is taken from it, so [endRequest] is the last thing a check-in does;
 *  - the customer is shown a notice every time a location is shared;
 *  - nothing here runs in the background on its own. It is called from a
 *    check-in, and only when the policy says `reportLocation`.
 */
class LocationReporter(context: Context) {

    private val appContext = context.applicationContext
    private val dpm = appContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    private val admin = AlmasDeviceAdminReceiver.componentName(appContext)
    private val locationManager = appContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager

    private val isDeviceOwner: Boolean
        get() = dpm.isDeviceOwnerApp(appContext.packageName)

    /** A fix, or null when the phone could not get one in time. */
    fun takeFix(): LocationFix? {
        if (!isDeviceOwner) return null
        PERMISSIONS.forEach { setPermission(it, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED) }

        // Location switched off in quick settings would make every request
        // fail. Turned on for the fix and put back as it was afterwards.
        val turnedOn = ensureLocationOn()
        return try {
            readFix()
        } catch (e: SecurityException) {
            Log.w(TAG, "Location permission was not granted: ${e.message}")
            null
        } finally {
            if (turnedOn) setLocationEnabled(false)
        }
    }

    /**
     * Takes the location permission away once no request is open. Android then
     * kills this process and restarts its service, so everything a check-in has
     * to report or remember must be finished before this is called. It does
     * nothing while the permission is not held.
     */
    fun endRequest() {
        if (!isDeviceOwner || !holdsPermission()) return
        Prefs(appContext).flush()
        // All at once: each one kills the process, so taken one after another
        // the app would be killed and restarted once for every permission.
        PERMISSIONS.map { permission ->
            thread { setPermission(permission, DevicePolicyManager.PERMISSION_GRANT_STATE_DENIED) }
        }.forEach { it.join() }
    }

    private fun holdsPermission(): Boolean =
        PERMISSIONS.any { appContext.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    /** Tells the customer, every time. */
    fun notifyShared() {
        CustomerNotices(appContext).show(
            channelId = CHANNEL_ID,
            channelName = R.string.location_channel,
            tag = null,
            id = NOTIFICATION_ID,
            title = appContext.getString(R.string.location_shared_title),
            text = appContext.getString(R.string.location_shared_body),
        )
    }

    // -----------------------------------------------------------------------

    @Suppress("MissingPermission") // granted just above, by the device owner
    private fun readFix(): LocationFix? {
        val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
            .filter { runCatching { locationManager.isProviderEnabled(it) }.getOrDefault(false) }

        for (provider in providers) {
            current(provider)?.let { return it.toFix() }
        }

        // A recent last-known fix is better than none for finding a phone.
        val recent = providers
            .mapNotNull { runCatching { locationManager.getLastKnownLocation(it) }.getOrNull() }
            .filter { System.currentTimeMillis() - it.time < MAX_LAST_KNOWN_AGE_MS }
            .maxByOrNull { it.time }
        return recent?.toFix()
    }

    @Suppress("MissingPermission", "DEPRECATION")
    private fun current(provider: String): Location? {
        val latch = CountDownLatch(1)
        var result: Location? = null

        if (Build.VERSION.SDK_INT >= 30) {
            val executor = Executors.newSingleThreadExecutor()
            try {
                locationManager.getCurrentLocation(provider, null, executor) { location ->
                    result = location
                    latch.countDown()
                }
                latch.await(FIX_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            } finally {
                executor.shutdown()
            }
            return result
        }

        val thread = HandlerThread("almas-location").apply { start() }
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                result = location
                latch.countDown()
            }
        }
        try {
            locationManager.requestSingleUpdate(provider, listener, thread.looper)
            latch.await(FIX_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        } finally {
            runCatching { locationManager.removeUpdates(listener) }
            thread.quitSafely()
        }
        return result
    }

    private fun Location.toFix() =
        LocationFix(latitude, longitude, if (hasAccuracy()) accuracy else null, time.takeIf { it > 0 } ?: System.currentTimeMillis())

    private fun setPermission(permission: String, state: Int) {
        runCatching { dpm.setPermissionGrantState(admin, appContext.packageName, permission, state) }
            .onFailure { Log.w(TAG, "Could not set $permission: ${it.message}") }
    }

    private fun ensureLocationOn(): Boolean {
        if (Build.VERSION.SDK_INT < 30) return false
        val on = runCatching { locationManager.isLocationEnabled }.getOrDefault(true)
        if (on) return false
        return setLocationEnabled(true)
    }

    private fun setLocationEnabled(enabled: Boolean): Boolean {
        if (Build.VERSION.SDK_INT < 30) return false
        return runCatching { dpm.setLocationEnabled(admin, enabled); true }
            .onFailure { Log.w(TAG, "Could not switch location ${if (enabled) "on" else "off"}: ${it.message}") }
            .getOrDefault(false)
    }

    companion object {
        /** Background access comes last: Android grants it only on top of the other two. */
        private val PERMISSIONS = buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            add(Manifest.permission.ACCESS_COARSE_LOCATION)
            if (Build.VERSION.SDK_INT >= 29) add(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        }

        private const val TAG = "LocationReporter"
        private const val CHANNEL_ID = "location_shared"
        private const val NOTIFICATION_ID = 4107
        private const val FIX_TIMEOUT_SECONDS = 30L
        private const val MAX_LAST_KNOWN_AGE_MS = 30 * 60 * 1000L
    }
}
