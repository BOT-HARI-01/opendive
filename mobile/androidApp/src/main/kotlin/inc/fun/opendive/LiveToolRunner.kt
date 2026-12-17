package inc.`fun`.opendive

import android.content.Intent
import android.os.SystemClock
import android.util.Log
import inc.`fun`.opendive.commands.Axis
import inc.`fun`.opendive.commands.WireCommand
import inc.`fun`.opendive.live.LiveCommands
import inc.`fun`.opendive.live.LiveLine
import inc.`fun`.opendive.model.CommandStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * Executes live tool calls for one session. Commands use the same 0..1000
 * grid, accessibility targeting and executor as the rest of the app, and
 * every result carries the freshest screen frame available.
 */
internal class LiveToolRunner(
    private val session: LiveSession,
    private val owner: SkydiveForeground,
) {
    private data class Cached(val output: String, val frame: ByteArray?)
    private data class LineResult(val ok: Boolean, val error: String? = null)
    private data class ControlFact(val name: String, val role: String)
    private class LastRun(
        val at: Long,
        val ok: Boolean,
        val type: String,
        val mutating: Boolean,
        val beforeThumb: GrayThumb?,
        val controlsBefore: List<ControlFact>?,
    ) {
        var changed = false
        var checked = false
        var checkChanged = false
        var checkAdded = 0
        var checkRemoved = 0
        var added: List<String> = emptyList()
        var removed: List<String> = emptyList()
    }

    private val cache = object : LinkedHashMap<String, Cached>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Cached>?) = size > 64
    }
    private val inFlight = HashSet<String>()
    private val commandSequence = java.util.concurrent.atomic.AtomicLong(0)
    private var lastRun: LastRun? = null
    private var lastMutating: LastRun? = null

    suspend fun handle(call: LiveToolCall, backend: LiveBackend) {
        val started = SystemClock.uptimeMillis()
        val key = "${call.name}:${call.id}"
        // Only tools that can change the screen need a fresh frame attached;
        // say/apps/find leave the screen as it was and sending another image
        // makes the provider re-ingest a full screenshot for no benefit.
        val attachFrame = call.name == "act" || call.name == "check"
        cache[key]?.let { cached ->
            backend.sendToolResult(
                call.id,
                call.name,
                cached.output,
                if (attachFrame) cached.frame else null,
            )
            session.noteToolResultSent()
            Log.i("Opendive", "Live tool ${call.name} cached in ${SystemClock.uptimeMillis() - started} ms")
            return
        }
        if (!inFlight.add(key)) return
        var output = ""
        var frame: LiveFrame? = null
        try {
            when (call.name) {
                "act" -> {
                    val result = runAct(call.args)
                    output = result.first
                    frame = result.second
                }
                "say" -> output = runSay(call.args)
                "find" -> output = runFind(call.args)
                "check" -> {
                    val result = runCheck(call.args)
                    output = result.first
                    frame = result.second
                }
                "apps" -> output = runApps(call.args)
                else -> output = "Unknown tool ${call.name}"
            }
            if (attachFrame && frame == null) frame = session.latestFrame()
            backend.sendToolResult(call.id, call.name, output, if (attachFrame) frame?.jpeg else null)
            session.noteToolResultSent()
            cache[key] = Cached(output, if (attachFrame) frame?.jpeg else null)
            Log.i(
                "Opendive",
                "Live tool ${call.name} done in ${SystemClock.uptimeMillis() - started} ms (out=${output.length}, frame=${if (attachFrame) frame?.jpeg?.size ?: 0 else 0})",
            )
        } catch (cancelled: CancellationException) {
            val answer =
                "cancelled: the live session changed or the call was interrupted; the action may not have completed. Check the fresh screen before retrying."
            cache[key] = Cached(answer, null)
            // Resolve the outstanding call even when cancelled mid-flight so the
            // model does not wait on an answer that will never arrive.
            runCatching {
                backend.sendToolResult(
                    call.id,
                    call.name,
                    answer,
                    if (attachFrame) session.latestFrame()?.jpeg else null,
                )
            }
            Log.i("Opendive", "Live tool ${call.name} cancelled after ${SystemClock.uptimeMillis() - started} ms")
            throw cancelled
        } finally {
            inFlight.remove(key)
        }
    }

    private suspend fun runAct(args: JSONObject): Pair<String, LiveFrame?> {
        val parsed = LiveCommands.parse(argLines(args))
        if (parsed.lines.isEmpty()) {
            val text = if (parsed.rejected.isNotEmpty()) {
                "Rejected lines: ${parsed.rejected.joinToString(" | ")}"
            } else {
                "No executable lines."
            }
            return text to session.latestFrame()
        }
        val notes = ArrayList<String>()
        if (parsed.rejected.isNotEmpty()) {
            notes.add("Rejected lines: ${parsed.rejected.joinToString(" | ")}")
        }
        val execStarted = SystemClock.uptimeMillis()
        val beforeFrame = session.latestFrame()
        val beforeThumb = beforeFrame?.thumb
        var actionStarted = false
        var controlsBefore: List<ControlFact>? = null
        var anyWork = false
        var failed = false
        var mutatingLine: LiveLine? = null
        val actionKinds = ArrayList<String>()
        for (line in parsed.lines) {
            when (line) {
                is LiveLine.Say -> {
                    val decision = doneClaim(line.text)
                    if (decision.first) owner.label(line.text.take(500))
                    notes.add("say: ${if (decision.first) line.text else decision.second}")
                }
                is LiveLine.Wait -> {
                    anyWork = true
                    delay(line.ms.toLong())
                }
                else -> {
                    anyWork = true
                    if (!actionStarted) {
                        actionStarted = true
                        controlsBefore = controlFacts(owner.controls("", 12))
                    }
                    actionKind(line)?.let { actionKinds.add(it) }
                    if (isMutating(line)) mutatingLine = line
                    val result = runLine(line)
                    if (result.ok) {
                        notes.add("${line.raw}: ok")
                    } else {
                        failed = true
                        notes.add("${line.raw}: failed ${result.error ?: "error"}")
                    }
                    delay(if (line is LiveLine.Type || line is LiveLine.Press) 16 else 50)
                }
            }
        }
        var fresh = session.latestFrame()
        var frameChanged = false
        var addedNames: List<String> = emptyList()
        var removedNames: List<String> = emptyList()
        if (anyWork) {
            val launchesWindow = parsed.lines.any {
                it is LiveLine.Press && it.raw.lowercase().contains("spotlight")
            }
            val settleStarted = SystemClock.uptimeMillis()
            val (after, settledChanged) = session.waitForSettledFrame(
                beforeFrame,
                if (launchesWindow) LIVE_SETTLE_LAUNCH else LIVE_SETTLE_NORMAL,
            )
            val waitMs = SystemClock.uptimeMillis() - settleStarted
            val settledFrame = after ?: session.latestFrame()
            val freshArrived = beforeFrame == null || (settledFrame != null && settledFrame.stamp > beforeFrame.stamp)
            val afterThumb = settledFrame?.thumb
            val diff = ScreenDiff.diff(beforeThumb, afterThumb)
            frameChanged = settledChanged || diff?.changed == true
            val pointerAction = actionKinds.any {
                it == "move" || it == "click" || it == "drag" || it == "scroll" || it == "type" || it == "key"
            }
            val scrollOnly = actionKinds.isNotEmpty() && actionKinds.all { it == "scroll" }
            val afterFacts = if (actionStarted) controlFacts(owner.controls("", 12)) else emptyList()
            val beforeFacts = controlsBefore
            val (addedCtl, removedCtl) = if (beforeFacts != null) controlDiff(beforeFacts, afterFacts) else emptyList<String>() to emptyList()
            addedNames = addedCtl
            removedNames = removedCtl
            val now = SystemClock.uptimeMillis()
            val kind = when {
                mutatingLine != null -> actionKind(mutatingLine) ?: "click"
                actionKinds.isNotEmpty() -> actionKinds.last()
                else -> "wait"
            }
            val run = LastRun(now, !failed, kind, mutatingLine != null, beforeThumb, beforeFacts).apply {
                changed = frameChanged
                added = addedCtl
                removed = removedCtl
            }
            lastRun = run
            if (mutatingLine != null) lastMutating = run
            if (pointerAction && !frameChanged) {
                notes.add(
                    when {
                        scrollOnly ->
                            "Note: the page did not visibly move. Move the pointer over the scrollable content with scroll x y 0 dy, or check whether the page is already at the top or bottom."
                        actionKinds.all { it == "key" || it == "type" || it == "move" } ->
                            "Note: no visible screen change. The key or text may not have altered a field; inspect the fresh frame before retrying."
                        else ->
                            "Note: no visible change yet. If the screen is still loading, wait for the next frame. Otherwise the click likely hit an edge or missed: locate the target on the fresh frame and retry at its center with click box x1 y1 x2 y2."
                    },
                )
            }
            if (actionStarted) {
                val fact = buildString {
                    append("Screen check by act: screenChanged=").append(frameChanged)
                    append(", controlsAdded=").append(if (addedNames.isEmpty()) "none" else addedNames.joinToString(","))
                    append(", controlsRemoved=").append(if (removedNames.isEmpty()) "none" else removedNames.joinToString(","))
                    if (mutatingLine != null) {
                        if (frameChanged || addedNames.isNotEmpty() || removedNames.isNotEmpty()) {
                            append(". Visible change confirmed; no check call is needed for this action.")
                        } else {
                            append(". No visible change confirmed yet; inspect the fresh frame and retry or call check(question) before claiming success.")
                        }
                    }
                }
                notes.add(fact)
            }
            Log.i(
                "Opendive",
                "Live act lines=${parsed.lines.size} exec=${settleStarted - execStarted}ms wait=${waitMs}ms fresh=$freshArrived changed=$frameChanged kinds=${actionKinds.joinToString(",")}",
            )
            fresh = settledFrame
        }
        val output = notes.joinToString("; ").ifEmpty { "Executed" }
        return output to fresh
    }

    private suspend fun runLine(line: LiveLine): LineResult {
        return when (line) {
            is LiveLine.Move -> exec(move(line.x, line.y))
            is LiveLine.Tap -> tapAt(line.x, line.y, line.right, line.count)
            is LiveLine.TapTarget -> {
                val control = owner.findControl(line.name)
                if (control == null) {
                    LineResult(false, "no accessible control matched \"${line.name}\"; inspect the fresh frame or use find")
                } else {
                    tapAt(control.clickX, control.clickY, line.right, line.count)
                }
            }
            is LiveLine.Drag -> drag(line.x1, line.y1, line.x2, line.y2)
            is LiveLine.Scroll -> {
                val moved = exec(move(line.x, line.y))
                if (!moved.ok) {
                    moved
                } else {
                    val dx = tickUnits(line.dx)
                    val dy = tickUnits(line.dy)
                    if (dx == 0 && dy == 0) LineResult(false, "scroll distance is zero") else exec(
                        WireCommand("computer.scroll", dx = dx, dy = dy),
                    )
                }
            }
            is LiveLine.Type -> exec(WireCommand("computer.text", text = line.text))
            is LiveLine.Press -> exec(
                WireCommand("computer.press", key = line.keys.joinToString("+") { it.trim().lowercase() }),
            )
            is LiveLine.Wait -> {
                delay(line.ms.toLong())
                LineResult(true)
            }
            is LiveLine.Say -> {
                owner.label(line.text)
                LineResult(true)
            }
        }
    }

    private suspend fun tapAt(x: Int, y: Int, right: Boolean, count: Int): LineResult {
        val moved = exec(move(x, y))
        if (!moved.ok) return moved
        repeat(count.coerceIn(1, 3)) { index ->
            val click = exec(WireCommand("computer.click", button = if (right) "right" else "left"))
            if (!click.ok) return click
            if (index + 1 < count) delay(40)
        }
        return LineResult(true)
    }

    private suspend fun drag(x1: Int, y1: Int, x2: Int, y2: Int): LineResult {
        val moved = exec(move(x1, y1))
        if (!moved.ok) return moved
        val down = exec(WireCommand("computer.drag", button = "left"))
        if (!down.ok) return down
        var result = LineResult(true)
        try {
            result = exec(move(x2, y2))
        } finally {
            val released = exec(WireCommand("computer.release"))
            if (result.ok && !released.ok) result = released
        }
        return result
    }

    private suspend fun exec(command: WireCommand): LineResult {
        val result = owner.runCommand(command, "live_${commandSequence.incrementAndGet()}")
        return if (result.status == CommandStatus.SUCCEEDED) {
            LineResult(true)
        } else {
            LineResult(false, result.code ?: "error")
        }
    }

    private fun move(x: Int, y: Int) = WireCommand(
        "computer.move",
        x = Axis(absolute = x.coerceIn(0, 999)),
        y = Axis(absolute = y.coerceIn(0, 999)),
    )

    private fun tickUnits(ticks: Int): Int = ticks.coerceIn(-15, 15) * 30

    private fun actionKind(line: LiveLine): String? = when (line) {
        is LiveLine.Move -> "move"
        is LiveLine.Tap, is LiveLine.TapTarget -> "click"
        is LiveLine.Drag -> "drag"
        is LiveLine.Scroll -> "scroll"
        is LiveLine.Type -> "type"
        is LiveLine.Press -> "key"
        is LiveLine.Wait, is LiveLine.Say -> null
    }

    private fun isMutating(line: LiveLine): Boolean = when (line) {
        is LiveLine.Tap, is LiveLine.TapTarget, is LiveLine.Drag, is LiveLine.Type, is LiveLine.Press -> true
        else -> false
    }

    private fun argLines(args: JSONObject): List<String> {
        fun items(array: JSONArray): List<String> =
            (0 until array.length()).mapNotNull { array.opt(it)?.toString() }
        return when (val value = args.opt("lines")) {
            is JSONArray -> items(value)
            is String -> {
                val trimmed = value.trim()
                val array = if (trimmed.startsWith("[")) runCatching { JSONArray(trimmed) }.getOrNull() else null
                if (array != null) items(array) else trimmed.split('\n').map { it.trim() }.filter { it.isNotEmpty() }
            }
            else -> emptyList()
        }
    }

    private fun runSay(args: JSONObject): String {
        val text = args.optString("text").trim()
        if (text.isEmpty()) return "No message text."
        val decision = doneClaim(text)
        if (decision.first) owner.label(text.take(500))
        return decision.second
    }

    /** Refuse unverified success claims; honest failure or neutral notes stay allowed. */
    private fun doneClaim(claim: String): Pair<Boolean, String> {
        val kind = classifyClaim(claim)
        val last = lastMutating
        if (last == null) return true to "Shown"
        val evidence = last.changed || last.checkChanged || last.checkAdded > 0 || last.checkRemoved > 0
        if (kind == "failure") {
            return if (evidence) {
                true to "Shown"
            } else {
                true to "Shown with warning: the last action produced no visible change and check has not confirmed it."
            }
        }
        if (kind == "success") {
            if (!last.ok && !evidence) {
                return false to "Not verified: the last action failed and no visible change or accessible-control change was observed. Do not claim success. Call check(question) or report the failure honestly."
            }
            if (!last.checked && !evidence) {
                return false to "Not verified: the last mutating action produced no visible change and check has not been called since it ran. Call check(question) first, then report the true result; do not claim success yet."
            }
            if (!evidence) {
                return false to "Not verified: check reports no visible change (changed=false) and no accessible controls changed. Do not claim success; report what you observed or try another approach."
            }
            return true to "Shown"
        }
        if (!evidence && !last.checked && last.ok) {
            return true to "Shown with warning: the last action produced no visible change and check has not been called. Call check(question) before claiming the task is done."
        }
        return true to "Shown"
    }

    private fun runFind(args: JSONObject): String {
        val target = (args.optString("target").ifBlank { args.optString("query") }).trim()
        if (target.isEmpty()) return "find needs a target description."
        val matches = owner.controls(target, 6)
        if (matches.isEmpty()) {
            val available = owner.controls("", 8).map { it.name }.distinct().take(8)
            val suffix = if (available.isNotEmpty()) " Visible controls: ${available.joinToString(", ")}." else ""
            return "No accessible control matched \"$target\" in the active window.$suffix Use click box on the visible frame instead."
        }
        val array = JSONArray()
        for (match in matches) array.put(controlJson(match))
        return "$array\nClick the box with click box x1 y1 x2 y2 (or click_x click_y), or use click @\"${matches.first().name}\" after confirming on the current frame."
    }

    private suspend fun runCheck(args: JSONObject): Pair<String, LiveFrame?> {
        val question = args.optString("question").trim()
        val checkStarted = SystemClock.uptimeMillis()
        // act already waited for a settled frame and the model roundtrip adds
        // time, so the newest captured frame is current; no extra wait needed.
        val after = session.latestFrame()
        val beforeRun = lastRun
        val beforeThumb = beforeRun?.beforeThumb
        val afterThumb = after?.thumb
        val diff = ScreenDiff.diff(beforeThumb, afterThumb)
        val changed = diff?.changed == true
        val controlsAfterList = owner.controls("", 12)
        val controlsAfter = controlFacts(controlsAfterList)
        val beforeControls = beforeRun?.controlsBefore
        val (added, removed) = if (beforeControls != null) {
            controlDiff(beforeControls, controlsAfter)
        } else {
            emptyList<String>() to emptyList()
        }
        val now = SystemClock.uptimeMillis()
        val since = beforeRun?.let { (now - it.at).coerceAtLeast(0L) }
        val active = beforeRun?.takeIf { it.mutating }
        val verdict = when {
            active == null -> "no-action"
            !active.ok && !changed -> "action-failed"
            changed -> "changed"
            added.isNotEmpty() -> "controls-added"
            removed.isNotEmpty() -> "controls-removed"
            else -> "unchanged"
        }
        if (active != null) {
            active.checked = true
            active.checkChanged = changed
            active.checkAdded = added.size
            active.checkRemoved = removed.size
        }
        val facts = ArrayList<String>()
        facts.add(
            if (active != null) {
                "Last mutating action: ${active.type}, ${if (active.ok) "reported ok" else "failed"}."
            } else {
                "No mutating action has run yet."
            },
        )
        if (diff != null) {
            facts.add(
                if (diff.sizeChanged) {
                    "Frame size changed between captures."
                } else {
                    "Frame ${if (changed) "changed" else "unchanged"} (mean ${"%.3f".format(diff.mean)}, fraction ${"%.4f".format(diff.fraction)})."
                },
            )
        } else {
            facts.add("Frame comparison unavailable (missing pre-action or post-action thumbnail).")
        }
        if (beforeControls != null) {
            val delta = controlsAfter.size - beforeControls.size
            val sign = if (delta > 0) "+$delta" else delta.toString()
            val details = ArrayList<String>()
            if (added.isNotEmpty()) details.add("added: ${added.joinToString(", ")}")
            if (removed.isNotEmpty()) details.add("removed: ${removed.joinToString(", ")}")
            val extra = if (details.isNotEmpty()) "; ${details.joinToString("; ")}" else ""
            facts.add("Accessible controls ${beforeControls.size} before, ${controlsAfter.size} after ($sign)$extra.")
        } else {
            facts.add("Accessible controls visible now: ${controlsAfter.size}.")
        }
        facts.add(if (active != null) "check() ran after the last action." else "check() has no mutating action to verify.")
        facts.add(
            when {
                since == null -> "since action unknown"
                since < 1000 -> "$since ms since the last action"
                else -> "${"%.1f".format(since / 1000.0)} s since the last action"
            },
        )
        val payload = JSONObject()
            .put("changed", changed)
            .put("sinceActionMs", since ?: JSONObject.NULL)
            .put("controls", controlsArray(controlsAfterList))
            .put("verdict", verdict)
            .put("facts", stringArray(facts))
            .put(
                "controlsChanged",
                JSONObject()
                    .put("added", stringArray(added))
                    .put("removed", stringArray(removed)),
            )
        if (diff != null && !diff.sizeChanged) {
            val diffJson = JSONObject()
                .put("mean", (diff.mean * 1000).roundToInt() / 1000.0)
                .put("fraction", (diff.fraction * 10000).roundToInt() / 10000.0)
            diff.box?.let { box ->
                diffJson.put(
                    "box",
                    JSONObject().put("x", box[0]).put("y", box[1]).put("w", box[2]).put("h", box[3]),
                )
            }
            payload.put("diff", diffJson)
        }
        if (question.isNotEmpty()) {
            payload.put("question", question)
            if (questionIsSimpleDiff(question)) {
                payload.put("answer", if (changed) "yes" else "no")
            }
        }
        val output = "$payload\nFacts: ${facts.joinToString(" ")}\nVerify the claim from these facts and the fresh frame attached. Do not claim success unless changed is true or the visible controls and frame confirm it."
        Log.i("Opendive", "Live check wait=${SystemClock.uptimeMillis() - checkStarted}ms changed=$changed verdict=$verdict controls=${controlsAfter.size}")
        return output to after
    }

    private fun runApps(args: JSONObject): String {
        val query = args.optString("query").trim()
        val tokens = query.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        val running = owner.runningPackages()
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val resolved = runCatching { owner.packageManager.queryIntentActivities(intent, 0) }.getOrDefault(emptyList())
        val seen = HashSet<String>()
        val apps = ArrayList<Triple<String, String, Boolean>>()
        for (info in resolved) {
            val activity = info.activityInfo ?: continue
            val id = activity.packageName ?: continue
            val name = runCatching { activity.loadLabel(owner.packageManager).toString().trim() }.getOrDefault("")
            if (name.isEmpty() || id.isEmpty()) continue
            if (!seen.add("$id|$name")) continue
            if (tokens.isNotEmpty()) {
                val hay = "$name $id".lowercase()
                if (!tokens.all { hay.contains(it) }) continue
            }
            apps.add(Triple(name, id, id in running))
        }
        if (apps.isEmpty()) return "No installed application matched that query."
        apps.sortWith(
            compareByDescending<Triple<String, String, Boolean>> { it.third }
                .thenBy { it.first.lowercase() },
        )
        val array = JSONArray()
        for ((name, id, isRunning) in apps.take(20)) {
            array.put(JSONObject().put("name", name).put("id", id).put("running", isRunning))
        }
        var output = array.toString()
        val open = apps.filter { it.third }.map { it.first }.distinct().take(8)
        if (open.isNotEmpty()) {
            output += "\nAlready running: ${open.joinToString(", ")}. Bring an existing app to the front by tapping its icon on Home or in the launcher instead of opening another copy."
        }
        return output
    }

    private fun controlJson(control: SkydiveWindows.Control): JSONObject {
        val payload = JSONObject()
            .put("name", control.name)
            .put("role", control.role)
            .put("editable", control.editable)
            .put("clickable", control.clickable)
            .put("click_x", control.clickX)
            .put("click_y", control.clickY)
        payload.put("box", intArray(control.box))
        return payload
    }

    private fun controlsArray(controls: List<SkydiveWindows.Control>): JSONArray {
        val array = JSONArray()
        for (control in controls) array.put(controlJson(control))
        return array
    }

    private fun controlFacts(controls: List<SkydiveWindows.Control>): List<ControlFact> =
        controls.map { ControlFact(it.name, it.role) }

    private fun controlKey(fact: ControlFact): String = "${fact.name.trim().lowercase()}|${fact.role}"

    private fun controlDiff(before: List<ControlFact>, after: List<ControlFact>): Pair<List<String>, List<String>> {
        val beforeKeys = before.map { controlKey(it) }.toSet()
        val afterKeys = after.map { controlKey(it) }.toSet()
        val added = after.filter { controlKey(it) !in beforeKeys }.map { it.name }.distinct().take(8)
        val removed = before.filter { controlKey(it) !in afterKeys }.map { it.name }.distinct().take(8)
        return added to removed
    }

    private fun questionIsSimpleDiff(question: String): Boolean {
        val clean = question.trim()
        if (clean.isEmpty()) return true
        if (clean.length > 70) return false
        return SIMPLE_DIFF.containsMatchIn(clean)
    }

    private fun stringArray(values: List<String>): JSONArray {
        val array = JSONArray()
        for (value in values) array.put(value)
        return array
    }

    private fun intArray(values: List<Int>): JSONArray {
        val array = JSONArray()
        for (value in values) array.put(value)
        return array
    }

    private fun classifyClaim(text: String): String {
        val clean = text.replace(Regex("\\s+"), " ").trim()
        if (clean.isEmpty()) return "neutral"
        if (FAILURE_CLAIM.containsMatchIn(clean)) return "failure"
        if (SUCCESS_CLAIM.containsMatchIn(clean)) return "success"
        return "neutral"
    }

    private companion object {
        val SIMPLE_DIFF = Regex(
            "^(?:did|has|was)\\b.*\\b(?:change|changed|work|worked|update|updated)\\b|did anything change|anything changed|screen changed|did the (?:click|action) work",
            RegexOption.IGNORE_CASE,
        )
        val FAILURE_CLAIM = Regex(
            "\\b(failed|error|could not|couldn't|did not|didn't|cannot|can't|unable|not found|nothing changed|no visible change|denied|blocked|impossible|not possible|didn't work|did not work|no effect)\\b",
            RegexOption.IGNORE_CASE,
        )
        val SUCCESS_CLAIM = Regex(
            "\\b(done|sent|submitted|deleted|removed|posted|published|tweeted|purchased|bought|paid|saved|updated|changed|opened|closed|completed|finished|success|succeeded|added|created|confirmed|unsubscribed|archived|reset|erased|scheduled|booked|transferred|installed)\\b",
            RegexOption.IGNORE_CASE,
        )
    }
}
