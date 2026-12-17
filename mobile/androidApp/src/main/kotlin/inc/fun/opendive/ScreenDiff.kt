package inc.`fun`.opendive

import kotlin.math.abs

/** Downscaled grayscale thumbnail of a captured screen frame. */
internal data class GrayThumb(val width: Int, val height: Int, val gray: ByteArray)

internal data class FrameDiff(
    val mean: Double,
    val fraction: Double,
    val changed: Boolean,
    val box: List<Int>?,
    val sizeChanged: Boolean = false,
)

/** Pixel comparison shared by frame streaming and tool verification. */
internal object ScreenDiff {
    const val THUMB_WIDTH = 160

    fun diff(before: GrayThumb?, after: GrayThumb?): FrameDiff? {
        if (before == null || after == null) return null
        if (before.width != after.width || before.height != after.height) {
            return FrameDiff(255.0, 1.0, true, null, sizeChanged = true)
        }
        val width = before.width
        val height = before.height
        val pixels = width * height
        if (pixels <= 0 || before.gray.size < pixels || after.gray.size < pixels) {
            return FrameDiff(255.0, 1.0, true, null)
        }
        var sum = 0L
        var changedPixels = 0
        var minX = width
        var minY = height
        var maxX = -1
        var maxY = -1
        for (i in 0 until pixels) {
            val a = before.gray[i].toInt() and 0xff
            val b = after.gray[i].toInt() and 0xff
            val d = abs(a - b)
            sum += d
            if (d > 24) {
                changedPixels += 1
                val x = i % width
                val y = i / width
                if (x < minX) minX = x
                if (x > maxX) maxX = x
                if (y < minY) minY = y
                if (y > maxY) maxY = y
            }
        }
        val mean = sum.toDouble() / pixels
        val fraction = changedPixels.toDouble() / pixels
        val changed = mean >= 0.5 || fraction >= 0.0025
        val box = if (maxX >= 0) listOf(minX, minY, maxX - minX + 1, maxY - minY + 1) else null
        return FrameDiff(mean, fraction, changed, box)
    }

    fun changed(before: GrayThumb?, after: GrayThumb?): Boolean =
        before == null || after == null || diff(before, after)?.changed == true
}
