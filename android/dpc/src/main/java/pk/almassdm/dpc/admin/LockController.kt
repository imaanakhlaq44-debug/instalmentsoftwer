package pk.almassdm.dpc.admin

import android.app.admin.DevicePolicyManager
import android.app.admin.FactoryResetProtectionPolicy
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.UserManager
import android.telecom.TelecomManager
import android.util.Log
import pk.almassdm.dpc.data.Prefs
import pk.almassdm.dpc.ui.LockActivity

/**
 * Everything that actually restricts the handset.
 *
 * The one rule this class exists to keep: it reports what it managed to do, not
 * what it was asked to do. [Outcome.Refused] travels back to the server as
 * `applied: false`, the command stays queued, and the dashboard keeps showing
 * LOCK_PENDING. A dealer being told "the lock has not reached the phone yet" is
 * recoverable; a dealer telling a customer their phone is restricted when it is
 * not is the failure this whole protocol is shaped around.
 */
class LockController(context: Context) {

    private val appContext = context.applicationContext
    private val dpm = appContext.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    private val admin: ComponentName = AlmasDeviceAdminReceiver.componentName(appContext)
    private val prefs = Prefs(appContext)

    sealed interface Outcome {
        /** The restriction is in force on the handset. */
        data object Applied : Outcome

        /** It is not, and this is the reason the shop's support screen will show. */
        data class Refused(val reason: String) : Outcome
    }

    val isDeviceOwner: Boolean
        get() = dpm.isDeviceOwnerApp(appContext.packageName)

    /**
     * Hardening applied once, at enrolment.
     *
     * These are not part of locking — they are what stops the phone being taken
     * out of management before a lock is ever issued. Without them a customer
     * could factory-reset on the first missed payment and keep a financed
     * handset with no way to reach it.
     */
    fun protectInstallation() {
        if (!isDeviceOwner) return
        runCatching {
            dpm.setUninstallBlocked(admin, appContext.packageName, true)
            addRestriction(UserManager.DISALLOW_FACTORY_RESET)
            addRestriction(UserManager.DISALLOW_SAFE_BOOT)
            addRestriction(UserManager.DISALLOW_ADD_USER)
            // Day-1 anti-tamper hardening (v1.4+): close USB debugging (ADB) and
            // unknown-source APK sideloading immediately at enrollment, rather than
            // waiting until a payment is missed. Lifted only in releaseFromManagement().
            addRestriction(UserManager.DISALLOW_DEBUGGING_FEATURES)
            addRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                addRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES_GLOBALLY)
            }
        }.onFailure { Log.w(TAG, "Could not harden the installation: ${it.message}") }
    }

    /**
     * Factory Reset Protection: who may set the phone up after a wipe.
     *
     * `DISALLOW_FACTORY_RESET` only closes the Settings route. A reset from the
     * recovery menu (hardware buttons) runs below Android, where no app can
     * stop it, and erases this app along with everything else. FRP is the
     * answer to that path: it is kept by the platform across the wipe, so the
     * phone then refuses to finish setup until one of these Google accounts
     * signs in — the dealer's, who re-enrols it.
     *
     * An empty list removes the protection. The server sends one once nothing
     * is owed, so a customer who has paid off the handset is never left needing
     * the dealer's account to use their own phone.
     *
     * Like everything else here it reports what happened, not what was asked:
     * [Outcome.Refused] when the platform does not support FRP or refuses it.
     *
     * Which call is due, if any, is decided by [FactoryResetProtection.next],
     * which is unit-tested. The fingerprint it compares against records the
     * route as well as the accounts, so a phone upgraded from Android 10 to 11
     * moves onto the platform API at its next check-in.
     */
    fun applyFactoryResetProtection(accountIds: List<String>): Outcome =
        applyFactoryResetProtectionDetailed(accountIds).first

    /**
     * Applies Factory Reset Protection and reads back live OS state so silent
     * OEM firmware drops or unsupported ROMs are detected and auto-healed.
     */
    fun applyFactoryResetProtectionDetailed(accountIds: List<String>): Pair<Outcome, FactoryResetProtection.FrpReport> {
        if (!isDeviceOwner) {
            val reason = "Factory Reset Protection needs device-owner privileges."
            val report = FactoryResetProtection.FrpReport(
                status = FactoryResetProtection.VerificationStatus.REFUSED,
                detail = reason,
                verifiedAccountsCount = 0,
            )
            prefs.saveFrpReport(report)
            return Outcome.Refused(reason) to report
        }

        val desiredIds = FactoryResetProtection.normalize(accountIds)
        val hasGms = isInstalled(FactoryResetProtection.GMS_PACKAGE)

        if (desiredIds.isEmpty()) {
            return try {
                val liveModernEnabled = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    runCatching { dpm.getFactoryResetProtectionPolicy(admin)?.isFactoryResetProtectionEnabled == true }.getOrDefault(false)
                } else {
                    false
                }
                val liveLegacy = if (hasGms) {
                    runCatching {
                        dpm.getApplicationRestrictions(admin, FactoryResetProtection.GMS_PACKAGE)
                            .getStringArray(FactoryResetProtection.LEGACY_RESTRICTION_KEY)
                    }.getOrNull()
                } else {
                    null
                }
                if (
                    !prefs.frpAppliedIds.isNullOrEmpty() ||
                    liveModernEnabled ||
                    (liveLegacy != null && liveLegacy.isNotEmpty())
                ) {
                    clearFactoryResetProtection()
                }
                prefs.frpAppliedIds = ""
                val report = FactoryResetProtection.FrpReport(
                    status = FactoryResetProtection.VerificationStatus.NOT_CONFIGURED,
                    detail = null,
                    verifiedAccountsCount = 0,
                )
                prefs.saveFrpReport(report)
                Outcome.Applied to report
            } catch (e: Exception) {
                Log.w(TAG, "Factory Reset Protection clear refused", e)
                val reason = "Factory Reset Protection could not be cleared: ${e.message ?: e.javaClass.simpleName}"
                val report = FactoryResetProtection.FrpReport(
                    status = FactoryResetProtection.VerificationStatus.REFUSED,
                    detail = reason,
                    verifiedAccountsCount = 0,
                )
                prefs.saveFrpReport(report)
                Outcome.Refused(reason) to report
            }
        }

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val beforePolicy = runCatching { dpm.getFactoryResetProtectionPolicy(admin) }.getOrNull()
                val alreadyInSync = FactoryResetProtection.isLivePolicyInSync(
                    desiredIds,
                    beforePolicy?.isFactoryResetProtectionEnabled == true,
                    beforePolicy?.factoryResetProtectionAccounts.orEmpty(),
                )
                if (!alreadyInSync) {
                    applyModernFrp(desiredIds)
                }

                val verifiedRead = runCatching { dpm.getFactoryResetProtectionPolicy(admin) }
                val verifiedPolicy = verifiedRead.getOrNull()
                val verifiedInSync = verifiedRead.isSuccess && FactoryResetProtection.isLivePolicyInSync(
                    desiredIds,
                    verifiedPolicy?.isFactoryResetProtectionEnabled == true,
                    verifiedPolicy?.factoryResetProtectionAccounts.orEmpty(),
                )
                if (!verifiedInSync) {
                    prefs.frpAppliedIds = ""
                    val readError = verifiedRead.exceptionOrNull()?.message
                    val reason = if (!readError.isNullOrBlank()) {
                        "OS refused Enterprise FRP verification: $readError"
                    } else {
                        "OS accepted FRP call but did not keep the policy active on read-back."
                    }
                    val report = FactoryResetProtection.FrpReport(
                        status = FactoryResetProtection.VerificationStatus.REFUSED,
                        detail = reason,
                        verifiedAccountsCount = 0,
                    )
                    prefs.saveFrpReport(report)
                    return Outcome.Refused(reason) to report
                }

                prefs.frpAppliedIds = FactoryResetProtection.fingerprint(desiredIds, FactoryResetProtection.Route.MODERN)
                val report = FactoryResetProtection.FrpReport(
                    status = FactoryResetProtection.VerificationStatus.ACTIVE,
                    detail = null,
                    verifiedAccountsCount = desiredIds.size,
                )
                prefs.saveFrpReport(report)
                Outcome.Applied to report
            } else {
                if (!hasGms) {
                    prefs.frpAppliedIds = ""
                    val reason = "Google Play services is not installed; Factory Reset Protection cannot be enforced."
                    val report = FactoryResetProtection.FrpReport(
                        status = FactoryResetProtection.VerificationStatus.REFUSED,
                        detail = reason,
                        verifiedAccountsCount = 0,
                    )
                    prefs.saveFrpReport(report)
                    return Outcome.Refused(reason) to report
                }

                val beforeLegacy = runCatching {
                    dpm.getApplicationRestrictions(admin, FactoryResetProtection.GMS_PACKAGE)
                        .getStringArray(FactoryResetProtection.LEGACY_RESTRICTION_KEY)
                }.getOrNull()
                if (!FactoryResetProtection.isLegacyRestrictionInSync(desiredIds, beforeLegacy)) {
                    applyLegacyFrp(desiredIds)
                }

                val afterLegacy = dpm.getApplicationRestrictions(admin, FactoryResetProtection.GMS_PACKAGE)
                    .getStringArray(FactoryResetProtection.LEGACY_RESTRICTION_KEY)
                if (!FactoryResetProtection.isLegacyRestrictionInSync(desiredIds, afterLegacy)) {
                    prefs.frpAppliedIds = ""
                    val reason = "Managed Play services FRP restriction did not persist on read-back."
                    val report = FactoryResetProtection.FrpReport(
                        status = FactoryResetProtection.VerificationStatus.REFUSED,
                        detail = reason,
                        verifiedAccountsCount = 0,
                    )
                    prefs.saveFrpReport(report)
                    return Outcome.Refused(reason) to report
                }

                prefs.frpAppliedIds = FactoryResetProtection.fingerprint(desiredIds, FactoryResetProtection.Route.LEGACY)
                val report = FactoryResetProtection.FrpReport(
                    status = FactoryResetProtection.VerificationStatus.LEGACY,
                    detail = "Android ${Build.VERSION.RELEASE} uses legacy Play services FRP (Enterprise FRP requires Android 11+).",
                    verifiedAccountsCount = desiredIds.size,
                )
                prefs.saveFrpReport(report)
                Outcome.Applied to report
            }
        } catch (e: UnsupportedOperationException) {
            Log.w(TAG, "This handset does not support Factory Reset Protection", e)
            prefs.frpAppliedIds = ""
            val reason = "This handset does not support Factory Reset Protection."
            val report = FactoryResetProtection.FrpReport(
                status = FactoryResetProtection.VerificationStatus.REFUSED,
                detail = reason,
                verifiedAccountsCount = 0,
            )
            prefs.saveFrpReport(report)
            Outcome.Refused(reason) to report
        } catch (e: Exception) {
            Log.w(TAG, "Factory Reset Protection refused", e)
            prefs.frpAppliedIds = ""
            val reason = "Factory Reset Protection could not be set: ${e.message ?: e.javaClass.simpleName}"
            val report = FactoryResetProtection.FrpReport(
                status = FactoryResetProtection.VerificationStatus.REFUSED,
                detail = reason,
                verifiedAccountsCount = 0,
            )
            prefs.saveFrpReport(report)
            Outcome.Refused(reason) to report
        }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
    private fun applyModernFrp(accountIds: List<String>) {
        check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) { "The FRP policy API needs Android 11." }
        dpm.setFactoryResetProtectionPolicy(
            admin,
            FactoryResetProtectionPolicy.Builder()
                .setFactoryResetProtectionAccounts(accountIds)
                .setFactoryResetProtectionEnabled(true)
                .build()
        )
    }

    /**
     * Before Android 11 the only route is the managed configuration Google Play
     * services reads, followed by a nudge to re-read it. Merged into whatever
     * restrictions Play services already carries rather than replacing them.
     */
    private fun applyLegacyFrp(accountIds: List<String>) {
        val restrictions = Bundle(dpm.getApplicationRestrictions(admin, FactoryResetProtection.GMS_PACKAGE))
        restrictions.putStringArray(FactoryResetProtection.LEGACY_RESTRICTION_KEY, accountIds.toTypedArray())
        dpm.setApplicationRestrictions(admin, FactoryResetProtection.GMS_PACKAGE, restrictions)
        notifyPlayServicesOfFrpChange()
    }

    /**
     * Takes this app's FRP policy off by both routes. The legacy key is checked
     * on every version, because a phone upgraded from Android 10 may still
     * carry it. Throws if the platform refuses.
     */
    private fun clearFactoryResetProtection() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            dpm.setFactoryResetProtectionPolicy(admin, null)
        }
        if (isInstalled(FactoryResetProtection.GMS_PACKAGE)) {
            val restrictions = dpm.getApplicationRestrictions(admin, FactoryResetProtection.GMS_PACKAGE)
            if (restrictions.containsKey(FactoryResetProtection.LEGACY_RESTRICTION_KEY)) {
                val remaining = Bundle(restrictions).apply { remove(FactoryResetProtection.LEGACY_RESTRICTION_KEY) }
                dpm.setApplicationRestrictions(admin, FactoryResetProtection.GMS_PACKAGE, remaining)
                notifyPlayServicesOfFrpChange()
            }
        }
    }

    private fun notifyPlayServicesOfFrpChange() {
        appContext.sendBroadcast(
            Intent(FactoryResetProtection.LEGACY_CHANGED_ACTION)
                .setPackage(FactoryResetProtection.GMS_PACKAGE)
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
        )
    }

    // -----------------------------------------------------------------------
    // STAGED RESTRICTIONS
    // -----------------------------------------------------------------------

    /**
     * Brings SMS, outgoing calls and app suspension in line with [stage]
     * (0 to 3). Runs on every check-in and does nothing when nothing changed.
     * What was actually applied is remembered, so a later release undoes
     * exactly that.
     */
    fun applyStagedRestrictions(stage: Int, apps: List<String>): Outcome {
        if (!isDeviceOwner) return Outcome.Refused("device-owner privileges are not held")

        val installed = apps.filter { isInstalled(it) }.toSet()
        val restrictionsNow = prefs.stageRestrictions
        val plan = StagedRestrictions.plan(
            stage = stage,
            requestedApps = apps,
            installed = installed,
            suspendedNow = prefs.stageSuspendedApps,
            restrictionsNow = restrictionsNow,
        )
        if (plan.isEmpty) return Outcome.Applied

        plan.addRestrictions.forEach(::addRestriction)
        plan.clearRestrictions.forEach(::clearRestriction)
        if (plan.addRestrictions.isNotEmpty() || plan.clearRestrictions.isNotEmpty()) {
            prefs.stageRestrictions = restrictionsNow + plan.addRestrictions - plan.clearRestrictions.toSet()
        }

        var suspended = prefs.stageSuspendedApps
        if (plan.suspend.isNotEmpty()) {
            val failed = runCatching {
                dpm.setPackagesSuspended(admin, plan.suspend.toTypedArray(), true).toSet()
            }.getOrElse { plan.suspend.toSet() }
            suspended = suspended + (plan.suspend.toSet() - failed)
        }
        if (plan.unsuspend.isNotEmpty()) {
            runCatching { dpm.setPackagesSuspended(admin, plan.unsuspend.toTypedArray(), false) }
                .onFailure { Log.w(TAG, "Could not unsuspend apps: ${it.message}") }
            suspended = suspended - plan.unsuspend.toSet()
        }
        prefs.stageSuspendedApps = suspended
        return Outcome.Applied
    }

    private fun isInstalled(packageName: String): Boolean =
        runCatching { appContext.packageManager.getPackageInfo(packageName, 0); true }.getOrDefault(false)

    /** Releases the handset entirely — used when the server says it is no longer managed. */
    fun releaseFromManagement() {
        if (!isDeviceOwner) return
        // A phone handed back must not keep calls blocked or apps paused.
        runCatching { applyStagedRestrictions(0, emptyList()) }
            .onFailure { Log.w(TAG, "Could not clear staged restrictions: ${it.message}") }
        // First, on its own: a phone handed back must never still demand the
        // dealer's Google account after a reset, whatever else fails below.
        // Cleared unconditionally rather than through the planner, so a stale
        // or lost fingerprint can never leave the dealer's account in place.
        runCatching { clearFactoryResetProtection() }
            .onFailure { Log.w(TAG, "Could not clear Factory Reset Protection: ${it.message}") }
        runCatching {
            releaseLock()
            clearRestriction(UserManager.DISALLOW_FACTORY_RESET)
            clearRestriction(UserManager.DISALLOW_SAFE_BOOT)
            clearRestriction(UserManager.DISALLOW_ADD_USER)
            clearRestriction(UserManager.DISALLOW_DEBUGGING_FEATURES)
            clearRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                clearRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES_GLOBALLY)
            }
            dpm.setUninstallBlocked(admin, appContext.packageName, false)
        }.onFailure { Log.w(TAG, "Could not release management: ${it.message}") }
        stepDown()
    }

    /**
     * Gives up device-owner rights, last of all.
     *
     * Everything above needs those rights, so this has to come after it. Until
     * this runs Android refuses to uninstall a device owner, even with the
     * uninstall block lifted, so without it a paid-off customer would be left
     * with an app they cannot remove. It cannot be undone: managing the phone
     * again means a factory reset and a fresh QR enrolment.
     */
    @Suppress("DEPRECATION") // still the only way for a device owner to step down by itself
    private fun stepDown() {
        runCatching { dpm.clearDeviceOwnerApp(appContext.packageName) }
            .onFailure { Log.w(TAG, "Could not give up device owner: ${it.message}") }
        // With device owner gone, the plain device-admin grant is what still
        // blocks an uninstall.
        runCatching { dpm.removeActiveAdmin(admin) }
            .onFailure { Log.w(TAG, "Could not remove device admin: ${it.message}") }
    }

    // -----------------------------------------------------------------------
    // RESTART
    // -----------------------------------------------------------------------

    /** Restarts the phone. Android refuses during a phone call, and so does this. */
    fun restartPhone(): Outcome {
        if (!isDeviceOwner) return Outcome.Refused("Only a device owner can restart the phone.")
        return try {
            dpm.reboot(admin)
            Outcome.Applied
        } catch (e: Exception) {
            Outcome.Refused("The phone could not be restarted: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // -----------------------------------------------------------------------
    // LOCK
    // -----------------------------------------------------------------------

    fun applyLock(emergencyCallsAllowed: Boolean): Outcome {
        if (!isDeviceOwner) {
            // The honest answer. An app that is merely installed cannot hold a
            // phone, and saying otherwise would put a false lock on a dashboard.
            return Outcome.Refused(
                "This app does not hold device-owner privileges on the handset, so the restriction " +
                    "cannot be enforced. The phone needs to be re-provisioned from the enrolment QR."
            )
        }

        return try {
            // Only this app — plus the dialer when emergency calls are permitted
            // — may run while the kiosk is in force.
            dpm.setLockTaskPackages(admin, lockTaskPackages(emergencyCallsAllowed))

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                dpm.setLockTaskFeatures(
                    admin,
                    // The power menu stays reachable, and so does the customer's
                    // own keyguard. Restricting a phone is not a reason to take
                    // away the ability to switch it off or to keep a screen lock.
                    DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS or
                        DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD or
                        DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO
                )
            }

            // Ensure ADB stays closed while restricted (also enforced Day 1 by
            // protectInstallation, and never lifted by releaseLock()).
            addRestriction(UserManager.DISALLOW_DEBUGGING_FEATURES)

            becomeHomeActivity()

            prefs.lockApplied = true
            showLockScreen()
            Outcome.Applied
        } catch (e: SecurityException) {
            Log.e(TAG, "Lock refused by the platform", e)
            Outcome.Refused("The platform refused the restriction: ${e.message ?: "no detail given"}")
        } catch (e: Exception) {
            Log.e(TAG, "Lock failed", e)
            Outcome.Refused("The restriction could not be applied: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    fun releaseLock(): Outcome {
        if (!isDeviceOwner) {
            // Nothing was ever enforced, so there is nothing to undo and the
            // phone is already in the state the server wants it in.
            prefs.lockApplied = false
            prefs.offlineLockSince = 0L
            prefs.lockNotice = null
            dismissLockScreen()
            return Outcome.Applied
        }

        return try {
            surrenderHomeActivity()
            // Keep USB debugging (DISALLOW_DEBUGGING_FEATURES) closed between
            // periodic payment unlocks; it is cleared only in releaseFromManagement().
            runCatching { dpm.setLockTaskPackages(admin, emptyArray()) }

            prefs.lockApplied = false
            // Whatever put the restriction there, it is gone — including a
            // self-lock the phone applied while it could not ask anybody.
            prefs.offlineLockSince = 0L
            prefs.lockNotice = null
            dismissLockScreen()
            Outcome.Applied
        } catch (e: Exception) {
            Log.e(TAG, "Unlock failed", e)
            Outcome.Refused("The restriction could not be lifted: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    // -----------------------------------------------------------------------

    fun showLockScreen() {
        appContext.startActivity(
            Intent(appContext, LockActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        )
    }

    private fun dismissLockScreen() {
        // LockActivity is a singleInstance, so this reaches the existing one
        // through onNewIntent rather than starting a second copy.
        appContext.startActivity(
            Intent(appContext, LockActivity::class.java)
                .putExtra(LockActivity.EXTRA_RELEASE, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        )
    }

    /**
     * Makes the lock screen the home activity for as long as the lock lasts.
     *
     * Without this the home button leaves the kiosk on some builds. The alias
     * is disabled again on release so an unlocked phone never offers this app
     * in the launcher chooser.
     */
    private fun becomeHomeActivity() {
        appContext.packageManager.setComponentEnabledSetting(
            homeAlias(),
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
            PackageManager.DONT_KILL_APP
        )
        dpm.addPersistentPreferredActivity(admin, homeIntentFilter(), homeAlias())
    }

    private fun surrenderHomeActivity() {
        runCatching { dpm.clearPackagePersistentPreferredActivities(admin, appContext.packageName) }
        appContext.packageManager.setComponentEnabledSetting(
            homeAlias(),
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP
        )
    }

    private fun homeAlias() = ComponentName(appContext.packageName, "pk.almassdm.dpc.ui.LockHomeAlias")

    private fun homeIntentFilter() = IntentFilter(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_HOME)
        addCategory(Intent.CATEGORY_DEFAULT)
    }

    /**
     * Lets the system's internet panel (Wi-Fi, mobile data, airplane mode) run
     * inside the kiosk, so a locked phone whose data is off can get back
     * online and hear an unlock. Only the package that answers the panel
     * intent is added, and only until the lock screen is back in front
     * ([closeConnectivitySettings]). Factory reset, safe boot, debugging and
     * uninstalling this app stay blocked by their own restrictions meanwhile.
     */
    fun openConnectivitySettings(settingsPackage: String, emergencyCallsAllowed: Boolean): Boolean {
        if (!isDeviceOwner || !prefs.lockApplied) return true
        return runCatching {
            dpm.setLockTaskPackages(admin, lockTaskPackages(emergencyCallsAllowed) + settingsPackage)
        }.onFailure { Log.w(TAG, "Could not allow $settingsPackage in the kiosk: ${it.message}") }
            .isSuccess
    }

    /** Takes the settings package back out of the kiosk. Safe to call any time. */
    fun closeConnectivitySettings(emergencyCallsAllowed: Boolean) {
        if (!isDeviceOwner || !prefs.lockApplied) return
        runCatching { dpm.setLockTaskPackages(admin, lockTaskPackages(emergencyCallsAllowed)) }
            .onFailure { Log.w(TAG, "Could not restore kiosk packages: ${it.message}") }
    }

    private fun lockTaskPackages(emergencyCallsAllowed: Boolean): Array<String> {
        val packages = mutableListOf(appContext.packageName)
        if (emergencyCallsAllowed) {
            val telecom = appContext.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            runCatching { telecom?.defaultDialerPackage }
                .getOrNull()
                ?.takeIf { it.isNotBlank() }
                ?.let { packages.add(it) }
        }
        return packages.toTypedArray()
    }

    private fun addRestriction(restriction: String) {
        runCatching { dpm.addUserRestriction(admin, restriction) }
            .onFailure { Log.w(TAG, "Could not set $restriction: ${it.message}") }
    }

    private fun clearRestriction(restriction: String) {
        runCatching { dpm.clearUserRestriction(admin, restriction) }
            .onFailure { Log.w(TAG, "Could not clear $restriction: ${it.message}") }
    }

    companion object {
        private const val TAG = "LockController"
    }
}
