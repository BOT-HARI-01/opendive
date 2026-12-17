package inc.`fun`.opendive.commands

import inc.`fun`.opendive.model.FrameSize
import inc.`fun`.opendive.model.Point
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class CommandParserTest {
    private val frame = FrameSize(1080, 2400)

    @Test
    fun `parses absolute move`() {
        val decoded = CommandParser.parseLine("move 100,200", null, frame)
        assertEquals(Decoded.Move(Point(100, 200)), decoded)
    }

    @Test
    fun `move outside picture is rejected`() {
        assertFailsWith<InvalidCommand> { CommandParser.parseLine("move 1080,10", null, frame) }
        assertFailsWith<InvalidCommand> { CommandParser.parseLine("move 10,2400", null, frame) }
    }

    @Test
    fun `click requires a cursor`() {
        assertFailsWith<InvalidCommand> { CommandParser.parseLine("click", null, frame) }
        assertEquals(Decoded.Click(false), CommandParser.parseLine("click", Point(10, 20), frame))
        assertEquals(Decoded.Click(true), CommandParser.parseLine("rightclick", Point(10, 20), frame))
    }

    @Test
    fun `drag uses the current cursor as origin`() {
        val decoded = CommandParser.parseLine("drag 300,400", Point(10, 20), frame)
        assertEquals(Decoded.Drag(Point(10, 20), Point(300, 400)), decoded)
    }

    @Test
    fun `scroll accepts one or two axes`() {
        assertEquals(Decoded.Scroll(120, 0), CommandParser.parseLine("scroll 120", Point(10, 20), frame))
        assertEquals(Decoded.Scroll(-80, 40), CommandParser.parseLine("scroll -80,40", Point(10, 20), frame))
        assertFailsWith<InvalidCommand> { CommandParser.parseLine("scroll 0,0", Point(10, 20), frame) }
        assertFailsWith<InvalidCommand> { CommandParser.parseLine("scroll 2400", Point(10, 20), frame) }
    }

    @Test
    fun `text and key commands are parsed`() {
        assertEquals(Decoded.Text("hello world"), CommandParser.parseLine("text hello world", null, frame))
        assertEquals(Decoded.Key("ctrl+shift+z"), CommandParser.parseLine("key ctrl+shift+z", null, frame))
    }

    @Test
    fun `line breaks and oversized commands are rejected`() {
        assertFailsWith<InvalidCommand> { CommandParser.parseLine("click\n", null, frame) }
        assertFailsWith<InvalidCommand> { CommandParser.parseLine("x".repeat(8193), null, frame) }
    }

    @Test
    fun `parses valid batch and rejects out of order batch`() {
        val executed = mutableListOf<String>()
        var stopped = false
        val events = CommandEvents(
            execute = { _, id, _ ->
                executed += id
                inc.`fun`.opendive.commands.ExecuteResult(inc.`fun`.opendive.model.CommandStatus.SUCCEEDED)
            },
            stop = { stopped = true },
            resetCursor = {},
        )
        val command = WireCommand("computer.click", button = "left")
        val event = WireEvent(
            type = "computer.commands",
            batchSeq = 0,
            updates = listOf(WireUpdate("begin", "a"), WireUpdate("ready", "a", command = command, stamp = 1L)),
        )
        kotlinx.coroutines.runBlocking {
            val results = events.receive(event, null)
            assertEquals(1, results.size)
            assertEquals("a", results.single().commandId)
            assertEquals(listOf("a"), executed)
            val next = WireEvent(
                type = "computer.commands",
                batchSeq = 2,
                updates = listOf(WireUpdate("ready", "b", command = command, stamp = 2L)),
            )
            assertFailsWith<IllegalStateException> { events.receive(next, null) }
        }
        assertTrue(!stopped)
    }

    @Test
    fun `safety check pauses and denies execution`() {
        var executed = 0
        var stopped = false
        val events = CommandEvents(
            execute = { _, _, _ ->
                executed++
                inc.`fun`.opendive.commands.ExecuteResult(inc.`fun`.opendive.model.CommandStatus.SUCCEEDED)
            },
            stop = { stopped = true },
            resetCursor = {},
        )
        kotlinx.coroutines.runBlocking {
            events.receive(WireEvent("computer.safety.started", checkId = "c1"), null)
            assertTrue(events.paused)
            val command = WireEvent(
                "computer.commands", batchSeq = 0,
                updates = listOf(WireUpdate("ready", "a", command = WireCommand("computer.click"), stamp = 1L)),
            )
            assertFailsWith<IllegalStateException> { events.receive(command, null) }
            assertFailsWith<IllegalStateException> {
                events.receive(WireEvent("computer.safety.finished", checkId = "c1", outcome = "denied"), null)
            }
            assertTrue(stopped)
            assertEquals(0, executed)
        }
    }
}
