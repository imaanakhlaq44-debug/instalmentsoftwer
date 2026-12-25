package pk.almassdm.shop

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.*
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeoutException

/** The one USB interface this app will talk to: Android's own USB debugging. */
object AdbInterface {
    fun matches(cls: Int, subclass: Int, protocol: Int) = cls == 0xff && subclass == 0x42 && protocol == 1
}

/** Splits a transfer into the pieces Android 8 can move, and reads until the phone sends a short piece. */
object UsbChunks {
    const val SIZE = 16384
    /** [readPiece] gets the wanted length and returns what arrived. */
    fun read(total: Int, readPiece: (Int) -> ByteArray): ByteArray {
        val all = java.io.ByteArrayOutputStream(total)
        while (all.size() < total) {
            val wanted = minOf(SIZE, total - all.size())
            val piece = readPiece(wanted)
            all.write(piece)
            if (piece.size < wanted) break
        }
        return all.toByteArray()
    }
    /** [writePiece] gets an offset and a length. An empty transfer is still sent: it marks the end of one. */
    fun write(total: Int, writePiece: (Int, Int) -> Unit) {
        var at = 0
        do { val length = minOf(SIZE, total - at); writePiece(at, length); at += length } while (at < total)
    }
}

/**
 * USB for the dashboard's "Set up phone over USB" button. A WebView has no
 * WebUSB, so usb_shim.js offers it to the page and passes each call here.
 * Only the shop's own pages reach this, only a phone the user allowed in
 * Android's own dialog is opened, and only its USB debugging interface.
 */
class PhoneUsb(private val activity: Activity, private val explain: (Problem) -> Unit) {
    enum class Problem { NO_USB, NO_PHONE, NO_DEBUGGING }
    private class Failure(val name: String, message: String) : Exception(message)
    private class Session(val device: UsbDevice, val connection: UsbDeviceConnection, val usb: UsbInterface, val input: UsbEndpoint, val output: UsbEndpoint) {
        @Volatile var closed = false
    }

    private val manager by lazy { activity.getSystemService(Context.USB_SERVICE) as? UsbManager }
    private val main = Handler(Looper.getMainLooper())
    // Reading waits for the phone, so writing needs a thread of its own.
    private val reader = Executors.newSingleThreadExecutor()
    private val writer = Executors.newSingleThreadExecutor()
    private val permissionAction = "${BuildConfig.APPLICATION_ID}.USB_PERMISSION"
    private var chosen: UsbDevice? = null
    @Volatile private var session: Session? = null
    private var asking: ((Boolean) -> Unit)? = null
    private var page: ((String) -> Unit)? = null
    private var registered = false

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                permissionAction -> { val answer = asking; asking = null; answer?.invoke(chosen?.let { manager?.hasPermission(it) } == true) }
                UsbManager.ACTION_USB_DEVICE_DETACHED -> {
                    val gone = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
                    if (gone != null && gone.deviceName == chosen?.deviceName) {
                        asking?.invoke(false); asking = null; chosen = null; close()
                        page?.invoke("""{"event":"disconnect"}""")
                    }
                }
            }
        }
    }

    /** One call from the page. The answer carries the call's id. Runs on the main thread. */
    fun handle(raw: String?, reply: (String) -> Unit) {
        val call = runCatching { JSONObject(raw ?: "") }.getOrNull() ?: return
        val id = call.optInt("id", -1).takeIf { it >= 0 } ?: return
        val send: (String) -> Unit = { text -> main.post { runCatching { reply(text) } } }
        fun answer(result: Result<JSONObject>) = send(result.fold(
            { it.put("id", id).put("ok", true) },
            { JSONObject().put("id", id).put("ok", false).put("name", (it as? Failure)?.name ?: "NetworkError").put("message", it.message ?: "USB error") }
        ).toString())
        when (call.optString("op")) {
            "request" -> { page = send; request { answer(it) } }
            "open" -> reader.execute { answer(runCatching { open(); JSONObject() }) }
            "in" -> reader.execute { answer(runCatching { JSONObject().put("data", Base64.encodeToString(read(call.getInt("length")), Base64.NO_WRAP)) }) }
            "out" -> writer.execute { answer(runCatching { write(Base64.decode(call.getString("data"), Base64.NO_WRAP)); JSONObject() }) }
            "close" -> { close(); reader.execute { answer(Result.success(JSONObject())) } }
            else -> answer(Result.failure(Failure("NotSupportedError", "Unknown USB call")))
        }
    }

    private fun adbOf(device: UsbDevice): UsbInterface? = (0 until device.interfaceCount).map { device.getInterface(it) }
        .firstOrNull { AdbInterface.matches(it.interfaceClass, it.interfaceSubclass, it.interfaceProtocol) }

    private fun request(done: (Result<JSONObject>) -> Unit) {
        // The page reads NotFoundError as "nothing was chosen"; the app's own message says why.
        fun none(problem: Problem?) { problem?.let(explain); done(Result.failure(Failure("NotFoundError", "No phone selected"))) }
        val usb = manager
        if (usb == null || !activity.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_USB_HOST)) return none(Problem.NO_USB)
        if (asking != null) return none(null)
        val connected = usb.deviceList.values.toList()
        val device = connected.firstOrNull { adbOf(it) != null }
            ?: return none(if (connected.isEmpty()) Problem.NO_PHONE else Problem.NO_DEBUGGING)
        close(); chosen = device; register()
        if (usb.hasPermission(device)) return done(runCatching { describe(device) })
        asking = { allowed -> if (allowed) done(runCatching { describe(device) }) else none(null) }
        // Android fills in the answer, so the intent must be mutable; the package keeps it ours.
        val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        runCatching { usb.requestPermission(device, PendingIntent.getBroadcast(activity, 0, Intent(permissionAction).setPackage(activity.packageName), flags)) }
            .onFailure { asking = null; none(null) }
    }

    private fun describe(device: UsbDevice): JSONObject {
        val adb = adbOf(device) ?: throw Failure("NotFoundError", "USB debugging is off")
        val endpoints = JSONArray()
        for (i in 0 until adb.endpointCount) adb.getEndpoint(i).let {
            endpoints.put(JSONObject().put("number", it.endpointNumber).put("direction", if (it.direction == UsbConstants.USB_DIR_IN) "in" else "out").put("packetSize", it.maxPacketSize))
        }
        return JSONObject().put("vendorId", device.vendorId).put("productId", device.productId)
            .put("productName", device.productName ?: "").put("serialNumber", runCatching { device.serialNumber }.getOrNull() ?: "")
            .put("interfaceNumber", adb.id).put("endpoints", endpoints)
    }

    private fun open() {
        if (session != null) return
        val device = chosen ?: throw Failure("NotFoundError", "The phone was disconnected")
        val adb = adbOf(device) ?: throw Failure("NotFoundError", "USB debugging is off")
        fun bulk(direction: Int) = (0 until adb.endpointCount).map { adb.getEndpoint(it) }
            .firstOrNull { it.type == UsbConstants.USB_ENDPOINT_XFER_BULK && it.direction == direction } ?: throw Failure("NetworkError", "USB debugging has no data channel")
        val connection = manager?.openDevice(device) ?: throw Failure("NetworkError", "Could not open the phone")
        if (!connection.claimInterface(adb, true)) { connection.close(); throw Failure("NetworkError", "Another app is using the phone") }
        session = Session(device, connection, adb, bulk(UsbConstants.USB_DIR_IN), bulk(UsbConstants.USB_DIR_OUT))
    }

    private fun live() = session?.takeUnless { it.closed } ?: throw Failure("NetworkError", "The phone is not connected")

    private fun read(length: Int): ByteArray {
        require(length in 1..MAX_TRANSFER) { "Bad USB read" }
        val open = live()
        return UsbChunks.read(length) { wanted ->
            val buffer = ByteBuffer.allocateDirect(wanted)
            val request = UsbRequest()
            try {
                if (!request.initialize(open.connection, open.input) || !request.queue(buffer)) throw Failure("NetworkError", "The phone stopped answering")
                while (true) {
                    // Wakes up now and then: a phone may take minutes to answer, but close() must not wait for it.
                    val finished = try { open.connection.requestWait(500) } catch (_: TimeoutException) { if (open.closed) request.cancel(); continue }
                    if (finished == null) throw Failure("NetworkError", "The phone was disconnected")
                    if (finished === request) break
                }
                if (open.closed) throw Failure("NetworkError", "The connection was closed")
                buffer.flip(); ByteArray(buffer.remaining()).also { buffer.get(it) }
            } finally { request.close() }
        }
    }

    private fun write(bytes: ByteArray) {
        require(bytes.size <= MAX_TRANSFER) { "Bad USB write" }
        val open = live()
        UsbChunks.write(bytes.size) { at, length ->
            if (open.closed || open.connection.bulkTransfer(open.output, bytes, at, length, WRITE_TIMEOUT_MS) != length) throw Failure("NetworkError", "Could not send to the phone")
        }
    }

    /** Lets go of the phone. Safe to call at any time. */
    fun close() {
        val open = session ?: return
        open.closed = true
        // After the read in progress, which ends within half a second.
        if (!reader.isShutdown) reader.execute { release(open) }
    }
    private fun release(open: Session) {
        if (session === open) session = null
        runCatching { open.connection.releaseInterface(open.usb) }
        runCatching { open.connection.close() }
    }

    private fun register() {
        if (registered) return
        // The permission answer comes from this app's own PendingIntent, the detach notice from Android.
        ContextCompat.registerReceiver(activity, receiver, IntentFilter(permissionAction).apply { addAction(UsbManager.ACTION_USB_DEVICE_DETACHED) }, ContextCompat.RECEIVER_NOT_EXPORTED)
        registered = true
    }

    fun destroy() {
        asking = null; page = null; close()
        if (registered) { activity.unregisterReceiver(receiver); registered = false }
        reader.shutdown(); writer.shutdown()
    }

    private companion object {
        const val MAX_TRANSFER = 4 * 1024 * 1024
        const val WRITE_TIMEOUT_MS = 30_000
    }
}
