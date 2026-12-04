package pk.almassdm.dpc.admin

/**
 * What a restriction stage means on this handset, worked out without touching
 * Android, so it can be unit-tested on the JVM.
 *
 *   stage 0  nothing
 *   stage 1  no SMS
 *   stage 2  stage 1, plus no outgoing calls
 *   stage 3  stage 2, plus the server's list of apps suspended
 *
 * The server decides the stage (by days late, or by installments missed for
 * customers who signed older terms); the phone only applies it. A full lock is
 * not a stage here: it is the separate lock-task mechanism, applied on top of
 * whatever stage the phone is at.
 *
 * Android keeps emergency calls working under DISALLOW_OUTGOING_CALLS, and
 * incoming calls are untouched at every stage. A suspended app stays installed
 * with all its data; it simply cannot be opened until it is unsuspended.
 */
object StagedRestrictions {

    /** UserManager.DISALLOW_OUTGOING_CALLS and DISALLOW_SMS, as their string values. */
    const val NO_OUTGOING_CALLS = "no_outgoing_calls"
    const val NO_SMS = "no_sms"

    /** Every restriction this object may set, so a release clears exactly these. */
    val ALL_RESTRICTIONS = listOf(NO_SMS, NO_OUTGOING_CALLS)

    const val MAX_STAGE = 3

    data class Plan(
        val addRestrictions: List<String>,
        val clearRestrictions: List<String>,
        val suspend: List<String>,
        val unsuspend: List<String>,
    ) {
        val isEmpty: Boolean
            get() = addRestrictions.isEmpty() && clearRestrictions.isEmpty() && suspend.isEmpty() && unsuspend.isEmpty()
    }

    /** The user restrictions [stage] calls for, in a stable order. */
    fun restrictionsFor(stage: Int): List<String> {
        val target = stage.coerceIn(0, MAX_STAGE)
        return buildList {
            if (target >= 1) add(NO_SMS)
            if (target >= 2) add(NO_OUTGOING_CALLS)
        }
    }

    /**
     * The changes that take the handset from what it has now to [stage].
     *
     * @param requestedApps apps the server wants suspended at stage 3
     * @param installed which of those are actually on this phone
     * @param suspendedNow apps this app suspended earlier and has not released
     * @param restrictionsNow user restrictions this app set earlier and has not cleared
     */
    fun plan(
        stage: Int,
        requestedApps: List<String>,
        installed: Set<String>,
        suspendedNow: Set<String>,
        restrictionsNow: Set<String>,
    ): Plan {
        val target = stage.coerceIn(0, MAX_STAGE)
        val wantRestrictions = restrictionsFor(target)
        val wantSuspended: Set<String> =
            if (target >= 3) requestedApps.filter { it in installed }.toSet() else emptySet()

        return Plan(
            addRestrictions = wantRestrictions.filter { it !in restrictionsNow },
            clearRestrictions = ALL_RESTRICTIONS.filter { it in restrictionsNow && it !in wantRestrictions },
            suspend = (wantSuspended - suspendedNow).sorted(),
            unsuspend = (suspendedNow - wantSuspended).sorted(),
        )
    }

    /**
     * The stage from a policy. A server that sends `restrictionStage` is used
     * as-is; an older one sends only the v1.2 `restrictionLevel`, where 1 meant
     * calls and SMS together (stage 2) and 2 also the apps (stage 3).
     */
    fun stageFromLevel(level: Int): Int = when (level.coerceIn(0, 2)) {
        0 -> 0
        1 -> 2
        else -> 3
    }
}
