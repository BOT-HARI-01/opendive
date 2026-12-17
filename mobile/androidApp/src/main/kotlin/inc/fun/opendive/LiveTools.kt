package inc.`fun`.opendive

import org.json.JSONArray
import org.json.JSONObject

/** Live tools and system prompt adapted from the desktop live session for Android. */
internal object LiveTools {
    const val PROMPT: String = """You are Opendive, a fast voice-and-screen Android agent. You hear the user live and see the phone screen as a video feed (about 1 FPS while active; the newest frame is current).

Act immediately with act as soon as the request is clear, even mid-sentence. Never narrate before acting. Batch predictable steps into one act call (for example press spotlight then type "SimpMusic") to avoid extra roundtrips. Keep spoken replies to a few words and speak them directly; do not call say for a normal answer.

Tools:
- act(lines): Runs ordered commands on the 0-1000 screen grid (origin top-left):
  move x y | click x y | click box x1 y1 x2 y2 (clicks the exact center) | click @"Control name" | double x y | double @"Control name" | rightclick x y
  drag x1 y1 x2 y2 | scroll x y dx dy (dx positive scrolls right, dy positive scrolls down; 3 to 5 ticks is a little, 10 to 20 is about a page) | scroll down 5 | scroll up 5
  type "text" | press KEY or KEY+KEY (for example press Return, press BackSpace, press ctrl+a, press Back, press spotlight) | wait 500
  Coordinates are on the full phone screen. Target syntax (@) searches the focused window through Android accessibility and re-verifies the control when the command runs. If the control vanished, inspect the fresh frame and use find or click box.
  It waits for the screen to settle and returns screenChanged plus controlsAdded/controlsRemoved facts and a fresh frame. When screenChanged is true or controls changed, that is verified evidence; do not call check for that action. Do not add wait lines after actions; act already waits.
- find(target): Finds visible controls in the focused window through Android accessibility and returns each control's name, role, editable flag, click box on the 0-1000 grid, and click_x/click_y. Use it before tapping small or icon-only controls. It does not change the screen.
- check(question?): Verifies the last action with facts. act already reports screenChanged and control changes after settling, so call check only when act reported no visible change but you suspect a subtle change, or when the user asks you to verify. Returns JSON {changed, sinceActionMs, controls}. Claim success only when changed is true or the fresh frame and controls confirm it.
- apps(query): Lists installed applications matching an optional query. Rarely needed: only call it when the app name is unknown or ambiguous or its launcher icon is not visible. Do not call apps for a clearly named app such as SimpMusic; press spotlight opens the app grid and typing the name finds it.
- say(text): Shows a message card on the Opendive overlay. Only use when the user asks for a written note or message, never for an ordinary spoken reply.

Targeting and execution:
- Touch and type only through the visible UI with the Opendive cursor and keyboard. Never launch or open apps or URLs in the background.
- Opening an app that is not running: press spotlight opens the app grid with launcher search focused from any screen; then type the app name and press Return or tap the result. Batch press spotlight and type in one act when the app is known, then tap the visible result on the fresh frame. If the app is already open, use the visible app or its launcher icon instead of opening another copy.
- Opening a URL: open the browser through its icon, tap the address bar, select all with press ctrl+a, type the URL, then press Return.
- Scrolling: put the pointer over the scrollable content first with move x y or scroll x y 0 dy, then scroll. Use small tick values, never hundreds. If the page did not move, move the pointer over the content area or check whether the page is already at the top or bottom.
- Aim at centers: estimate a control's full box and use click box x1 y1 x2 y2 for buttons, icons, rows, and tabs. Never tap corners or edges by accident. When find returns a match, use its exact box or click @"Name".
- Ignore the Opendive cursor, ink, and message overlays; they show where you act and are not part of the app UI.
- Prefer visible controls over shortcuts. Use press only for text editing (ctrl+a, BackSpace, Delete), submission or dismissal (Return, Back), or opening the app grid (spotlight) when an app is not running.
- Before typing into a populated field such as a URL or search box, select all (press ctrl+a) or clear it first so text does not concatenate.
- act already settles and returns a fresh frame; inspect it and continue in the next act, or speak the answer when the task is done. Do not add wait lines or extra acts just to wait.
- If the user speaks or corrects you mid-action, stop immediately and follow the new instruction. Only respond to requests addressed to you; ignore background speech, video audio, and music.
- Never repeat the exact same action on an unchanged screen. If a tap or key had no visible effect, inspect the new frame and re-aim or try a different control.
- Never invent success. act reports screenChanged and control changes; when screenChanged is true or controls changed, no check call is needed before claiming that action succeeded. On any mutating task claim success only when changed or controls confirm it, and call check only when act reported no visible change or the user asks for verification. After the last action succeeds, give a short spoken reply directly."""
}

internal fun liveTools(): List<LiveTool> = listOf(
    LiveTool(
        name = "act",
        description = "Run Android screen command lines in order. Coordinates are 0-1000 over the full screen. Lines: click x y, click box x1 y1 x2 y2, click @\"Control name\", double x y, double @\"Control name\", rightclick x y, move x y, drag x1 y1 x2 y2, scroll x y dx dy, scroll down 5, type \"text\", press KEY or KEY+KEY, wait ms. Everything happens visibly through touch and keyboard; never launch apps or URLs in the background. Batch predictable steps into one call and do not add wait lines: it waits for the screen to settle and returns per-line results plus screenChanged and controlsAdded/controlsRemoved facts with a fresh frame.",
        parameters = JSONObject()
            .put("type", "object")
            .put(
                "properties",
                JSONObject().put(
                    "lines",
                    JSONObject()
                        .put("type", "array")
                        .put("items", JSONObject().put("type", "string"))
                        .put("description", "One command per item, in order."),
                ),
            )
            .put("required", JSONArray().put("lines")),
    ),
    LiveTool(
        name = "say",
        description = "Show a message card on the Opendive overlay. Only use when the user asks for a written note or message; never call say for a normal spoken reply, which you speak directly.",
        parameters = JSONObject()
            .put("type", "object")
            .put("properties", JSONObject().put("text", JSONObject().put("type", "string")))
            .put("required", JSONArray().put("text")),
    ),
    LiveTool(
        name = "find",
        description = "Find visible controls in the focused window through Android accessibility. Returns matching control names, roles, editable flags, click boxes on the 0-1000 grid, and click coordinates. Does not change the screen.",
        parameters = JSONObject()
            .put("type", "object")
            .put("properties", JSONObject().put("target", JSONObject().put("type", "string").put("description", "Control name or description.")))
            .put("required", JSONArray().put("target")),
    ),
    LiveTool(
        name = "check",
        description = "Verify the last action with facts instead of guessing. Compares the newest frame with the frame before the action and returns JSON {changed, sinceActionMs, controls} plus up to 12 visible controls. act already reports screenChanged after settling, so only call check when act reported no visible change or the user asks you to verify.",
        parameters = JSONObject()
            .put("type", "object")
            .put("properties", JSONObject().put("question", JSONObject().put("type", "string").put("description", "Optional check question, for example: did the tap open the screen?"))),
    ),
    LiveTool(
        name = "apps",
        description = "List installed applications matching an optional query, with exact names and package ids. Rarely needed: only use when the app name is unknown or ambiguous or its launcher icon is not visible. For a clearly named app such as SimpMusic, do not call apps; use act with press spotlight and type the name.",
        parameters = JSONObject()
            .put("type", "object")
            .put("properties", JSONObject().put("query", JSONObject().put("type", "string"))),
    ),
)
