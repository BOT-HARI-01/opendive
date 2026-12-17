package inc.`fun`.opendive.voice

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class LiveAudioGateTest {
    private fun speech(frames: Int = 1, amplitude: Int = 4000): ByteArray {
        val out = ByteArray(frames * 640)
        var i = 0
        while (i + 1 < out.size) {
            val sample = if ((i / 2) % 2 == 0) amplitude else -amplitude
            out[i] = (sample and 0xff).toByte()
            out[i + 1] = ((sample shr 8) and 0xff).toByte()
            i += 2
        }
        return out
    }

    private fun silence(frames: Int = 1): ByteArray = ByteArray(frames * 640)

    @Test
    fun `idle silence is dropped until speech opens the gate`() {
        val gate = LiveAudioGate()
        repeat(30) { assertEquals(0, gate.push(silence()).size) }
        // Two loud frames open the gate and release two frames of pre-roll.
        assertTrue(gate.push(speech(2)).isNotEmpty())
        assertTrue(gate.speaking)
    }

    @Test
    fun `trailing silence closes the gate after the hangover`() {
        val gate = LiveAudioGate()
        repeat(15) { gate.push(silence()) }
        gate.push(speech(2))
        assertTrue(gate.speaking)
        var forwarded = 0
        repeat(5) { forwarded += gate.push(silence()).size }
        // Short pause stays open so word tails are not cut off.
        assertTrue(gate.speaking)
        repeat(25) { forwarded += gate.push(silence()).size }
        assertTrue(!gate.speaking)
        assertTrue(forwarded > 0)
        // Once closed, idle frames are dropped again.
        assertEquals(0, gate.push(silence(20)).size)
    }

    @Test
    fun `split reads are buffered into whole frames`() {
        val gate = LiveAudioGate()
        repeat(15) { gate.push(silence()) }
        val loud = speech(4)
        val first = gate.push(loud.copyOfRange(0, 200))
        val second = gate.push(loud.copyOfRange(200, loud.size))
        assertTrue((first.size + second.size) % 320 == 0)
        assertTrue(first.size + second.size > 0)
    }
}
