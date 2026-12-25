# Opendive

[![CI](https://github.com/BOT-HARI-01/opendive/actions/workflows/ci.yml/badge.svg)](https://github.com/BOT-HARI-01/opendive/actions/workflows/ci.yml)
[![Mobile CI](https://github.com/BOT-HARI-01/opendive/actions/workflows/mobile.yml/badge.svg)](https://github.com/BOT-HARI-01/opendive/actions/workflows/mobile.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-c8ff4d?style=flat-square)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v0.4.0-c8ff4d?style=flat-square)](https://github.com/BOT-HARI-01/opendive/releases)

**Opendive is an open-source Skydive alternative: a real-time voice and screen computer-use agent for the desktop.** It is built with TypeScript, Node.js, and Electron. GNOME Wayland on Ubuntu 24.04 is the validated backend; macOS and Windows builds are experimental.

Opendive listens to your voice, watches changed screen frames at native resolution, and acts through the XDG desktop portals with a visible lime beacon cursor plus direct system tools for files, terminals, settings, windows, apps, and clipboard. First-run onboarding picks a provider, checks permissions and Chrome accessibility, and offers an offline local-command demo with no key. Control modes let you choose dry-run previews, guide-only pointing, background tool work, or full drive control. A compact dynamic-island control bar stays on top, and a glass settings panel manages providers, keys, voice, capture, control mode, and session history.

- Publisher: `BOT-HARI-01` | Version: `0.4.0` | License: [MIT](./LICENSE)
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

**Status: v0.4.0 published.** Linux x64 AppImage and tar.gz, macOS arm64/x64 builds, and the Windows x64 installer are attached to the [v0.4.0 release](https://github.com/BOT-HARI-01/opendive/releases/tag/v0.4.0) (macOS and Windows builds are experimental). You can also build from source with the commands below. Older `v0.2.x` releases remain published for history and are superseded by v0.4.0.

```bash
# Linux x64: download the v0.4.0 assets, then verify and run
sha256sum -c SHA256SUMS
chmod +x Opendive-Linux-0.4.0-x86_64.AppImage
./Opendive-Linux-0.4.0-x86_64.AppImage
```

Each tag release publishes `SHA256SUMS`, per-artifact keyless Sigstore bundles (`*.sigstore.json`), and GitHub build provenance attestations (`*.attestation.json`). Verify with `cosign verify-blob` and `gh attestation verify` using the commands in [docs/SIGNING.md](./docs/SIGNING.md). Linux binaries are unsigned and verified by checksums and signatures. macOS builds are ad-hoc signed or unsigned and not notarized because Apple notarization requires a paid Apple Developer account. Windows installers are signed through the free SignPath Foundation only when the repository signing variables and secret are configured; otherwise they stay unsigned. No paid signing account or fake secret is used.

| Platform | Assets produced by electron-builder | Command | Status |
| --- | --- | --- | --- |
| Linux x64 | `Opendive-Linux-<version>-x86_64.AppImage`, `Opendive-Linux-<version>-x64.tar.gz` | `npm run dist:linux` | Validated target; unsigned binary verified by SHA256SUMS, keyless Sigstore, and build provenance |
| macOS arm64 | `Opendive-macOS-<version>-arm64.dmg`, `.zip` | `npm run dist:mac` on macOS | Experimental, ad-hoc signed or unsigned, not notarized |
| macOS x64 | `Opendive-macOS-<version>-x64.dmg`, `.zip` | `npm run dist:mac` on macOS | Experimental, ad-hoc signed or unsigned, not notarized |
| Windows x64 | `Opendive-Setup-<version>-x64.exe` (NSIS) | `npm run dist:win` on Windows | Experimental; signed via SignPath Foundation only when configured, otherwise unsigned |

Packaging writes to `release/`. Linux build instructions are in [docs/linux.md](./docs/linux.md). AppImages may need `chmod +x` and, when FUSE is unavailable, `--appimage-extract-and-run`.

## Mobile (Android)

The `mobile/` directory contains a Kotlin Multiplatform Android app that talks directly to the same live providers as desktop: Gemini Live (`gemini-4-live`, `gemini-3.8-live`) and OpenAI Realtime (`gpt-realtime-2.1`, `gpt-realtime-2.1-mini`). It uses your own API keys, encrypted on-device with Android Keystore; no keys are bundled or needed for builds and tests. The app requires Android 14 (API 34) or later and builds with JDK 21 against Android SDK Platform 36.0 (`compileSdk 36`, `arm64-v8a`).

```sh
cd mobile
JAVA_HOME=/path/to/jdk-21 ./gradlew :shared:testAndroidHostTest :androidApp:assembleDebug :androidApp:lintRelease
adb install -r androidApp/build/outputs/apk/debug/androidApp-debug.apk
```

The `Mobile CI` workflow (`.github/workflows/mobile.yml`) runs shared host tests, debug APK assembly, and release lint, uploads the debug APK, and smoke-tests install and launch on Android 14, 15, and 16 emulators. See [mobile/README.md](./mobile/README.md) for setup, usage, live session behavior, security, and signed release steps, and [mobile/docs/benchmark.md](./mobile/docs/benchmark.md) for measured capture and latency notes.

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

First launch opens onboarding. Pick Gemini Live, OpenAI Realtime, OpenRouter, Ollama on localhost, a custom OpenAI-compatible gateway, or **Skip for now (offline demo)** to run local commands with no key. Onboarding also checks permissions and Chrome accessibility. Reopen it from Settings with **Open setup guide**. See [docs/linux.md](./docs/linux.md).

The development `npm start` script runs Electron through XWayland with `--ozone-platform=x11 --no-sandbox`. No root, `/dev/uinput`, `ydotool`, or X11-only input path is needed.

Optional local Whisper: place `whisper-server`, `ggml-tiny.en.bin`, or `ggml-base.en.bin` in `~/.local/share/opendive/whisper/`, or set `OPENDIVE_WHISPER_SERVER` / `OPENDIVE_WHISPER_MODEL`. The app starts the server on `127.0.0.1:8178` on demand. See [docs/linux.md](./docs/linux.md). An optional local GigaAM v4 recognizer (Russian/English) is available with `OPENDIVE_VOICE_ASR_PROVIDER=gigaam`; see [Optional local Russian and English transcription](#optional-local-russian-and-english-transcription).

## Providers

| Provider | Role | Key variable | Default model | Notes |
| --- | --- | --- | --- | --- |
| Gemini Live (default) | Real-time voice + screen | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | `gemini-4-live` | 16 kHz PCM audio, changed JPEG frames, tool calls, session resumption |
| OpenAI Realtime | Real-time voice + screen | `OPENAI_API_KEY` | `gpt-realtime-2.1` | 24 kHz resampled audio, OpenAI-style realtime event loop |
| OpenRouter realtime | Real-time voice + screen | `OPENROUTER_API_KEY` | `google/gemini-3.8-live` | OpenAI-style event loop at OpenRouter's realtime endpoint |
| Local Whisper | Speech-to-text | none | `whisper-server` on loopback | Preferred when installed; offline |
| Local live (opt-in) | Local voice transcripts + screen | none | `qwen3-vl-4b` on loopback llama.cpp | Env-only opt-in (`OPENDIVE_LIVE_PROVIDER=local`); never selected by `auto`; experimental, mixed real desktop results in published tests |
| GigaAM v4 (optional local) | Speech-to-text (Russian/English) | none | `gigaam-v4` | `OPENDIVE_VOICE_ASR_PROVIDER=gigaam` + `OPENDIVE_GIGAAM_DIR`; explicit-only, offline, disables live audio providers; see [Optional local Russian and English transcription](#optional-local-russian-and-english-transcription) |
| DeepSeek | Legacy actor, background planner, fallback ASR | `DEEPSEEK_API_KEY` | `deepseek-flash` actor, `deepseek-asr` ASR | Optional; also used for `task` delegate |
| NVIDIA NIM | Legacy actor and fallback ASR | `NVIDIA_API_KEY` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | Optional; no longer used by the live path |
| OpenRouter chat (legacy actor) | Legacy actor, background planner | `OPENDIVE_API_KEY` or `OPENROUTER_API_KEY` | `deepseek/deepseek-chat` | `OPENDIVE_PROVIDER=openrouter`, chat-completions planner only |
| Custom OpenAI-compatible / Ollama | Legacy planner actor | `OPENDIVE_API_KEY` (optional for local Ollama) | `qwen2.5vl:7b` for Ollama or `gpt-4o-mini` for compatible | `OPENDIVE_PROVIDER=ollama` or `compatible` with `OPENDIVE_BASE_URL` and `OPENDIVE_MODEL`; needs image input and tool calls |

`OPENDIVE_LIVE_PROVIDER=auto|gemini|openai|openrouter|local|none` controls live selection. `auto` prefers Gemini, then OpenRouter, then OpenAI when a key exists, and never selects `local`. The `local` live provider is opt-in only through the environment, requires a loopback llama.cpp-compatible server at `OPENDIVE_LOCAL_LIVE_URL` (default `http://127.0.0.1:8094/v1`), and is not restored from saved Settings. With no live provider, Opendive falls back to local Whisper speech-to-text (or DeepSeek/NIM ASR) plus the legacy step planner.

Onboarding and Settings provide one-click presets for Gemini Live, OpenAI Realtime, OpenRouter, Ollama on localhost, and a custom OpenAI-compatible gateway. Preset validation checks keys, base URLs, and model names before saving; OpenRouter configures the live provider and planner together, Ollama is restricted to loopback URLs, and non-loopback custom gateways require a key. **ChatGPT via Codex CLI** is detected honestly: Opendive checks for `codex` on `PATH` and shows its version, but in-app routing through Codex is not implemented in this build and the preset saves nothing. Skipping onboarding enables offline demo mode with local commands only (`label`, `show numbers`, `scroll`, `type`, `press`, next or previous tab, and zoom); offline demo rejects app and URL launches. Live and system-tool launches are governed separately by the control mode gate described below.

Full environment reference: [docs/providers.md](./docs/providers.md).

## What leaves your computer

Read [SECURITY.md](./SECURITY.md) and [docs/security.md](./docs/security.md) before pointing Opendive at a sensitive desktop.

- **Live provider:** while a live session is active, the provider you selected receives microphone audio around speech and changed screen JPEG frames at native resolution, capped at about 1 frame per second. The local speech gate drops silence and steady background audio; on Linux, echo cancellation subtracts speaker output from the microphone before streaming. OpenRouter is also supported alongside Gemini and OpenAI.
- **Local live provider (opt-in):** with `OPENDIVE_LIVE_PROVIDER=local`, local Whisper transcripts and changed screen frames go only to the loopback llama.cpp server you start on this machine. Nothing leaves the computer through a live provider; local tool calls still follow the same mode, confirmation, and verification gates.
- **Legacy planner and background delegate:** the configured DeepSeek, NVIDIA NIM, or custom OpenAI-compatible endpoint receives task text, recent action history, and a screenshot per step. Live `task` delegation uses the same shared live frames and executor.
- **Speech-to-text:** local Whisper and optional local GigaAM v4 stay on the machine. If neither is selected, a WAV clip of one utterance is sent to DeepSeek ASR or NVIDIA NIM Omni.
- **Local files:** keys, settings, session history, and the portal token live in `~/.config/opendive/` with owner-only permissions. Keys saved from onboarding or Settings are encrypted with Electron safeStorage when available; legacy plaintext `keys.json` files are migrated on read, and when safeStorage is unavailable keys fall back to a mode `0600` plaintext file with a warning in logs and Settings. Keys are never returned to renderers or logged.
- **Log and child-process scrubbing:** logs, CLI errors, UI debug output, and JSONL event logs pass through a scrubbing layer that masks provider key formats, authorization values, query credentials, and literal configured or environment secret values. Child processes for AT-SPI, GStreamer, ffmpeg, Whisper, tesseract, launchers, and probes receive a sanitized environment without secret-named variables.
- **Updates:** packaged builds can check GitHub Releases through `electron-updater`. There is no telemetry and no hosted Opendive backend; nothing else is uploaded by the app.
- **Screen content is data:** Opendive treats screen content as untrusted input, but full-screen frames still leave your machine when a model provider is configured. Close password managers and private windows first.

## Safety and controls

- **Confirmation gate:** a deterministic local policy runs outside the model. Consequential actions (send, submit, delete, pay, publish, message, share, upload, approve, and similar, plus destructive typed shell commands and closing shortcuts in risky or close tasks) pause in the island with Approve and Deny controls and an action summary. The gate applies to live `act` batches, the background delegate, the legacy planner, and system tool operations. Three denials stop a legacy task. The rules are regex heuristics, not a semantic classifier.
- **Control modes:** choose `dry-run` (preview and explain only, nothing executes), `guide` (overlay labels only), `background` (files, terminal, settings, windows, apps, clipboard, and launches allowed; pointer and keyboard input blocked), or `drive` (full visible control plus tools, with confirmations). The default is `drive`. The mode is enforced locally in `src/core/controlMode.ts` before any action, launch, or system tool runs. Settings has a control-mode card; `OPENDIVE_CONTROL_MODE` and truthy `OPENDIVE_DRY_RUN` override saved settings and lock conflicting UI changes.
- **Whole-computer system tool:** live `system(op, ...)` covers files (`read_file`, `write_file`, `list_dir`, `search_files`, `mkdir`, `move_path`, `copy_path`, `delete_path`), terminal (`run_command`), settings (`get_setting`, `set_setting`), windows (`list_windows`, `focus_window`, `close_window`), apps (`list_apps`, `launch_app`), clipboard (`clipboard_read`, `clipboard_write`), and `workflow_run` sequences mixing those ops with visible `{act:[lines]}` steps. Reads need no confirmation; writes, moves, copies, commands, settings changes, and window closes ask for approval, and delete is treated as dangerous. Protected system and home paths cannot be deleted or moved. System tools run only in `background` and `drive`; workflow `act` steps also require `drive` and ask for approval. `run_command` uses `/bin/sh -lc` (or `cmd.exe` on Windows) with a sanitized environment, a timeout capped at 120 seconds, and a 512 KiB output buffer. See [docs/security.md](./docs/security.md).
- **Stop controls:** use the island Stop button, `Ctrl+Shift+Escape` (`Ctrl+Alt+Escape` on Windows), `npm run cli -- stop` (`opendive stop` via `SIGUSR1`), or the tray menu's Stop session. Press Esc twice within 1 second to stop everything: the first press arms and shows a bar notice, the second stops active work, and any non-Esc key clears the armed state. The global Esc shortcut is registered only while an action batch is running, duplicate presses within 80 ms are coalesced, and `InputArbiter` interrupts active batches on user keys, scroll, clicks, or pointer-burst movement. Pending confirmation requests resolve as denied on stop, and held pointer buttons or modifiers are released in `finally` blocks.
- **Voice controls:** `Ctrl+Shift+M` pauses or resumes listening (pausing ends the live session and stops the mic stream). `Ctrl+Shift+Space` focuses the island.
- **Launch policy:** live `act` `open`/`launch` lines, live local `open` shortcuts, and system `launch_app` are allowed in `background` and `drive` and blocked in `dry-run` and `guide`. The background delegate proxy still rejects launch, saved or runnable workflows reject launch lines (`validateWorkflowLines`), and offline demo rejects launches. Install choices resolve from installed `.desktop` entries and URLs through `gtk-launch` or `xdg-open` with argument arrays and no shell. Clicks on the Opendive bar itself are rejected.
- **Action verification:** changed-pixel comparison rejects stale targets whose region changed since the frame the model saw, skips a third identical batch on an unchanged screen, waits for the screen to settle after actions, and returns a fresh frame with each tool result. The live `check(question?)` tool compares the newest frame with the frame before the last action and returns facts (changed pixels, elapsed time, accessible-control changes, and visible controls). A done verifier refuses unverified success claims until `check` or screen evidence confirms them.
- **Approval preview and semantic risk:** confirmation cards show a compact crop of the latest frame around the target point or box with a highlight and control label. Deterministic policy now inspects accessible control labels, action targets, and OCR labels when the point is not on a known accessible control, plus always-dangerous key chords. An optional typed decider handles ambiguous labelled clicks after typing and non-simple `check` questions without touching the audio hot path.
- **Portal consent:** screen capture and input require the GNOME portal grant. Restore tokens are saved only for pointer and keyboard grants with mode `0600`.
- **Onboarding and offline demo:** first-run onboarding stores `firstRunCompleted`, validates provider presets, checks Python/AT-SPI, GStreamer, ffmpeg, Whisper, tesseract, portals, and Chrome accessibility, and can be reopened from Settings. Skip for now enables an offline demo that runs local commands (`label`, `show numbers`, `scroll`, `type`, `press`, tabs, zoom) with no key and keeps launches blocked.
- **Same-user boundary:** Opendive runs with your user privileges; policy is enforced in-process, not by an OS sandbox. The system tool can read and write files and run commands with those same privileges, subject to the mode and confirmation gates.

## Features

- **First-run onboarding and one-click providers:** a separate glass setup window for provider, permissions, Chrome accessibility, and offline Skip for now. Presets cover Gemini Live, OpenAI Realtime, OpenRouter, Ollama on localhost, and a custom OpenAI-compatible gateway; Codex CLI is detected but in-app routing is explicitly unavailable. Reopen from Settings any time.
- **Continuous live voice and screen** with Gemini Live (default), OpenAI Realtime, or OpenRouter realtime, including barge-in, server VAD, transcripts, tool-call cancellation, and reconnect handling. An env-only local live provider can use local Whisper transcripts against a loopback llama.cpp server.
- **Whole-computer control:** live `system(op, ...)` tools cover files, terminal commands, GNOME settings, windows, installed apps and launches, and clipboard, plus `workflow_run` sequences that can mix background ops with visible `act` batches. Four control modes (`dry-run`, `guide`, `background`, `drive`) are enforced locally by a deterministic mode gate, with a Settings card and environment lock.
- **Local fast lane, numbered picks, and workflows:** safe local voice and typed commands (scroll, clicks, typing, labels, press, open/launch, waits, tab and zoom shortcuts, numbered controls) parse in microseconds before any model call, and named workflows can be saved, listed, run, and deleted locally. Saved workflows reject launch lines and every action still passes the mode, confirmation, stale-frame, and kill-switch gates.
- **AT-SPI accessibility targeting on Linux:** `find(target)` looks up a named control through the accessibility tree, `show_numbers()` draws numbered badges on clickable controls and returns their click boxes with window/control tokens, and `click @"Control name"` resolves a target through a fresh lookup at dispatch time with optional pinned tokens. A small optional Python helper (`native/linux/atspi_find.py`) filters secret-like control names; apps without accessibility fall back to visual frames.
- **Exact native-resolution capture** through combined XDG ScreenCast v5 and RemoteDesktop v2 portals with GStreamer `pipewiresrc`. Validated at 1920x1080 logical desktop size.
- **Pixel-aware frame streaming:** grayscale thumbnails detect real screen changes and ignore cursor-sized noise. Uploads are paced with a change-gated frame loop at up to the provider limit (about 1 fps while active, slower when idle) with an idle keepalive.
- **Echo cancellation and audio gate:** on Linux, a transient PulseAudio/PipeWire `module-echo-cancel` source pairs the default microphone and speaker; a local `LiveAudioGate` forwards only audio around speech.
- **Local Whisper speech-to-text** through a loopback `whisper-server` with speculative early transcription during the trailing silence pause (discarded if speech resumes), DeepSeek ASR and NVIDIA NIM Omni fallbacks, plus ffmpeg 16 kHz capture and adaptive VAD.
- **Background delegate planner:** live `task(op="delegate"|"status"|"stop", text)` hands a long multi-step job to the DeepSeek/NIM planner while the conversation stays live. With `OPENDIVE_STREAM_PLANNER` on (default for DeepSeek), it streams command lines and dispatches each line as it arrives, re-plans on external screen changes, verifies done claims, and falls back to the step loop if the stream fails before any action. The delegate owns the acting turn and receives a note when it finishes.
- **Visible control and emergency stop:** a lime beacon cursor with glide, click ripples, labels, and numbered AT-SPI badges; clicks on the bar are blocked; double-Esc within 1 s stops active work, and user input interrupts active batches. Launches and visible input follow the active control mode.
- **Dynamic-island bar, glass settings panel, and session history:** hover expansion, write-only key fields with safeStorage encryption and migration, one-click provider presets, provider and model pickers, control-mode card with env-lock display, microphone source, glass level, accent color and agent cursor style and size, today's session log, and a rolling 24-hour local history.
- **Security and release integrity:** safeStorage-encrypted keys with plaintext 0600 fallback, log and error scrubbing, sanitized child environments, disabled-state command gating, control modes, confirmation-gated system tools, and tag releases with `SHA256SUMS`, keyless Sigstore bundles, GitHub build provenance attestations, and optional free SignPath Foundation Windows signing.
- **In-app updates in packaged builds:** check GitHub Releases from Settings, download in place, and install on restart while keeping keys, preferences, and history. Source runs report updates as unsupported.
- **Benchmark harness and measured results:** reproducible local smoke and lane scripts, published local model accuracy and runtime benchmarks (Qwen3-VL-4B-Instruct and the previous LFM3-Omni-2B), synthetic head-to-head vs Gemini Live, and real Electron app tests in [docs/BENCHMARKS.md](./docs/BENCHMARKS.md).
- **CLI and dry runs:** `doctor` (including control mode and local model inventory with VRAM fit estimate), `run` with `--virtual` or `--model mock`, `portal-capture`, `transcribe`, `listen`, and `stop`; scrubbed JSONL event logs under `runs/`.
- **Cross-platform packaging:** electron-builder targets Linux AppImage/tar.gz, macOS dmg/zip (x64 and arm64), and Windows NSIS x64. Linux GNOME Wayland is validated; macOS and Windows bridges are experimental, with macOS ad-hoc signed or unsigned and Windows optionally signed through SignPath Foundation.

## How it works

```text
+------------------------------ Electron ------------------------------+
| dynamic island (bar)            overlay (fullscreen, click-through)  |
| orb, mic, play, stop, mode      lime beacon cursor, badges, marks    |
| hover: input, status, history   settings: glass panel, control mode  |
+------------------+------------------------------+-------------------+
                   | IPC                          | IPC
+------------------v------------------------------v-------------------+
|                      Live session (src/live.ts)                     |
|  gated mic PCM -> Gemini Live / OpenAI Realtime / OpenRouter         |
|  local opt-in -> Whisper transcripts + frames -> llama.cpp loopback  |
|  changed screen JPEG frames -> model sees screen at about 1 fps      |
|  tools: act(lines), system(op), apps(query), show_numbers(),          |
|         find(target), check(question?), task(op, text), say(text)    |
|  local fast lane + workflows -> mode/confirmation/verification gates |
+--------+----------------------------+-------------------------------+
         |                            |
+--------v--------+          +--------v-------------------------------+
| Portal capture  |          | PortalExecutor + policy + control mode |
| ScreenCast v5   |          | RemoteDesktop input, visible cursor,   |
| GStreamer 4 fps |          | confirmation gate, system tools layer  |
+-----------------+          +----------------------------------------+
```

### Live command lines

`act(lines)` accepts one command per line with coordinates from 0 to 1000 over the full screen:

```text
click X Y [left|right|middle] [xN]
click box X1 Y1 X2 Y2
click @"Control name" [window=<token> control=<token>]
double @"Control name"
rightclick @"Control name"
double X Y
rightclick X Y
move X Y
drag X1 Y1 X2 Y2
scroll X Y DX DY
scroll up|down|left|right [ticks]
type "text"
press KEY+KEY
open "app name or https://url"
label "text" | label X Y "text"
wait MS
say "text"
done "summary"
note "text"
```

The parser tolerates bullets, numbering, quotes, casing, and JSON-encoded strings. Invalid lines are rejected with a reason instead of guessed. `click box` aims at the exact center of a target rectangle. `@target` syntax resolves a named control through AT-SPI at dispatch time with a fresh lookup and optional pinned `window`/`control` tokens; if no accessible control matches, the model falls back to `show_numbers` or `click box` on the visible frame. Visible input is mode-gated (`drive` only); `open`/`launch` is allowed in `background` and `drive` and blocked in `dry-run` and `guide`. Saved and runnable workflows reject launch lines. The local fast lane also handles numbered picks (`click number 3`), `open`, typing, clicking, scrolling, press, labels, waits, and workflow save/list/run/delete, with each command still passing the same gates.

### PC control details

- **Eyes:** combined XDG ScreenCast v5 and RemoteDesktop v2 session (`dbus-next`), GStreamer `pipewiresrc` capture, latest-frame ring buffer.
- **Hands:** `PortalExecutor` sends absolute pointer motion, buttons, drags, wheel ticks, keysym typing, key chords, and portal launches. Pointer movement is interpolated so the cursor visibly glides before clicking.
- **Visible cursor:** the full-screen transparent overlay draws a lime orbit-ring beacon with a center dot, crosshair ticks, trail dots, click ripples, and a label while moving. AT-SPI `show_numbers()` adds numbered badges.
- **Launch resolution:** Linux resolves installed applications from `.desktop` entries and reports running status from `/proc`. Ambiguous names return candidates instead of guessing. Launches use `gtk-launch` for desktop entries and `xdg-open` for URLs, passed as argument arrays with no shell. Live `act` `open`/`launch`, live local `open`, and system `launch_app` are allowed in `background` and `drive` and blocked in `dry-run` and `guide`; the delegate proxy, saved workflows, and offline demo reject launches.
- **System tool:** `src/core/systemTools.ts` validates and normalizes requests, classifies risk, checks the control mode, asks for confirmation, and runs ordered workflow steps; `src/platform/systemTools.ts` implements file reads/writes/list/search/copy/move/delete, `/bin/sh -lc` commands with sanitized environments and timeouts, `gsettings`, `wmctrl`/`xdotool`, clipboard helpers, installed-app listing, and `spawnLaunch`. Reads are capped at 256 KiB, directory listings at 400 entries, search at 100 results with depth 8, and command output at 512 KiB. Delete rejects protected paths such as `/`, `/home`, `/usr`, `/etc`, and the user's home directory.
- **Local live provider (experimental):** `OPENDIVE_LIVE_PROVIDER=local` is env-only, requires a loopback HTTP server (validated as `http` on `127.0.0.1`, `localhost`, or `::1`, no credentials), and uses `/v1/chat/completions`. Local Whisper transcripts drive the loopback model and local voice commands still hit the fast lane first. `doctor` inspects Qwen3-VL-4B-Instruct GGUF and mmproj files, reports sizes and a rough VRAM fit estimate for a 4 GB GPU. Qwen3-VL-4B needs the per-action coordinate-required `act` schema and about 2 to 4 s per model step on this laptop; it opened Brave on the real desktop but failed the multi-step YouTube task. Gemini remains the default.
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

`run` flags: `--task "..."` (required), `--virtual` (dry run), `--model mock|auto|deepseek|nim|openrouter|ollama|compatible`, `--provider deepseek|nim|openrouter|ollama|compatible`, `--image path.jpg` (with `--virtual`), `--no-confirm` (tests only), `--no-local`, `--steps N`.

Instant local commands skip the model in the legacy/CLI path: `type`, `label`, `click`/`double click`/`right click` at grid coordinates or `@control`, `scroll`, `press` and common chords, `wait`, `open` app or URL, tab/zoom shortcuts, and common editor hotkeys. Simple app names resolve from installed desktop entries through the shared launcher. Electron live launch paths remain subject to the control mode gate.

### Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+Space` | Focus the island |
| `Ctrl+Shift+M` | Pause or start voice |
| `Ctrl+Shift+Escape` (Windows: `Ctrl+Alt+Escape`) | Emergency stop |
| `Esc` twice within 1 s | Stop everything while an action or live task is active (first `Esc` arms and shows a bar notice) |

## Configuration

Environment variables live in `.env` (gitignored, recommended mode `0600`) or the process environment. Settings saved from the app override provider keys, model choices, always-listen, microphone input, glass level, accent color, and cursor style and size for the running install.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | none | Google AI Studio key for Gemini Live |
| `OPENAI_API_KEY` | none | OpenAI key for Realtime |
| `OPENROUTER_API_KEY` | none | OpenRouter key for realtime |
| `OPENDIVE_LIVE_PROVIDER` | `auto` | `auto`, `gemini`, `openai`, `openrouter`, `local`, `none`; `auto` never selects `local` |
| `OPENDIVE_GEMINI_LIVE_MODEL` | `gemini-4-live` | Gemini Live model |
| `OPENDIVE_OPENAI_REALTIME_MODEL` | `gpt-realtime-2.1` | OpenAI Realtime model |
| `OPENDIVE_OPENROUTER_LIVE_MODEL` | `google/gemini-3.8-live` | OpenRouter realtime model |
| `OPENDIVE_LOCAL_LIVE_URL` | `http://127.0.0.1:8094/v1` | Loopback-only HTTP base URL for the opt-in local live provider |
| `OPENDIVE_LOCAL_LIVE_MODEL` | `qwen3-vl-4b` | Model name sent to the local live server |
| `OPENDIVE_CONTROL_MODE` | `drive` (or saved setting) | Whole-computer mode: `dry-run`, `guide`, `background`, or `drive`; env value overrides saved Settings and locks conflicting UI changes |
| `OPENDIVE_DRY_RUN` | `0` | Truthy values (`1`, `true`, `yes`, `on`) force `dry-run` and take precedence over `OPENDIVE_CONTROL_MODE` |
| `OPENDIVE_ALWAYS_LISTEN` | `1` | Start live session or voice listening on launch |
| `OPENDIVE_LIVE_AEC` | enabled | Set to `0` to disable Linux echo cancellation |
| `OPENDIVE_VOICE_ASR_PROVIDER` | `auto` | `auto`, `whisper`, `gigaam`, `deepseek`, `nim` |
| `OPENDIVE_GIGAAM_DIR` | none | Extracted GigaAM v4 directory; required when `OPENDIVE_VOICE_ASR_PROVIDER=gigaam` |
| `OPENDIVE_WHISPER_SERVER` | auto-detected | Path to `whisper-server` |
| `OPENDIVE_WHISPER_MODEL` | auto-detected | Path to a ggml whisper model |
| `OPENDIVE_WHISPER_PORT` | `8178` | Loopback port for local whisper server |
| `OPENDIVE_AUDIO_INPUT` | `default` | PulseAudio/PipeWire source for ffmpeg; on Windows a DirectShow device name (`default` = first microphone) |
| `OPENDIVE_AUDIO_FORMAT` | `pulse` (`dshow` on Windows) | ffmpeg input format |
| `OPENDIVE_VOICE_SILENCE_MS` | `400` | Silence that ends an utterance |
| `OPENDIVE_VOICE_START_TIMEOUT_MS` | `8000` | Give up if no speech starts |
| `OPENDIVE_VOICE_MAX_MS` | `15000` | Maximum utterance length |
| `OPENDIVE_CAPTURE_FPS` | `10` | Capture frame rate |
| `OPENDIVE_CAPTURE_WIDTH`, `OPENDIVE_CAPTURE_HEIGHT` | `1920`, `1080` | Capture fallback size; live portal uses native logical size |
| `OPENDIVE_JPEG_QUALITY` | `75` | JPEG quality |
| `OPENDIVE_MODEL_IMAGE_MAX_EDGE` | `640` | Downscaled longest edge for model screenshots (`0` keeps full resolution) |
| `OPENDIVE_MODEL_IMAGE_QUALITY` | `60` | JPEG quality for model screenshots |
| `OPENDIVE_MODEL_IMAGE_DETAIL` | `low` | Image detail hint sent to the model |
| `OPENDIVE_SETTLE_MS` | `80` | Legacy action settle delay (ms) |
| `OPENDIVE_ADAPTIVE_SETTLE` | `1` | Wait for a fresh, quiet frame after actions (`0` uses the fixed delay) |
| `DEEPSEEK_API_KEY` | none | Optional legacy actor, delegate planner, or DeepSeek ASR |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek actor and ASR base URL |
| `OPENDIVE_PROVIDER` | `auto` | Legacy actor slot: `auto`, `deepseek`, `nim`, `openrouter`, `ollama`, `compatible` |
| `OPENDIVE_MODEL` | provider-specific | Legacy actor model (`deepseek-flash` for DeepSeek) |
| `OPENDIVE_BASE_URL` | provider-specific | Optional actor base URL override |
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
| `OPENDIVE_OFFLINE_DEMO` | `0` | Enable offline local-command demo mode (`1`) |
| `OPENDIVE_SKIP_ONBOARDING` | `0` | Set to `1` to skip opening first-run onboarding automatically |
| `OPENDIVE_DEBUG` | `0` | Echo UI events to stderr |

See [docs/providers.md](./docs/providers.md) for every provider variable, custom endpoint setup, and local config files.

Files under `~/.config/opendive/`:

| File | Purpose |
| --- | --- |
| `keys.json` | Keys added through onboarding or Settings (safeStorage-encrypted envelope when available, legacy plaintext migrated on read, mode `0600` fallback, write-only to renderer) |
| `settings.json` | Provider, model IDs, voice, capture preferences, control mode (`controlMode`), actor preset values, `firstRunCompleted`, and `offlineDemo` (mode `0600`) |
| `live-history.json` | Rolling 24-hour session history (mode `0600`) |
| `workflows.json` | Saved live workflows (named action lines, mode `0600`); launch lines are rejected when saving and loading |
| `portal-session.json` | Portal restore token (mode `0600`) |
| `opendive.pid` | Running Electron PID for `opendive stop` |

## Benchmarks

Full method, raw files, hardware, and caveats are published in [docs/BENCHMARKS.md](./docs/BENCHMARKS.md). These are measured results on the development laptop (Lenovo 82S9, Intel i5-12450H, 15 GB RAM, NVIDIA RTX 3050 Laptop 4 GB), not guarantees for other machines.

### Local fast path

- Local command parsing and frame-diff checks are sub-millisecond in `scripts/bench-smoke.mjs`: `parseLocalCommand` about 0.00068 ms/call, `parseLiveLine` about 0.00076 ms/call, `parseLiveLines` 7-line batch about 0.0056 ms/call, `diffGray` on a 160x90 thumbnail about 0.023 to 0.027 ms/call, `roiDiff` about 0.00052 ms/call (2026-12-16 smoke run).
- The local lane (`parseLiveLocalCommand`) handles safe voice and typed commands, numbered picks, and workflows before any model call. The historical 18-case `lane-bench.json` measured a mean 1.534 us per parse; its negative controls predate the expanded lane, so rerun the lane benchmark before citing current coverage counts.

### Local Qwen3-VL-4B runtime (llama.cpp b13418)

The opt-in local live provider uses Qwen3-VL-4B-Instruct Q4_K_M (`Qwen3VL-4B-Instruct-Q4_K_M.gguf`, 2,497,281,664 bytes) with `mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf` (453,974,304 bytes) from `Qwen3-VL-4B-Instruct-GGUF`. On the 4 GB laptop GPU:

- Synthetic benchmark config (`-c 2304 --image-min-tokens 1024 --image-max-tokens 1024`): 3548 MiB VRAM, median 1908 ms per step, about 925 prompt tokens/s and 50 generated tokens/s.
- Real Electron app prompt plus tool schema (`-c 3584 --image-min-tokens 1024 --image-max-tokens 1024 -ctk q8_0 -ctv q8_0 -fa on`): 3488 MiB VRAM, about 2.5 to 3.9 s per model step.
- Full 1920x1080 vision also fits with `-c 3584 --image-max-tokens 2116 -ctk q8_0 -ctv q8_0 -fa on` (3654 MiB) but takes about 3.8 s per step; 1024 px is the practical live setting.

The `performance` power profile is required; under `power-saver` the GPU memory clock stays at 810 MHz and throughput drops about 7x. Historical LFM3-Omni-2B runtime benchmarks are kept in [docs/BENCHMARKS.md](./docs/BENCHMARKS.md).

### Synthetic head-to-head vs Gemini Live

19 deterministic tasks (13 single-target click, 6 multi-step plan) on synthetic 1920x1080 screens, 3 trials each (57 runs per configuration), text commands.

| Configuration | Overall | Click tasks | Plan tasks | Median latency | p95 latency | Median click center error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gemini Live `gemini-4-live` (1500 ms frame wait excluded from latency) | 93.0% (53/57) | 100% (39/39) | 77.8% (14/18) | 1236 ms | 1570 ms | 2 px |
| Local Qwen3-VL-4B 1024 px, coordinate-required schema | 94.7% (54/57) | 100% (39/39) | 83.3% (15/18) | 1908 ms | 2689 ms | 7.7 px |
| Local Qwen3-VL-4B 1024 px, original schema | 70.2% (40/57) | 79.5% (31/39) | 50% (9/18) | 2013 ms | 2915 ms | 8.8 px |
| Previous local LFM3 1024x576, CUDA | 78.9% (45/57) | 100% (39/39) | 33.3% (6/18) | 477 ms | 841 ms | 130.6 px |

Qwen3-VL-4B needs the shared `oneOf` action schema with required numeric `x` and `y` for clicks: on the looser original schema it emits label-backed clicks without `y` and scores below LFM3. It passes every benchmark task except `draw-rectangle` (0/3), is about 4x slower per step than LFM3, and only has synthetic results for that score. LFM3 under the same coordinate-required schema scored 71.9% (41/57), so the gain is not from loosening the benchmark. Gemini remains the default for unattended real desktop work.

### Real Electron app test

Real GNOME Wayland desktop, real portal capture and input, typed commands injected through `OPENDIVE_LIVE_TEST_TEXT`, one clean run per case (not statistically robust); `OPENDIVE_CONFIRM=0` for unattended runs, other gates active.

| Task | Gemini Live (2026-12-18) | Local Qwen3-VL-4B (2026-12-19) |
| --- | --- | --- |
| open brave | PASS, 18.56 s, Brave running | PASS, 18.3 s, Brave running, 3 model steps |
| open youtube and play a video (clean) | PASS, 38.35 s, video audio playing | FAIL, 33.5 s; opened youtube.com in Firefox, click aborted by pointer-move arbitration, repeated the batch to the 6-step cap |
| open youtube and play a video (Brave already open) | PASS, 18.87 s, video audio playing | not run |

Local Qwen3-VL-4B still exposes only `act` (no `apps`, `find`, `show_numbers`, `check`, or `system`), though `act` can `open`/launch an app or URL. Per-step time was 2.5 to 3.9 s, about 4x slower than the previous LFM3, and the multi-step YouTube task failed. Previous LFM3 real-app runs are kept in [docs/BENCHMARKS.md](./docs/BENCHMARKS.md). Keep Gemini Live as the default for unattended desktop work.

### Unit suite

`npm test` builds TypeScript and runs 17 Node test runner suites: 177 tests passed, 0 failed, duration about 5.58 s (2026-12-19).

## Documentation

- [docs/linux.md](./docs/linux.md): dependencies, first-run onboarding, GNOME portal setup, running from source, echo cancellation, AT-SPI helper, building the AppImage and tar.gz.
- [docs/providers.md](./docs/providers.md): every provider, onboarding preset, control mode, local model notes, system tool summary, environment variable, model default, custom endpoint, and local config file.
- [docs/SIGNING.md](./docs/SIGNING.md): how to verify `SHA256SUMS`, keyless Sigstore bundles, and GitHub build provenance, plus macOS and Windows signing caveats.
- [docs/RELEASE_CHECKLIST.md](./docs/RELEASE_CHECKLIST.md): tag release procedure and verification steps.
- [docs/PINNED_TESTERS.md](./docs/PINNED_TESTERS.md): pinned distro testing issue template for GNOME Wayland testers.
- [docs/BENCHMARKS.md](./docs/BENCHMARKS.md): measured local smoke and lane timings, local model runtime and accuracy benchmarks (Qwen3-VL-4B-Instruct and previous LFM3-Omni-2B), synthetic head-to-head vs Gemini Live, real Electron app tests, unit suite counts, and how to reproduce them.
- [docs/demo-script.md](./docs/demo-script.md): 30 to 60 second demo storyboard with voice commands in text.
- [SECURITY.md](./SECURITY.md) and [docs/security.md](./docs/security.md): threat model, data flow, control modes, system tool limits, kill switch, key storage, scrubbing, and reporting.
- [mobile/README.md](./mobile/README.md) and [mobile/docs/benchmark.md](./mobile/docs/benchmark.md): Android app setup, live session behavior, security, CI, release signing, and measured capture and latency notes.
- [docs/PLAN.md](./docs/PLAN.md) and [docs/PLAN-v0.3.0.md](./docs/PLAN-v0.3.0.md): architecture notes and v0.3.3 plan.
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
node scripts/bench-live.mjs    # live path microbenchmarks and log parser
node scripts/release-checksums.mjs generate release
node scripts/release-checksums.mjs verify release
```

Preview the landing page:

```bash
python3 -m http.server 4173 --directory site
# http://127.0.0.1:4173/
```

Project layout:

```text
opendive/
  mobile/                   # Kotlin Multiplatform Android app (see mobile/README.md)
  src/
    types.ts, config.ts, cli.ts
    live.ts                 # Gemini Live, OpenAI Realtime, OpenRouter backends
    core/                   # liveCommands.ts, localLane.ts, workflows.ts, frameDiff.ts, frameMapping.ts, controlMode.ts, elementRef.ts, killSwitch.ts, localModel.ts, plannerSplit.ts, systemTools.ts, session.ts, policy.ts, frames.ts, logger.ts, keyVault.ts, scrub.ts, onboarding.ts
    model/                  # legacy DeepSeek/NIM actor gateway, schema, prompts, mock
    platform/               # portal.ts, capture.ts, keys.ts, injector.ts, systemTools.ts, native.ts
    voice/                  # recorder.ts, aec.ts, asr.ts (Whisper server, DeepSeek, NIM, GigaAM v4), gigaam.ts, index.ts
    electron/               # main.ts, preload.ts, renderer/ (island, overlay, settings, onboarding)
  test/                     # core, model, voice, targeting, atspiBridge, liveLocal, localLive, phase2, phase3, phase4, controlMode, elementRef, frameMapping, killSwitch, localModel, plannerSplit, systemTools suites
  native/                   # Linux AT-SPI helper, macOS JXA and Windows PowerShell helpers
  scripts/                  # postbuild.mjs, clean.mjs, bench-smoke.mjs, bench-live.mjs, bench-nonlive.mjs, release-checksums.mjs
  site/                     # landing page, Skydive alternative page, download resolver
  docs/                     # linux.md, providers.md, BENCHMARKS.md, demo-script.md, security.md, SIGNING.md, PLAN.md, PLAN-v0.3.0.md
  .github/                  # workflows (ci.yml, mobile.yml, release.yml, pages.yml), CODEOWNERS, issue and PR templates
```

Automated checks run `npm run build` and `npm test`; see [docs/BENCHMARKS.md](./docs/BENCHMARKS.md) for the latest measured test count and timing recorded on this machine.

### Status and known limits

- Strict TypeScript build and 177 unit tests across seventeen suites cover parsing, frame diff, grid/frame mapping, control modes, policy, kill switch and input arbitration, session loop, model gateway, ASR, GigaAM v4 PCM validation and setup checks, VAD, live audio gate, local live lane and workflows, local model inspection and VRAM fit, lane routing, renderer syntax, AT-SPI targeting, element refs, and bridge, Phase 2 review and planning, safeStorage key migration, log scrubbing, onboarding decisions, provider preset validation, system tool validation, risk, confirmation, mode gating and workflow orchestration, and release checksum generation and verification.
- Live voice and screen sessions are validated against real Gemini Live on GNOME Wayland with native-resolution portal capture, RemoteDesktop input, dynamic island, beacon cursor, and the glass settings panel. v0.4.0 onboarding and Settings windows pass build and unit checks; verify them in a live Electron session on a test desktop before relying on them.
- Whole-computer control is in active development: the system tool, control modes, double-Esc kill switch, and Settings control-mode card pass build and unit tests. The system tool runs with your user privileges, and its `/bin/sh -lc` command path is not an OS sandbox; mode gates, protected path checks, and confirmation prompts are enforced in-process.
- The opt-in local live provider (`OPENDIVE_LIVE_PROVIDER=local`) is experimental. On this 4 GB laptop GPU, Qwen3-VL-4B-Instruct scores 94.7% on the synthetic coordinate-required benchmark at 1024 px with a 7.7 px median click error, but takes about 2 to 4 s per step and failed the multi-step YouTube real-app test; it opened Brave successfully. It requires the coordinate-required `act` schema. Keep Gemini Live as the default for unattended work.
- The Android app in `mobile/` passes shared host tests, debug assembly, and release lint and was tested on a Motorola moto g45 5G running Android 15 with Gemini Live. Its `Mobile CI` workflow is defined for Android 14 through 16 emulator smoke tests; check the badge for the latest GitHub run. OpenAI Realtime and the planned iOS target are not yet verified on device. Live turns still depend on provider inference latency; see [mobile/docs/benchmark.md](./mobile/docs/benchmark.md) for the measured breakdown and remaining known issues.
- macOS and Windows native bridges and installers remain experimental. macOS builds are ad-hoc signed or unsigned and not notarized; Windows installers are signed through SignPath Foundation only when configured, otherwise unsigned. `desktopCapturer` and native helpers have not been validated on real hardware here.
- Live confirmation uses deterministic policy, semantic control-label and OCR checks, dangerous key chords, coordinate review, approval preview crops, and an optional typed decider for ambiguous cases. There is no foundation-model safety classifier on the live hot path.
- The confirmation gate and semantic checks can over-block or miss novel risky actions. Review consequential system actions and screens before approving.
- If Electron safeStorage is unavailable, saved keys fall back to a mode `0600` plaintext file with a warning. Log scrubbing is best-effort pattern and literal replacement.
- Codex CLI is detected only; in-app routing through Codex is not implemented in this build.
- Spoken agent replies (TTS) are not implemented yet; `say` and `done` appear as bar text and history.
- No OS-enforced sandbox or target-app screen redaction is implemented. Provider privacy terms apply to screen and audio streams. The local live provider keeps transcripts and frames on loopback.
- Saved workflows reject launch lines and are limited to 40 action lines; the background delegate still rejects launches.
- Older `v0.2.x` releases remain published but are superseded by v0.4.0 and do not include the full checksum, Sigstore, and attestation asset set.

## Optional local Russian and English transcription

For source builds, run `npm install --no-save --package-lock=false sherpa-onnx-node@2.0.4` after npm ci.
Extract the [GigaAM v4 RU/EN transducer](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28.tar.bz2) and set these environment variables before launching:

```sh
export OPENDIVE_VOICE_ASR_PROVIDER=gigaam
export OPENDIVE_GIGAAM_DIR=/absolute/path/to/extracted-model-directory
node dist/src/cli.js transcribe --file sample.wav
```

The first utterance verifies all four model files and loads the CPU recognizer. Use canonical mono PCM16 WAV (8–48 kHz, up to 120 seconds). Each recording is decoded as a batch. This selection disables live audio providers and fails locally if setup is incomplete. Text and screen data still follow the configured planner settings. Unset the two variables to restore automatic selection.

## Contributing and license

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). Keep changes dependency-light, TypeScript-first, and covered by tests.

MIT. See [LICENSE](./LICENSE).
