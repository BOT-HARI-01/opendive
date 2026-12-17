package inc.`fun`.opendive.live

import kotlin.math.roundToInt

/**
 * One executable line from a live model's `act` tool call.
 * Coordinates use the desktop 0..1000 grid over the full screen.
 */
sealed interface LiveLine {
    val raw: String

    data class Move(val x: Int, val y: Int, override val raw: String) : LiveLine
    data class Tap(
        val x: Int,
        val y: Int,
        val right: Boolean = false,
        val count: Int = 1,
        override val raw: String,
    ) : LiveLine
    data class TapTarget(
        val name: String,
        val right: Boolean = false,
        val count: Int = 1,
        override val raw: String,
    ) : LiveLine
    data class Drag(val x1: Int, val y1: Int, val x2: Int, val y2: Int, override val raw: String) : LiveLine
    data class Scroll(val x: Int, val y: Int, val dx: Int, val dy: Int, override val raw: String) : LiveLine
    data class Type(val text: String, override val raw: String) : LiveLine
    data class Press(val keys: List<String>, override val raw: String) : LiveLine
    data class Wait(val ms: Int, override val raw: String) : LiveLine
    data class Say(val text: String, override val raw: String) : LiveLine
}

data class ParsedLiveLines(val lines: List<LiveLine>, val rejected: List<String>)

/**
 * Line grammar adapted from the desktop live lane. Mobile keeps visible
 * touch and keyboard actions only: launch/open lines are rejected so the model
 * uses the launcher UI instead of starting apps in the background.
 */
object LiveCommands {
    private const val MAX_TEXT = 8192
    private const val MAX_WAIT_MS = 10_000

    fun parse(lines: List<String>): ParsedLiveLines {
        val parsed = mutableListOf<LiveLine>()
        val rejected = mutableListOf<String>()
        if (lines.size > 64) {
            rejected.add("Too many lines")
            return ParsedLiveLines(emptyList(), rejected)
        }
        for (line in lines) {
            if (line.length > MAX_TEXT) {
                rejected.add(line.take(80))
                continue
            }
            val command = parseLine(line)
            if (command != null) parsed.add(command)
            else if (line.isNotBlank()) rejected.add(line.trim())
        }
        return ParsedLiveLines(parsed, rejected)
    }

    private fun clean(line: String): String = line
        .replace('\u201c', '"')
        .replace('\u201d', '"')
        .replace('\u2018', '\'')
        .replace('\u2019', '\'')
        .trim()
        .replace(Regex("^(?:[-*\\u2022>]+\\s*|\\d+[.)]\\s+|`+)"), "")
        .replace(Regex("`+$"), "")
        .trim()

    private fun unquote(value: String): String {
        val s = value.trim()
        if (s.length >= 2 && s.first() == s.last() && (s.first() == '"' || s.first() == '\'')) {
            val inner = s.substring(1, s.length - 1)
            val out = StringBuilder(inner.length)
            var i = 0
            while (i < inner.length) {
                val c = inner[i]
                if (c == '\\' && i + 1 < inner.length) {
                    when (val next = inner[i + 1]) {
                        'n' -> out.append('\n')
                        't' -> out.append('\t')
                        '"' -> out.append('"')
                        '\'' -> out.append('\'')
                        '\\' -> out.append('\\')
                        else -> {
                            out.append(c)
                            out.append(next)
                        }
                    }
                    i += 2
                } else {
                    out.append(c)
                    i += 1
                }
            }
            return out.toString()
        }
        return s
    }

    private fun tokens(rest: String): List<String> =
        rest.split(Regex("[\\s,]+")).filter { it.isNotEmpty() }

    private fun nums(parts: List<String>, count: Int): List<Int>? {
        if (parts.size < count) return null
        val out = ArrayList<Int>(count)
        for (i in 0 until count) {
            val value = parts[i].toDoubleOrNull() ?: return null
            if (!value.isFinite()) return null
            out.add(value.roundToInt())
        }
        return out
    }

    private fun inGrid(x: Int, y: Int) = x in 0..1000 && y in 0..1000

    private fun parseLine(input: String): LiveLine? {
        val raw = clean(input)
        if (raw.isEmpty() || raw.startsWith("#") || raw.startsWith("//")) return null
        val match = Regex("^([A-Za-z_]+)\\b([\\s\\S]*)$").find(raw) ?: return null
        val verb = match.groupValues[1].lowercase()
        var rest = match.groupValues[2].trim()
        if (rest.startsWith(":")) rest = rest.substring(1).trim()
        val quoted = rest.length >= 2 && rest.first() == rest.last() && (rest.first() == '"' || rest.first() == '\'')

        when (verb) {
            "move", "double", "doubleclick" -> {
                val v = nums(tokens(rest), 2) ?: return null
                if (!inGrid(v[0], v[1])) return null
                return if (verb == "move") {
                    LiveLine.Move(v[0], v[1], raw)
                } else {
                    LiveLine.Tap(v[0], v[1], count = 2, raw = raw)
                }
            }
            "click", "rightclick", "right_click" -> {
                if (rest.startsWith("@")) {
                    var body = rest.substring(1).trim()
                    // Drop optional desktop window/control pin tokens.
                    repeat(2) {
                        val pin = Regex("\\s+(?:window|control)=(\"[^\"]*\"|'[^']*'|\\S+)\\s*$").find(body) ?: return@repeat
                        body = body.substring(0, pin.range.first).trim()
                    }
                    val target = unquote(body)
                    if (target.isEmpty()) return null
                    return LiveLine.TapTarget(
                        name = target,
                        right = verb != "click",
                        count = 1,
                        raw = raw,
                    )
                }
                val parts = tokens(rest)
                val box = parts.firstOrNull()?.equals("box", ignoreCase = true) == true ||
                    parts.firstOrNull()?.equals("rect", ignoreCase = true) == true ||
                    parts.firstOrNull()?.equals("bounds", ignoreCase = true) == true
                val coords: List<Int>
                val tail: List<String>
                if (box) {
                    val b = nums(parts.drop(1), 4) ?: return null
                    if (!inGrid(b[0], b[1]) || !inGrid(b[2], b[3])) return null
                    val x1 = minOf(b[0], b[2])
                    val x2 = maxOf(b[0], b[2])
                    val y1 = minOf(b[1], b[3])
                    val y2 = maxOf(b[1], b[3])
                    if (x2 - x1 < 2 || y2 - y1 < 2) return null
                    coords = listOf((x1 + x2) / 2, (y1 + y2) / 2)
                    tail = parts.drop(5)
                } else {
                    coords = nums(parts, 2) ?: return null
                    tail = parts.drop(2)
                }
                if (!inGrid(coords[0], coords[1])) return null
                var right = verb != "click"
                var count = 1
                for (t in tail) {
                    val lower = t.lowercase()
                    when {
                        lower == "left" || lower == "right" || lower == "middle" -> right = lower == "right"
                        Regex("^x[1-3]$").matches(lower) -> count = lower[1].digitToInt()
                        else -> return null
                    }
                }
                return LiveLine.Tap(coords[0], coords[1], right = right, count = count, raw = raw)
            }
            "drag" -> {
                val v = nums(tokens(rest), 4) ?: return null
                if (!inGrid(v[0], v[1]) || !inGrid(v[2], v[3])) return null
                return LiveLine.Drag(v[0], v[1], v[2], v[3], raw)
            }
            "scroll" -> {
                val parts = tokens(rest).map { it.lowercase() }
                if (parts.isEmpty()) return null
                if (parts[0] in setOf("up", "down", "left", "right")) {
                    val direction = parts[0]
                    val numeric = parts.drop(1).firstNotNullOfOrNull { it.toIntOrNull() }
                    val ticks = (numeric ?: 5).coerceIn(1, 25)
                    val dx = when (direction) {
                        "right" -> ticks
                        "left" -> -ticks
                        else -> 0
                    }
                    val dy = when (direction) {
                        "down" -> ticks
                        "up" -> -ticks
                        else -> 0
                    }
                    return LiveLine.Scroll(500, 500, dx, dy, raw)
                }
                val v = nums(parts, 4) ?: return null
                if (!inGrid(v[0], v[1])) return null
                if (v[2] == 0 && v[3] == 0) return null
                return LiveLine.Scroll(v[0], v[1], v[2], v[3], raw)
            }
            "type", "write" -> {
                val text = if (quoted) unquote(rest) else rest
                if (text.isEmpty() || text.length > MAX_TEXT) return null
                return LiveLine.Type(text, raw)
            }
            "press", "key" -> {
                val joined = rest.replace(Regex("\\s+"), "")
                if (joined.isEmpty()) return null
                val keys = joined.split('+').map { it.trim() }.filter { it.isNotEmpty() }
                if (keys.isEmpty()) return null
                return LiveLine.Press(keys, raw)
            }
            "wait", "sleep" -> {
                val value = rest.removeSuffix("ms").removeSuffix("MS").trim()
                val ms = nums(tokens(value), 1)?.first() ?: return null
                if (ms < 0) return null
                return LiveLine.Wait(ms.coerceAtMost(MAX_WAIT_MS), raw)
            }
            "say" -> {
                val text = unquote(rest)
                if (text.isEmpty() || text.length > 500) return null
                return LiveLine.Say(text, raw)
            }
            else -> return null
        }
    }
}
