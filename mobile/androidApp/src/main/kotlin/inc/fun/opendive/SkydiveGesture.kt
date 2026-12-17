package inc.`fun`.opendive

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.accessibilityservice.GestureDescription.StrokeDescription
import android.graphics.Path
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.util.Log

/** A continued stroke keeps one Android pointer down across separate commands. Main thread only. */
internal class SkydiveGesture(
    private val ax: SkydiveWindows,
    private val screen: Rect,
    private val overlay: SkydiveOverlays,
    private val holdLimitMs: Long,
) {
    private val main = Handler(Looper.getMainLooper())
    private var held: Touch? = null
    private var lastId = 0L
    private var dispatching = 0

    /** True while this service is injecting one of its own touch strokes. */
    val dispatchingGesture: Boolean get() = dispatching > 0

    private inner class Touch(val id: Long, var x: Float, var y: Float) {
        var stroke = StrokeDescription(at(x, y), 0, 16, true)
        var pending = false
        var cancelled = false
        val expiry = Runnable { if (held === this) cancel() }

        fun send(done: (Boolean) -> Unit) {
            pending = true
            dispatch(stroke) { ok ->
                pending = false
                if (!ok) clear()
                if (cancelled && ok) release {}
                done(ok && !cancelled)
            }
        }

        fun clear() {
            main.removeCallbacks(expiry)
            if (held === this) held = null
        }

        fun release(done: (Boolean) -> Unit) {
            clear()
            // Only continue the original pointer. Never retry a failed release as a new tap.
            dispatch(stroke.continueStroke(at(x, y), 0, 1, false), done)
        }
    }

    fun cancel(id: Long? = null) {
        // A cancel may arrive before its down, or after a later gesture has begun.
        if (id != null) {
            if (id < lastId) return
            lastId = id
        }
        val touch = held ?: return
        if (touch.cancelled) return
        touch.cancelled = true
        main.removeCallbacks(touch.expiry)
        if (!touch.pending) touch.release {}
    }

    private fun at(x: Float, y: Float) = Path().apply { moveTo(x, y) }

    fun apply(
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
        done: (Boolean) -> Unit,
    ) {
        if (width <= 0 || height <= 0) return done(false)
        val sx = screen.width().toFloat() / width
        val sy = screen.height().toFloat() / height
        val px = x * sx
        val py = y * sy
        if (!screen.contains(px.toInt(), py.toInt())) return done(false)
        val touch = held
        if (touch != null && (touch.pending || touch.cancelled || method != "drag" ||
                gestureId != touch.id || gestureId <= 0 || (phase != "move" && phase != "up"))
        ) return done(false)
        if (phase == "down" && gestureId <= lastId) return done(false)
        overlay.point(px, py, method == "click" || phase == "down" || (method == "drag" && phase.isEmpty()))
        when (method) {
            "skydive_cursor" -> done(true)
            "click" -> dispatch(StrokeDescription(at(px, py), 0, if (right) 600 else 45), done)
            "drag" -> when (phase) {
                "down" -> {
                    lastId = gestureId
                    val next = Touch(gestureId, px, py)
                    held = next
                    main.postDelayed(next.expiry, holdLimitMs)
                    next.send(done)
                }
                "move" -> {
                    if (touch == null) return done(false)
                    // Android rejects an empty continuation. Keep the existing pointer instead.
                    if (px == touch.x && py == touch.y) return done(true)
                    val path = at(touch.x, touch.y).apply { lineTo(px, py) }
                    touch.stroke = touch.stroke.continueStroke(path, 0, 32, true)
                    touch.x = px
                    touch.y = py
                    touch.send(done)
                }
                "up" -> if (touch != null && touch.x == px && touch.y == py) touch.release(done) else done(false)
                "" -> {
                    val endX = toX * sx
                    val endY = toY * sy
                    val path = at(px, py).apply { lineTo(endX, endY) }
                    overlay.point(endX, endY, false, 200)
                    dispatch(StrokeDescription(path, 0, 200), done)
                }
                else -> done(false)
            }
            else -> done(false)
        }
    }

    private fun dispatch(stroke: StrokeDescription, done: (Boolean) -> Unit) {
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        dispatching += 1
        var finished = false
        fun finish(ok: Boolean) {
            if (finished) return
            finished = true
            dispatching = maxOf(0, dispatching - 1)
            done(ok)
        }
        val callback = object : AccessibilityService.GestureResultCallback() {
            override fun onCompleted(description: GestureDescription) = finish(true)
            override fun onCancelled(description: GestureDescription) = finish(false)
        }
        val accepted = try {
            ax.dispatchGesture(gesture, callback, main)
        } catch (e: RuntimeException) {
            Log.w("Opendive", "Touch dispatch failed", e)
            false
        }
        if (!accepted) finish(false)
    }
}
