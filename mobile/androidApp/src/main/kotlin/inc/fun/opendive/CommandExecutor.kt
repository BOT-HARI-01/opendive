package inc.`fun`.opendive

import android.accessibilityservice.AccessibilityService
import android.view.WindowManager
import inc.`fun`.opendive.commands.Axis
import inc.`fun`.opendive.commands.ExecuteResult
import inc.`fun`.opendive.commands.WireCommand
import inc.`fun`.opendive.model.CommandStatus
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Turns a ready wire command into one device action.
 *
 * This is the Android half of joyride's `android.mjs` adapter. Only the
 * foreground service can construct it, and only the command queue calls it.
 * Nothing here reads a URL, a file or a peer-supplied method name.
 */
internal class CommandExecutor(
    private val ax: SkydiveWindows,
    private val overlays: () -> SkydiveOverlays?,
    private val gesture: () -> SkydiveGesture?,
    private val picture: () -> Pair<Int, Int>,
    private val target: () -> SkydiveWindows.Target?,
) {
    private var cursor: Pair<Int, Int>? = null
    private var dragSerial = 0L
    private var dragging = false
    private var dragX = 0
    private var dragY = 0

    fun reset() {
        cursor = null
        dragging = false
    }

    suspend fun execute(command: WireCommand, id: String, stamp: Long): ExecuteResult {
        val (w, h) = picture()
        if (w <= 0 || h <= 0) return failed()
        return try {
            when (command.type) {
                "computer.move" -> move(command, w, h)
                "computer.click" -> click(command, w, h)
                "computer.drag" -> dragStart(command, w, h)
                "computer.release" -> dragEnd(w, h)
                "computer.scroll" -> scroll(command, w, h)
                "computer.press" -> press(command, w, h)
                "computer.hotkey" -> hotkey(command)
                "computer.text" -> text(command)
                "computer.ink" -> ink(command, w, h)
                "computer.annotations.clear" -> {
                    if (overlays()?.clearInk() == true) ok() else failed()
                }
                "computer.label" -> {
                    val text = command.text
                    if (text.isNullOrBlank() || text.length > 8192) failed()
                    else if (overlays()?.announce(text) == true) ok() else failed()
                }
                "computer.sleep" -> {
                    val ms = command.ms ?: return failed()
                    if (ms < 0 || ms >= Timing.HOLD_MS) return failed()
                    delay(ms)
                    ok()
                }
                "computer.stop", "computer.hangup" -> ok()
                else -> failed()
            }
        } catch (_: Exception) {
            failed()
        }
    }

    private suspend fun move(command: WireCommand, w: Int, h: Int): ExecuteResult {
        val x = axis(command.x, cursor?.first) ?: return failed()
        val y = axis(command.y, cursor?.second) ?: return failed()
        if (!inFrame(x, y, w, h)) return failed()
        if (dragging) {
            if (!gestureApply("drag", x, y, "move", dragSerial, 0, 0, false, w, h)) return failed()
            dragX = x
            dragY = y
        }
        cursor = x to y
        val (sx, sy) = screenPoint(x, y, w, h)
        overlays()?.point(sx, sy, false)
        return ok()
    }

    private suspend fun click(command: WireCommand, w: Int, h: Int): ExecuteResult {
        if (command.x != null || command.y != null) return failed()
        if (command.button != "left" && command.button != "right") return failed()
        val point = cursor ?: return failed()
        val right = command.button == "right"
        return if (gestureApply("click", point.first, point.second, "", 0, 0, 0, right, w, h)) ok() else failed()
    }

    private suspend fun dragStart(command: WireCommand, w: Int, h: Int): ExecuteResult {
        val point = cursor ?: return failed()
        if (dragging || command.button != "left" || command.x != null || command.y != null) return failed()
        val id = ++dragSerial
        if (!gestureApply("drag", point.first, point.second, "down", id, 0, 0, false, w, h)) return failed()
        dragging = true
        dragX = point.first
        dragY = point.second
        return ok()
    }

    private suspend fun dragEnd(w: Int, h: Int): ExecuteResult {
        if (!dragging) return failed()
        val done = gestureApply("drag", dragX, dragY, "up", dragSerial, 0, 0, false, w, h)
        dragging = false
        return if (done) ok() else failed()
    }

    private suspend fun scroll(command: WireCommand, w: Int, h: Int): ExecuteResult {
        val dx = command.dx ?: return failed()
        val dy = command.dy ?: return failed()
        if (dx == 0 && dy == 0) return ok()
        if (kotlin.math.abs(dx) >= w || kotlin.math.abs(dy) >= h) return failed()
        if (dragging) return failed()
        val origin = cursor ?: return failed()
        // Positive wheel deltas move the view down/right, so the finger swipes
        // the opposite way. Keep the swipe inside the picture, shifting its
        // origin near an edge if necessary.
        val x = start(origin.first, dx, w)
        val y = start(origin.second, dy, h)
        return if (gestureApply("drag", x, y, "", 0, x - dx, y - dy, false, w, h)) ok() else failed()
    }

    private suspend fun press(command: WireCommand, w: Int, h: Int): ExecuteResult {
        val key = command.key
        val character = command.character
        if ((key == null) == (character == null)) return failed()
        if (key != null) {
            return when (key.lowercase()) {
                "back", "esc", "escape", "browser_back", "browserback", "alt+left" -> {
                    if (ax.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)) ok() else failed()
                }
                // Android has no launcher-intent equivalent that Motorola's
                // launcher honors, so go home and swipe up to open the app
                // grid with its search field focused.
                "spotlight" -> {
                    ax.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
                    delay(160)
                    val opened = gestureApply(
                        "drag",
                        w / 2,
                        (h * 82) / 100,
                        "",
                        0,
                        w / 2,
                        (h * 38) / 100,
                        false,
                        w,
                        h,
                    )
                    if (opened) ok() else failed()
                }
                else -> editor(key = key)
            }
        }
        if (character == null || character.length != 1) return failed()
        return editor(text = character)
    }

    private fun hotkey(command: WireCommand): ExecuteResult {
        val key = when (command.name) {
            "select_all" -> "ctrl+a"
            "undo" -> "ctrl+z"
            "redo" -> "ctrl+shift+z"
            "copy" -> "ctrl+c"
            "cut" -> "ctrl+x"
            "paste" -> "ctrl+v"
            else -> return failed()
        }
        return editor(key = key)
    }

    private fun text(command: WireCommand): ExecuteResult {
        val value = command.text ?: return failed()
        if (value.isEmpty() || value.length > 8192) return failed()
        return editor(text = value)
    }

    private fun editor(text: String? = null, key: String? = null): ExecuteResult {
        val window = target() ?: return failed()
        val applied = SkydiveEditor.apply(
            ax,
            window,
            text = text,
            key = key,
            requireSelection = false,
            afterDelete = false,
        )
        return if (applied) ok() else failed()
    }

    private fun ink(command: WireCommand, w: Int, h: Int): ExecuteResult {
        val raw = command.points ?: return failed()
        if (raw.isEmpty() || raw.size > 4096) return failed()
        val points = ArrayList<Int>(raw.size * 2)
        for (value in raw) {
            val pair = Regex("^(\\d{1,5}),(\\d{1,5})$").find(value) ?: return failed()
            val x = pair.groupValues[1].toInt()
            val y = pair.groupValues[2].toInt()
            if (x >= w || y >= h) return failed()
            points.add(x)
            points.add(y)
        }
        val writing = command.tool == "text1"
        val text = command.text
        if (writing) {
            if (text == null || text.isBlank() || text.length > 8192 || raw.size != 1) return failed()
        }
        val size = command.size ?: if (writing) 24f else 4f
        if (!size.isFinite() || size <= 0f) return failed()
        val color = command.color ?: if (writing) "white" else "blue"
        val shown = overlays()?.draw(points, size, color, text, w, h) == true
        return if (shown) ok() else failed()
    }

    /** Dispatch one touch stroke and wait for Android to finish or cancel it. */
    private suspend fun gestureApply(
        method: String,
        x: Int,
        y: Int,
        phase: String,
        gestureId: Long,
        toX: Int,
        toY: Int,
        right: Boolean,
        width: Int,
        height: Int,
    ): Boolean = suspendCancellableCoroutine { continuation ->
        val target = gesture()
        if (target == null) {
            continuation.resume(false)
            return@suspendCancellableCoroutine
        }
        var finished = false
        fun finish(ok: Boolean) {
            if (finished) return
            finished = true
            if (continuation.isActive) continuation.resume(ok)
        }
        try {
            target.apply(method, x, y, phase, gestureId, toX, toY, right, width, height, ::finish)
        } catch (error: Exception) {
            if (!finished) {
                finished = true
                continuation.resumeWith(Result.failure(error))
            }
        }
    }

    private fun axis(value: Axis?, origin: Int?): Int? {
        val absolute = value?.absolute
        val relative = value?.relative
        if (absolute != null && relative == null) return absolute
        if (relative != null && absolute == null && origin != null) return origin + relative
        return null
    }

    private fun inFrame(x: Int, y: Int, w: Int, h: Int) = x >= 0 && y >= 0 && x < w && y < h

    // Swipe from `start` to `start - delta` while both ends stay in 0 until size-1.
    private fun start(position: Int, delta: Int, size: Int): Int {
        val low = maxOf(0, delta)
        val high = minOf(size - 1, size - 1 + delta)
        return position.coerceIn(low, high)
    }

    private fun screenPoint(x: Int, y: Int, w: Int, h: Int): Pair<Float, Float> {
        val bounds = ax.getSystemService(WindowManager::class.java)!!.maximumWindowMetrics.bounds
        return x * bounds.width().toFloat() / w to y * bounds.height().toFloat() / h
    }

    private fun ok() = ExecuteResult(CommandStatus.SUCCEEDED)

    private fun failed() = ExecuteResult(CommandStatus.FAILED, code = "invalid_command")
}
