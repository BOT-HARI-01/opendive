# Opendive

[![License: MIT](https://img.shields.io/badge/license-MIT-c8ff4d?style=flat-square)](./LICENSE)
[![Latest release](https://img.shields.io/github/v/release/BOT-HARI-01/opendive?style=flat-square)](https://github.com/BOT-HARI-01/opendive/releases/latest)
[![Platforms](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows%20%7C%20macOS-0a0a0a?style=flat-square)](https://github.com/BOT-HARI-01/opendive/releases/latest)

**Opendive is an open-source Skydive alternative and cross-platform computer-use agent for the desktop.** It is a
real-time voice and screen agent built with **TypeScript, Node.js, and Electron**. **GNOME
Wayland** on Ubuntu 24.04 is the validated backend; automated macOS and Windows builds are
experimental and unsigned.

Opendive listens continuously, watches changed screen frames at native resolution, and acts through the XDG desktop portals. A compact dynamic-island control bar stays on top, a lime beacon cursor shows where actions happen, and a glass settings panel manages providers, keys, voice, capture, and the day session.

- Publisher: `BOT-HARI-01` | Version: `0.2.0` | License: [MIT](./LICENSE)
- Repo: <https://github.com/BOT-HARI-01/opendive>
- Website and downloads: <https://bot-hari-01.github.io/opendive/>
- Skydive alternative comparison: <https://bot-hari-01.github.io/opendive/skydive-alternative/>
- Releases: <https://github.com/BOT-HARI-01/opendive/releases/latest>

## FAQ

**What is Opendive?**  
An open-source Skydive alternative and computer-use agent for the desktop. It hears a spoken
or typed request, looks at your screen, and performs actions with native mouse and keyboard
input. It is a self-hosted, TypeScript-based alternative to closed computer-use apps such as
OpenAI Skydive. See the [Skydive alternative comparison](https://bot-hari-01.github.io/opendive/skydive-alternative/).

**Is it free?**  
Yes. MIT licensed with source on GitHub. You bring your own model provider key; local
Whisper speech-to-text is optional and free.

## Opendive as a Skydive alternative

Opendive is an open-source Skydive alternative for Linux, Windows, and macOS.

- **Open source:** MIT licensed. All source code is on GitHub.
- **Model choice:** Gemini Live (`gemini-4-live`), OpenAI Realtime (`gpt-realtime-2.1`), or
  OpenRouter realtime (`google/gemini-3.8-live`). Local whisper.cpp handles speech-to-text
  when no live key is set.
- **Native Linux path:** XDG ScreenCast and RemoteDesktop portals on GNOME Wayland. No root,
  no `/dev/uinput`, no `ydotool`, no Python bridge.
- **Cross-platform builds:** Linux AppImage is validated; macOS dmg and Windows setup builds
  are experimental and unsigned.
- **Visible control:** approval gate for consequential actions, lime beacon cursor, and no
  hidden shell.
- **Local-first:** keys and settings live in `~/.config/opendive` with owner-only
  permissions.

Comparison page: <https://bot-hari-01.github.io/opendive/skydive-alternative/>

**Which realtime providers work?**  
Gemini Live (default, `gemini-4-live`), OpenAI Realtime (`gpt-realtime-2.1`), and OpenRouter
realtime (`google/gemini-3.8-live`). Local whisper.cpp handles speech-to-text when no live
key is configured.

**Which platforms are supported?**  
Linux GNOME Wayland on Ubuntu 24.04 is validated. Windows and macOS builds are experimental
and unsigned. The landing page and GitHub Releases ship AppImage, dmg, and Windows setup
assets from one codebase.

## Architecture

Opendive has two paths.

### Live path (primary)

- A single realtime WebSocket session per app launch.
- Continuous microphone PCM and changed screen JPEG frames at the native desktop resolution (`1920x1080` on the validated laptop).
- Server-side voice activity detection ends speech quickly and supports barge-in.
- The model calls tools:
  - `act(lines)`: ordered desktop command lines.
  - `say(text)`: short message on the bar.
  - `apps(query)`: inspect installed applications for ambiguous or unknown app requests.
- Screen frames are pushed at most about once per second and immediately before tool results so the model verifies the result before continuing.
- Realtime providers:
  - **Gemini Live** via Google AI Studio (`GEMINI_API_KEY`), default model `gemini-4-live`.
  - **OpenAI Realtime** (`OPENAI_API_KEY`), default model `gpt-realtime-2.1`.
  - **OpenRouter realtime** (`OPENROUTER_API_KEY`), default model `google/gemini-3.8-live`.
- Provider selection: `OPENDIVE_LIVE_PROVIDER=auto|gemini|openai|openrouter|none`. `auto` prefers Gemini, then OpenRouter, then OpenAI when their key exists.
- Without a live key, the app falls back to local Whisper speech-to-text plus the legacy step loop.

### Local speech and fallback

- Local **whisper.cpp** server on loopback, default port `8178`:
  - `tiny.en`: about 0.45 s warm transcription on the validated CPU.
  - `base.en`: about 1.0 s warm transcription.
  - Server and models are discovered from `~/.local/share/opendive/whisper/` or `OPENDIVE_WHISPER_SERVER` / `OPENDIVE_WHISPER_MODEL`.
- If local Whisper is unavailable, speech-to-text falls back to DeepSeek ASR (about 1.3 to 2.2 s) and then NVIDIA NIM Omni.
- Continuous ffmpeg mic capture at 16 kHz mono PCM16 with an adaptive noise-floor VAD. Defaults: 3 loud frames start speech, 400 ms silence ends an utterance, 15 s maximum.
- NVIDIA NIM is no longer used in the live path. DeepSeek and NIM remain optional legacy fallbacks.

### Desktop execution

- **Eyes:** combined XDG ScreenCast v5 and RemoteDesktop v2 portal session (`dbus-next`), GStreamer `pipewiresrc` capture, latest-frame ring buffer.
- **Hands:** `PortalExecutor` sends absolute pointer motion, buttons, drags, wheel ticks, keysym typing, key chords, and launches through the portal. Pointer movement is interpolated so the cursor visibly glides before clicking.
- **Visible agent cursor:** a full-screen transparent overlay draws a lime orbit-ring beacon with a center dot, crosshair ticks, trail dots, click ripples, and a label that appears only while moving.
- **Hide and focus:** live portal dialogs and task capture hide the bar and overlay; the compact bar otherwise stays on top across workspaces and fullscreen windows.
- **Launch resolution:** Linux resolves applications dynamically from installed `.desktop` entries using Name, GenericName, Keywords, desktop id, executable name, and arguments. Multiple matches return an ambiguity error so the user can choose. URLs and domains open with `xdg-open` (the system default browser). No per-user or per-app dictionary is hardcoded.
- **macOS / Windows:** experimental Electron `desktopCapturer` plus the JXA and PowerShell helpers in `native/`.

### Dynamic island, session history, and settings

- The control bar is a compact dynamic island:
  - Collapsed: status orb, microphone icon, play icon, stop icon while running.
  - Hover or focus expands it to show the task input, live status, metadata, today's session history, confirmation buttons, and toasts.
- Session history is a rolling 24-hour / 40-entry local log at `~/.config/opendive/live-history.json` (mode `0600`). It is injected into the live prompt on connect/reconnect and included in tool results so follow-up requests keep context.
- Settings opens a compact glass panel (`430x620`, translucent dark surface with blur, subtle borders, and short entry animations):
  - live provider and model IDs,
  - API key fields (write-only, stored in `~/.config/opendive/keys.json`, mode `0600`),
  - always-listen toggle,
  - microphone source,
  - speech-to-text and capture status,
  - today's session count and clear button,
  - keyboard shortcuts.
- Settings are persisted in `~/.config/opendive/settings.json` (mode `0600`). Values in `.env` stay active until replaced in settings.

### Live command lines

`act(lines)` accepts one command per line with coordinates from 0 to 1000 over the full screen:

```text
click X Y [left|right|middle] [xN]
double X Y
rightclick X Y
move X Y
drag X1 Y1 X2 Y2
scroll X Y DX DY
type "text"
press KEY+KEY
open "app name or https://url"
wait MS
say "text"
done "summary"
note "text"
```

The parser is lenient about bullets, numbering, quotes, and casing. Invalid lines are rejected with a reason instead of guessed.

### Legacy step loop

The earlier `AgentSession` remains for CLI runs, dry runs, and environments without a realtime key. It uses a single `computer_action` tool call per step with the configured OpenAI-compatible actor gateway (`DEEPSEEK_API_KEY`, `NVIDIA_API_KEY`), deterministic confirmation rules for risky context, and local instant commands.

## Features

- **Continuous live voice and screen** with Gemini Live, OpenAI Realtime, or OpenRouter realtime.
- **Exact native-resolution capture** (1920x1080 verified; no stretched frames) with changed-frame upload pacing.
- **Visible beacon cursor** with smooth flight and click pulses, plus the real portal pointer moving underneath.
- **Dynamic-island bar** with icon-only controls and hover expansion, using the dot app icon across windows and packaged builds.
- **In-app updates** through Settings > Updates: checks GitHub Releases, downloads in place, and installs on restart while keeping keys, preferences, and session history.
- **Daily session history** with timestamps and persistence across reconnects and restarts.
- **Glass settings panel** with animated cards and write-only key fields.
- **Dynamic installed-app discovery** on Linux with ambiguity handling and a system default URL handler.
- **Local Whisper server** for fast offline speech transcription.
- **Barge-in:** new speech aborts running actions and becomes the next request.
- **Duplicate batch guard and unchanged-screen feedback** so failed actions are not repeated blindly.
- **Human approval gate** in the legacy planner for consequential actions; stop controls via bar, `Ctrl+Shift+Escape`, and `opendive stop`.
- **JSONL event logs** under `runs/<timestamp>-<label>/events.jsonl` for CLI and typed task runs.
- **Automated builds** for Linux AppImage/tar.gz, macOS dmg/zip (x64 and arm64), and Windows NSIS x64.

## Platform support

| Component | Linux (validated) | macOS / Windows |
|---|---|---|
| Capture | XDG ScreenCast v5 + PipeWire + GStreamer at native 1920x1080, 4 fps | Electron `desktopCapturer` at physical display pixels (experimental) |
| Input | XDG RemoteDesktop v2 `Notify*` through D-Bus | JXA / PowerShell native helpers (experimental) |
| Live provider | Gemini Live default; OpenAI Realtime and OpenRouter supported | Same live tools through `NativeExecutor` (experimental) |
| Speech | Local Whisper server; DeepSeek/NIM fallback; ffmpeg VAD | Renderer WebAudio microphone streaming into the same live provider |
| App launch | Installed desktop entries + `xdg-open` default handler | `cmd /c start` on Windows, `open` on macOS, `.lnk` and `.app` paths supported; installed app listing scans Start Menu and `/Applications` |
| Shell UI | Electron 45 with XWayland (`--ozone-platform=x11`), dynamic island, overlay cursor, glass settings | Same Electron UI; native permissions required |

First live run on GNOME: the portal dialog opens once. Pick the screen, turn **Allow Remote Interaction** ON (off by default), and click **Share**. Opendive saves the single-use restore token in `~/.config/opendive/portal-session.json` (mode `0600`) only when pointer and keyboard are granted.

## Requirements

- Node.js 20+ (developed on Node 24.18) and npm
- At least one live provider key: `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `OPENROUTER_API_KEY`
- `ffmpeg` for microphone capture
- Linux: Ubuntu 24.04, GNOME 46 Wayland, `gst-launch-1.0` with `pipewiresrc`
- Optional: local whisper.cpp `whisper-server` plus `ggml-tiny.en.bin` or `ggml-base.en.bin`
- Optional diagnostics: `gdbus`, `xwininfo`

No Python runtime is required by the app. No root, `/dev/uinput`, `ydotool`, or X11-only `xdotool` path is used on Wayland.

## Install

### Downloads

Prebuilt packages are attached to the rolling GitHub Release and replaced on pushes to `main`:

| Platform | Asset |
|---|---|
| Linux x64 | `Opendive-Linux-<version>-x64.AppImage`, `.tar.gz` |
| macOS Apple Silicon | `Opendive-macOS-<version>-arm64.dmg`, `.zip` |
| macOS Intel | `Opendive-macOS-<version>-x64.dmg`, `.zip` |
| Windows 10/11 x64 | `Opendive-Setup-<version>-x64.exe` |

macOS and Windows packages are experimental and unsigned.

### From source

```bash
git clone https://github.com/BOT-HARI-01/opendive.git
cd opendive
npm install
cp .env.example .env
chmod 600 .env
# add GEMINI_API_KEY=... (or OPENAI_API_KEY / OPENROUTER_API_KEY)
npm run doctor
npm start
```

If Electron skips install scripts:

```bash
node node_modules/electron/install.js
```

### Local Whisper (optional but fastest)

Install or build `whisper-server` and a model into `~/.local/share/opendive/whisper/`:

```bash
~/.local/share/opendive/whisper/whisper-server
~/.local/share/opendive/whisper/ggml-tiny.en.bin
~/.local/share/opendive/whisper/ggml-base.en.bin
```

Then set `OPENDIVE_VOICE_ASR_PROVIDER=auto` or `whisper` (default `auto` prefers local Whisper). The app starts the server on `127.0.0.1:8178` on demand and reuses it.

## Use it

### Electron app

`npm start` launches:

1. The compact dynamic island at top center. Hover it to expand input, status, and today's session.
2. The transparent overlay with the lime beacon cursor.

Live flow:

1. Add a live key and launch. The app opens the portal session and starts continuous audio and screen streaming.
2. Speak naturally. The bar orb pulses while listening; new speech interrupts the current action batch.
3. Watch the lime beacon cursor glide to targets and pulse at clicks.
4. Hover the island to see what was heard, what action ran, and today's session. Click the gear for settings.
5. Pause or resume voice with the microphone icon or `Ctrl+Shift+M`, stop with `Ctrl+Shift+Escape` or `opendive stop`.

### Settings panel

Click the gear in the expanded island. Settings covers:

- live provider and model IDs,
- API keys (Gemini, OpenAI, OpenRouter, optional DeepSeek),
- always-listen on launch,
- microphone source,
- speech-to-text mode and model,
- capture resolution/FPS,
- today's session count and clear action,
- shortcut reference.

Press `Ctrl+S` or **Save changes**. Changes that affect the live connection reconnect immediately; key fields are write-only and never returned to the UI.

### CLI

```bash
npm run cli -- doctor
npm run cli -- run --task "type hello from opendive" --virtual
npm run cli -- run --task "play 2048" --model mock --virtual
npm run cli -- portal-capture --seconds 6
npm run cli -- transcribe --file voice.wav
npm run cli -- listen --run
npm run cli -- stop
```

`run` flags:

| Flag | Meaning |
|---|---|
| `--task "..."` | Required task text |
| `--virtual` | Dry run with virtual executor |
| `--model mock\|auto\|deepseek\|nim` | Legacy actor provider |
| `--provider deepseek\|nim` | Legacy provider alias |
| `--image path.jpg` | Screenshot for `--virtual` |
| `--no-confirm` | Skip confirmation gates (tests only) |
| `--no-local` | Disable instant local commands |
| `--steps N` | Maximum planner steps |

### Instant local commands

Exact commands skip the model: `type hello`, `open https://example.com`, `open <simple app name>`, `scroll down 5`, `scroll up 3`, `press ctrl+l`, `label Ship it`. Simple app names resolve from installed desktop entries at runtime.

### Global shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Space` | Focus the island |
| `Ctrl+Shift+M` | Pause or start live voice |
| `Ctrl+Shift+Escape` | Emergency stop |

## Configuration

Environment variables (`.env` or process environment):

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | none | Google AI Studio key for Gemini Live |
| `OPENAI_API_KEY` | none | OpenAI key for Realtime |
| `OPENROUTER_API_KEY` | none | OpenRouter key for realtime |
| `OPENDIVE_LIVE_PROVIDER` | `auto` | `auto`, `gemini`, `openai`, `openrouter`, `none` |
| `OPENDIVE_GEMINI_LIVE_MODEL` | `gemini-4-live` | Gemini Live model |
| `OPENDIVE_OPENAI_REALTIME_MODEL` | `gpt-realtime-2.1` | OpenAI Realtime model |
| `OPENDIVE_OPENROUTER_LIVE_MODEL` | `google/gemini-3.8-live` | OpenRouter realtime model |
| `OPENDIVE_ALWAYS_LISTEN` | `1` | Start live session on launch |
| `OPENDIVE_VOICE_ASR_PROVIDER` | `auto` | `auto`, `whisper`, `deepseek`, `nim` |
| `OPENDIVE_WHISPER_SERVER` | auto-detected | Path to `whisper-server` |
| `OPENDIVE_WHISPER_MODEL` | auto-detected | Path to whisper model |
| `OPENDIVE_WHISPER_PORT` | `8178` | Loopback port for local whisper server |
| `OPENDIVE_AUDIO_INPUT` | `default` | PulseAudio/PipeWire source for ffmpeg |
| `OPENDIVE_AUDIO_FORMAT` | `pulse` | ffmpeg input format |
| `OPENDIVE_VOICE_SILENCE_MS` | `400` | Silence that ends an utterance |
| `OPENDIVE_VOICE_START_TIMEOUT_MS` | `8000` | Give up if no speech starts |
| `OPENDIVE_VOICE_MAX_MS` | `15000` | Max utterance length |
| `OPENDIVE_CAPTURE_FPS` | `4` | Capture frame rate |
| `OPENDIVE_CAPTURE_WIDTH`, `OPENDIVE_CAPTURE_HEIGHT` | `1920`, `1080` | Capture size (live portal uses native logical size) |
| `OPENDIVE_JPEG_QUALITY` | `75` | JPEG quality |
| `DEEPSEEK_API_KEY` | none | Optional legacy actor / fallback ASR |
| `NVIDIA_API_KEY` | none | Optional legacy actor / fallback ASR |
| `OPENDIVE_DEBUG` | `0` | Echo UI events to stderr |

Files under `~/.config/opendive/`:

| File | Purpose |
|---|---|
| `keys.json` | Keys added through settings (mode 0600) |
| `settings.json` | Provider, model IDs, voice and capture preferences (mode 0600) |
| `live-history.json` | Rolling 24-hour session history (mode 0600) |
| `portal-session.json` | Portal restore token (mode 0600) |
| `opendive.pid` | Running Electron PID for `opendive stop` |

## How it works

```text
+------------------------------ Electron ------------------------------+
| dynamic island (bar)            overlay (fullscreen, click-through)  |
| orb, mic, play, stop            lime beacon cursor, halos, marks     |
| hover: input, status, history   settings: glass panel (430x620)      |
+------------------+------------------------------+-------------------+
                   | IPC                          | IPC
+------------------v------------------------------v-------------------+
|                      Live session (src/live.ts)                     |
|  continuous mic PCM ──► Gemini Live / OpenAI / OpenRouter WebSocket |
|  changed 1920x1080 frames ──► model sees screen ~1 fps              |
|  tool calls: act(lines), say(text), apps(query)                     |
|  line parser: click, type, press, open, wait, scroll, drag, ...     |
+--------+----------------------------+-------------------------------+
         |                            |
+--------v--------+          +--------v-------------------------------+
| Portal capture  |          | PortalExecutor + dynamic launcher      |
| ScreenCast v5   |          | RemoteDesktop Notify* input, visible   |
| GStreamer 4 fps |          | cursor glide, system default URLs      |
+-----------------+          +----------------------------------------+
```

Live action batches are followed by a short settle and a fresh frame before the tool result returns. Identical repeated batches are skipped, and unchanged screens return a note so the model checks its target instead of looping.

## Safety and privacy

Read [SECURITY.md](./SECURITY.md), [docs/security.md](./docs/security.md), and [docs/PLAN.md](./docs/PLAN.md).

- **Portal consent is required.** Screen capture and input need the GNOME portal grant. Restore tokens are stored mode `0600`.
- **API keys** live in `.env` (gitignored) or `~/.config/opendive/keys.json` (mode `0600`), are never logged, and are never returned to renderers.
- **Live streaming goes to your chosen provider.** Continuous audio and changed screen frames are sent to Gemini Live, OpenAI Realtime, or OpenRouter depending on your selection. No telemetry is sent anywhere else.
- **History is local.** The rolling session log contains user transcripts, short assistant replies, and action summaries. Delete `live-history.json` or use Clear session to remove it.
- **Dynamic launch resolution.** Linux app names resolve from installed desktop entries. No shell is used. Ambiguous names return candidates instead of guessing.
- **Approval gate.** The legacy planner gates risky actions locally before execution; live `act` actions also show on the bar and execute through the same portal executor. Use Stop or `Ctrl+Shift+Escape` to interrupt.
- **Same-user boundary.** Opendive runs with your user privileges; policy is enforced in-process, not by an OS sandbox.

## Development

```bash
npm run build        # tsc strict build + copy renderer assets to dist/
npm test             # build + node --test core, model, voice suites (41 tests)
npm run dist:linux   # electron-builder AppImage + tar.gz
npm run dist:mac     # electron-builder dmg + zip (run on macOS)
npm run dist:win     # electron-builder NSIS (run on Windows)
npm start            # Electron dynamic island, overlay, live session
```

Preview the landing page:

```bash
python3 -m http.server 4173 --directory site
# http://127.0.0.1:4173/
```

### Project layout

```text
opendive/
  src/
    types.ts, config.ts, cli.ts
    live.ts                 # Gemini Live, OpenAI Realtime, OpenRouter realtime backends
    core/                   # liveCommands.ts, session.ts, policy.ts, frames.ts, logger.ts
    model/                  # legacy DeepSeek/NIM actor gateway, schema, prompts, mock
    platform/               # portal.ts, capture.ts, keys.ts, injector.ts, native.ts
    voice/                  # recorder.ts, asr.ts (Whisper server, DeepSeek, NIM), index.ts
    electron/               # main.ts, preload.ts, renderer/ (island, overlay, settings)
  test/                     # core.test.ts, model.test.ts, voice.test.ts
  site/                     # landing page, styles, download resolver
  native/                   # macOS JXA and Windows PowerShell helpers
  docs/                     # PLAN.md, security.md
  scripts/                  # postbuild.mjs, clean.mjs
```

### Status

Verified on the Linux laptop:

- Strict TypeScript build passes.
- 41 unit tests pass: schema, prompts, coordinate normalization, streaming mock, retries, abort, keysyms, capture parser, FrameBus, launch mapping, dynamic resolution, policy, session loop, VAD, WAV, transcript cleanup, DeepSeek ASR, and transcriber selection.
- Gemini Live handshake and live voice + screen session verified with `gemini-4-live` at exact 1920x1080 capture.
- Live tool calls verified: `act(lines)` with `open`, `click`, `type`, `press`, `wait`; tool calls are executed and reported back to the model.
- Local Whisper `whisper-server` built and measured: tiny.en about 0.44 to 0.49 s warm, base.en about 1.0 s warm.
- Portal restore-token session, GStreamer 1920x1080 capture, RemoteDesktop input injection, dynamic-island bar, beacon cursor overlay, and glass settings panel run on this machine.
- Dynamic installed-app resolution verified from `.desktop` entries; URLs use `xdg-open`.
- Persistent session history and write-only key storage verified locally.

Known limits and next steps:

- macOS and Windows native bridges remain experimental; dynamic app scanning mirrors Linux only where implemented.
- Live session actions do not yet pause on a local risk classifier; the legacy planner has the approval gate.
- No AT-SPI semantic lane yet; coordinate clicks rely on the live screen feed and fresh-frame verification.
- No spoken agent replies (TTS) yet; agent responses appear as bar text and history.
- Builds are unsigned.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). Keep changes dependency-light, TypeScript-only, and covered by tests.

## License

MIT. See [LICENSE](./LICENSE).
