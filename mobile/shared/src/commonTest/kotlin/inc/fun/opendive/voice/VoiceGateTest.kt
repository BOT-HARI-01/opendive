package inc.`fun`.opendive.voice

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class VoiceGateTest {
    @Test
    fun `quiet input trains the floor and is rejected`() {
        val gate = VoiceGate()
        assertFalse(gate.accept(-60.0, 0))
        assertFalse(gate.accept(-59.0, 20))
    }

    @Test
    fun `speech opens the gate and holdover keeps the tail`() {
        val gate = VoiceGate()
        repeat(10) { gate.accept(-60.0, it * 20L) }
        assertTrue(gate.accept(-30.0, 200L))
        // Still within the 400 ms hangover: above the noise floor, below speech.
        assertTrue(gate.accept(-44.0, 500L))
        // After the hangover a quiet sample closes it again.
        assertFalse(gate.accept(-44.0, 700L))
    }
}
