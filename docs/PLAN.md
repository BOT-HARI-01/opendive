# Opendive build plan (TS/Node, GNOME 46 Wayland)

Derived from the research + plan in `~/Code/dart_learning/skydive-research/`, then corrected after reading `opensky`, `freefall`, `opendyv`, and `openskydive` (see `docs/REFERENCES.md`).

## Scope of v0.1 (this sprint)

1. **Electron shell** - always-on-top bar (task input, Simulate, Start/Stop, status, approval panel) + transparent fullscreen click-through overlay (activity pill, click halos, ring/label annotations).
2. **Wayland eyes** - combined XDG ScreenCast v5 + RemoteDesktop v2 portal session (`dbus-next`), GStreamer `pipewiresrc` → JPEG → `FrameBus` latest-frame ring. 4 fps, 1280×800, quality 75 defaults; restore token stored mode 0600.
3. **Wayland hands** - `PortalExecutor`: normalized 0-1000 coords → logical stream coords, pointer absolute motion, evdev buttons, double click, interpolated drag, discrete wheel, keysym typing/key chords, whitelisted app/URL launch. All held inputs released in `finally`.
4. **Brain** - DeepSeek Flash (`deepseek-flash`) actor over official OpenAI-compatible API: one `computer_action` tool call per step, JPEG data URL, SSE streaming, strict schema validation, retries on 429/5xx, no retry on 4xx, measured TTFT/total.
5. **Loop** - `AgentSession`: local instant commands (`type`, `open https://...`, `open chrome`, `scroll down`, `press ctrl+l`, `label ...`) skip the model; otherwise observe latest frame → decide → deterministic safety gate → execute → settle → fresh frame. Abortable at every step and inside typed/drag sequences.
6. **Safety** - confirmation gate for Enter/click-after-typing in risky context + destructive shell commands; denials fed back to model, 3 denials stop; Stop button, `Ctrl+Shift+Escape`, `opendive stop` (SIGUSR1); JSONL event + timing log; no secrets logged.
7. **Tooling** - `doctor` (portals, GStreamer, Chrome, keys), `run` (live or `--virtual`, `--model mock|deepseek`, `--image`), `portal-capture`, `stop`; unit tests for model schema/prompts/streaming/retry, keysyms, capture parser, FrameBus, policy, session.

## Work split (parallel)

| Owner | Files |
|---|---|
| Lead (DeepSeek Flash) | `src/types.ts`, `src/platform/*`, `src/core/*`, `src/config.ts`, `src/cli.ts`, `src/electron/*`, `test/core.test.ts`, docs, repo setup |
| Step 5 Preview | `src/model/{schema,prompts,deepseek,mock,index}.ts`, `test/model.test.ts` |

## Verification gates

- G0: TypeScript strict build passes.
- G1: all unit tests pass (lead 13 + Step 5 model suite).
- G2: `doctor` green (portal v5/v2 + pipewiresrc + Chrome; API key optional).
- G3: portal-capture produces frames from the live GNOME stream (one consent dialog).
- G4: Electron simulate mode: bar starts mock task, overlay shows halos/steps, result returns.
- G5: live task with DeepSeek Flash: open page → click field → type → verify. Requires key + portal approval.
- G6: benchmark: capture fps, TTFT p50/p95, action→effect; write numbers honestly.

## Next after v0.1

- Streamed multi-action batches / JSONL-command streaming (opensky ≤8/call, freefall line-streaming) to amortise model latency.
- Change-gated frame skipping + wait-for-stable when screen is static.
- Best-effort pointer/typing takeover detection (opensky/freefall core safety feature).
- AT-SPI semantic lane; planner/verifier roles (off hot path); voice via chunked ASR/omni; tier-2 NIM guard.
- Compositor adapters (KDE/wlroots) and packaged AppImage.
