# Opendive

[![CI](https://github.com/BOT-HARI-01/opendive/actions/workflows/ci.yml/badge.svg)](https://github.com/BOT-HARI-01/opendive/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-c8ff4d?style=flat-square)](./LICENSE)
[![Release](https://img.shields.io/badge/release-pre--release-orange?style=flat-square)](https://github.com/BOT-HARI-01/opendive/releases)

**Opendive is an open-source Skydive alternative: a real-time voice and screen computer-use agent for the desktop.** It is built with TypeScript, Node.js, and Electron. GNOME Wayland on Ubuntu 24.04 is the validated backend; macOS and Windows builds are experimental and unsigned.

Opendive listens to your voice, watches changed screen frames at native resolution, and acts through the XDG desktop portals with a visible lime beacon cursor. A compact dynamic-island control bar stays on top, and a glass settings panel manages providers, keys, voice, capture, and session history.

- Publisher: `BOT-HARI-01` | Version: `0.2.2` | License: [MIT](./LICENSE)
- Repo: <https://github.com/BOT-HARI-01/opendive>
- Website: <https://bot-hari-01.github.io/opendive/>
- Skydive alternative page: <https://bot-hari-01.github.io/opendive/skydive-alternative/>
- Releases: <https://github.com/BOT-HARI-01/opendive/releases>

## Demo

[![Opendive demo: cloned voice opens YouTube, searches solar system, and plays the video](docs/demo/opendive-demo.jpg)](https://bot-hari-01.github.io/opendive/demo/opendive-demo.mp4)

33 second Linux GNOME Wayland run with the HuggingFace cloned voice of the author: "Open YouTube in Google Chrome." then "Play a video about the solar system." Opendive opens YouTube, searches, clicks the video, and plays it.

- Watch in browser: <https://bot-hari-01.github.io/opendive/demo/opendive-demo.mp4> or the landing page at <https://bot-hari-01.github.io/opendive/#demo>
- Download from repo: [docs/demo/opendive-demo.mp4](./docs/demo/opendive-demo.mp4)
- Storyboard: [docs/demo-script.md](./docs/demo-script.md)

### Drawing on Excalidraw

[![Opendive demo: voice command opens Excalidraw and draws a simple house](docs/demo/opendive-excalidraw-demo.jpg)](https://bot-hari-01.github.io/opendive/demo/opendive-excalidraw-demo.mp4)

33 second run with a synthesized voice: "Open excalidraw dot com and draw a simple house." Opendive types the URL in Chrome, loads excalidraw.com, picks the rectangle and line tools, and draws a simple house on the canvas.

- Watch in browser: <https://bot-hari-01.github.io/opendive/demo/opendive-excalidraw-demo.mp4> or the landing page at <https://bot-hari-01.github.io/opendive/#demo>
- Download from repo: [docs/demo/opendive-excalidraw-demo.mp4](./docs/demo/opendive-excalidraw-demo.mp4)

## Download

**Status: v0.2.2 release.** Linux x64 AppImage and tar.gz are published on the [v0.2.2 release](https://github.com/BOT-HARI-01/opendive/releases/tag/v0.2.2); macOS and Windows builds are produced by the release workflow on their native runners (experimental, unsigned). You can also build from source with the commands below.

```bash
# Linux x64: download from the v0.2.2 release, then
chmod +x Opendive-Linux-0.2.2-x86_64.AppImage
./Opendive-Linux-0.2.2-x86_64.AppImage
```

| Platform | Assets produced by electron-builder | Command | Status |
| --- | --- | --- | --- |
| Linux x64 | `Opendive-Linux-<version>-x86_64.AppImage`, `Opendive-Linux-<version>-x64.tar.gz` | `npm run dist:linux` | Validated target; build locally or from a tag |
| macOS arm64 | `Opendive-macOS-<version>-arm64.dmg`, `.zip` | `npm run dist:mac` on macOS | Experimental, unsigned |
| macOS x64 | `Opendive-macOS-<version>-x64.dmg`, `.zip` | `npm run dist:mac` on macOS | Experimental, unsigned |
| Windows x64 | `Opendive-Setup-<version>-x64.exe` (NSIS) | `npm run dist:win` on Windows | Experimental, unsigned |

Packaging writes to `release/`. Linux build instructions are in [docs/linux.md](./docs/linux.md). AppImages may need `chmod +x` and, when FUSE is unavailable, `--appimage-extract-and-run`.

## Quick start (GNOME Wayland)

Requirements: Node.js 20+ and npm, `ffmpeg`, GStreamer with `pipewiresrc`, and at least one live provider key (`GEMINI_API_KEY`, `OPENAI_API_KEY`, or `OPENROUTER_API_KEY`). Full dependency and troubleshooting notes are in [docs/linux.md](./docs/linux.md).

```bash
git clone https://github.com/BOT-HARI-01/opendive.git
cd opendive
npm install
cp .env.example .env
chmod 600 .env
# Add GEMINI_API_KEY=... (or OPENAI_API_KEY / OPENROUTER_API_KEY)
npm run doctor
npm start
```

If Electron skips install scripts:

```bash
node node_modules/electron/install.js
```

GNOME portal setup on first launch:

1. Pick the screen you want to share in the GNOME dialog.
2. Turn **Allow Remote Interaction** ON. It is off by default.
3. Click **Share**.
4. Opendive saves a single-use restore token to `~/.config/opendive/portal-session.json` (mode `0600`) only when pointer and keyboard are both granted. Screen-only grants are rejected and retried once.
5. To force a fresh consent dialog, quit Opendive and delete `portal-session.json`, or revoke permissions in GNOME Settings.

The development `npm start` script runs Electron through XWayland with `--ozone-platform=x11 --no-sandbox`. No root, `/dev/uinput`, `ydotool`, or X11-only input path is needed.

Optional local Whisper: place `whisper-server`, `ggml-tiny.en.bin`, or `ggml-base.en.bin` in `~/.local/share/opendive/whisper/`, or set `OPENDIVE_WHISPER_SERVER` / `OPENDIVE_WHISPER_MODEL`. The app starts the server on `127.0.0.1:8178` on demand. See [docs/linux.md](./docs/linux.md).

## Providers

| Provider | Role | Key variable | Default model | Notes |
| --- | --- | --- | --- | --- |
| Gemini Live (default) | Real-time voice + screen | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | `gemini-4-live` | 16 kHz PCM audio, changed JPEG frames, tool calls, session resumption |
| OpenAI Realtime | Real-time voice + screen | `OPENAI_API_KEY` | `gpt-realtime-2.1` | 24 kHz resampled audio, OpenAI-style realtime event loop |
| OpenRouter realtime | Real-time voice + screen | `OPENROUTER_API_KEY` | `google/gemini-3.8-live` | OpenAI-style event loop at OpenRouter's realtime endpoint |
| Local Whisper | Speech-to-text | none | `whisper-server` on loopback | Preferred when installed; offline |
| DeepSeek | Legacy actor, background planner, fallback ASR | `DEEPSEEK_API_KEY` | `deepseek-flash` actor, `deepseek-asr` ASR | Optional; also used for `task` delegate |
| NVIDIA NIM | Legacy actor and fallback ASR | `NVIDIA_API_KEY` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | Optional; no longer used by the live path |
| OpenRouter chat (legacy actor) | Legacy actor, background planner | `TRUSTEDROUTER_API_KEY` | none | TrustedRouter key for the chat planner when selected |
| `OPENDIVE_API_KEY` or `OPENROUTER_API_KEY` | `deepseek/deepseek-chat` | `OPENDIVE_PROVIDER=openrouter`, chat-completions planner only |
| TrustedRouter chat | Legacy actor, background planner | `TRUSTEDROUTER_API_KEY` | `anthropic/claude-haiku-5.5` | `OPENDIVE_PROVIDER=trustedrouter`, chat-completions planner only |
| Custom OpenAI-compatible / Ollama | Legacy planner actor | `TRUSTEDROUTER_API_KEY` | none | TrustedRouter key for the chat planner when selected |
| `OPENDIVE_API_KEY` (optional for local Ollama) | `qwen2.5vl:7b` for Ollama or `gpt-4o-mini` for compatible | `OPENDIVE_PROVIDER=ollama` or `compatible` with `OPENDIVE_BASE_URL` and `OPENDIVE_MODEL`; needs image input and tool calls |

`OPENDIVE_LIVE_PROVIDER=auto|gemini|openai|openrouter|none` controls live selection. `auto` prefers Gemini, then OpenRouter, then OpenAI when a key exists. With no live key, Opendive falls back to local Whisper speech-to-text (or DeepSeek/NIM ASR) plus the legacy step planner.

Full environment reference: [docs/providers.md](./docs/providers.md).

## What leaves your computer

Read [SECURITY.md](./SECURITY.md) and [docs/security.md](./docs/security.md) before pointing Opendive at a sensitive desktop.

- **Live provider:** while a live session is active, the provider you selected receives microphone audio around speech and changed screen JPEG frames at native resolution, capped at about 1 frame per second. The local speech gate drops silence and steady background audio; on Linux, echo cancellation subtracts speaker output from the microphone before streaming.
- **Legacy planner and background delegate:** the configured DeepSeek, NVIDIA NIM, or custom OpenAI-compatible endpoint receives task text, recent action history, and a screenshot per step. Live `task` delegation uses the same shared live frames and executor.
- **Speech-to-text:** local Whisper stays on the machine. If it is unavailable, a WAV clip of one utterance is sent to DeepSeek ASR or NVIDIA NIM Omni.
- **Local files:** keys, settings, session history, and the portal token live in `~/.config/opendive/` with owner-only permissions. Keys are never returned to renderers or logged.
- **Updates:** packaged builds can check GitHub Releases through `electron-updater`. There is no telemetry and no hosted Opendive backend; nothing else is uploaded by the app.
- **Screen content is data:** Opendive treats screen content as untrusted input, but full-screen frames still leave your machine when a model provider is configured. Close password managers and private windows first.

## Safety and controls

- **Confirmation gate:** a deterministic local policy runs outside the model. Consequential actions (send, submit, delete, pay, publish, message, share, upload, approve, and similar, plus destructive typed shell commands and closing shortcuts in risky or close tasks) pause in the island with Approve and Deny controls and an action summary. The gate applies to live `act` batches, the background delegate, and the legacy planner. Three denials stop a legacy task. The rules are regex heuristics, not a semantic classifier.
- **Stop controls:** use the island Stop button, `Ctrl+Shift+Escape`, `npm run cli -- stop` (`opendive stop` via `SIGUSR1`), or the tray menu's Stop session. Pending confirmation requests resolve as denied on stop, and held pointer buttons or modifiers are released in `finally` blocks. Pressing Esc twice to hide the bar is not implemented.
- **Voice controls:** `Ctrl+Shift+M` pauses or resumes listening (pausing ends the live session and stops the mic stream). `Ctrl+Shift+Space` focuses the island.
- **Cursor-only policy:** live and delegated runs never open apps or URLs in the background. `launch` actions are rejected and the model must click the dock, launcher, or browser address bar and act visibly through the cursor and keyboard. Clicks on the Opendive bar itself are rejected.
- **Action verification:** changed-pixel comparison rejects stale targets whose region changed since the frame the model saw, skips a third identical batch on an unchanged screen, waits for the screen to settle after actions, and returns a fresh frame with each tool result. The live `check(question?)` tool compares the newest frame with the frame before the last action and returns facts (changed pixels, elapsed time, accessible-control changes, and visible controls). A done verifier refuses unverified success claims until `check` or screen evidence confirms them.
- **Approval preview and semantic risk:** confirmation cards show a compact crop of the latest frame around the target point or box with a highlight and control label. Deterministic policy now inspects accessible control labels, action targets, and OCR labels when the point is not on a known accessible control, plus always-dangerous key chords. An optional typed decider handles ambiguous labelled clicks after typing and non-simple `check` questions without touching the audio hot path.
- **Portal consent:** screen capture and input require the GNOME portal grant. Restore tokens are saved only for pointer and keyboard grants with mode `0600`.
- **Same-user boundary:** Opendive runs with your user privileges; policy is enforced in-process, not by an OS sandbox.

## Features

- **Continuous live voice and screen** with Gemini Live (default), OpenAI Realtime, or OpenRouter realtime, including barge-in, server VAD, transcripts, tool-call cancellation, and reconnect handling.
- **AT-SPI accessibility targeting on Linux:** `find(target)` looks up a named control through the accessibility tree, `show_numbers()` draws numbered badges on clickable controls and returns their click boxes, and `click @"Control name"` resolves a target through a fresh lookup at dispatch time. A small optional Python helper (`native/linux/atspi_find.py`) filters secret-like control names; apps without accessibility fall back to visual frames.
- **Exact native-resolution capture** through combined XDG ScreenCast v5 and RemoteDesktop v2 portals with GStreamer `pipewiresrc`. Validated at 1920x1080 logical desktop size.
- **Pixel-aware frame streaming:** grayscale thumbnails detect real screen changes and ignore cursor-sized noise. Uploads are paced at up to the provider limit (about 1 fps while active, slower when idle) with an idle keepalive.
- **Echo cancellation and audio gate:** on Linux, a transient PulseAudio/PipeWire `module-echo-cancel` source pairs the default microphone and speaker; a local `LiveAudioGate` forwards only audio around speech.
- **Local Whisper speech-to-text** through a loopback `whisper-server` with speculative early transcription during the trailing silence pause (discarded if speech resumes), DeepSeek ASR and NVIDIA NIM Omni fallbacks, plus ffmpeg 16 kHz capture and adaptive VAD.
- **Background delegate planner:** live `task(op="delegate"|"status"|"stop", text)` hands a long multi-step job to the DeepSeek/NIM planner while the conversation stays live. With `OPENDIVE_STREAM_PLANNER` on (default for DeepSeek), it streams command lines and dispatches each line as it arrives, re-plans on external screen changes, verifies done claims, and falls back to the step loop if the stream fails before any action. The delegate owns the acting turn and receives a note when it finishes.
- **Visible control:** a lime beacon cursor with glide, click ripples, labels, and numbered AT-SPI badges; clicks on the bar are blocked; the cursor-only policy prevents hidden background launches.
- **Dynamic-island bar, glass settings panel, and session history:** hover expansion, write-only key fields, provider and model pickers, microphone source, glass level, today's session log, and a rolling 24-hour local history file.
- **In-app updates in packaged builds:** check GitHub Releases from Settings, download in place, and install on restart while keeping keys, preferences, and history. Source runs report updates as unsupported.
- **CLI and dry runs:** `doctor`, `run` with `--virtual` or `--model mock`, `portal-capture`, `transcribe`, `listen`, and `stop`; JSONL event logs under `runs/`.
- **Cross-platform packaging:** electron-builder targets Linux AppImage/tar.gz, macOS dmg/zip (x64 and arm64), and Windows NSIS x64. Linux GNOME Wayland is validated; macOS and Windows bridges are experimental and unsigned.

## How it works

```text
+------------------------------ Electron ------------------------------+
| dynamic island (bar)            overlay (fullscreen, click-through)  |
| orb, mic, play, stop            lime beacon cursor, badges, marks    |
| hover: input, status, history   settings: glass panel                |
+------------------+------------------------------+-------------------+
                   | IPC                          | IPC
+------------------v------------------------------v-------------------+
|                      Live session (src/live.ts)                     |
|  gated mic PCM -> Gemini Live / OpenAI Realtime / OpenRouter         |
|  changed screen JPEG frames -> model sees screen at about 1 fps      |
|  tools: act(lines), apps(query), show_numbers(), find(target),       |
|         check(question?), task(op, text), say(text)                  |
|  line parser: click, click box, type, press, scroll, drag, wait ...  |
+--------+----------------------------+-------------------------------+
         |                            |
+--------v--------+          +--------v-------------------------------+
| Portal capture  |          | PortalExecutor + cursor-only policy    |
| ScreenCast v5   |          | RemoteDesktop Notify* input, visible   |
| GStreamer 4 fps |          | cursor glide, confirmation gate        |
+-----------------+          +----------------------------------------+
```

### Live command lines

`act(lines)` accepts one command per line with coordinates from 0 to 1000 over the full screen:

```text
click X Y [left|right|middle] [xN]
click box X1 Y1 X2 Y2
click @"Control name"
double @"Control name"
rightclick @"Control name"
double X Y
rightclick X Y
move X Y
drag X1 Y1 X2 Y2
scroll X Y DX DY
scroll up|down
type "text"
press KEY+KEY
open "app name or https://url"
wait MS
say "text"
done "summary"
note "text"
```

The parser tolerates bullets, numbering, quotes, casing, and JSON-encoded strings. Invalid lines are rejected with a reason instead of guessed. `click box` aims at the exact center of a target rectangle. `@target` syntax resolves a named control through AT-SPI at dispatch time with a fresh lookup; if no accessible control matches, the model falls back to `show_numbers` or `click box` on the visible frame. In live and delegated runs, `open` and background launch are rejected by the cursor-only policy; open apps and URLs visibly through the interface.

### PC control details

- **Eyes:** combined XDG ScreenCast v5 and RemoteDesktop v2 session (`dbus-next`), GStreamer `pipewiresrc` capture, latest-frame ring buffer.
- **Hands:** `PortalExecutor` sends absolute pointer motion, buttons, drags, wheel ticks, keysym typing, key chords, and portal launches. Pointer movement is interpolated so the cursor visibly glides before clicking.
- **Visible cursor:** the full-screen transparent overlay draws a lime orbit-ring beacon with a center dot, crosshair ticks, trail dots, click ripples, and a label while moving. AT-SPI `show_numbers()` adds numbered badges.
- **Launch resolution:** Linux resolves installed applications from `.desktop` entries and reports running status from `/proc`. Ambiguous names return candidates instead of guessing. The legacy launch helper uses `gtk-launch` for desktop entries and `xdg-open` for URLs; the live path keeps the cursor-only policy.
- **macOS and Windows:** experimental Electron `desktopCapturer` plus the JXA and PowerShell helpers in `native/` and the renderer WebAudio microphone path. Live CLI portal runs remain Linux-only.

### Legacy step loop and CLI

`AgentSession` remains for CLI runs, virtual dry runs, environments without a live key, and the background delegate. It uses one `computer_action` tool call per step through the DeepSeek/NIM or custom OpenAI-compatible gateway, deterministic confirmation rules, and instant local commands.

```bash
npm run cli -- doctor
npm run cli -- run --task "type hello from opendive" --virtual
npm run cli -- run --task "play 2048" --model mock --virtual
npm run cli -- portal-capture --seconds 6
npm run cli -- transcribe --file voice.wav
npm run cli -- listen --run
npm run cli -- stop
```

`run` flags: `--task "..."` (required), `--virtual` (dry run), `--model mock|auto|deepseek|nim|openrouter|trustedrouter|ollama|compatible`, `--provider deepseek|nim|openrouter|trustedrouter|ollama|compatible`, `--image path.jpg` (with `--virtual`), `--no-confirm` (tests only), `--no-local`, `--steps N`.

Instant local commands skip the model in the legacy/CLI path: `type hello`, `scroll down 5`, `scroll up 3`, `press ctrl+l`, `label Ship it`, `next tab`, `previous tab`, `zoom in`, `zoom out`, and `reset zoom`. The `open` local command is rejected by the cursor-only policy in the current build. Simple app names resolve from installed desktop entries in the legacy launcher when available.

### Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+Space` | Focus the island |
| `Ctrl+Shift+M` | Pause or start voice |
| `Ctrl+Shift+Escape` | Emergency stop |

## Configuration

Environment variables live in `.env` (gitignored, recommended mode `0600`) or the process environment. Settings saved from the app override provider keys, model choices, always-listen, microphone input, and glass level for the running install.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | none | Google AI Studio key for Gemini Live |
| `OPENAI_API_KEY` | none | OpenAI key for Realtime |
| `OPENROUTER_API_KEY` | none | OpenRouter key for realtime |
| `OPENDIVE_LIVE_PROVIDER` | `auto` | `auto`, `gemini`, `openai`, `openrouter`, `none` |
| `OPENDIVE_GEMINI_LIVE_MODEL` | `gemini-4-live` | Gemini Live model |
| `OPENDIVE_OPENAI_REALTIME_MODEL` | `gpt-realtime-2.1` | OpenAI Realtime model |
| `OPENDIVE_OPENROUTER_LIVE_MODEL` | `google/gemini-3.8-live` | OpenRouter realtime model |
| `OPENDIVE_ALWAYS_LISTEN` | `1` | Start live session or voice listening on launch |
| `OPENDIVE_LIVE_AEC` | enabled | Set to `0` to disable Linux echo cancellation |
| `OPENDIVE_VOICE_ASR_PROVIDER` | `auto` | `auto`, `whisper`, `deepseek`, `nim` |
| `OPENDIVE_WHISPER_SERVER` | auto-detected | Path to `whisper-server` |
| `OPENDIVE_WHISPER_MODEL` | auto-detected | Path to a ggml whisper model |
| `OPENDIVE_WHISPER_PORT` | `8178` | Loopback port for local whisper server |
| `OPENDIVE_AUDIO_INPUT` | `default` | PulseAudio/PipeWire source for ffmpeg |
| `OPENDIVE_AUDIO_FORMAT` | `pulse` | ffmpeg input format |
| `OPENDIVE_VOICE_SILENCE_MS` | `400` | Silence that ends an utterance |
| `OPENDIVE_VOICE_START_TIMEOUT_MS` | `8000` | Give up if no speech starts |
| `OPENDIVE_VOICE_MAX_MS` | `15000` | Maximum utterance length |
| `OPENDIVE_CAPTURE_FPS` | `4` | Capture frame rate |
| `OPENDIVE_CAPTURE_WIDTH`, `OPENDIVE_CAPTURE_HEIGHT` | `1920`, `1080` | Capture fallback size; live portal uses native logical size |
| `OPENDIVE_JPEG_QUALITY` | `75` | JPEG quality |
| `DEEPSEEK_API_KEY` | none | Optional legacy actor, delegate planner, or DeepSeek ASR |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek actor and ASR base URL |
| `OPENDIVE_PROVIDER` | `auto` | Legacy actor slot: `auto`, `deepseek`, `nim`, `openrouter`, `trustedrouter`, `ollama`, `compatible` |
| `OPENDIVE_MODEL` | provider-specific | Legacy actor model (`deepseek-flash` for DeepSeek) |
| `OPENDIVE_BASE_URL` | provider-specific | Optional actor base URL override |
| `TRUSTEDROUTER_API_KEY` | none | TrustedRouter key for the chat planner when selected |
| `OPENDIVE_API_KEY` | none | Generic actor key for OpenRouter chat, Ollama, or compatible slots |
| `NVIDIA_API_KEY` | none | Optional legacy actor or fallback ASR |
| `NVIDIA_BASE_URL` | `https://integrate.api.nvidia.com/v1` | NVIDIA NIM base URL |
| `OPENDIVE_NIM_MODEL` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | NVIDIA NIM actor model |
| `OPENDIVE_CONFIRM` | `1` | Set to `0` only for tests |
| `OPENDIVE_DECIDER` | `local` | Optional decider: `local`, `structured`, `jev`, `openrouter-jev` |
| `OPENDIVE_DECIDER_TIMEOUT_MS` | `1500` | Decider request timeout (50 to 10000 ms) |
| `TYPESAFE_API_KEY` | none | TypeSafe key for the `jev` decider |
| `TYPESAFE_BASE_URL` | `https://api.typesafe.ai/v1` | TypeSafe System One base URL |
| `OPENDIVE_STREAM_PLANNER` | on for DeepSeek, off otherwise | Stream line-by-line background planning |
| `OPENDIVE_DEBUG` | `0` | Echo UI events to stderr |

See [docs/providers.md](./docs/providers.md) for every provider variable, custom endpoint setup, and local config files.

Files under `~/.config/opendive/`:

| File | Purpose |
| --- | --- |
| `keys.json` | Keys added through Settings (mode `0600`, write-only to renderer) |
| `settings.json` | Provider, model IDs, voice, and capture preferences (mode `0600`) |
| `live-history.json` | Rolling 24-hour session history (mode `0600`) |
| `portal-session.json` | Portal restore token (mode `0600`) |
| `opendive.pid` | Running Electron PID for `opendive stop` |

## FAQ

**What is Opendive?**
An open-source Skydive alternative and computer-use agent for the desktop. It hears a spoken or typed request, looks at your screen, and acts with native mouse and keyboard input through the GNOME desktop portal. See the [Skydive alternative comparison](https://bot-hari-01.github.io/opendive/skydive-alternative/).

**Is it free?**
Yes. MIT licensed with source on GitHub. You bring your own model provider key. Local Whisper speech-to-text is optional and free.

**Which providers work?**
Gemini Live is the default (`gemini-4-live`), with OpenAI Realtime (`gpt-realtime-2.1`) and OpenRouter realtime (`google/gemini-3.8-live`). Local whisper.cpp handles speech-to-text when no live key is configured, with DeepSeek ASR and NVIDIA NIM fallbacks. The legacy planner and background delegate also support DeepSeek, NVIDIA NIM, OpenRouter chat, TrustedRouter, Ollama, and any OpenAI-compatible endpoint through `OPENDIVE_PROVIDER`, `OPENDIVE_BASE_URL`, `OPENDIVE_MODEL`, and `OPENDIVE_API_KEY`.

**Which platforms are supported?**
Linux GNOME Wayland on Ubuntu 24.04 is validated. Windows and macOS builds are experimental and unsigned; the CLI live portal path is Linux-only. Mac and Windows use Electron `desktopCapturer` and native helper scripts.

**Does it need Python?**
No for the core app. Optional Linux AT-SPI lookup (`find` and `show_numbers`) uses `python3` with PyGObject and the Atspi typelib when available and falls back to visual frames otherwise.

**What data leaves my computer?**
Only requests to the provider you configure: gated microphone audio and changed screen frames for the live provider, screenshots and task text for the legacy planner or background delegate, one WAV clip for DeepSeek/NIM ASR, and short decider questions with control labels or check facts when you enable `OPENDIVE_DECIDER` beyond `local`. See [SECURITY.md](./SECURITY.md).

**How do I stop it?**
Use the island Stop button, `Ctrl+Shift+Escape`, `npm run cli -- stop`, or the tray's Stop session. Pressing Esc twice is not implemented. Pausing voice with `Ctrl+Shift+M` ends the live session and stops the mic stream.

**Why did `open` fail in live mode?**
Live and delegated runs follow a cursor-only policy. Background app and URL launches are deliberately rejected; open apps and URLs visibly by clicking the dock, launcher, or browser address bar.

**How do I reset portal consent?**
Quit Opendive and delete `~/.config/opendive/portal-session.json`, then run again and turn **Allow Remote Interaction** ON in the GNOME dialog.

## Comparison with OpenAI Skydive, Freefall, and Opensky

This table reflects this repository and public project documentation reviewed on 2026-12-16. The Freefall column was checked against its repository README, LICENSE, docs, and release notes at that date; features of other projects change, so check their upstream docs before relying on a row.

| | Opendive | OpenAI Skydive | Freefall (verified 2026-12-16) | Opensky |
| --- | --- | --- | --- | --- |
| License and source | MIT, source on GitHub | Closed, in the ChatGPT desktop app | MIT, source on GitHub (Freefall LICENSE) | MIT, source on GitHub |
| Platforms | Linux GNOME Wayland validated; macOS and Windows experimental and unsigned | macOS ChatGPT desktop app (public rollout documented December 2026) | macOS 14+; Windows MSI and Linux AppImage in preview, unsigned (Freefall README) | macOS, Windows, Linux downloads; GNOME Wayland from source |
| Voice and screen live loop | Gemini Live, OpenAI Realtime, OpenRouter | Live screen video and microphone audio in ChatGPT | Streams screen frames and voice, starts acting while you speak, and has live mode preview with OpenAI Realtime, Gemini Live, and Gemini Computer Use (Freefall README) | Gemini Live, OpenRouter, OpenAI Realtime, plus local/offline options |
| Bring your own model | Gemini, OpenAI, OpenRouter, TrustedRouter, DeepSeek, NVIDIA NIM, custom OpenAI-compatible base URL | OpenAI models in ChatGPT | OpenAI, Anthropic, Gemini, OpenRouter, Ollama, LM Studio, vLLM, OpenAI-compatible servers, and ChatGPT via Codex CLI (Freefall README) | ChatGPT via Codex, Gemini, OpenAI Realtime, OpenRouter, OpenAI-compatible, DeepSeek, Ollama |
| Local speech-to-text | Optional local whisper.cpp server; DeepSeek/NIM fallback | Not documented as local in reviewed materials | Optional local whisper.cpp server via `--stt whisper-local`, loopback only (Freefall README) | Optional local Whisper |
| Linux native path | XDG ScreenCast + RemoteDesktop portals, PipeWire/GStreamer; no root or ydotool | Not available on Linux in reviewed materials | Linux AppImage preview for X11 and Wayland via desktop portals, with AT-SPI accessibility reading (Freefall v0.2.3 release notes) | Linux builds target X11 and Hyprland; GNOME Wayland uses portals from source |
| Accessibility targeting | Linux AT-SPI `find` and `show_numbers` via optional Python helper, with visual fallback | Not documented in reviewed materials | Reads the target app's accessibility tree into numbered elements with a pre-action re-check; live `find` uses accessibility first and a grounding model fallback (Freefall README) | Local active-window control lookup documented with differing behavior |
| Background delegate planner | Live `task` delegates long jobs to the DeepSeek/NIM planner | Not documented in reviewed materials | Streaming planner runs each command line as it completes; live `task` hands longer work to the regular planner; MCP and brain servers documented (Freefall README) | Not documented in the public README reviewed |
| Consequential action approval | Deterministic local gate for live, delegate, and legacy paths with Approve/Deny card | Confirmation before messages and permanent deletes per public docs | Safety gate with rules, risk, confirmation, and a typed decision model; asks before sending, deleting, paying, or entering a password (Freefall README) | Review prompts with Allow once or Cancel |
| Stop controls | Island Stop, `Ctrl+Shift+Escape`, `opendive stop`, tray Stop | Stop control in the app | Esc twice stops everything, touching the mouse or keyboard pauses, and Esc stops speech (Freefall README) | Stop button/tray, Esc to stop, Esc twice to hide bar |
| Distribution | Source first; tag-driven CI for AppImage/tar.gz, dmg/zip, NSIS; pre-release and unsigned for non-Linux | Included with eligible ChatGPT plans | macOS DMG, Windows MSI preview (unsigned), Linux AppImage preview, one-line installer with SHA-256 check, and source build via `make app` (Freefall README) | GitHub Releases installers and archives |

## Documentation

- [docs/linux.md](./docs/linux.md): dependencies, GNOME portal setup, running from source, echo cancellation, AT-SPI helper, building the AppImage and tar.gz.
- [docs/providers.md](./docs/providers.md): every provider, environment variable, model default, custom endpoint, and local config file.
- [docs/BENCHMARKS.md](./docs/BENCHMARKS.md): measured local smoke benchmarks and how to reproduce them.
- [docs/demo-script.md](./docs/demo-script.md): 30 to 60 second demo storyboard with voice commands in text.
- [SECURITY.md](./SECURITY.md) and [docs/security.md](./docs/security.md): threat model, data flow, controls, and reporting.
- [docs/PLAN.md](./docs/PLAN.md): architecture notes and remaining work.
- [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), [SUPPORT.md](./SUPPORT.md), [CHANGELOG.md](./CHANGELOG.md).

## Development

```bash
npm run build        # tsc strict build + copy renderer assets to dist/
npm test             # build + Node test runner suites
npm run dist:linux   # electron-builder AppImage + tar.gz in release/
npm run dist:mac     # electron-builder dmg + zip (run on macOS)
npm run dist:win     # electron-builder NSIS (run on Windows)
npm start            # Electron dynamic island, overlay, live session
node scripts/bench-smoke.mjs   # local parse and frameDiff timings after build
```

Preview the landing page:

```bash
python3 -m http.server 4173 --directory site
# http://127.0.0.1:4173/
```

Project layout:

```text
opendive/
  src/
    types.ts, config.ts, cli.ts
    live.ts                 # Gemini Live, OpenAI Realtime, OpenRouter backends
    core/                   # liveCommands.ts, frameDiff.ts, session.ts, policy.ts, frames.ts, logger.ts
    model/                  # legacy DeepSeek/NIM actor gateway, schema, prompts, mock
    platform/               # portal.ts, capture.ts, keys.ts, injector.ts, native.ts
    voice/                  # recorder.ts, aec.ts, asr.ts (Whisper server, DeepSeek, NIM), index.ts
    electron/               # main.ts, preload.ts, renderer/ (island, overlay, settings)
  test/                     # core.test.ts, model.test.ts, voice.test.ts, targeting.test.ts, atspiBridge.test.ts, liveLocal.test.ts, phase2.test.ts
  native/                   # Linux AT-SPI helper, macOS JXA and Windows PowerShell helpers
  scripts/                  # postbuild.mjs, clean.mjs, bench-smoke.mjs
  site/                     # landing page, Skydive alternative page, download resolver
  docs/                     # linux.md, providers.md, BENCHMARKS.md, demo-script.md, security.md, PLAN.md
  .github/workflows/        # ci.yml, release.yml, pages.yml
```

Automated checks run `npm run build` and `npm test`; see [docs/BENCHMARKS.md](./docs/BENCHMARKS.md) for the latest measured test count and timing recorded on this machine.

### Status and known limits

- Strict TypeScript build and unit tests cover parsing, frame diff, policy, session loop, model gateway, ASR, VAD, live audio gate, and renderer syntax.
- Live voice and screen sessions are validated against real Gemini Live on GNOME Wayland with native-resolution portal capture, RemoteDesktop input, dynamic island, beacon cursor, and the glass settings panel.
- macOS and Windows native bridges and installers remain experimental and unsigned; `desktopCapturer` and native helpers have not been validated on real hardware here.
- Live confirmation uses deterministic policy, semantic control-label checks, dangerous key chords, and coordinate review, with an optional typed decider for ambiguous cases. There is no foundation-model safety classifier on the live hot path.
- The confirmation gate can over-block or miss novel risky actions. Review consequential screens before approving.
- Spoken agent replies (TTS) are not implemented yet; `say` and `done` appear as bar text and history.
- Esc twice to hide the bar is not implemented.
- No OS-enforced sandbox or target-app screen redaction is implemented. Provider privacy terms apply to screen and audio streams.

## Contributing and license

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). Keep changes dependency-light, TypeScript-first, and covered by tests.

MIT. See [LICENSE](./LICENSE).
