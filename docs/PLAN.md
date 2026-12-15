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
   - Server VAD, speech activity events, transcripts, barge-in cancellation, and tool calls.
   - Tools: `act(lines)`, `say(text)`, `apps(query)`.
   - A fresh frame is pushed before each tool result. Duplicate identical `act` batches are skipped. Unchanged-screen feedback is appended when a click/type batch produces no frame change.
   - A rolling 24-hour / 40-entry history file (`live-history.json`) is appended with user speech, assistant replies, and action summaries, injected into the prompt on reconnect/restart, and included in tool results for continuity.

3. **Live line grammar (`src/core/liveCommands.ts`)**
   - Commands: `click`, `double`, `rightclick`, `move`, `drag`, `scroll`, `type`, `press`, `open`, `wait`, `say`, `done`, `note`.
   - Coordinates use a 0 to 1000 grid over the exact desktop frame.
   - Lenient parser for bullets, numbering, quotes, and casing; invalid lines are rejected with reasons.

4. **Desktop capture and input**
   - Combined XDG ScreenCast v5 and RemoteDesktop v2 portal session over `dbus-next`.
   - GStreamer `pipewiresrc` pipeline captures at the exact logical desktop resolution (`1920x1080` on the validated laptop, no scaling or aspect distortion), 4 fps default, JPEG quality 75.
   - `PortalExecutor` maps coordinates, glides the pointer in interpolated steps, clicks, drags, scrolls, types keysyms, presses chords, and launches targets.
   - Clicks landing on the Opendive bar are rejected.
   - Dynamic Linux app resolution scans installed `.desktop` entries (Name, GenericName, Keywords, desktop id, executable metadata). Multiple matches return an ambiguity error; the `apps(query)` tool lets the model inspect installed entries and ask the user. URLs and domains use the system default handler via `xdg-open`.

5. **Speech**
   - Local whisper.cpp `whisper-server` on loopback port 8178, auto-started on demand and reused. `tiny.en` is preferred (about 0.45 s warm), `base.en` fallback (about 1.0 s warm).
   - Fallback order: local Whisper, DeepSeek ASR, NVIDIA NIM Omni.
   - Continuous ffmpeg 16 kHz mono PCM16 capture with adaptive noise-floor VAD (3 loud frames start, 400 ms silence ends, 15 s max) for the non-live path.
   - Microphone volume is never modified automatically.

6. **Legacy planner loop**
   - `AgentSession` remains for CLI runs, dry runs, and environments without a realtime key.
   - One `computer_action` tool call per step through DeepSeek/NIM gateways, deterministic confirmation rules, instant local commands, JSONL logs under `runs/`.

7. **Builds and site**
   - electron-builder targets: Linux AppImage/tar.gz x64, macOS dmg/zip x64+arm64, Windows NSIS x64.
   - Dependency-free `site/` landing page published to `gh-pages` by workflow.
   - Unit tests cover schema, prompts, streaming mock, retries, abort, keysyms, capture parser, FrameBus, launch resolution, policy, session loop, VAD, WAV, transcript cleanup, DeepSeek ASR, transcriber selection, and renderer syntax.

## Next work

- Add local risk classification/confirmation to live `act` batches.
- Linux AT-SPI target discovery as a complement to visual coordinates.
- Dynamic installed-app discovery on macOS and Windows matching the Linux resolver.
- Reconnect/resume handle persistence for Gemini Live sessions.
- Streaming planner fallback for environments without a realtime key.
- Spoken agent replies (TTS) and additional realtime provider tests.
