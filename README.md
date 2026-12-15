# Opendive

A Skydive-style real-time computer-use agent for the desktop, built with **TypeScript, Node.js, and Electron**. **GNOME Wayland** is the validated backend; automated **macOS** and **Windows** builds are downloadable from GitHub Releases and the landing page.

Type a task. Opendive sees your desktop through the XDG ScreenCast portal, asks its actor model for one typed desktop action per step, passes risky actions through a human approval gate, and executes pointer and keyboard input through the XDG RemoteDesktop portal. A transparent Electron overlay shows status, click halos, and annotations.

**Actor selection is automatic:** DeepSeek Flash (`deepseek-flash`, V4.1-Flash-1214) is used when `DEEPSEEK_API_KEY` is set; otherwise Opendive uses **NVIDIA NIM Nemotron 3 Nano Omni** (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`) when `NVIDIA_API_KEY` is set. Both go through the same OpenAI-compatible streaming gateway. Nemotron 3.5 Super VL 120B (`nvidia/nemotron-3.5-super-vl-120b-a12b`) is the configured vision verifier and also works as a selectable actor.

**Local-first and unprivileged.** No Python runtime, no root, no `/dev/uinput`, no `ydotool`, and no X11-only `xdotool` path for Wayland apps. Screen capture and input injection go through the standard XDG desktop portals that GNOME already controls.

- Publisher: `BOT-HARI-01` | Version: `0.1.0` | License: [MIT](./LICENSE)
- Repo: <https://github.com/BOT-HARI-01/opendive>
- Website and downloads: <https://bot-hari-01.github.io/opendive/>
- Releases: <https://github.com/BOT-HARI-01/opendive/releases/latest>

---

## Features

- **GNOME Wayland eyes.** Combined `org.freedesktop.portal.ScreenCast` (v5) and `org.freedesktop.portal.RemoteDesktop` (v2) session through `dbus-next`. GStreamer `pipewiresrc` feeds a `FrameBus` ring buffer with the latest frame and timestamped history.
- **GNOME Wayland hands.** `PortalExecutor` maps normalized 0 to 1000 model coordinates into the portal's logical stream space and sends absolute pointer motion, evdev button presses, double clicks, interpolated drags, discrete wheel events, keysym typing, key chords, and whitelisted app or URL launches. Held buttons, modifiers, and keys are always released in `finally` blocks.
- **DeepSeek Flash and NVIDIA Nemotron actors.** One OpenAI-compatible streaming gateway for DeepSeek (`https://api.deepseek.com`, model `deepseek-flash`) and NVIDIA NIM (`https://integrate.api.nvidia.com/v1`, default actor `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`). Bounded retries for 429, 5xx, network and timeout errors; no retries for 4xx or aborted requests. API keys are never logged.
- **NIM coordinate normalization.** Nemotron 3 Nano Omni and Nemotron 3.5 Super VL 120B on NIM often return 0..1 fractional coordinates (`x: 0.2307`) and Super VL sometimes omits the `action` field. The gateway normalizes fractions to 0..1000 and infers the obvious action from the fields present before validation, so a README tab click becomes `click x=231 y=128` instead of a click at pixel 0.
- **Thinking off for NIM actors.** Requests to NIM include `chat_template_kwargs: { enable_thinking: false }` for Nemotron instruct speed. `NVIDIA_VERIFIER_MODEL` defaults to `nvidia/nemotron-3.5-super-vl-120b-a12b`.
- **Voice control through NVIDIA NIM.** Click **Mic** in the bar or press `Ctrl+Shift+M`. ffmpeg captures 16 kHz mono PCM with voice activity detection (two loud frames start speech, 900 ms of silence ends it, 200 ms pre-roll). Nemotron 3 Nano Omni transcribes the WAV clip, the cleaned transcript fills the prompt, and the task auto-starts unless `OPENDIVE_VOICE_AUTOSTART=0`. Speaking while a task runs interrupts it first.
- **Automated builds for Linux, macOS, and Windows.** electron-builder targets AppImage and tar.gz (Linux x64), dmg and zip (macOS x64 and arm64), and an NSIS installer (Windows x64). The `Release desktop builds` workflow rebuilds and overwrites the rolling GitHub Release assets on every push to `main`. The `Deploy landing page` workflow publishes `site/` to `gh-pages`, and the download buttons resolve the newest release assets through the GitHub API.
- **Experimental macOS and Windows runtime.** Electron `desktopCapturer` supplies frames on non-Linux platforms. A JXA (`osascript`) helper drives CoreGraphics and System Events on macOS, and a PowerShell helper drives user32 and SendKeys on Windows. These bridges need Accessibility permission on macOS or an interactive desktop on Windows, are unsigned, and are not yet validated to the same level as the Linux GNOME portal backend.
- **Monochrome landing page and app UI.** The site and Electron chrome use a flat monochrome palette with a single lime accent, no gradients, no icon libraries, no emojis, and no pill-style eyebrow. `site/` is dependency-free and includes a centered dive-themed hero, voice walkthrough, download cards, quick start, and honest status.
- **One observation per step.** Capture never blocks on the model. Each step reads the latest frame, sends the task plus the last eight action results, validates the returned action, executes it, waits for a fresh frame, and repeats.
- **Instant local commands.** Exact commands such as `type hello`, `open https://example.com`, `open chrome`, `scroll down 5`, `press ctrl+l`, and `label Ship it` skip the model entirely and execute in the local loop.
- **Human approval gate outside the model.** Enter or Return and clicks after typing in a risky context (`send`, `submit`, `delete`, `pay`, `purchase`, `post`, and similar words) require **Approve** in the bar. Destructive shell text typed by the model is always gated. Denials are fed back to the model, and three denials stop the task.
- **Stop controls.** The bar Stop button, `Ctrl+Shift+Escape` (best effort), the `opendive stop` CLI command (`SIGUSR1`), and task-level `AbortSignal` checks inside typing, drag, and click loops.
- **Electron control bar and overlay.** Always-on-top bar with task input, Simulate toggle, Start, Stop, live status, step timings, and Approve/Deny panel. Fullscreen transparent click-through overlay with activity pill, click halos, and ring or label annotations.
- **Dry-run mode.** Tick **Simulate** in the app or pass `--virtual` on the CLI to run the mock actor with a virtual executor. No portal consent, no API key, and no desktop input.
- **JSONL events and timings.** Every run writes `runs/<timestamp>-<label>/events.jsonl` with per-step timings. Logs contain action metadata and timings, never API keys.
- **Doctor and probes.** `opendive doctor` checks Node, the session type, portal versions, GStreamer `pipewiresrc`, Chrome, and key presence. `opendive portal-capture` opens a real portal session and reports capture latency and FPS.

---

## Platform support

Opendive targets **this Linux laptop** first:

| Component | Target | Notes |
|---|---|---|
| Desktop | Ubuntu 24.04, GNOME 46.2, Wayland (`wayland-0`) | XWayland `:0` is used only for the Electron bar and overlay |
| Capture | XDG ScreenCast portal v5 + PipeWire + GStreamer 1.24 | Verified live: 1280x800 JPEG, about 4.3 fps, first frame in about 80 ms |
| Input | XDG RemoteDesktop portal v2 (`Notify*` D-Bus methods) | Wayland-native and XWayland targets; pointer and keyboard devices must be granted once |
| Shell | Electron 45 with `--ozone-platform=x11` and software compositing | Keeps transparent always-on-top windows and click-through predictable on GNOME |
| Actor | DeepSeek Flash (`deepseek-flash`) or NVIDIA NIM Nemotron 3 Nano Omni (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`) | Auto picks DeepSeek when `DEEPSEEK_API_KEY` exists, otherwise NIM when `NVIDIA_API_KEY` exists. Override with `OPENDIVE_PROVIDER=deepseek\|nim` |
| Verifier (future/optional) | `nvidia/nemotron-3.5-super-vl-120b-a12b` on NIM | Also validated as a selectable actor |
| macOS 13+ (experimental) | Electron `desktopCapturer` + JXA/CoreGraphics and System Events helper | Unsigned build; grant Screen Recording and Accessibility. `npm run dist:mac` builds x64 and arm64 on a Mac. |
| Windows 10/11 x64 (experimental) | Electron `desktopCapturer` + PowerShell user32/SendKeys helper | Unsigned installer; SmartScreen may warn. `npm run dist:win` builds on Windows. |

Experimental backend flow on macOS and Windows: `npm start` opens the same bar and overlay, uses Electron `desktopCapturer` thumbnails as the frame source, and routes model actions through `NativeExecutor` and the platform helper in `native/`. Live CLI runs and `portal-capture` remain Linux-only; `run --virtual`, `transcribe`, and `listen` work wherever Node and ffmpeg run.

**First live run:** GNOME shows one consent dialog with a screen picker and a switch labeled **Allow Remote Interaction**. That switch is **off by default**. Pick the screen, turn **Allow Remote Interaction** ON, then click **Share**. If you only click Share, the portal returns `devices=0` (view-only) and Opendive stops with a clear error instead of pretending input works. With `persist: true`, the portal returns a single-use restore token that Opendive stores in `~/.config/opendive/portal-session.json` (mode 0600) only when pointer and keyboard were granted. Later runs try to restore silently. If a saved token was screen-only, Opendive discards it and shows one fresh dialog. If the stored token is rejected, GNOME prompts again.

---

## Requirements

- Node.js 20 or newer (developed on Node 24.18)
- npm 10 or newer
- A DeepSeek API key (`DEEPSEEK_API_KEY`) or an NVIDIA NIM API key (`NVIDIA_API_KEY`) for live model calls
- `ffmpeg` for voice input and microphone capture; an NVIDIA NIM key is required for speech-to-text

Linux (validated backend):

- Ubuntu 24.04 with GNOME 46 on Wayland and `xdg-desktop-portal-gnome`
- GStreamer `gst-launch-1.0` with the `pipewiresrc` element
- `google-chrome` or `chromium` on `PATH` for URL launches and tests

macOS and Windows (experimental): download a package from the Releases page or the landing page, or build from source on the matching OS. macOS needs Screen Recording and Accessibility permissions; Windows needs an unlocked interactive desktop.

Optional diagnostics: `gdbus`, `xwininfo` on Linux.

---

## Install

### Download installers

Prebuilt packages are attached to the rolling GitHub Release and replaced on every push to `main`:

| Platform | Asset | Notes |
| --- | --- | --- |
| Linux x64 | `Opendive-Linux-<version>-x64.AppImage`, `.tar.gz` | Validated backend. `chmod +x` the AppImage before running |
| macOS Apple Silicon | `Opendive-macOS-<version>-arm64.dmg`, `.zip` | Experimental; unsigned. Right-click the app and choose Open |
| macOS Intel | `Opendive-macOS-<version>-x64.dmg`, `.zip` | Experimental; unsigned. Right-click the app and choose Open |
| Windows 10/11 x64 | `Opendive-Setup-<version>-x64.exe` | Experimental; unsigned. SmartScreen: More info, then Run anyway |

The landing page at <https://bot-hari-01.github.io/opendive/#download> resolves these assets from the latest release automatically. The assets are produced by `.github/workflows/release.yml` on `ubuntu-24.04`, `macos-15` (arm64), `macos-15-intel` (x64), and `windows-latest`, then uploaded to the rolling release `v<version>` with `gh release upload --clobber`.

### From source

```bash
git clone git@github-bothari:BOT-HARI-01/opendive.git
cd opendive
npm install
npm run doctor
```

Create a gitignored `.env` for live runs (mode 0600):

```bash
cp .env.example .env
chmod 600 .env
# edit .env and set DEEPSEEK_API_KEY=sk-... and/or NVIDIA_API_KEY=nvapi-...
```

Provider selection with both keys present:

| `OPENDIVE_PROVIDER` | Result |
| --- | --- |
| `auto` (default) | DeepSeek Flash if `DEEPSEEK_API_KEY` is set, otherwise NIM Nemotron 3 Nano Omni |
| `deepseek` | DeepSeek Flash only |
| `nim` | NVIDIA NIM only, using `OPENDIVE_NIM_MODEL` (default `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`) |

The Electron binary normally downloads during `npm install`. If your npm setup skips install scripts, run:

```bash
node node_modules/electron/install.js
```

---

## Use it

### Electron app

```bash
npm start
```

1. The control bar appears at the top center of the primary display.
2. **Without an API key:** tick **Simulate**, type a task such as `play 2048 in chrome`, and press **Start**. The mock actor runs a four-step script, the bar logs step timings, and the overlay shows a click halo. Nothing touches your desktop.
3. **Live:** leave Simulate unchecked and press **Start** after adding `NVIDIA_API_KEY` and/or `DEEPSEEK_API_KEY` to `.env`. In the GNOME portal dialog, pick the screen, turn ON **Allow Remote Interaction** (it is off by default), then click **Share**. Opendive releases keyboard focus from its bar before injecting keys.
4. **Voice:** click **Mic** or press `Ctrl+Shift+M` (best effort global shortcut). The bar shows `Listening...`, then `Hearing you...`, then `Transcribing with Nemotron...`. When the transcript arrives it fills the prompt and auto-starts the task. Click **Stop** or press the shortcut again to cancel listening. Speaking while a task runs interrupts that task first.
5. Watch status in the bar. For consequential actions, click **Approve** or **Deny** in the panel that slides up under the bar.
6. Stop with the bar **Stop** button, `Ctrl+Shift+Escape`, or `opendive stop` from another terminal.

### CLI

```bash
npm run cli -- doctor
npm run cli -- run --task "type hello from opendive" --virtual
npm run cli -- run --task "play 2048" --model mock --virtual
npm run cli -- run --task "open https://example.com" --image runs/portal-capture/sample.jpg --virtual
npm run cli -- portal-capture --seconds 6
npm run cli -- transcribe --file voice.wav
npm run cli -- listen --run
npm run cli -- stop
```

`run` flags:

| Flag | Meaning |
|---|---|
| `--task "..."` | Required task text |
| `--virtual` | Dry run: virtual executor, no portal, no desktop input |
| `--model mock\|auto\|deepseek\|nim` | Actor choice; `auto` picks DeepSeek if its key exists, otherwise NIM; falls back to `mock` when no actor key is configured |
| `--provider deepseek\|nim` | Alias for choosing the actor provider |
| `--image path.jpg` | Screenshot for `--virtual` tests |
| `--no-confirm` | Skip human confirmation gates. Tests only |
| `--no-local` | Disable instant local commands so every step goes to the actor |
| `--steps N` | Maximum steps for this run |

### Instant local commands

These are matched exactly and never call the model:

| Input | Action |
|---|---|
| `type hello world` | Types the literal remainder |
| `open chrome`, `open terminal`, `open files`, `open text editor`, `open calculator`, `open settings` | Launches a whitelisted app |
| `open https://example.com`, `open example.com` | Launches Chrome with a new window at the URL |
| `scroll down 5`, `scroll up 3` | Sends discrete wheel ticks |
| `press ctrl+l`, `press ctrl + shift + t` | Sends a key chord |
| `label Ship it` | Draws an overlay label at the center |

Anything more complex goes to the DeepSeek Flash actor.

### Global shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Space` | Focus the Opendive bar |
| `Ctrl+Shift+M` | Start or cancel voice listening |
| `Ctrl+Shift+Escape` | Emergency stop |

Registration is best effort under GNOME Wayland. The bar buttons and `opendive stop` always work.

### Voice input

Voice input is push-to-talk with automatic endpointing and automatic submission.

| Step | What happens |
|---|---|
| 1. Start listening | Click **Mic**, press `Ctrl+Shift+M`, or run `opendive listen`. If a task is running, it is interrupted first. |
| 2. Capture | ffmpeg reads 16 kHz mono PCM16 from the default PulseAudio or PipeWire source (`OPENDIVE_AUDIO_INPUT`, default `default`). |
| 3. VAD | Two consecutive 30 ms frames above RMS threshold 500 start speech. 200 ms of pre-roll is kept. 900 ms of silence ends the clip. 15 s is the hard limit. 8 s with no speech returns "I did not hear any speech." |
| 4. Transcribe | The WAV clip is sent as a base64 `audio_url` data URL to NVIDIA NIM Nemotron 3 Nano Omni with `chat_template_kwargs.enable_thinking=false`. The prompt asks for a verbatim English command, or `EMPTY` for noise. Latency was about 1.9 s in our CLI probe. |
| 5. Clean and run | Leading wake phrases like "Opendive," are stripped, surrounding quotes and `EMPTY` are removed, and the transcript fills the bar prompt. With `OPENDIVE_VOICE_AUTOSTART=1` (default) the task starts immediately. Set it to `0` to review or edit first. |

Voice uses the NVIDIA NIM key even when the actor provider is DeepSeek. The `Mic` button is disabled with an explanatory tooltip when `NVIDIA_API_KEY` is missing. Raw microphone audio is never written to disk by the app; `opendive listen --save path.wav` is the only path that saves a clip, and only when you ask for it.

No wake-word engine is included yet. Listening starts only from the bar button, the shortcut, or the CLI. Responses are text and overlay only; spoken agent replies (TTS) are not implemented.

---

## How it works

```text
+----------------------------- Electron ------------------------------+
|  bar window (top center)          overlay window (fullscreen,       |
|  prompt, Start/Stop, Simulate     transparent, click-through)       |
|  status, Approve/Deny             halos, annotations, activity pill |
+--------------+----------------------------------+-------------------+
               | IPC events                       | IPC events
+--------------v----------------------------------v-------------------+
|                    AgentSession (src/core/session.ts)               |
|  local reflexes skip the model                                      |
|  observe latest frame -> actor.decide -> safety gate -> execute     |
|  wait -> fresh frame -> repeat                                      |
+------+----------------------+----------------------+-----------------+
       |                      |                      |
+------v--------+   +---------v---------+   +--------v----------------+
| FrameBus +    |   | DeepSeekActor     |   | PortalExecutor          |
| GstPipeWire   |   | (src/model)       |   | (src/platform)          |
| Capture       |   | SSE tool calls    |   | Notify* pointer + keys  |
| (src/platform)|   | validate + retry  |   | AT-SPI lane planned     |
+------+--------+   +---------+---------+   +--------+----------------+
       |                      |                      |
  PipeWire node        api.deepseek.com       RemoteDesktop portal
  (ScreenCast)         deepseek-flash         (input injection)
```

### Step loop

1. The actor receives the task, the latest JPEG frame, frame dimensions, step number, and the last eight action records.
2. It returns one `computer_action` tool call. `validateAction` clamps coordinates to 0 to 1000, enforces required fields, fills defaults, and strips unknown fields.
3. The local policy checks whether the action needs human approval. If so, the bar shows Approve and Deny; a denial is recorded and shown to the model on the next step.
4. `PortalExecutor` or `VirtualExecutor` executes the action. `AgentSession` records `ttftMs`, `totalMs`, `execMs`, and total step time.
5. The loop waits `OPENDIVE_SETTLE_MS` (default 250 ms) and then takes the next fresh frame after the action.

### Model tool schema

One function tool named `computer_action`:

| Field | Use |
|---|---|
| `action` | `move`, `click`, `double_click`, `right_click`, `drag`, `scroll`, `type`, `key`, `wait`, `launch`, `annotate`, `done` |
| `x`, `y` | Target coordinates 0 to 1000 relative to the screenshot |
| `from_x`, `from_y`, `to_x`, `to_y` | Drag start and end |
| `button` | `left`, `right`, `middle` (click defaults to left) |
| `text` | Literal text for `type`, label for `annotate`, summary for `done` |
| `keys` | Chord parts such as `["ctrl", "l"]`, `["enter"]`, `["ctrl", "shift", "t"]` |
| `dx`, `dy` | Wheel ticks; positive `dy` scrolls down, negative scrolls up |
| `target` | `https://` URL, domain, or whitelisted app name |
| `ms` | Wait duration 0 to 10000 ms, default 500 |
| `color`, `summary` | Annotation colour and completion summary |

Example actions:

```json
{"action":"click","x":412,"y":238}
{"action":"type","text":"hello from opendive"}
{"action":"key","keys":["ctrl","l"]}
{"action":"done","summary":"Opened the page and typed the text."}
```

### Source map

| Path | Responsibility |
|---|---|
| `src/types.ts` | Shared contracts: `Action`, `Frame`, `Actor`, `Executor`, `UiHooks` |
| `src/config.ts` | `.env` loading, runtime config, portal restore token storage |
| `src/platform/portal.ts` | Combined ScreenCast and RemoteDesktop portal session over `dbus-next`, `Notify*` input methods, capability probe |
| `src/platform/capture.ts` | GStreamer `pipewiresrc` pipeline, concatenated JPEG stream parser, `FrameBus` ring and waiters |
| `src/platform/keys.ts` | X11 keysym table and key chord parser |
| `src/platform/injector.ts` | `PortalExecutor` (Linux real desktop), `VirtualExecutor` (dry run), launch whitelist |
| `src/platform/native.ts` | Experimental macOS and Windows `NativeExecutor`, coordinate mapping, platform launch commands |
| `native/macos/opendive-input.js` | JXA helper: CoreGraphics pointer, scroll, key chords; System Events typing |
| `native/windows/opendive-input.ps1` | PowerShell helper: user32 pointer, scroll, SendKeys typing and chords |
| `src/model/schema.ts` | `computer_action` tool definition and strict validator |
| `src/model/prompts.ts` | System prompt and per-step user prompt |
| `src/model/deepseek.ts` | DeepSeek Flash streaming client, retries, error taxonomy, timing |
| `src/model/mock.ts` | Scripted actor for Simulate and tests |
| `src/core/session.ts` | Observe, decide, gate, execute loop with abort handling and timings |
| `src/core/policy.ts` | Confirmation rules and instant local commands |
| `src/core/frames.ts` | Synthetic and static frames for virtual runs |
| `src/core/logger.ts` | `runs/<run>/events.jsonl` writer |
| `src/voice/recorder.ts` | ffmpeg PCM capture, WAV encoder, pure voice activity collector, recorder state machine |
| `src/voice/asr.ts` | NVIDIA NIM Nemotron Omni speech-to-text client and transcript cleanup |
| `src/electron/main.ts` | Electron windows, IPC, portal and session orchestration, voice flow, shortcuts |
| `src/electron/preload.ts` | Context-isolated bridge for bar and overlay |
| `src/electron/renderer/` | Bar and overlay HTML, CSS, and JavaScript |
| `src/cli.ts` | `doctor`, `run`, `portal-capture`, `transcribe`, `listen`, `stop` |
| `test/` | Node test runner suites for core, platform, model, and voice logic |
| `scripts/postbuild.mjs`, `scripts/clean.mjs` | Cross-platform build asset copy and clean steps |
| `site/` | Monochrome dive-themed landing page with download cards, published to `gh-pages` by the Pages workflow |
| `.github/workflows/release.yml` | Builds Linux, macOS x64 and arm64, and Windows installers, then updates the rolling GitHub Release |
| `.github/workflows/pages.yml` | Publishes `site/` to `gh-pages` on pushes that touch the site |
| `build/icon.png` | Flat mono application icon source for electron-builder |

---

## Safety and privacy

Read [SECURITY.md](./SECURITY.md) for the full threat model and reporting process, and [docs/security.md](./docs/security.md) for implementation notes.

- **Portal consent is required.** Opendive cannot see the screen or inject input until you approve the GNOME dialog. Restore tokens are stored with mode 0600 and can be revoked by removing `~/.config/opendive/portal-session.json` or revoking screen recording and remote control permissions.
- **Approval is enforced outside the model.** The prompt asks the model to be careful, but the executor only proceeds after `requiresConfirmation` and the UI decision.
- **The model never receives shell access.** The only launch targets are a fixed app whitelist, `https://` URLs, domains, and simple desktop IDs passed to `gtk-launch` without a shell.
- **No secrets in logs or prompts.** API keys stay in environment variables or `.env`. Event logs record action metadata and timings only.
- **Same-user boundary.** Like any unprivileged desktop agent, Opendive runs with your user privileges. The policy gate is enforced by this process, not by an OS sandbox. Use a dedicated desktop user or VM for untrusted tasks.
- **No telemetry.** Opendive sends screen frames only to the model endpoint you configure, and sends nothing else anywhere.
- **Stop and takeover.** Injected keys and buttons are released on abort. The bar Stop button, `Ctrl+Shift+Escape`, and `opendive stop` request cancellation. Pointer and typing takeover detection is on the roadmap.

---

## Development

```bash
npm run build        # tsc strict build + copy renderer assets to dist/
npm test             # build + node --test dist/test/core.test.js dist/test/model.test.js dist/test/voice.test.js
npm run dist:linux   # electron-builder AppImage + tar.gz (run on Linux)
npm run dist:mac     # electron-builder dmg + zip for x64 and arm64 (run on macOS)
npm run dist:win     # electron-builder NSIS installer for x64 (run on Windows)
npm run cli -- doctor
npm run cli -- run --task "play 2048" --model mock --virtual
npm run cli -- portal-capture --seconds 6
npm run cli -- transcribe --file voice.wav
npm run cli -- listen --run
npm start            # Electron bar and overlay
```

Preview the landing page locally:

```bash
python3 -m http.server 4173 --directory site
# open http://127.0.0.1:4173/
```

Useful environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `DEEPSEEK_API_KEY` | none | DeepSeek actor key; preferred by `auto` when present |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek OpenAI-compatible endpoint |
| `OPENDIVE_MODEL` | `deepseek-flash` | DeepSeek actor model ID |
| `NVIDIA_API_KEY` | none | NIM key for Nemotron actor and verifier |
| `NVIDIA_BASE_URL` | `https://integrate.api.nvidia.com/v1` | NIM OpenAI-compatible endpoint |
| `OPENDIVE_NIM_MODEL` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | NIM actor model ID |
| `NVIDIA_VERIFIER_MODEL` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | NIM verifier model ID |
| `OPENDIVE_PROVIDER` | `auto` | `auto`, `deepseek`, or `nim` |
| `OPENDIVE_VOICE_AUTOSTART` | `1` | Start the task automatically after a transcript; `0` fills the prompt only |
| `OPENDIVE_VOICE_ASR_MODEL` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | NIM model used for speech-to-text |
| `OPENDIVE_AUDIO_INPUT` | `default` | PulseAudio or PipeWire source name for ffmpeg |
| `OPENDIVE_AUDIO_FORMAT` | `pulse` | ffmpeg input format (`pulse` or `alsa`) |
| `OPENDIVE_VOICE_MAX_MS` | `15000` | Hard limit for one spoken command |
| `OPENDIVE_VOICE_SILENCE_MS` | `900` | Silence that ends an utterance |
| `OPENDIVE_VOICE_START_TIMEOUT_MS` | `8000` | Give up if no speech starts within this time |
| `OPENDIVE_CAPTURE_FPS` | `4` | Capture frame rate, 1 to 15 |
| `OPENDIVE_CAPTURE_WIDTH`, `OPENDIVE_CAPTURE_HEIGHT` | `1280`, `800` | JPEG output size |
| `OPENDIVE_JPEG_QUALITY` | `75` | JPEG quality, 30 to 95 |
| `OPENDIVE_MAX_STEPS` | `25` | Step limit per task |
| `OPENDIVE_SETTLE_MS` | `250` | Delay before taking the post-action frame |
| `OPENDIVE_CONFIRM` | `1` | Set to `0` to skip confirmation gates. Tests only |
| `OPENDIVE_VIRTUAL` | `0` | Default to virtual mode |
| `OPENDIVE_AUTOSTART` | none | Start a task automatically after launch (demo and test) |
| `OPENDIVE_SIMULATE` | `0` | Use with `OPENDIVE_AUTOSTART` for a virtual UI run |
| `OPENDIVE_DEBUG` | `0` | Echo UI events to stderr |

### Project layout

```text
opendive/
  src/
    types.ts
    config.ts
    cli.ts
    core/        session.ts, policy.ts, frames.ts, logger.ts
    model/       schema.ts, prompts.ts, deepseek.ts, mock.ts, index.ts
    platform/    portal.ts, capture.ts, keys.ts, injector.ts
    voice/       recorder.ts, asr.ts, index.ts
    electron/    main.ts, preload.ts, renderer/
  test/          core.test.ts, model.test.ts, voice.test.ts
  site/          index.html, assets/styles.css, assets/main.js, favicon.svg, assets/og-card.svg
  native/        macos/opendive-input.js, windows/opendive-input.ps1
  scripts/       postbuild.mjs, clean.mjs
  build/         icon.png
  docs/          PLAN.md, security.md
  .github/workflows/ci.yml, release.yml, pages.yml
  CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, SUPPORT.md, CHANGELOG.md, LICENSE
```

### Status

Verified on this laptop:

- Strict TypeScript build passes.
- 36 unit tests pass: schema validation, prompts, fractional coordinate and missing action normalization, streaming against a local mock HTTP server, retries, abort, keysyms, JPEG stream parser, FrameBus, launch mapping, policy, session loop, local commands, approval and denial paths, errors, WAV encoding, voice activity detection, transcript cleanup, and NIM speech-to-text request handling.
- `doctor` reports ScreenCast v5, RemoteDesktop v2, GStreamer `pipewiresrc`, Chrome, session type, and `provider=nim` with a key present.
- Live portal session with restore token works: 1280x800 JPEG frames at about 4.3 fps, first frame in about 80 ms.
- Electron Simulate run completes all mock steps; the bar and overlay are visible under XWayland when launched with `ELECTRON_OZONE_PLATFORM_HINT=x11 --ozone-platform=x11` and software compositing.
- Live NVIDIA NIM calls through the real gateway work:
  - `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` streamed a `computer_action` tool call with fractional coordinates and TTFT between 3.6 s and 6.4 s across runs. After normalization it produced `click x=227 y=126` for the README tab in the test screenshot and ran through the virtual CLI loop.
  - `nvidia/nemotron-3.5-super-vl-120b-a12b` returned `click x=240 y=126` in about 4.1 s after inferring the missing `action` field and normalizing fractions.
  - `nvidia/nemotron-3.5-lightning-30b-a3b` returned an empty stream and `nvidia/nemotron-3.5-bolt-e4b` returned HTTP 400 (degraded), so neither is used.
- DeepSeek Flash stays available through the same gateway and is tested against a local mock server. The repository `.env` sets `OPENDIVE_PROVIDER=nim`, so DeepSeek is not called on the primary path.
- Live voice transcription through NIM works: `opendive transcribe --file voice-test.wav` returned `"Open Chrome and search for Opendive"` in 1933 ms with `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`. `doctor` reports the voice line as OK with model, auto-submit, input, and silence settings. VAD, WAV encoding, transcript cleanup, and ASR request handling are covered by unit tests.

Pending live verification:

- Real pointer and keyboard injection into a Wayland-native target, such as Chrome focusing a field, typing, and clicking a button. The GNOME Remote Desktop dialog leaves **Allow Remote Interaction** off by default; the portal returns `devices=0` and every `Notify*` call is rejected until that switch is turned on. Opendive now rejects that grant with a clear error and retries once without the screen-only token. The injection test is waiting on a dialog approval with the switch on.
- End-to-end live task through the Electron bar with the NIM actor.
- Live human speech through the bar **Mic** button or `opendive listen`: ffmpeg matches the PulseAudio source here and the code is wired, but a spoken end-to-end test with the real microphone is still pending.

Known limitations and next steps:

- One action per model step. Batching or line-streamed commands are planned to reduce model round trips.
- Voice is push-to-talk only: there is no wake-word engine, no continuous background listening, and no spoken agent replies (TTS) yet.
- No AT-SPI semantic lane yet; input is coordinate based.
- Overlay shows halos and simple ring or label annotations only.
- GNOME 46 Wayland is the validated target. macOS and Windows packages build automatically and use experimental Electron `desktopCapturer` plus native input bridges; expect permission and edge-case gaps there. KDE and wlroots adapters are future work.
- Builds are unsigned, so macOS Gatekeeper and Windows SmartScreen will warn until signing certificates are configured.

---

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) first. Security issues go through [SECURITY.md](./SECURITY.md), not public issues. Support expectations are in [SUPPORT.md](./SUPPORT.md). Notable changes are tracked in [CHANGELOG.md](./CHANGELOG.md).

---

## License

MIT. See [LICENSE](./LICENSE).

Copyright (c) 2026 BOT-HARI-01.
