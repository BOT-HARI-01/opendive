package inc.`fun`.opendive.commands

import inc.`fun`.opendive.model.FrameSize
import inc.`fun`.opendive.model.Point

/** Thrown when a command cannot be decoded without uncertainty about the device. */
class InvalidCommand(message: String) : Exception(message)

/** A decoded, device-independent action. */
sealed interface Decoded {
    data class Move(val point: Point) : Decoded
    data class Click(val right: Boolean = false) : Decoded
    data class Drag(val from: Point, val to: Point) : Decoded
    data class Scroll(val dy: Int, val dx: Int) : Decoded
    data class Key(val key: String) : Decoded
    data class Text(val text: String) : Decoded
    data object Noop : Decoded
}

/**
 * Decodes opendive command lines and the Skydive-style wire format.
 *
 * Line format (mirrors src/core/localLane.ts):
 *   click x y | click box x1 y1 x2 y2 | click @"name"
 *   double x y | rightclick x y
 *   drag x1 y1 x2 y2
 *   scroll x y dx dy
 *   type "text"
 *   press key+key
 *   move x y | click | rightclick | drag x,y | scroll dy,dx | key name | text ...
 */
object CommandParser {
    fun parseLine(line: String, cursor: Point?, frame: FrameSize): Decoded {
        if (line.length > 8192 || line.contains('\n') || line.contains('\r')) {
            throw InvalidCommand("Invalid command")
        }
        val trimmed = line.trim()
        if (trimmed.isEmpty()) throw InvalidCommand("Empty command")

        Regex("^move\\s*(\\d+),(\\d+)$").find(trimmed)?.let {
            return Decoded.Move(point(it.groupValues[1].toInt(), it.groupValues[2].toInt(), frame))
        }
        if (trimmed.startsWith("text ") && trimmed.length > 5) {
            return Decoded.Text(trimmed.substring(5))
        }
        Regex("^key ([A-Za-z0-9_+]+)$").find(trimmed)?.let {
            return Decoded.Key(it.groupValues[1])
        }

        val origin = cursor ?: throw InvalidCommand("Move inside the picture before using the pointer")
        if (trimmed == "click") return Decoded.Click(false)
        if (trimmed == "rightclick") return Decoded.Click(true)

        Regex("^drag (\\d+),(\\d+)$").find(trimmed)?.let {
            val to = point(it.groupValues[1].toInt(), it.groupValues[2].toInt(), frame)
            return Decoded.Drag(origin, to)
        }
        Regex("^scroll\\s*(-?\\d+)(?:,(-?\\d+))?$").find(trimmed)?.let {
            val dy = it.groupValues[1].toInt()
            val dx = it.groupValues[2].toIntOrNull() ?: 0
            if ((dx == 0 && dy == 0) || kotlin.math.abs(dx) >= frame.width || kotlin.math.abs(dy) >= frame.height) {
                throw InvalidCommand("Invalid scroll distance")
            }
            return Decoded.Scroll(dy, dx)
        }
        throw InvalidCommand("Unsupported command")
    }

    fun point(x: Int, y: Int, frame: FrameSize): Point {
        if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) {
            throw InvalidCommand("Point outside picture")
        }
        return Point(x, y)
    }
}
