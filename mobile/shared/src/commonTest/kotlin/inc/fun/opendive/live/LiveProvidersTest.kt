package inc.`fun`.opendive.live

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LiveProvidersTest {
    @Test
    fun `auto prefers gemini then openai and explicit providers require their key`() {
        assertEquals(LiveProvider.GEMINI, resolveLiveProvider(ProviderPreference.AUTO, true, true))
        assertEquals(LiveProvider.OPENAI, resolveLiveProvider(ProviderPreference.AUTO, false, true))
        assertNull(resolveLiveProvider(ProviderPreference.AUTO, false, false))
        assertNull(resolveLiveProvider(ProviderPreference.GEMINI, false, true))
        assertEquals(LiveProvider.OPENAI, resolveLiveProvider(ProviderPreference.OPENAI, true, true))
    }

    @Test
    fun `selection uses desktop model names and validates allowlists`() {
        val selection = resolveLiveSelection(ProviderPreference.AUTO, true, false, "unknown", "gpt-realtime-2.1-mini")
        assertEquals(LiveSelection(LiveProvider.GEMINI, "gemini-4-live"), selection)
        val openai = resolveLiveSelection(ProviderPreference.OPENAI, false, true, "gemini-4-live", "gpt-realtime-2.1-mini")
        assertEquals(LiveSelection(LiveProvider.OPENAI, "gpt-realtime-2.1-mini"), openai)
        assertEquals("gemini-3.8-live", LiveModels.next(LiveProvider.GEMINI, "gemini-4-live"))
        assertEquals("gemini-4-live", LiveModels.next(LiveProvider.GEMINI, "gemini-3.8-live"))
    }
}

class LiveCommandsTest {
    private fun one(line: String): LiveLine {
        val parsed = LiveCommands.parse(listOf(line))
        assertTrue(parsed.rejected.isEmpty(), "unexpected reject for $line: ${parsed.rejected}")
        return parsed.lines.single()
    }

    @Test
    fun `parses pointer lines on the normalized grid`() {
        assertEquals(LiveLine.Move(120, 340, "move 120,340"), one("move 120,340"))
        assertEquals(LiveLine.Tap(100, 200, raw = "click 100 200"), one("click 100 200"))
        val box = assertIs<LiveLine.Tap>(one("click box 100 200 200 400"))
        assertEquals(150, box.x)
        assertEquals(300, box.y)
        val double = assertIs<LiveLine.Tap>(one("double 50 60"))
        assertEquals(2, double.count)
        val right = assertIs<LiveLine.TapTarget>(one("rightclick @\"Send\" window=w1 control=c2"))
        assertEquals("Send", right.name)
        assertTrue(right.right)
    }

    @Test
    fun `parses scroll drag type press and wait`() {
        assertEquals(LiveLine.Drag(10, 20, 300, 400, "drag 10 20 300 400"), one("drag 10 20 300 400"))
        assertEquals(LiveLine.Scroll(500, 500, 0, 5, "scroll down 5"), one("scroll down 5"))
        val scroll = assertIs<LiveLine.Scroll>(one("scroll 200 300 -4 12"))
        assertEquals(listOf(200, 300, -4, 12), listOf(scroll.x, scroll.y, scroll.dx, scroll.dy))
        assertEquals("hello \"world\"\n", assertIs<LiveLine.Type>(one("type \"hello \\\"world\\\"\\n\"")).text)
        val press = assertIs<LiveLine.Press>(one("press ctrl+shift+z"))
        assertEquals(listOf("ctrl", "shift", "z"), press.keys)
        assertEquals(500, assertIs<LiveLine.Wait>(one("wait 500")).ms)
        assertEquals(10_000, assertIs<LiveLine.Wait>(one("wait 50000")).ms)
    }

    @Test
    fun `rejects out of grid and background launch lines`() {
        val parsed = LiveCommands.parse(
            listOf("click 1001 10", "move 10 -1", "open com.example.app", "launch Settings", "click 10 10"),
        )
        assertEquals(4, parsed.rejected.size)
        assertEquals(1, parsed.lines.size)
        assertTrue(parsed.lines.single().raw == "click 10 10")
    }
}
