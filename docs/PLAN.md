# Opendive build plan and current architecture

Opendive is a TypeScript, Node.js, and Electron voice-and-screen desktop agent. GNOME 46 Wayland on Ubuntu 24.04 is the validated backend. macOS and Windows packages build from the same codebase with experimental native bridges.

## Current architecture

1. **Electron shell**
   - Compact dynamic-island bar (`214x62` collapsed): status orb, microphone icon, play icon, stop icon while running.
   - Hover or focus expands to show task input, status, metadata, today's session history, confirmation card, and toasts.
   - Always-on-top reassertion across workspaces and fullscreen windows.
   - Transparent full-screen click-through overlay with a lime companion cursor (animated buddy head plus pointer wedge), trail dots, click pulses, and annotations.
   - Compact glass settings panel (`430x620`): live provider, model IDs, write-only API keys, always-listen toggle, microphone source, speech/capture status, session clear, shortcuts.
   - Settings and keys persist under `~/.config/opendive/` with mode `0600`.

2. **Realtime live session (`src/live.ts`)**
   - Gemini Live (`GEMINI_API_KEY`, default `gemini-4-live`), OpenAI Realtime (`OPENAI_API_KEY`, default `gpt-realtime-2.1`), and OpenRouter realtime (`OPENROUTER_API_KEY`, default `google/gemini-3.8-live`).
   - One persistent WebSocket per session sends continuous 16 kHz PCM16 microphone audio and changed screen JPEG frames.
   - Gemini audio rate is 16 kHz; OpenAI/OpenRouter audio is resampled to 24 kHz.
   - Server VAD, speech activity events, transcripts, barge-in cancellation, tool-call cancellation, and tool calls.
   - Tools: `act(lines)`, `say(text)`, `apps(query)`, `show_numbers()`, `find(target)`, `check(question?)`, and `task(op, text)` for background delegation. `check` compares the newest frame with the frame before the last action and returns `{changed, sinceActionMs, controls}` facts.
   - Target syntax `click @"Control name"` (also `double` and `rightclick`) resolves through a fresh Linux AT-SPI lookup at dispatch time.
   - A local speech gate forwards only audio around speech, and a transient Linux echo-cancel source subtracts speaker output before streaming.
   - Changed-pixel thumbnail diffs gate frame uploads (about 1 fps active, slower when idle, with an idle keepalive). Fresh frames are pushed before tool results.
   - Stale-target ROI checks reject a pointer action if its target region changed since the model saw the frame. A third identical `act` batch on an unchanged screen is skipped. After an action, the loop waits for a real pixel change and visual quiet before returning the next frame.
   - Gemini Live session resumption handles and a bounded answered-call cache prevent repeated side effects across reconnects.
   - Live `act` batches run through the deterministic confirmation policy; live and delegated runs reject background launches under the cursor-only policy.
   - Background `task op=delegate` runs the legacy planner on shared live frames and executor under an acting-turn lock and posts a note when it finishes.
   - A rolling 24-hour / 40-entry history file (`live-history.json`) is appended with user speech, assistant replies, and action summaries, injected into the prompt on reconnect/restart, and included in tool results for continuity.

3. **Live line grammar (`src/core/liveCommands.ts`)**
   - Commands: `click`, `click box`, `click @target`, `double`, `rightclick`, `move`, `drag`, `scroll`, `type`, `press`, `open`, `wait`, `say`, `done`, `note`.
   - Coordinates use a 0 to 1000 grid over the exact desktop frame. `click box` aims at the center of a target rectangle. `@target` emits a target action resolved through AT-SPI at dispatch time.
   - Lenient parser for bullets, numbering, quotes, casing, and JSON-encoded string payloads; invalid lines are rejected with reasons. `open` is rejected by the cursor-only policy at execution.

4. **Desktop capture and input**
   - Combined XDG ScreenCast v5 and RemoteDesktop v2 portal session over `dbus-next`.
   - GStreamer `pipewiresrc` pipeline captures at the exact logical desktop resolution (`1920x1080` on the validated laptop, no scaling or aspect distortion), 4 fps default, JPEG quality 75.
   - `PortalExecutor` maps coordinates, glides the pointer in interpolated steps, clicks, drags, scrolls, types keysyms, presses chords, and launches targets.
   - Clicks landing on the Opendive bar are rejected.
   - Live and delegated runs use a cursor-only policy: background launch is rejected and apps or URLs must be opened visibly through the UI.
   - Dynamic Linux app resolution scans installed `.desktop` entries (Name, GenericName, Keywords, desktop id, executable metadata) and checks `/proc` for running status. Multiple matches return an ambiguity error; the `apps(query)` tool lets the model inspect installed entries and ask the user. Legacy launcher helpers use `gtk-launch` for desktop entries and `xdg-open` for URLs.
   - Optional Linux AT-SPI helper (`native/linux/atspi_find.py`) backs `find(target)` and `show_numbers()`: it walks the accessibility tree, filters secret-like names, and returns screen boxes in the 0 to 1000 grid; apps without accessibility fall back to visual frames.

5. **Speech**
   - Local whisper.cpp `whisper-server` on loopback port 8178, auto-started on demand and reused. `tiny.en` is preferred (about 0.45 s warm), `base.en` fallback (about 1.0 s warm).
   - Fallback order: local Whisper, DeepSeek ASR, NVIDIA NIM Omni.
   - Continuous ffmpeg 16 kHz mono PCM16 capture with adaptive noise-floor VAD (3 loud frames start, 400 ms silence ends, 15 s max) for the non-live path.
   - Live path uses a streaming `LiveAudioGate` with pre-roll and trailing silence; Linux echo cancellation uses a transient PulseAudio/PipeWire `module-echo-cancel` source (`OPENDIVE_LIVE_AEC=0` disables it).
   - Microphone volume is never modified automatically.

6. **Legacy planner loop**
   - `AgentSession` remains for CLI runs, dry runs, and environments without a realtime key.
   - One `computer_action` tool call per step through DeepSeek/NIM gateways, deterministic confirmation rules, instant local commands, JSONL logs under `runs/`.

7. **Builds and site**
   - electron-builder targets: Linux AppImage/tar.gz x64, macOS dmg/zip x64+arm64, Windows NSIS x64.
   - Dependency-free `site/` landing page published to `gh-pages` by workflow.
   - Unit tests cover schema, prompts, streaming mock, retries, abort, keysyms, capture parser, FrameBus, launch resolution, policy, session loop, VAD, WAV, transcript cleanup, DeepSeek ASR, transcriber selection, and renderer syntax.

## Next work

- Replace or augment the regex confirmation rules with a semantic local risk classifier.
- Dynamic installed-app discovery on macOS and Windows matching the Linux resolver.
- Persist Gemini Live resumption handles across process restarts, not only reconnects.
- Spoken agent replies (TTS), an Esc-twice hide gesture, and additional realtime provider tests.
- Signed and notarized macOS and Windows builds plus real-hardware verification of the native bridges.
- Target-app masking or screen redaction before frames leave the machine.
