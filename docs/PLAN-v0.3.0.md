# Opendive v0.3.0 plan: tight on Linux GNOME Wayland first

North star: make Opendive the most reliable and fastest voice-and-screen desktop agent on Linux GNOME Wayland. Tight beats broad. One metric matters most: task success rate and time from end of speech to the first correct action, measured on a fixed benchmark, not stars or feature count.

## Targets for v0.3.0

- Local commands: p50 under 300 ms.
- Live voice to first correct action: p50 under 1.4 s, p95 under 2.5 s.
- Task success on a fixed 10 task benchmark: at least 90 percent, with zero pixel guessing when accessibility data exists.
- Misclick retries per task: under 0.2.

## Architecture target

1. One realtime front end: Gemini Live, OpenAI Realtime, OpenRouter live, with streaming audio and changed frames. Every log line carries speech-end, request-start, tool-call, result and frame timestamps.
2. One fast local layer: early Whisper and local commands in the live path, not only the fallback path. Scroll, tabs, zoom, open known apps, press, type and stop bypass the cloud. A local intent match executes in under 300 ms and tells the live model what ran so it does not duplicate.
3. One grounding stack used everywhere:
   - Persistent AT-SPI bridge instead of spawning Python per query. Long lived worker over stdio or socket, 50 ms budget per lookup, invalidation when the active window changes.
   - Active-window scoping first, then tokens and dispatch-time `--matches` re-verification.
   - Chrome accessibility setup: detect Chrome not exposing AT-SPI, offer a one-click helper that relaunches Chrome with `--force-renderer-accessibility` or enables chrome://accessibility, and show a clear warning until it works.
   - OCR fallback with tesseract (bundle or detect and prompt), then vision click box only when both fail.
   - Pixel patch stale check and review preview for unlabelled controls.
4. One brain lane never in the audio hot path: background DeepSeek, OpenRouter or Ollama planner through the `task` delegate tool, upgraded to stream command lines and dispatch each line as it arrives, stale-plan detection, screen-change-aware repeats, done verifier, acting lock retained.
5. One safety and verification layer: deterministic risk heuristics plus optional typed decider (Jev, TypeSafe or local structured model), approval preview with screenshot and target box, cursor-only policy, Esc stop and pointer takeover pause, stale-target rejection, `check` before claiming done.
6. One performance profile: thumbnail diff off the Electron main thread, no double JPEG decode, no per-action Python spawn, frame pacing capped at provider max fps, idle keepalive, session resumption, socket-only reconnect, no blocking settle when the screen has not changed.

## Work order

### Phase 1 (week 1): speed and reliability core

- Persistent AT-SPI bridge and remaining targeting edge cases.
- Chrome accessibility detection and setup flow.
- Local commands and early Whisper in the live path.
- Benchmark harness: fixed tasks, same machine, cold and warm runs, raw JSONL, p50 and p95 speech-end to first action, total task time, model calls and retries. Publish in docs/BENCHMARKS.md.

### Phase 2 (week 2): verification and planning

- Approval preview with screenshot and target patch, semantic risk check.
- Done verifier and `check` coverage on mutating tasks.
- Streaming line dispatch and stale-plan detection in the background delegate planner.
- Typed decider interface with local heuristic default and optional Jev or TypeSafe provider.
- Tests for live path, AT-SPI tokens, delegate review and frame pacing with fake backends and mocked AT-SPI.

### Phase 3 (week 3): product and release

- First-run onboarding: provider, permissions, Chrome accessibility, offline Skip for now demo.
- Signed Linux release, SHA256SUMS, clean release page, auto-update.
- safeStorage for keys, log scrubbing, CODEOWNERS, issue and PR templates, pinned distro testing issue.
- One-click providers: ChatGPT plan via Codex, Ollama, OpenRouter, custom gateway.
- v0.3.0 tag with benchmark table and demo videos.

## What we will not do

- No foundation model training and no chase for raw model IQ.
- No Hyprland, X11, niri, Sway, macOS or Windows until GNOME Wayland hits the benchmark targets.
- No synchronous decider or planner in the voice loop.
- No blind action batching and no feature cloning without a measured win.
- No counting features as progress. Only benchmark success rate and latency count.

## Definition of done for v0.3.0

A new user on Ubuntu GNOME Wayland installs the AppImage, completes onboarding in under two minutes, has Chrome accessibility enabled, runs the benchmark tasks at 90 percent success, and every release ships raw latency numbers and demo videos.
