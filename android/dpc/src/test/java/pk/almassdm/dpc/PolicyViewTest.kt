package pk.almassdm.dpc

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import pk.almassdm.dpc.data.PendingCommand
import pk.almassdm.dpc.data.PolicyView
import pk.almassdm.dpc.data.ShopMessage

/**
 * The parser sits between the server and a screen that tells someone their
 * phone is restricted, so the cases that matter are the ones where a wrong
 * reading would put a wrong number in front of a customer.
 */
class PolicyViewTest {

    @Test
    fun `reads shop messages and drops incomplete ones`() {
        val json = JSONObject(
            """{ "messages": [
                { "id": "m1", "title": "Notice", "message": "Please visit the shop." },
                { "id": "m2", "title": "No text" },
                { "title": "No id", "message": "x" }
            ] }"""
        )
        assertEquals(
            listOf(ShopMessage("m1", "Notice", "Please visit the shop.")),
            ShopMessage.listFrom(json.optJSONArray("messages")),
        )
        assertEquals(emptyList<ShopMessage>(), ShopMessage.listFrom(null))
    }

    @Test
    fun `reads the restriction stage and app list`() {
        val policy = PolicyView.fromJson(
            JSONObject(
                """{ "restrictionStage": 3, "restrictionLevel": 2, "restrictedApps": ["com.whatsapp", " com.whatsapp ", ""] }"""
            )
        )
        assertEquals(3, policy.restrictionStage)
        assertEquals(listOf("com.whatsapp"), policy.restrictedApps)
    }

    @Test
    fun `the stage wins over the old level, so SMS alone is possible`() {
        val policy = PolicyView.fromJson(JSONObject("""{ "restrictionStage": 1, "restrictionLevel": 0 }"""))
        assertEquals(1, policy.restrictionStage)
    }

    @Test
    fun `an older server's level is read as the stage it meant`() {
        assertEquals(2, PolicyView.fromJson(JSONObject("""{ "restrictionLevel": 1 }""")).restrictionStage)
        assertEquals(3, PolicyView.fromJson(JSONObject("""{ "restrictionLevel": 2 }""")).restrictionStage)
    }

    @Test
    fun `an older server asks for no stage, and nonsense is clamped`() {
        assertEquals(0, PolicyView.fromJson(JSONObject("{}")).restrictionStage)
        assertEquals(3, PolicyView.fromJson(JSONObject("""{ "restrictionStage": 7 }""")).restrictionStage)
        assertEquals(0, PolicyView.fromJson(JSONObject("""{ "restrictionStage": -1 }""")).restrictionStage)
        assertEquals(3, PolicyView.fromJson(JSONObject("""{ "restrictionLevel": 7 }""")).restrictionStage)
        assertEquals(0, PolicyView.fromJson(JSONObject("""{ "restrictionLevel": -1 }""")).restrictionStage)
    }

    @Test
    fun `reads factory reset protection accounts, keeping only numeric ids`() {
        val policy = PolicyView.fromJson(
            JSONObject(
                """
                { "frpAccountIds": ["118223344556677889900", " 118223344556677889900 ", "dealer@gmail.com", "", "2233445566"] }
                """
            )
        )

        assertEquals(listOf("118223344556677889900", "2233445566"), policy.frpAccountIds)
    }

    @Test
    fun `an older server without frp sends no accounts`() {
        assertEquals(emptyList<String>(), PolicyView.fromJson(JSONObject("{}")).frpAccountIds)
    }

    @Test
    fun `reads a locked policy as the server sends it`() {
        val policy = PolicyView.fromJson(
            JSONObject(
                """
                {
                  "locked": true,
                  "lockMessage": "Payment overdue since 5 August.",
                  "emergencyCallsAllowed": true,
                  "paymentMethods": ["CASH", "JAZZCASH"],
                  "amountDue": 12500.5,
                  "nextDueDate": "2026-09-05",
                  "contact": { "dealerName": "Al Madina Mobiles", "dealerPhone": "03001234567" }
                }
                """
            )
        )

        assertTrue(policy.locked)
        assertEquals("Payment overdue since 5 August.", policy.lockMessage)
        assertEquals(listOf("CASH", "JAZZCASH"), policy.paymentMethods)
        assertEquals(12500.5, policy.amountDue, 0.001)
        assertEquals("2026-09-05", policy.nextDueDate)
        assertEquals("Al Madina Mobiles", policy.dealerName)
        assertEquals("03001234567", policy.dealerPhone)
    }

    @Test
    fun `a JSON null message does not become the text null`() {
        // optString returns the literal "null" for a JSON null, which would
        // otherwise be rendered on the lock screen as the word null.
        val policy = PolicyView.fromJson(
            JSONObject("""{ "locked": true, "lockMessage": null, "nextDueDate": null }""")
        )

        assertNull(policy.lockMessage)
        assertNull(policy.nextDueDate)
    }

    @Test
    fun `an unlocked device with nothing owed reads as zero, not as missing`() {
        val policy = PolicyView.fromJson(JSONObject("""{ "locked": false, "amountDue": 0 }"""))

        assertFalse(policy.locked)
        assertEquals(0.0, policy.amountDue, 0.001)
        assertTrue(policy.paymentMethods.isEmpty())
        // Absent means permitted: an emergency call is not something to withhold
        // because a field was left out of a response.
        assertTrue(policy.emergencyCallsAllowed)
    }

    @Test
    fun `a server that says nothing about the offline rule does not get one inferred`() {
        // An older server, or one whose dealer has the rule off, sends no such
        // field. Reading that as anything but "never" would have a handset
        // restrict itself on a rule nobody configured.
        val silent = PolicyView.fromJson(JSONObject("""{ "locked": false }"""))
        assertEquals(0, silent.offlineLockAfterDays)
        assertEquals(0, silent.gracePeriodDays)

        val configured = PolicyView.fromJson(
            JSONObject("""{ "locked": false, "offlineLockAfterDays": 7, "gracePeriodDays": 3 }""")
        )
        assertEquals(7, configured.offlineLockAfterDays)
        assertEquals(3, configured.gracePeriodDays)
    }

    @Test
    fun `a contact-less policy does not invent a shop`() {
        val policy = PolicyView.fromJson(JSONObject("""{ "locked": true }"""))

        assertNull(policy.dealerName)
        assertNull(policy.dealerPhone)
    }

    @Test
    fun `commands the app cannot carry out are not accepted`() {
        assertNull(PendingCommand.fromJson(null))
        assertNull(PendingCommand.fromJson(JSONObject("""{ "type": "WIPE" }""")))
        assertNull(PendingCommand.fromJson(JSONObject("{}")))

        val lock = PendingCommand.fromJson(
            JSONObject("""{ "type": "LOCK", "issuedAt": "2026-08-18T10:00:00.000Z" }""")
        )
        assertEquals("LOCK", lock?.type)
        assertEquals("2026-08-18T10:00:00.000Z", lock?.issuedAt)
    }
}
