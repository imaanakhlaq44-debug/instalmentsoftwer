package pk.almassdm.dpc.data

import android.content.Context
import android.content.SharedPreferences
import pk.almassdm.dpc.admin.FactoryResetProtection
import pk.almassdm.dpc.admin.StagedRestrictions

/**
 * The handset's own state.
 *
 * This is ordinary app-private storage, not EncryptedSharedPreferences, and the
 * choice is worth stating. The device token protects the *server* from a forged
 * handset; it grants nothing on the phone itself. On a device this app owns,
 * anything that could read `/data/data/pk.almassdm.dpc` has root, and root can
 * read the key an encrypted preference file would be unlocked with anyway. The
 * real protection is on the other side: the server stores only a SHA-256 hash,
 * and re-enrolment rotates the token, so a copy taken off a handset dies the
 * moment the phone is re-provisioned.
 */
class Prefs(context: Context) {

    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("emi_shield_dpc", Context.MODE_PRIVATE)

    var serverUrl: String?
        get() = prefs.getString(KEY_SERVER_URL, null)
        set(value) = prefs.edit().putString(KEY_SERVER_URL, value).apply()

    var deviceId: String?
        get() = prefs.getString(KEY_DEVICE_ID, null)
        private set(value) = prefs.edit().putString(KEY_DEVICE_ID, value).apply()

    var deviceToken: String?
        get() = prefs.getString(KEY_DEVICE_TOKEN, null)
        private set(value) = prefs.edit().putString(KEY_DEVICE_TOKEN, value).apply()

    /** The enrolment code handed over by provisioning, held until it is redeemed. */
    var pendingEnrollmentToken: String?
        get() = prefs.getString(KEY_ENROLL_TOKEN, null)
        set(value) = prefs.edit().putString(KEY_ENROLL_TOKEN, value).apply()

    /**
     * The enrolment code (or "" for none) whose provisioning already started
     * enrolment, so a second "provisioning done" signal does not restart it.
     */
    var provisioningHandedOff: String?
        get() = prefs.getString(KEY_PROVISIONING_HANDED_OFF, null)
        set(value) = prefs.edit().putString(KEY_PROVISIONING_HANDED_OFF, value).apply()

    /** The last self-update version that failed, and when; it is not retried for a day. */
    var updateFailedVersion: Int
        get() = prefs.getInt(KEY_UPDATE_FAILED_VERSION, 0)
        set(value) = prefs.edit().putInt(KEY_UPDATE_FAILED_VERSION, value).apply()

    var updateFailedAt: Long
        get() = prefs.getLong(KEY_UPDATE_FAILED_AT, 0L)
        set(value) = prefs.edit().putLong(KEY_UPDATE_FAILED_AT, value).apply()

    val isEnrolled: Boolean
        get() = !deviceId.isNullOrBlank() && !deviceToken.isNullOrBlank()

    /**
     * What the phone last managed to enforce — not what the server last asked
     * for. Boot restores from this, so a phone that was locked before a restart
     * comes back locked without waiting for the network.
     */
    var lockApplied: Boolean
        get() = prefs.getBoolean(KEY_LOCK_APPLIED, false)
        set(value) = prefs.edit().putBoolean(KEY_LOCK_APPLIED, value).apply()

    var checkInIntervalSeconds: Int
        get() = prefs.getInt(KEY_INTERVAL, DEFAULT_INTERVAL_SECONDS)
        set(value) = prefs.edit().putInt(KEY_INTERVAL, value.coerceAtLeast(MIN_INTERVAL_SECONDS)).apply()

    var lastCheckInAt: Long
        get() = prefs.getLong(KEY_LAST_CHECK_IN, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_CHECK_IN, value).apply()

    /**
     * When this handset restricted itself under the offline rule, or 0 if it
     * has not. Kept apart from [lockApplied], which is true for any restriction
     * however it arrived: the server needs to be told which of the two it is
     * looking at, and the lock screen says something different for each.
     */
    var offlineLockSince: Long
        get() = prefs.getLong(KEY_OFFLINE_LOCK_SINCE, 0L)
        set(value) = prefs.edit().putLong(KEY_OFFLINE_LOCK_SINCE, value).apply()

    /**
     * When the shop last opened this phone with an offline unlock code, or 0.
     * The offline rule measures silence from the later of this and
     * [lastCheckInAt], so a phone opened at the counter is not shut again by
     * the next watchdog run.
     */
    var offlineUnlockAt: Long
        get() = prefs.getLong(KEY_OFFLINE_UNLOCK_AT, 0L)
        set(value) = prefs.edit().putLong(KEY_OFFLINE_UNLOCK_AT, value).apply()

    /** The 8-digit phone code the lock screen shows; made on first use, replaced after each unlock. */
    fun offlineUnlockChallenge(): String {
        prefs.getString(KEY_UNLOCK_CHALLENGE, null)?.let { return it }
        val fresh = pk.almassdm.dpc.admin.OfflineUnlock.newChallenge()
        prefs.edit().putString(KEY_UNLOCK_CHALLENGE, fresh).apply()
        return fresh
    }

    fun renewOfflineUnlockChallenge() {
        prefs.edit().putString(KEY_UNLOCK_CHALLENGE, pk.almassdm.dpc.admin.OfflineUnlock.newChallenge()).apply()
    }

    var unlockFailures: Int
        get() = prefs.getInt(KEY_UNLOCK_FAILURES, 0)
        set(value) = prefs.edit().putInt(KEY_UNLOCK_FAILURES, value).apply()

    var unlockBlockedUntil: Long
        get() = prefs.getLong(KEY_UNLOCK_BLOCKED_UNTIL, 0L)
        set(value) = prefs.edit().putLong(KEY_UNLOCK_BLOCKED_UNTIL, value).apply()

    /** A secure-chip attestation challenge from the server, answered on the next check-in. */
    var attestationChallenge: String?
        get() = prefs.getString(KEY_ATTESTATION_CHALLENGE, null)
        set(value) = prefs.edit().putString(KEY_ATTESTATION_CHALLENGE, value).apply()

    val offlineLockActive: Boolean
        get() = offlineLockSince > 0L && lockApplied

    fun saveCredentials(deviceId: String, deviceToken: String) {
        prefs.edit()
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_DEVICE_TOKEN, deviceToken)
            .remove(KEY_ENROLL_TOKEN)
            .remove(KEY_RELEASED)
            .apply()
    }

    /** The last policy seen, so a restarted phone can render its screen offline. */
    fun savePolicy(policy: PolicyView) {
        prefs.edit()
            .putBoolean(KEY_P_LOCKED, policy.locked)
            .putBoolean("policy_setup_pending", policy.setupPending)
            .putString(KEY_P_MESSAGE, policy.lockMessage)
            .putBoolean(KEY_P_EMERGENCY, policy.emergencyCallsAllowed)
            .putString(KEY_P_METHODS, policy.paymentMethods.joinToString("|"))
            .putFloat(KEY_P_AMOUNT, policy.amountDue.toFloat())
            .putString(KEY_P_DUE, policy.nextDueDate)
            .putString(KEY_P_DEALER, policy.dealerName)
            .putString(KEY_P_PHONE, policy.dealerPhone)
            .putInt(KEY_P_OFFLINE_DAYS, policy.offlineLockAfterDays)
            .putInt(KEY_P_GRACE_DAYS, policy.gracePeriodDays)
            .putString(KEY_P_FRP_IDS, policy.frpAccountIds.joinToString("|"))
            .putInt(KEY_P_STAGE_V2, policy.restrictionStage)
            .putString(KEY_P_STAGE_APPS, policy.restrictedApps.joinToString("|"))
            .apply()
    }

    fun cachedPolicy(): PolicyView = PolicyView(
        locked = prefs.getBoolean(KEY_P_LOCKED, false),
        setupPending = prefs.getBoolean("policy_setup_pending", false),
        lockMessage = prefs.getString(KEY_P_MESSAGE, null),
        emergencyCallsAllowed = prefs.getBoolean(KEY_P_EMERGENCY, true),
        paymentMethods = prefs.getString(KEY_P_METHODS, "")
            .orEmpty().split("|").filter { it.isNotBlank() },
        amountDue = prefs.getFloat(KEY_P_AMOUNT, 0f).toDouble(),
        nextDueDate = prefs.getString(KEY_P_DUE, null),
        offlineLockAfterDays = prefs.getInt(KEY_P_OFFLINE_DAYS, 0),
        gracePeriodDays = prefs.getInt(KEY_P_GRACE_DAYS, 0),
        frpAccountIds = prefs.getString(KEY_P_FRP_IDS, "")
            .orEmpty().split("|").filter { it.isNotBlank() },
        restrictionStage = if (prefs.contains(KEY_P_STAGE_V2)) {
            prefs.getInt(KEY_P_STAGE_V2, 0)
        } else {
            StagedRestrictions.stageFromLevel(prefs.getInt(KEY_P_STAGE, 0))
        },
        restrictedApps = prefs.getString(KEY_P_STAGE_APPS, "")
            .orEmpty().split("|").filter { it.isNotBlank() },
        dealerName = prefs.getString(KEY_P_DEALER, null),
        dealerPhone = prefs.getString(KEY_P_PHONE, null),
    )

    /**
     * The Factory Reset Protection policy actually in force on the handset, as
     * [pk.almassdm.dpc.admin.FactoryResetProtection.fingerprint] writes it
     * (route plus accounts), or null/empty when none is. Lets a check-in skip the
     * platform call when nothing changed, and retry it when the last one failed.
     */
    var frpAppliedIds: String?
        get() = prefs.getString(KEY_FRP_APPLIED, null)
        set(value) = prefs.edit().putString(KEY_FRP_APPLIED, value).apply()

    /** Latest live FRP verification status read back from Android OS. */
    var frpStatus: String?
        get() = prefs.getString(KEY_FRP_STATUS, null)
        private set(value) = prefs.edit().putString(KEY_FRP_STATUS, value).apply()

    fun saveFrpReport(report: FactoryResetProtection.FrpReport) {
        prefs.edit()
            .putString(KEY_FRP_STATUS, report.status.name)
            .putString(KEY_FRP_DETAIL, report.detail)
            .putInt(KEY_FRP_VERIFIED_COUNT, report.verifiedAccountsCount)
            .apply()
    }

    fun cachedFrpReport(): FactoryResetProtection.FrpReport? {
        val raw = prefs.getString(KEY_FRP_STATUS, null) ?: return null
        val status = runCatching { FactoryResetProtection.VerificationStatus.valueOf(raw) }.getOrNull()
            ?: return null
        return FactoryResetProtection.FrpReport(
            status = status,
            detail = prefs.getString(KEY_FRP_DETAIL, null),
            verifiedAccountsCount = prefs.getInt(KEY_FRP_VERIFIED_COUNT, 0),
        )
    }

    /**
     * User restrictions this app has set for a stage (no SMS, no outgoing calls),
     * so exactly those are cleared. Before app 1.9 a single flag covered both;
     * a phone upgraded with that flag on is read as having both set.
     */
    var stageRestrictions: Set<String>
        get() = if (prefs.contains(KEY_STAGE_SET)) {
            prefs.getStringSet(KEY_STAGE_SET, emptySet()).orEmpty().toSet()
        } else if (prefs.getBoolean(KEY_STAGE_ON, false)) {
            StagedRestrictions.ALL_RESTRICTIONS.toSet()
        } else {
            emptySet()
        }
        set(value) = prefs.edit().putStringSet(KEY_STAGE_SET, value).remove(KEY_STAGE_ON).apply()


    /** Apps this app suspended at stage 3, so exactly those are released. */
    var stageSuspendedApps: Set<String>
        get() = prefs.getStringSet(KEY_STAGE_SUSPENDED, emptySet()).orEmpty().toSet()
        set(value) = prefs.edit().putStringSet(KEY_STAGE_SUSPENDED, value).apply()

    /** Used when a handset is released from management. */
    fun clear() = prefs.edit().clear().apply()

    /** Writes everything still waiting to disk now, before this process may be killed. */
    fun flush() {
        prefs.edit().commit()
    }

    /** The last restart the shop asked for. Written at once: the phone goes down right after. */
    var restartRequest: RestartRequest?
        get() = RestartRequest.decode(prefs.getString(KEY_RESTART_REQUEST, null))
        set(value) {
            prefs.edit().putString(KEY_RESTART_REQUEST, value?.encode()).commit()
        }

    /** A notice to show on the lock screen (title, newline, text); gone once the phone is unlocked. */
    var lockNotice: String?
        get() = prefs.getString(KEY_LOCK_NOTICE, null)
        set(value) = prefs.edit().putString(KEY_LOCK_NOTICE, value).apply()

    /**
     * The shop released this phone (paid off, or handed back). Set after
     * [clear], so it is the one thing that survives the release: it makes the
     * app open on the "this phone is yours" screen instead of asking to be
     * enrolled again.
     */
    var released: Boolean
        get() = prefs.getBoolean(KEY_RELEASED, false)
        set(value) = prefs.edit().putBoolean(KEY_RELEASED, value).apply()

    companion object {
        const val DEFAULT_INTERVAL_SECONDS = 900
        private const val KEY_LOCK_NOTICE = "lock_notice"
        private const val KEY_RESTART_REQUEST = "restart_request"

        /**
         * WorkManager will not run a periodic job more often than every 15
         * minutes, so a server asking for less would silently not be honoured.
         */
        const val MIN_INTERVAL_SECONDS = 900

        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_DEVICE_TOKEN = "device_token"
        private const val KEY_ENROLL_TOKEN = "enrollment_token"
        private const val KEY_PROVISIONING_HANDED_OFF = "provisioning_handed_off"
        private const val KEY_UPDATE_FAILED_VERSION = "update_failed_version"
        private const val KEY_UPDATE_FAILED_AT = "update_failed_at"
        private const val KEY_LOCK_APPLIED = "lock_applied"
        private const val KEY_INTERVAL = "check_in_interval"
        private const val KEY_LAST_CHECK_IN = "last_check_in"
        private const val KEY_OFFLINE_LOCK_SINCE = "offline_lock_since"
        private const val KEY_P_LOCKED = "policy_locked"
        private const val KEY_P_MESSAGE = "policy_message"
        private const val KEY_P_EMERGENCY = "policy_emergency"
        private const val KEY_P_METHODS = "policy_methods"
        private const val KEY_P_AMOUNT = "policy_amount"
        private const val KEY_P_DUE = "policy_due"
        private const val KEY_P_DEALER = "policy_dealer"
        private const val KEY_P_PHONE = "policy_phone"
        private const val KEY_P_OFFLINE_DAYS = "policy_offline_lock_days"
        private const val KEY_P_GRACE_DAYS = "policy_grace_days"
        private const val KEY_P_FRP_IDS = "policy_frp_account_ids"
        private const val KEY_FRP_APPLIED = "frp_applied_ids"
        private const val KEY_FRP_STATUS = "frp_status"
        private const val KEY_FRP_DETAIL = "frp_detail"
        private const val KEY_FRP_VERIFIED_COUNT = "frp_verified_count"
        private const val KEY_P_STAGE = "policy_restriction_level"
        /** The stage (0–3) since app 1.9; the key above held the older 0–2 level. */
        private const val KEY_P_STAGE_V2 = "policy_restriction_stage"
        private const val KEY_P_STAGE_APPS = "policy_restricted_apps"
        private const val KEY_STAGE_ON = "stage_restrictions_on"
        private const val KEY_STAGE_SET = "stage_restrictions_set"
        private const val KEY_STAGE_SUSPENDED = "stage_suspended_apps"
        private const val KEY_RELEASED = "released"
        private const val KEY_ATTESTATION_CHALLENGE = "attestation_challenge"
        private const val KEY_OFFLINE_UNLOCK_AT = "offline_unlock_at"
        private const val KEY_UNLOCK_CHALLENGE = "offline_unlock_challenge"
        private const val KEY_UNLOCK_FAILURES = "offline_unlock_failures"
        private const val KEY_UNLOCK_BLOCKED_UNTIL = "offline_unlock_blocked_until"
    }
}
