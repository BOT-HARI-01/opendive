# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned

- Streamed multi-action batches or line-streamed commands to reduce model round trips.
- Change-gated frame upload and wait-for-stable when the screen is static.
- Best-effort pointer and typing takeover detection.
- AT-SPI semantic action lane.
- Voice input through chunked ASR or an omni-modal audio clip.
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
- **Electron shell (`src/electron/`):** always-on-top control bar with step timings and Approve or Deny panel, transparent click-through overlay with activity pill, click halos, and ring or label annotations, Simulate toggle, auto-start test hook, and best-effort global shortcuts. Launches on XWayland explicitly with `ELECTRON_OZONE_PLATFORM_HINT=x11 --ozone-platform=x11` and runs with software compositing to avoid GPU process crashes here.
- **CLI (`src/cli.ts`):** `doctor`, `run`, `portal-capture`, `stop`, and `version`.
- **Docs and community files:** README, MIT LICENSE, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, SUPPORT, CHANGELOG, docs/REFERENCES.md, docs/PLAN.md, docs/security.md, and CI workflow.

### Verified on this laptop

- Strict TypeScript build passes.
- 26 unit tests pass across core, platform, and model suites.
- `doctor` reports ScreenCast v5, RemoteDesktop v2, GStreamer `pipewiresrc`, Chrome, Wayland session, and NIM actor provider.
- Live portal capture with a saved restore token: 1280x800 JPEG frames at about 4.3 fps, first frame in about 80 ms, logical stream 1920x1080.
- Electron Simulate run executes all mock steps; the 700x196 bar and fullscreen overlay windows are mapped on XWayland and visible in captured desktop frames.
- Live NVIDIA NIM actor calls: Nemotron 3 Nano Omni streamed a click action with TTFT 3.6 s to 6.4 s and ran through the virtual CLI; Nemotron 3.5 Super VL 120B returned a click in about 4.1 s. Fractional 0..1 coordinates and a missing `action` field were normalized before validation.
- Portal grant diagnostics: GNOME returns `devices=0` while **Allow Remote Interaction** is off, and `Notify*` calls are rejected with "Session is not allowed to call NotifyPointer methods". Screen-only restore tokens are now rejected, not saved, and retried once with a fresh dialog.

### Pending live verification

- Real pointer and keyboard injection into a Wayland-native target after turning on **Allow Remote Interaction** in the GNOME dialog.
- End-to-end live task through the Electron bar with the NIM actor.
- Live DeepSeek Flash call (same gateway is covered by mock server tests; `.env` pins NIM to avoid unnecessary DeepSeek usage).

### Security

- Approval gate runs outside the model and denial is fed back to the actor.
- API keys are never logged; tests assert keys do not appear in error messages.
- Launch targets use `spawn` without a shell and a fixed whitelist.
- Portal restore token is stored with mode 0600 under a mode 0700 config directory.
- Tasks are abortable between actions and inside typing, drag, and click loops; held inputs are released in `finally`.
