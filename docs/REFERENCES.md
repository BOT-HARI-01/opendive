# Reference notes - what the closest repos do better

Snapshot: 2026-12-15. Cloned read-only at `/tmp/opencode/ref/` for study; no code copied verbatim.

## 1. opensky - https://github.com/saadkamal/opensky (MIT, ~179 stars)

Electron app (JavaScript, no bundler) for macOS/Windows/Linux. Provider matrix includes Gemini Live, OpenAI Realtime, ChatGPT via Codex, OpenRouter, Vercel AI Gateway, Ollama, MiniCPM Live, Whisper. On Linux it uses X11 `xdotool` or Hyprland `wtype`/`wlrctl`/`grim`; its own docs say it cannot control other Wayland desktops yet. That is exactly the gap Opendive targets with GNOME portals.

What it does best (and what we took):
1. **Local instant commands** (`app/commands.js`): exact natural-language commands (`open chrome`, `type ...`, `label ...`, `press ctrl+l`, `scroll down`, follow-up "a little more") execute locally, skipping capture and the model. Their measured latency for a local overlay label is ~7.7 ms.
2. **Streamed batch model schema** (`app/commands.js`): `desktop` tool takes 1-8 ordered actions per call, normalised 0-1000 coords, includes `wait`; the next observation comes after the batch.
3. **Overlay marks** (`app/overlay.js`): action halos, lines, labels; `clear`; marks are placed in normalized viewport units.
4. **Bar UX** (`app/bar.html`): compact prompt + mic/start + stop + settings, response bubble, model badge; hotkey `Ctrl+Space`; overlay text sizing.
5. **Input guard** (`app/input-guard.js`): pointer-takeover detection measured from the expected position with small thresholds; nested "controller" drift allowance. We should add our own pointer/typing takeover later (Electron `screen.getCursorScreenPoint()` and portal session can support a best-effort check; true evdev monitoring needs opt-in).
6. **Honest latency docs** (`docs/latency.md`): separates "first action after speech" from "task complete", published raw JSONL runs and caveats (e.g. Gemini Live video capped ~1 fps; sending stale screenshot gives wrong answers). Our README should report measured numbers only.
7. **Permissions / doctor** (`app/permissions.js`): checks required tools and explains exactly what is missing.

Gaps we exploit:
- No native Wayland input/capture on GNOME/KDE. Our portal ScreenCast + RemoteDesktop stack is the differentiator.
- Linux host keyboard events come from XTest/xdotool, so Wayland-native Chrome/GTK apps are out of reach.
- No safety gate enforced outside the model beyond prompt-level confirmation in most paths.

## 2. freefall - https://github.com/walidboulanouar/freefall (MIT, ~347 stars; Swift app + Python brain)

macOS-only app, but the **brain design** is the best open blueprint:
1. **Change-gated, timestamped screen stream**: capture continuously, send only changed frames, downscaled, timestamped; ring buffer for freshness.
2. **One command per line, executed as it streams**: planner writes command lines; each line runs the moment it is complete (lower time-to-first-action than waiting for a JSON tool call).
3. **Safety gate is a single mandatory stage** between model and executor: deterministic rules + risk check + confirmation for sends/deletes/buys; dry-run default, explicit `--live`/Drive mode opt-in; raw coordinates only accepted near a prior `find` result; password fields never read.
4. **User takeover outside the model**: Esc×2, mouse/keyboard pauses; held keys released.
5. **Six-clock JSONL telemetry**: observation, transport, inference, dispatch, app response, feedback - each action logged for replay/benchmark.
6. **Local MCP/brain server boundary**: app streams frames to a local WebSocket brain; useful separation if our UI ever moves to a separate process.

Gaps we exploit:
- App is macOS 14+ only; Linux is not supported.
- Planner still turn-based JSON/line output; no GNOME portal integration.

## 3. opendyv - https://github.com/OttoOps/opendyv (Apache-2.0, ~6 stars)

Rust native Skydive protocol client reverse-engineered from `Skydive.app` (see `docs/protocol.md`). It shows the real Skydive design:
- WebRTC H.264 `screen` track + Opus 48 kHz audio + pre-negotiated data channel; signalling to `chatgpt.com/realtime/sd`.
- Server → client `computer.commands` batches with `begin`/`delta`/`ready`/`cancelled`; `computer.safety.started/finished`; `confirm`/`confirm.cancel`; `inspect`; overlay primitives (`box`, `circle`, `arc`, `line`, `label`, `canvas`, `ink`, `angle`, ...).
- Client → server `computer.command.results` with batch seq + timings, `computer.input.nack` for stale/conflicting batches, `tool.result.submit`.
- **Do not copy** its ChatGPT OAuth/Codex token auth or internal endpoints: unsupported, account/ToS risk, brittle. We use official DeepSeek API + portals only.

## 4. openskydive - https://github.com/wr-web/openskydive (Apache-2.0, hours old)

Directly tackles Skydive-like streaming + safety:
- SSE token stream parsed into actions executed while the model is still generating.
- Tile-diff change monitor (64×40 → 16×10) + keyframe policy to avoid sending identical frames.
- Two-tier safety: deterministic tier-1, optional synchronous tier-2 LLM monitor that can only escalate; approval modal + refusal fed back to model; SQLite audit trail.
- Zero-permission virtual demo desktop.

Adopted: deterministic gate + refusal feedback now; tier-2 guard optional later; tile-diff/keyframe policy on our roadmap.

## 5. Where Opendive is deliberately different / better for this machine

| Concern | opensky | freefall | Opendive (this repo) |
|---|---|---|---|
| Platform | X11/Hyprland Linux | macOS 14+ | **GNOME 46 Wayland portals** (ScreenCast v5 + RemoteDesktop v2) |
| Stack | Electron JS | Swift + Python | **TypeScript/Node + Electron** |
| Actor | Many providers incl. realtime | Many providers | **DeepSeek Flash** native CU (`deepseek-flash`) |
| Capture | Portal/Electron + xdotool | ScreenCaptureKit | Portal PipeWire → GStreamer JPEG ring |
| Input | xdotool/wtype/wlrctl | CGEvent/AX | Portal `Notify*` (Wayland-native) |
| Local commands | Yes | Reflex layer | Yes (`src/core/policy.ts`) |
| Streaming batches | Yes (≤8/call) | One command per line | **Roadmap** - one action per step in MVP |
| Timings | Latency docs | Six clocks JSONL | JSONL timings now; bench harness next |

## 6. Plan corrections from this review

1. **Keep local instant commands** - done (`type`, `open`, `scroll`, `press`, `label` skip the model).
2. **Action batching / streamed commands** - opensky batches up to 8 actions; our MVP does one action per model call. This is the biggest latency gap to close next: add a batch variant or stream JSONL actions executed as each completes.
3. **Only send changed frames** - our pipeline captures 4 fps and sends each latest frame on each model step; for DeepSeek latency dominated by per-call cost this is fine at MVP, but should add change-gating to skip redundant model calls when the screen is static (wait + frame-diff).
4. **Takeover detection** - add best-effort pointer/typing takeover (opensky/freefall both treat it as a core safety feature). Our Stop button + hotkey + SIGUSR1 are in place; pointer watcher is next.
5. **Publish measured latency** - add `bench` command with mock/local real timings before claiming speed.
6. **Never claim X11/XTEST or generic Wayland** - our README states GNOME 46 Wayland and portal consent explicitly.

## 7. NVIDIA NIM findings (2026-12-15 live probes)

- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` accepts image + text + the `computer_action` tool over NIM streaming. It returns `action` plus 0..1 fractional coordinates (`{"action":"click","x":0.2307,"y":0.1281}`), so the gateway scales fractions to 0..1000 before validation. TTFT measured 3.6 s to 6.4 s across runs with `chat_template_kwargs.enable_thinking=false`.
- `nvidia/nemotron-3.5-super-vl-120b-a12b` returns a tool call that can omit the `action` field (`{"x":0.2302,"y":0.125}`). The gateway infers `click` from x/y and scales fractions; measured about 4.1 s TTFT in the real actor test.
- `nvidia/nemotron-3.5-lightning-30b-a3b` returned an empty stream for the image+tools request; `nvidia/nemotron-3.5-bolt-e4b` returned HTTP 400 (degraded function). Neither is used.
- NIM direct model IDs use one `nvidia/` prefix (`nvidia/nemotron-3.5-super-vl-120b-a12b`), unlike OpenCode's provider/model IDs.
- GNOME's combined Remote Desktop dialog has a separate **Allow Remote Interaction** switch that is off by default. Turning it on is required before any `Notify*` portal call is accepted.
