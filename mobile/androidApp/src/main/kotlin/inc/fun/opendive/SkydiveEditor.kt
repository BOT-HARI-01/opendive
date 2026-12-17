package inc.`fun`.opendive

import android.os.Bundle
import android.os.SystemClock
import android.text.InputType
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import inc.`fun`.opendive.editor.EditorPolicy

/**
 * Commit one edit to the focused editor. Never use the clipboard or retry an
 * uncertain edit. Ported from joyride's SkydiveEditor.
 */
internal object SkydiveEditor {
    fun sensitive(type: Int): Boolean = EditorPolicy.sensitive(type)

    // A Tab may advance the form, but must never activate Send, Go, or Done.
    fun navigation(key: String?, options: Int): Int? {
        val action = options and EditorInfo.IME_MASK_ACTION
        return when (key?.lowercase()) {
            "tab" -> EditorInfo.IME_ACTION_NEXT.takeIf {
                action == it || options and EditorInfo.IME_FLAG_NAVIGATE_NEXT != 0
            }
            "enter", "return" -> action.takeIf {
                options and EditorInfo.IME_FLAG_NO_ENTER_ACTION == 0 &&
                    (it == EditorInfo.IME_ACTION_NEXT || it == EditorInfo.IME_ACTION_PREVIOUS)
            }
            else -> null
        }
    }

    fun apply(
        ax: SkydiveWindows,
        target: SkydiveWindows.Target,
        text: String?,
        key: String?,
        requireSelection: Boolean = false,
        afterDelete: Boolean = false,
    ): Boolean {
        if (text != null && (text.isEmpty() || text.length > 8192)) return false
        // dispatch() just rechecked the window and binding against the picture.
        // A keyboard-only editor can accept text and explicit field navigation.
        // There is no node to verify a selection or infer the destination of a tap.
        if (target.input != null) {
            if (requireSelection) return false
            val ime = ax.inputMethod ?: return false
            val connection = ime.currentInputConnection ?: return false
            if (text != null) {
                connection.commitText(text, 1, null)
            } else {
                val info = ime.currentInputEditorInfo ?: return false
                val action = navigation(key, info.imeOptions) ?: return false
                connection.performEditorAction(action)
            }
            return true
        }
        val node = ax.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        if (!node.refresh() || node.windowId != target.id || !node.isEnabled || !node.isFocused ||
            !node.isEditable || node.isPassword || sensitive(node.inputType)
        ) return false
        val ime = ax.inputMethod
        val info = ime?.currentInputEditorInfo
        if (info != null && (info.packageName != node.packageName?.toString() || sensitive(info.inputType))) return false
        val connection = if (info != null && ime.currentInputStarted) ime.currentInputConnection else null
        val existing = if (node.isShowingHintText) "" else node.text?.toString().orEmpty()
        val start = minOf(node.textSelectionStart, node.textSelectionEnd)
        val end = maxOf(node.textSelectionStart, node.textSelectionEnd)
        if (requireSelection) {
            if (afterDelete) {
                if (existing.isNotEmpty()) return false
            } else if (existing.isEmpty() || start != 0 || end != existing.length) {
                return false
            }
        }
        if (text != null) {
            if (connection != null) {
                connection.commitText(text, 1, null)
                return true
            }
            // Editors without an IME can still implement ACTION_SET_TEXT. Never
            // replace unknown or truncated content when selection isn't available.
            if (start < 0 || end > existing.length || (node.text == null && end != 0)) return false
            val result = existing.replaceRange(start, end, text)
            val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, result)
            })
            if (ok && end < existing.length) {
                node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start + text.length)
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, start + text.length)
                })
            }
            return ok
        }
        if (key == "ctrl+a") {
            if (existing.isEmpty()) return false
            if (connection != null) {
                connection.performContextMenuAction(android.R.id.selectAll)
                return true
            }
            return node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, existing.length)
            })
        }
        if (connection == null || info == null) return false
        if (key != null && key.equals("tab", ignoreCase = true)) {
            val action = navigation(key, info.imeOptions) ?: return false
            connection.performEditorAction(action)
            return true
        }
        if (key.isNullOrEmpty()) return false
        val name = key.substringAfterLast('+').lowercase()
        val code = when (name) {
            "backspace" -> KeyEvent.KEYCODE_DEL
            "delete" -> KeyEvent.KEYCODE_FORWARD_DEL
            "left" -> KeyEvent.KEYCODE_DPAD_LEFT
            "right" -> KeyEvent.KEYCODE_DPAD_RIGHT
            "up" -> KeyEvent.KEYCODE_DPAD_UP
            "down" -> KeyEvent.KEYCODE_DPAD_DOWN
            "home" -> KeyEvent.KEYCODE_MOVE_HOME
            "end" -> KeyEvent.KEYCODE_MOVE_END
            "enter", "return" -> {
                val action = info.imeOptions and EditorInfo.IME_MASK_ACTION
                if (action in EditorInfo.IME_ACTION_GO..EditorInfo.IME_ACTION_PREVIOUS) {
                    connection.performEditorAction(action)
                    return true
                }
                KeyEvent.KEYCODE_ENTER
            }
            else -> null
        }
        val meta = (if ("ctrl+" in key) KeyEvent.META_CTRL_ON else 0) or
            (if ("shift+" in key) KeyEvent.META_SHIFT_ON else 0) or
            (if ("alt+" in key) KeyEvent.META_ALT_ON else 0)
        val letter = name.length == 1 && name[0] in 'a'..'z'
        val digit = name.length == 1 && name[0] in '0'..'9'
        if (code == null) {
            if (!letter && !digit) return false
            if (meta == 0) {
                connection.commitText(name, 1, null)
                return true
            }
        }
        val keyCode = code ?: if (letter) {
            KeyEvent.KEYCODE_A + (name[0] - 'a')
        } else {
            KeyEvent.KEYCODE_0 + (name[0] - '0')
        }
        val now = SystemClock.uptimeMillis()
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            connection.sendKeyEvent(KeyEvent(now, now, action, keyCode, 0, meta))
        }
        return true
    }

    @Suppress("unused")
    private fun mask(inputType: Int) = inputType and (InputType.TYPE_MASK_CLASS or InputType.TYPE_MASK_VARIATION)
}
