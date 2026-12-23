package pk.almassdm.dpc.admin

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.annotation.StringRes
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import pk.almassdm.dpc.R
import pk.almassdm.dpc.data.Prefs
import pk.almassdm.dpc.data.ShopMessage
import pk.almassdm.dpc.ui.StatusActivity

/**
 * Shows the customer something they have to see: a message from the shop, or
 * that a location was shared.
 *
 * As a notification, and while the phone is locked also on the lock screen,
 * because the kiosk hides the notification shade.
 */
class CustomerNotices(context: Context) {

    private val appContext = context.applicationContext
    private val prefs = Prefs(appContext)

    /** True only when the message is really in front of the customer. */
    fun showMessage(message: ShopMessage): Boolean = show(
        channelId = MESSAGE_CHANNEL,
        channelName = R.string.message_channel,
        tag = message.id,
        id = MESSAGE_NOTIFICATION_ID,
        title = message.title,
        text = message.text,
    )

    fun show(
        channelId: String,
        @StringRes channelName: Int,
        tag: String?,
        id: Int,
        title: String,
        text: String,
    ): Boolean {
        val onLockScreen = prefs.lockApplied
        if (onLockScreen) {
            prefs.lockNotice = title + "\n" + text
            LockController(appContext).showLockScreen()
        }
        return notify(channelId, channelName, tag, id, title, text) || onLockScreen
    }

    private fun notify(
        channelId: String,
        @StringRes channelName: Int,
        tag: String?,
        id: Int,
        title: String,
        text: String,
    ): Boolean {
        allowNotifications()
        val manager = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.createNotificationChannel(
            NotificationChannel(channelId, appContext.getString(channelName), NotificationManager.IMPORTANCE_HIGH)
        )
        // The customer may have switched this app's notifications off.
        if (!NotificationManagerCompat.from(appContext).areNotificationsEnabled()) return false
        if (manager.getNotificationChannel(channelId)?.importance == NotificationManager.IMPORTANCE_NONE) return false

        val open = PendingIntent.getActivity(
            appContext, 0, Intent(appContext, StatusActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(appContext, channelId)
            .setSmallIcon(R.drawable.ic_shield)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .build()
        return runCatching { manager.notify(tag, id, notification) }
            .onFailure { Log.w(TAG, "Could not show a notice: ${it.message}") }
            .isSuccess
    }

    /** Android 13+ shows nothing until this permission is granted. */
    private fun allowNotifications() {
        if (Build.VERSION.SDK_INT < 33) return
        val dpm = appContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        runCatching {
            dpm.setPermissionGrantState(
                AlmasDeviceAdminReceiver.componentName(appContext), appContext.packageName,
                Manifest.permission.POST_NOTIFICATIONS, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED,
            )
        }.onFailure { Log.w(TAG, "Could not allow notifications: ${it.message}") }
    }

    companion object {
        private const val TAG = "CustomerNotices"
        private const val MESSAGE_CHANNEL = "shop_messages"
        private const val MESSAGE_NOTIFICATION_ID = 4108
    }
}
