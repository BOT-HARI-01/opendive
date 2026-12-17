package inc.`fun`.opendive.voice

import kotlin.math.sqrt

/**
 * Streaming speech gate for realtime sessions. Feed continuous mono PCM16LE
 * input; it returns only the audio around speech (pre-roll, speech, and a
 * short trailing silence) and drops idle or steady background audio.
 *
 * Port of the desktop LiveAudioGate, kept in shared code so Android and the
 * future iOS target use the same behavior.
 */
class LiveAudioGate(
    private val sampleRate: Int = 16000,
    frameMs: Int = 20,
    private val speechThreshold: Int = 185,
    private val openFrames: Int = 2,
    preRollMs: Int = 300,
    closeSilenceMs: Int = 500,
    private val warmupMs: Int = 200,
) {
    private val frameBytes: Int = ((sampleRate * frameMs) / 1000).coerceAtLeast(1) * 2
    private val actualFrameMs: Double = (frameBytes / 2.0 / sampleRate) * 1000.0
    private val preRollFrames: Int = maxOf(1, kotlin.math.ceil(preRollMs / actualFrameMs).toInt())
    private val closeSilenceFrames: Int = maxOf(1, kotlin.math.ceil(closeSilenceMs / actualFrameMs).toInt())
    private val warmupFrames: Int = maxOf(1, kotlin.math.ceil(warmupMs / actualFrameMs).toInt())

    private var remainder = ByteArray(0)
    private val recentRms = ArrayDeque<Int>()
    private val preRoll = ArrayDeque<ByteArray>()
    private var gateOpen = false
    private var loudRun = 0
    private var silentFrames = 0
    private var noiseFloor = 0
    private var effectiveThreshold = speechThreshold
    private var totalFrames = 0

    val speaking: Boolean get() = gateOpen

    fun reset() {
        remainder = ByteArray(0)
        recentRms.clear()
        preRoll.clear()
        gateOpen = false
        loudRun = 0
        silentFrames = 0
        noiseFloor = 0
        effectiveThreshold = speechThreshold
        totalFrames = 0
    }

    fun push(chunk: ByteArray): ByteArray {
        if (chunk.isEmpty()) return ByteArray(0)
        val data = if (remainder.isEmpty()) chunk else remainder + chunk
        val out = ArrayList<ByteArray>()
        var offset = 0
        while (offset + frameBytes <= data.size) {
            val frame = data.copyOfRange(offset, offset + frameBytes)
            offset += frameBytes
            totalFrames += 1
            val rms = rms16le(frame)
            if (!gateOpen) {
                recentRms.addLast(rms)
                if (recentRms.size > 50) recentRms.removeFirst()
                if (recentRms.size >= 5) {
                    val sorted = recentRms.sorted()
                    noiseFloor = sorted[(sorted.size * 0.2).toInt().coerceIn(0, sorted.size - 1)]
                }
                effectiveThreshold = maxOf(speechThreshold, noiseFloor * 2)
                val loud = rms >= effectiveThreshold
                loudRun = if (loud) loudRun + 1 else 0
                preRoll.addLast(frame)
                if (preRoll.size > preRollFrames) preRoll.removeFirst()
                // Measure the noise floor before opening; pre-roll keeps speech intact.
                if (totalFrames >= warmupFrames && loudRun >= openFrames) {
                    gateOpen = true
                    silentFrames = 0
                    while (preRoll.isNotEmpty()) out.add(preRoll.removeFirst())
                }
            } else {
                out.add(frame)
                if (rms >= effectiveThreshold) {
                    silentFrames = 0
                } else {
                    silentFrames += 1
                    if (silentFrames >= closeSilenceFrames) {
                        gateOpen = false
                        loudRun = 0
                        silentFrames = 0
                        recentRms.clear()
                    }
                }
            }
        }
        remainder = if (offset < data.size) data.copyOfRange(offset, data.size) else ByteArray(0)
        if (out.isEmpty()) return ByteArray(0)
        var total = 0
        for (part in out) total += part.size
        val joined = ByteArray(total)
        var cursor = 0
        for (part in out) {
            part.copyInto(joined, cursor)
            cursor += part.size
        }
        return joined
    }

    private fun rms16le(frame: ByteArray): Int {
        var sum = 0.0
        var samples = 0
        var i = 0
        while (i + 1 < frame.size) {
            val lo = frame[i].toInt() and 0xff
            val hi = frame[i + 1].toInt()
            val sample = (hi shl 8) or lo
            sum += sample.toDouble() * sample.toDouble()
            samples += 1
            i += 2
        }
        if (samples == 0) return 0
        return sqrt(sum / samples).toInt()
    }
}
