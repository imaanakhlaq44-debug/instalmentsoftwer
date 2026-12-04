package pk.almassdm.dpc.admin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StagedRestrictionsTest {

    private val apps = listOf("com.whatsapp", "com.facebook.katana", "com.google.android.youtube")
    private val installed = setOf("com.whatsapp", "com.google.android.youtube")
    private val sms = StagedRestrictions.NO_SMS
    private val calls = StagedRestrictions.NO_OUTGOING_CALLS

    @Test
    fun `stage one turns only SMS off`() {
        val plan = StagedRestrictions.plan(1, emptyList(), installed, emptySet(), restrictionsNow = emptySet())
        assertEquals(listOf(sms), plan.addRestrictions)
        assertTrue(plan.suspend.isEmpty())
    }

    @Test
    fun `stage two adds outgoing calls`() {
        val plan = StagedRestrictions.plan(2, emptyList(), installed, emptySet(), restrictionsNow = setOf(sms))
        assertEquals(listOf(calls), plan.addRestrictions)
        assertTrue(plan.clearRestrictions.isEmpty())
    }

    @Test
    fun `stage three suspends only the listed apps that are installed`() {
        val plan = StagedRestrictions.plan(3, apps, installed, emptySet(), restrictionsNow = setOf(sms, calls))
        assertTrue(plan.addRestrictions.isEmpty())
        assertEquals(listOf("com.google.android.youtube", "com.whatsapp"), plan.suspend)
    }

    @Test
    fun `back to stage zero undoes everything this app did`() {
        val plan = StagedRestrictions.plan(0, emptyList(), installed, installed, restrictionsNow = setOf(sms, calls))
        assertEquals(listOf(sms, calls), plan.clearRestrictions)
        assertEquals(listOf("com.google.android.youtube", "com.whatsapp"), plan.unsuspend)
    }

    @Test
    fun `a part payment from stage two back to one gives calls back but keeps SMS off`() {
        val plan = StagedRestrictions.plan(1, emptyList(), installed, emptySet(), restrictionsNow = setOf(sms, calls))
        assertEquals(listOf(calls), plan.clearRestrictions)
        assertTrue(plan.addRestrictions.isEmpty())
    }

    @Test
    fun `nothing to do when already at the requested stage`() {
        val plan = StagedRestrictions.plan(3, apps, installed, installed, restrictionsNow = setOf(sms, calls))
        assertTrue(plan.isEmpty)
    }

    @Test
    fun `an unknown stage is clamped rather than trusted`() {
        val plan = StagedRestrictions.plan(9, apps, installed, emptySet(), restrictionsNow = emptySet())
        assertEquals(listOf(sms, calls), plan.addRestrictions)
        assertEquals(2, plan.suspend.size)
    }

    @Test
    fun `an older server's level maps onto the stages it meant`() {
        assertEquals(0, StagedRestrictions.stageFromLevel(0))
        assertEquals(2, StagedRestrictions.stageFromLevel(1))
        assertEquals(3, StagedRestrictions.stageFromLevel(2))
        assertEquals(3, StagedRestrictions.stageFromLevel(7))
        assertEquals(0, StagedRestrictions.stageFromLevel(-1))
    }
}
