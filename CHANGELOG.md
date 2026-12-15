# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned

- Streamed multi-action batches or line-streamed commands to reduce model round trips.
- Change-gated frame upload and wait-for-stable when the screen is static.
- Best-effort pointer and typing takeover detection.
- AT-SPI semantic action lane.
- Wake-word listening, spoken agent replies (TTS), and non-English speech.
- Optional NIM verifier and tier-2 safety guard off the hot path.
- KDE Plasma and wlroots adapters, AppImage packaging.

## [0.1.0] - 2026-12-15

First working TypeScript, Node, and Electron build for GNOME 46 Wayland.

### Added

- **Portal platform layer (`src/platform/portal.ts`):** combined ScreenCast v5 and RemoteDesktop v2 session over `dbus-next` with restore token support, capability probe, and `NotifyPointerMotionAbsolute`, `NotifyPointerButton`, `NotifyPointerAxisDiscrete`, `NotifyKeyboardKeysym`, and `NotifyKeyboardKeycode`.
- **Capture pipeline (`src/platform/capture.ts`):** GStreamer `pipewiresrc` pipeline, concatenated JPEG stream parser, and `FrameBus` latest-frame ring with waiters.
- **Executor layer (`src/platform/injector.ts`):** `PortalExecutor` for the live desktop and `VirtualExecutor` for dry runs, normalized 0 to 1000 coordinate mapping, click, double click, drag interpolation, wheel scroll, keysym typing, key chords, and launch whitelist.
- **Key mapping (`src/platform/keys.ts`):** X11 keysym table, text to keysyms, and chord parser with explicit errors for unsupported characters.
- **DeepSeek Flash and NVIDIA NIM actor gateway (`src/model/deepseek.ts`):** official OpenAI-compatible streaming client, `computer_action` tool call assembly, TTFT and total timing, bounded retry on 429, 5xx, 408, and network errors, no retry on 4xx, JSON fallback in assistant text, provider selection (`auto`, `deepseek`, `nim`), and NIM thinking-off body fields.
- **NIM compatibility normalization:** 0..1 fractional coordinate pairs are scaled to 0..1000, and tool calls that omit `action` but include x/y are inferred as clicks. Verified against Nemotron 3 Nano Omni and Nemotron 3.5 Super VL 120B on NVIDIA NIM.
- **Provider config (`src/config.ts`):** DeepSeek and NIM keys and endpoints, `OPENDIVE_PROVIDER`, `OPENDIVE_NIM_MODEL`, and `NVIDIA_VERIFIER_MODEL`.
- **Tool schema and prompts (`src/model/schema.ts`, `src/model/prompts.ts`):** strict validation, coordinate clamping, required fields per action, compact history prompt, and explicit untrusted-screen rules.
- **Mock actor (`src/model/mock.ts`):** four-step deterministic script for Simulate mode and tests.
- **Session loop (`src/core/session.ts`):** observe, decide, safety gate, execute, settle, fresh observation, with `AbortSignal` support and JSONL timing logs.
- **Policy and local commands (`src/core/policy.ts`):** human approval rules for risky Enter and click actions and destructive shell text; instant local commands for `type`, `open`, `scroll`, `press`, and `label`.
- **Voice input (`src/voice/`):** ffmpeg capture of 16 kHz mono PCM from the default PulseAudio or PipeWire source, pure TypeScript voice activity detection (two loud frames to start, 200 ms pre-roll, 900 ms silence to stop, 15 s max, 8 s no-speech timeout), PCM16 WAV encoder, NVIDIA NIM Nemotron 3 Nano Omni speech-to-text using an `audio_url` data URL, and transcript cleanup (`Opendive` wake prefix, quotes, `EMPTY`).
- **Voice in the Electron bar:** **Mic** button, best-effort `Ctrl+Shift+M` shortcut, live states (`Listening...`, `Hearing you...`, `Transcribing with Nemotron...`), transcript fills the prompt, auto-start controlled by `OPENDIVE_VOICE_AUTOSTART`, and voice barge-in that interrupts a running task before listening.
- **Voice CLI:** `opendive transcribe --file voice.wav`, `opendive listen [--max-ms N] [--run] [--save path.wav]`, plus voice checks in `doctor`.
- **Electron shell (`src/electron/`):** always-on-top control bar with step timings and Approve or Deny panel, transparent click-through overlay with activity pill, click halos, and ring or label annotations, Simulate toggle, auto-start test hook, and best-effort global shortcuts. Launches on XWayland explicitly with `ELECTRON_OZONE_PLATFORM_HINT=x11 --ozone-platform=x11` and runs with software compositing to avoid GPU process crashes here.
- **CLI (`src/cli.ts`):** `doctor`, `run`, `portal-capture`, `transcribe`, `listen`, `stop`, and `version`.
- **Cross-platform packaging:** electron-builder targets for Linux (AppImage, tar.gz, x64), macOS (dmg, zip, x64 and arm64), and Windows (NSIS installer, x64), flat mono `build/icon.png`, and cross-platform Node scripts for build asset copy and clean.
- **Automated release and Pages workflows:** `.github/workflows/release.yml` builds all three platforms on every push to main and uploads assets to the rolling `v<version>` GitHub Release with `gh release upload --clobber`; `.github/workflows/pages.yml` publishes `site/` to `gh-pages`.
- **Experimental macOS and Windows runtime:** Electron `desktopCapturer` frame provider, `NativeExecutor`, JXA CoreGraphics/System Events helper for macOS, and PowerShell user32/SendKeys helper for Windows. Live CLI runs and portal capture remain Linux-only.
- **Landing page (`site/`):** dependency-free landing page with a centered dive-themed hero, monochrome palette with a single lime accent, no gradients, a clean centered hero, voice walkthrough, model cards, safety flow, automatic download cards resolved from the latest GitHub release, quick start with copy buttons, status section, and responsive layout. Published from the `gh-pages` branch. No icon libraries, no emojis, no em dashes.
- **Monochrome app UI:** Electron bar and overlay restyled to flat monochrome surfaces with the same single lime accent, no gradients, and no blue hues.
- **Docs and community files:** README, MIT LICENSE, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, SUPPORT, CHANGELOG, docs/PLAN.md, docs/security.md, and CI workflow.

### Verified on this laptop

- Strict TypeScript build passes.
- 36 unit tests pass across core, platform, model, and voice suites, including native coordinate mapping and cross-platform launch command tests.
- `doctor` reports ScreenCast v5, RemoteDesktop v2, GStreamer `pipewiresrc`, Chrome, Wayland session, and NIM actor provider.
- Live portal capture with a saved restore token: 1280x800 JPEG frames at about 4.3 fps, first frame in about 80 ms, logical stream 1920x1080.
- Electron Simulate run executes all mock steps; the 700x196 bar and fullscreen overlay windows are mapped on XWayland and visible in captured desktop frames.
- Live NVIDIA NIM actor calls: Nemotron 3 Nano Omni streamed a click action with TTFT 3.6 s to 6.4 s and ran through the virtual CLI; Nemotron 3.5 Super VL 120B returned a click in about 4.1 s. Fractional 0..1 coordinates and a missing `action` field were normalized before validation.
- Portal grant diagnostics: GNOME returns `devices=0` while **Allow Remote Interaction** is off, and `Notify*` calls are rejected with "Session is not allowed to call NotifyPointer methods". Screen-only restore tokens are now rejected, not saved, and retried once with a fresh dialog.
- Live voice transcription: `opendive transcribe --file voice-test.wav` returned `"Open Chrome and search for Opendive"` with `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` in 1933 ms. `doctor` reports the voice line as OK.
- Landing page checked with Chrome headless screenshots at 1440 px and 390 px widths; hero, demo, stats, and mobile layout render correctly.

### Pending live verification

- Real pointer and keyboard injection into a Wayland-native target after turning on **Allow Remote Interaction** in the GNOME dialog.
- End-to-end live task through the Electron bar with the NIM actor.
- Live human speech through the bar **Mic** button or `opendive listen` with the real microphone.
- Live DeepSeek Flash call (same gateway is covered by mock server tests; `.env` pins NIM to avoid unnecessary DeepSeek usage).
- macOS and Windows installers: built by GitHub Actions on `macos-15`, `macos-15-intel`, and `windows-latest`; the native bridges have not been run on real macOS or Windows hardware yet.
- GitHub Pages and rolling release: workflows are committed and run on the next push to main.

### Security

- Approval gate runs outside the model and denial is fed back to the actor.
- API keys are never logged; tests assert keys do not appear in error messages.
- Launch targets use `spawn` without a shell and a fixed whitelist.
- Portal restore token is stored with mode 0600 under a mode 0700 config directory.
- Tasks are abortable between actions and inside typing, drag, and click loops; held inputs are released in `finally`.
