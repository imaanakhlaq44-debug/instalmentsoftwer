package pk.almassdm.shop

import android.os.Looper
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PhoneUsbTest {
    @Test fun onlyUsbDebuggingIsTouched() {
        assertTrue(AdbInterface.matches(0xff, 0x42, 1))
        assertFalse(AdbInterface.matches(0xff, 0x42, 3)) // fastboot
        assertFalse(AdbInterface.matches(8, 6, 0x50))    // storage
    }
    @Test fun aReadEndsAtAShortPieceOrWhenFull() {
        val asked = mutableListOf<Int>()
        assertEquals(24, UsbChunks.read(512) { asked += it; ByteArray(24) }.size)
        assertEquals(listOf(512), asked)
        asked.clear()
        assertEquals(40000, UsbChunks.read(40000) { asked += it; ByteArray(it) }.size)
        assertEquals(listOf(16384, 16384, 7232), asked)
        assertEquals(0, UsbChunks.read(512) { ByteArray(0) }.size)
    }
    @Test fun aWriteCoversEveryByteOnceAndSendsAnEmptyEndMarker() {
        val sent = mutableListOf<Pair<Int, Int>>()
        UsbChunks.write(40000) { at, length -> sent += at to length }
        assertEquals(listOf(0 to 16384, 16384 to 16384, 32768 to 7232), sent)
        sent.clear(); UsbChunks.write(0) { at, length -> sent += at to length }
        assertEquals(listOf(0 to 0), sent)
        sent.clear(); UsbChunks.write(16384) { at, length -> sent += at to length }
        assertEquals(listOf(0 to 16384), sent)
    }
    private fun ask(usbHost: Boolean, call: String): Pair<JSONObject?, PhoneUsb.Problem?> {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        shadowOf(activity.packageManager).setSystemFeature(android.content.pm.PackageManager.FEATURE_USB_HOST, usbHost)
        var problem: PhoneUsb.Problem? = null; var answer: String? = null
        val usb = PhoneUsb(activity) { problem = it }
        usb.handle(call) { answer = it }
        for (i in 0 until 50) { shadowOf(Looper.getMainLooper()).idle(); if (answer != null) break; Thread.sleep(20) }
        usb.destroy()
        return answer?.let { JSONObject(it) } to problem
    }
    @Test fun withNoPhoneTheUserIsToldWhyAndThePageSeesNothingChosen() {
        val (answer, problem) = ask(true, """{"id":7,"op":"request"}""")
        assertEquals(7, answer!!.getInt("id")); assertFalse(answer.getBoolean("ok"))
        assertEquals("NotFoundError", answer.getString("name")); assertEquals(PhoneUsb.Problem.NO_PHONE, problem)
        assertEquals(PhoneUsb.Problem.NO_USB, ask(false, """{"id":7,"op":"request"}""").second)
    }
    @Test fun nothingIsSentBeforeAPhoneIsAllowed() {
        for (call in listOf("""{"id":1,"op":"open"}""", """{"id":1,"op":"in","length":512}""", """{"id":1,"op":"out","data":"AAAA"}""", """{"id":1,"op":"shell"}"""))
            assertFalse(call, ask(true, call).first!!.getBoolean("ok"))
        assertNull(ask(true, "not json").first)
        assertNull(ask(true, """{"op":"open"}""").first)
    }
}
