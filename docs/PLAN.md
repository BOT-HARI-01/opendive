# Opendive build plan (TS/Node, GNOME 46 Wayland)

Derived from the project research plan and refined for GNOME Wayland, TypeScript, and NVIDIA NIM.

## Scope of v0.1 (this sprint)

1. **Electron shell** - always-on-top bar (task input, Simulate, Start/Stop, status, approval panel) + transparent fullscreen click-through overlay (activity pill, click halos, ring/label annotations).
2. **Wayland eyes** - combined XDG ScreenCast v5 + RemoteDesktop v2 portal session (`dbus-next`), GStreamer `pipewiresrc` → JPEG → `FrameBus` latest-frame ring. 4 fps, 1280×800, quality 75 defaults; restore token stored mode 0600.
3. **Wayland hands** - `PortalExecutor`: normalized 0-1000 coords → logical stream coords, pointer absolute motion, evdev buttons, double click, interpolated drag, discrete wheel, keysym typing/key chords, whitelisted app/URL launch. All held inputs released in `finally`.
4. **Brain** - one OpenAI-compatible actor gateway: DeepSeek Flash (`deepseek-flash`) when `DEEPSEEK_API_KEY` is set, otherwise NVIDIA NIM Nemotron 3 Nano Omni (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`). `OPENDIVE_PROVIDER=nim` keeps NIM primary even when a DeepSeek key is stored. One `computer_action` tool call per step, JPEG data URL, SSE streaming, strict schema validation, 0..1 fraction normalization, retries on 429/5xx/408, no retry on 4xx, measured TTFT/total. Nemotron 3.5 Super VL 120B (`nvidia/nemotron-3.5-super-vl-120b-a12b`) is the configured verifier and a tested alternate actor.
5. **Loop** - `AgentSession`: local instant commands (`type`, `open https://...`, `open chrome`, `scroll down`, `press ctrl+l`, `label ...`) skip the model; otherwise observe latest frame → decide → deterministic safety gate → execute → settle → fresh frame. Abortable at every step and inside typed/drag sequences.
6. **Safety** - confirmation gate for Enter/click-after-typing in risky context + destructive shell commands; denials fed back to model, 3 denials stop; Stop button, `Ctrl+Shift+Escape`, `opendive stop` (SIGUSR1); JSONL event + timing log; no secrets logged.
7. **Voice input** - ffmpeg microphone capture with pure TypeScript VAD, WAV encoding, NVIDIA NIM Nemotron 3 Nano Omni speech-to-text, transcript cleanup, bar **Mic** button and `Ctrl+Shift+M`, auto-submit via `OPENDIVE_VOICE_AUTOSTART`, and barge-in that interrupts a running task before listening.
8. **Landing page** - dependency-free `site/` page with a centered dive-themed hero, monochrome plus single lime accent, no gradients, clean centered hero, voice walkthrough, download cards resolved from the latest GitHub release, quick start, and status; published to `gh-pages` by the Pages workflow.
9. **Cross-platform distribution** - electron-builder targets for Linux, macOS x64 and arm64, and Windows x64; release workflow rebuilds and overwrites the rolling GitHub Release on pushes to main; experimental Electron `desktopCapturer` plus JXA and PowerShell native input bridges for macOS and Windows.
10. **Tooling** - `doctor` (portals, GStreamer, Chrome, keys, voice), `run` (live or `--virtual`, `--model mock|auto|deepseek|nim`, `--image`), `portal-capture`, `transcribe`, `listen`, `stop`; unit tests for model schema/prompts/streaming/retry, keysyms, capture parser, FrameBus, policy, session, native mapping, VAD, WAV, and NIM ASR.

## Work split (parallel)

| Owner | Files |
|---|---|
| Lead (DeepSeek Flash) | `src/types.ts`, `src/platform/*`, `src/core/*`, `src/config.ts`, `src/cli.ts`, `src/electron/*`, `test/core.test.ts`, docs, repo setup |
| Step 5 Preview | `src/model/{schema,prompts,deepseek,mock,index}.ts`, `test/model.test.ts` |

## Verification gates

- G0: TypeScript strict build passes. PASS.
- G1: all unit tests pass (36 tests across core, platform, model, and voice suites). PASS.
- G2: `doctor` green (portal v5/v2, pipewiresrc, Chrome, NIM provider). PASS.
- G3: portal-capture produces frames from the live GNOME stream (restore token). PASS (about 4.3 fps, first frame about 80 ms).
- G4: Electron simulate mode: bar starts mock task, overlay shows halos/steps, result returns; windows visible under XWayland. PASS.
- G5a: real NVIDIA NIM actor calls: Omni and Super VL 120B return validated click actions after fraction normalization; virtual CLI loop works. PASS.
- G5b: live input injection: click inside Chrome test page and type. PENDING: GNOME dialog must have Allow Remote Interaction turned on; every attempt so far returned devices=0 (screen-only).
- G6: live end-to-end task through the Electron bar with NIM actor. PENDING G5b.
- G7: benchmark: capture fps, TTFT p50/p95, action-to-effect; write numbers honestly. Partial (capture and single-call TTFT measured).
- G8: cross-platform builds: CI matrix produces Linux AppImage and tar.gz, macOS dmg and zip for x64 and arm64, and a Windows NSIS installer, then updates the rolling release. Pending first CI run after push.
- G9: landing page: `site/` published to `gh-pages`; download cards resolve the latest release assets. Pending first Pages workflow run.

## Next after v0.1

- Streamed multi-action batches and JSONL command streaming to amortise model latency.
- Change-gated frame skipping + wait-for-stable when screen is static.
- Best-effort pointer and typing takeover detection.
- AT-SPI semantic lane; planner/verifier roles (off hot path); voice via chunked ASR/omni; tier-2 NIM guard.
- Compositor adapters (KDE/wlroots) and packaged AppImage.
