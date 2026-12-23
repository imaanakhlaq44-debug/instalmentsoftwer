package pk.almassdm.dpc

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import pk.almassdm.dpc.data.RestartRequest

class RestartRequestTest {

    @Test
    fun `restarts once for a request, and again only for another`() {
        assertTrue(RestartRequest.isNew("a", null))
        val done = RestartRequest("a", bootCount = 4)
        assertFalse(RestartRequest.isNew("a", done))
        assertFalse(RestartRequest.isNew("a", done.copy(confirmed = true)))
        assertTrue(RestartRequest.isNew("b", done))
    }

    @Test
    fun `no request is not a request`() {
        assertFalse(RestartRequest.isNew(null, null))
        assertFalse(RestartRequest.isNew("", null))
    }

    @Test
    fun `confirms only after the phone has started again, and once`() {
        val asked = RestartRequest("a", bootCount = 4)
        assertFalse(asked.toConfirm(4))
        assertTrue(asked.toConfirm(5))
        assertFalse(asked.copy(confirmed = true).toConfirm(5))
    }

    @Test
    fun `survives being written down`() {
        val asked = RestartRequest("log|1", bootCount = 4, confirmed = true)
        assertEquals(asked, RestartRequest.decode(asked.encode()))
        assertNull(RestartRequest.decode(null))
        assertNull(RestartRequest.decode("nonsense"))
    }
}
