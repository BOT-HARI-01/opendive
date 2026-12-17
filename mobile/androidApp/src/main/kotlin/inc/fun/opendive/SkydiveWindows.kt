package inc.`fun`.opendive

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.InputMethod
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Rect
import android.os.PowerManager
import android.text.InputType
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inputmethod.EditorInfo
import inc.`fun`.opendive.targeting.NavigationPolicy
import kotlin.math.roundToInt

class SkydiveWindows : AccessibilityService() {
    companion object {
        var instance: SkydiveWindows? = null
            private set
    }

    override fun onServiceConnected() {
        instance = this
        // Restore the widget if Android killed the previous process before the session could end.
        StartWidget.refresh(this)
        MainActivity.update()
    }

    override fun onUnbind(intent: Intent): Boolean {
        dismissEndAlert()
        binding = null
        instance = null
        SkydiveForeground.active?.end()
        MainActivity.update()
        return super.onUnbind(intent)
    }

    override fun onInterrupt() {
        SkydiveForeground.active?.end()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val active = SkydiveForeground.active ?: return
        if (event.eventType == AccessibilityEvent.TYPE_TOUCH_INTERACTION_START) active.userTouch()
        active.observe()
    }

    // The non-interactive pill outlives the foreground session.
    private var endAlert: View? = null

    internal fun dismissEndAlert() {
        val banner = endAlert ?: return
        endAlert = null
        if (banner.parent != null) getSystemService(WindowManager::class.java)?.removeViewImmediate(banner)
    }

    internal fun keepEndPill(pill: View, durationMs: Long) {
        dismissEndAlert()
        endAlert = pill
        pill.postDelayed({ if (endAlert === pill) dismissEndAlert() }, durationMs)
    }

    // Some editors offer an Android input connection without exposing a view tree.
    // A new input session retires old pictures, even for two fields in the same window.
    class Binding(val window: Int, val app: String) {
        fun matches(id: Int, pkg: String?, type: Int) =
            window == id && app.isNotBlank() && app == pkg &&
                type and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT &&
                !SkydiveEditor.sensitive(type)
    }

    private var binding: Binding? = null

    internal fun clearBinding() {
        binding = null
    }

    override fun onCreateInputMethod() = object : InputMethod(this) {
        override fun onStartInput(attribute: EditorInfo, restarting: Boolean) {
            super.onStartInput(attribute, restarting)
            val active = SkydiveForeground.active ?: return
            val window = windows.firstOrNull { it.isFocused }
            binding = if (window != null && window.isActive && attribute.packageName != null) {
                Binding(window.id, attribute.packageName.toString())
            } else {
                null
            }
            active.observe()
        }

        override fun onFinishInput() {
            super.onFinishInput()
            binding = null
            SkydiveForeground.active?.observe()
        }
    }

    data class Target(
        val id: Int,
        val app: String,
        val keyboard: Int?,
        val editor: AccessibilityNodeInfo?,
        val input: Binding? = null,
    )

    /** One visible, named control from the addressable window, in the 0..1000 grid. */
    data class Control(
        val name: String,
        val role: String,
        val editable: Boolean,
        val clickable: Boolean,
        val box: List<Int>,
        val clickX: Int,
        val clickY: Int,
    )

    /** True when the focused editable field is a password or sensitive input. */
    fun hasSensitiveFocus(): Boolean {
        val focused = windows.firstOrNull { it.isFocused } ?: return false
        val field = focused.root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        return field.isPassword || SkydiveEditor.sensitive(field.inputType)
    }

    fun target(): Target? {
        if (instance !== this || getSystemService(KeyguardManager::class.java)!!.isKeyguardLocked ||
            !getSystemService(PowerManager::class.java)!!.isInteractive
        ) return null
        val all = windows
        val focused = all.firstOrNull { it.isFocused } ?: return null
        if (focused.displayId != 0) return null
        if (binding?.window != focused.id) binding = null
        val root = focused.root
        // A system window must identify itself through its tree, never a stale editor binding.
        if (focused.type != AccessibilityWindowInfo.TYPE_APPLICATION && root == null) return null
        val input = if (root == null) {
            val bound = binding ?: return null
            val ime = inputMethod ?: return null
            val info = ime.currentInputEditorInfo ?: return null
            if (!focused.isActive || !ime.currentInputStarted || ime.currentInputConnection == null ||
                !bound.matches(focused.id, info.packageName, info.inputType)
            ) return null
            bound
        } else {
            null
        }
        val pkg = root?.packageName?.toString() ?: input?.app ?: return null
        val panel = root != null && pkg == "com.android.systemui" && root.isNavigationPanel()
        if (pkg == packageName || !NavigationPolicy.allows(focused.type, pkg, panel)) return null
        val field = root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (field != null && (field.isPassword || SkydiveEditor.sensitive(field.inputType))) return null
        return Target(
            focused.id,
            pkg,
            all.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }?.id,
            field?.takeIf { it.isEditable },
            input,
        )
    }

    private fun addressableRoot(): Pair<AccessibilityWindowInfo, AccessibilityNodeInfo>? {
        if (instance !== this || getSystemService(KeyguardManager::class.java)!!.isKeyguardLocked ||
            !getSystemService(PowerManager::class.java)!!.isInteractive
        ) return null
        val focused = windows.firstOrNull { it.isFocused } ?: return null
        if (focused.displayId != 0) return null
        val root = focused.root ?: return null
        val pkg = root.packageName?.toString() ?: return null
        val panel = pkg == "com.android.systemui" && root.isNavigationPanel()
        if (pkg == packageName || !NavigationPolicy.allows(focused.type, pkg, panel)) return null
        return focused to root
    }

    /** Visible named controls in the addressable window, optionally filtered by a query. */
    fun controls(query: String = "", limit: Int = 12): List<Control> {
        val root = addressableRoot()?.second ?: return emptyList()
        val bounds = getSystemService(WindowManager::class.java)?.maximumWindowMetrics?.bounds ?: return emptyList()
        val width = bounds.width().coerceAtLeast(1)
        val height = bounds.height().coerceAtLeast(1)
        val packageId = root.packageName?.toString().orEmpty()
        val needle = query.trim().lowercase()
        val tokens = needle.split(Regex("\\s+")).filter { it.isNotEmpty() }
        val found = ArrayList<Control>()
        val seen = HashSet<String>()
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.add(root to 0)
        var visited = 0
        while (queue.isNotEmpty() && visited < 1600 && found.size < limit * 4) {
            val (node, depth) = queue.removeFirst()
            visited += 1
            if (depth < 48) {
                val count = minOf(node.childCount, 64)
                for (i in 0 until count) {
                    node.getChild(i)?.let { queue.addLast(it to depth + 1) }
                }
            }
            if (!node.isVisibleToUser || node.isPassword) continue
            val inputType = node.inputType
            if (SkydiveEditor.sensitive(inputType)) continue
            val label = (node.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }
                ?: node.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() }
                ?: node.hintText?.toString()?.trim()?.takeIf { it.isNotEmpty() })
                ?: continue
            val name = label.replace(Regex("\\s+"), " ").take(160)
            if (needle.isNotEmpty()) {
                val hay = name.lowercase()
                if (!hay.contains(needle) && !(tokens.isNotEmpty() && tokens.all { hay.contains(it) })) continue
            }
            val ownEditable = node.isEditable
            var action = node
            var steps = 0
            while (steps < 4 && !(action.isClickable || action.isEditable || action.isCheckable || action.isLongClickable)) {
                val parent = action.parent ?: break
                if (parent.packageName?.toString() != packageId) break
                action = parent
                steps += 1
            }
            val actionable = action.isClickable || action.isEditable || action.isCheckable || action.isLongClickable
            val rect = Rect()
            (if (actionable) action else node).getBoundsInScreen(rect)
            if (rect.width() <= 0 || rect.height() <= 0 || !rect.intersect(bounds)) continue
            val editable = ownEditable || action.isEditable
            fun gx(px: Int) = ((px - bounds.left) * 1000.0 / width).roundToInt().coerceIn(0, 999)
            fun gy(py: Int) = ((py - bounds.top) * 1000.0 / height).roundToInt().coerceIn(0, 999)
            val x1 = gx(rect.left).coerceIn(0, 998)
            val y1 = gy(rect.top).coerceIn(0, 998)
            val x2 = maxOf(x1 + 1, gx(rect.right)).coerceAtMost(999)
            val y2 = maxOf(y1 + 1, gy(rect.bottom)).coerceAtMost(999)
            val clickX = gx((rect.left + rect.right) / 2)
            val clickY = gy((rect.top + rect.bottom) / 2)
            val key = "$name|$x1|$y1|$x2|$y2"
            if (!seen.add(key)) continue
            val simple = node.className?.toString()?.substringAfterLast('.')?.ifBlank { "Control" } ?: "Control"
            found.add(Control(name, simple, editable, actionable, listOf(x1, y1, x2, y2), clickX, clickY))
        }
        if (needle.isNotEmpty()) {
            return found.sortedWith(
                compareByDescending<Control> { it.name.equals(query.trim(), ignoreCase = true) }
                    .thenByDescending { it.name.startsWith(query.trim(), ignoreCase = true) }
                    .thenByDescending { it.clickable },
            ).take(limit)
        }
        return found.take(limit)
    }

    fun findControl(target: String): Control? = controls(target, 16).firstOrNull { it.clickable }
}

// Match specific panel contents because System UI also owns confirmation dialogs.
private val systemPanelIds = listOf(
    "notification_stack_scroller", "qs_panel", "quick_settings_panel", "volume_panel_expand_view_contents",
)

private fun AccessibilityNodeInfo.isNavigationPanel(): Boolean {
    if (systemPanelIds.any { findAccessibilityNodeInfosByViewId("com.android.systemui:id/$it").isNotEmpty() }) {
        return true
    }
    // Compose exposes VolumePanel on a virtual node that Android's ID search can miss.
    // Look only near the root so unrelated dialogs never require a full tree walk.
    val pending = ArrayDeque<AccessibilityNodeInfo>()
    pending.add(this)
    var remaining = 24
    while (pending.isNotEmpty()) {
        val node = pending.removeFirst()
        if (node.viewIdResourceName == "com.android.systemui:id/VolumePanel") return true
        for (i in 0 until minOf(node.childCount, remaining)) {
            remaining--
            node.getChild(i)?.let(pending::addLast)
        }
    }
    return false
}
