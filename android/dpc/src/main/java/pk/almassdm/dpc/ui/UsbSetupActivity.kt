package pk.almassdm.dpc.ui

import android.app.Activity
import android.app.admin.DevicePolicyManager
import android.os.Bundle
import android.os.PersistableBundle
import android.util.Log
import pk.almassdm.dpc.admin.AlmasDeviceAdminReceiver
import pk.almassdm.dpc.admin.ProvisioningHandoff

/**
 * Setup over a USB cable: the dashboard installs the app, makes it device owner
 * and starts this activity with the same two extras the QR carries.
 *
 * Only the ADB shell and the system can start it. The manifest guards it with
 * `android.permission.DUMP`, which an installed app cannot hold, so no other app
 * can enrol the phone with a server of its choosing. No screen is shown.
 */
class UsbSetupActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val token = intent?.getStringExtra(AlmasDeviceAdminReceiver.EXTRA_ENROLLMENT_TOKEN)
        val serverUrl = intent?.getStringExtra(AlmasDeviceAdminReceiver.EXTRA_SERVER_URL)
        val isDeviceOwner = getSystemService(DevicePolicyManager::class.java)
            ?.isDeviceOwnerApp(packageName) == true

        if (ProvisioningHandoff.usbSetupAllowed(isDeviceOwner, token, serverUrl)) {
            val extras = PersistableBundle().apply {
                putString(AlmasDeviceAdminReceiver.EXTRA_ENROLLMENT_TOKEN, token)
                putString(AlmasDeviceAdminReceiver.EXTRA_SERVER_URL, serverUrl)
            }
            ProvisioningHandoff.complete(this, extras, "USB_SETUP")
        } else {
            Log.w(TAG, "USB setup refused (device owner: $isDeviceOwner).")
        }
        finish()
    }

    companion object {
        private const val TAG = "UsbSetup"
    }
}
