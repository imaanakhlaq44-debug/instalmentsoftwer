package pk.almassdm.dpc.data

/**
 * A restart the shop asked for, and what is left to do about it.
 *
 * The phone writes down the request and how often it has started so far, then
 * restarts. When it is back that count is higher, which is the proof the shop
 * gets. The request stays written down after that: the server may offer the
 * same one again, and it must never restart the phone twice.
 */
data class RestartRequest(
    val id: String,
    /** The phone's boot count when it restarted for this request. */
    val bootCount: Int,
    val confirmed: Boolean = false,
) {
    /** The phone has started again since, and the shop does not know yet. */
    fun toConfirm(bootCountNow: Int): Boolean = !confirmed && bootCountNow > bootCount

    fun encode(): String = "$bootCount|$confirmed|$id"

    companion object {
        fun decode(value: String?): RestartRequest? {
            val parts = value?.split("|", limit = 3)?.takeIf { it.size == 3 } ?: return null
            return RestartRequest(parts[2], parts[0].toIntOrNull() ?: return null, parts[1].toBoolean())
        }

        /** Whether the request [offered] by the server is one this phone has not restarted for. */
        fun isNew(offered: String?, last: RestartRequest?): Boolean = !offered.isNullOrBlank() && offered != last?.id
    }
}
