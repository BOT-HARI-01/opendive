# Opendive

A Skydive-style real-time computer-use agent for Linux, built with **TypeScript, Node.js, and Electron** for **GNOME Wayland**.

Type a task. Opendive sees your desktop through the XDG ScreenCast portal, asks its actor model for one typed desktop action per step, passes risky actions through a human approval gate, and executes pointer and keyboard input through the XDG RemoteDesktop portal. A transparent Electron overlay shows status, click halos, and annotations.

**Actor selection is automatic:** DeepSeek Flash (`deepseek-flash`, V4.1-Flash-1214) is used when `DEEPSEEK_API_KEY` is set; otherwise Opendive uses **NVIDIA NIM Nemotron 3 Nano Omni** (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`) when `NVIDIA_API_KEY` is set. Both go through the same OpenAI-compatible streaming gateway. Nemotron 3.5 Super VL 120B (`nvidia/nemotron-3.5-super-vl-120b-a12b`) is the configured vision verifier and also works as a selectable actor.

**Local-first and unprivileged.** No Python runtime, no root, no `/dev/uinput`, no `ydotool`, and no X11-only `xdotool` path for Wayland apps. Screen capture and input injection go through the standard XDG desktop portals that GNOME already controls.

- Publisher: `BOT-HARI-01` | Version: `0.1.0` | License: [MIT](./LICENSE)
- Repo: <https://github.com/BOT-HARI-01/opendive>
- Research and architecture notes: `~/Code/dart_learning/skydive-research/` (outside this repo)

---

## Features

- **GNOME Wayland eyes.** Combined `org.freedesktop.portal.ScreenCast` (v5) and `org.freedesktop.portal.RemoteDesktop` (v2) session through `dbus-next`. GStreamer `pipewiresrc` feeds a `FrameBus` ring buffer with the latest frame and timestamped history.
- **GNOME Wayland hands.** `PortalExecutor` maps normalized 0 to 1000 model coordinates into the portal's logical stream space and sends absolute pointer motion, evdev button presses, double clicks, interpolated drags, discrete wheel events, keysym typing, key chords, and whitelisted app or URL launches. Held buttons, modifiers, and keys are always released in `finally` blocks.
- **DeepSeek Flash and NVIDIA Nemotron actors.** One OpenAI-compatible streaming gateway for DeepSeek (`https://api.deepseek.com`, model `deepseek-flash`) and NVIDIA NIM (`https://integrate.api.nvidia.com/v1`, default actor `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`). Bounded retries for 429, 5xx, network and timeout errors; no retries for 4xx or aborted requests. API keys are never logged.
- **NIM coordinate normalization.** Nemotron 3 Nano Omni and Nemotron 3.5 Super VL 120B on NIM often return 0..1 fractional coordinates (`x: 0.2307`) and Super VL sometimes omits the `action` field. The gateway normalizes fractions to 0..1000 and infers the obvious action from the fields present before validation, so a README tab click becomes `click x=231 y=128` instead of a click at pixel 0.
- **Thinking off for NIM actors.** Requests to NIM include `chat_template_kwargs: { enable_thinking: false }` for Nemotron instruct speed. `NVIDIA_VERIFIER_MODEL` defaults to `nvidia/nemotron-3.5-super-vl-120b-a12b`.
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
| Candidate targets | Windows, macOS, KDE Plasma, wlroots | Not implemented yet |

**First live run:** GNOME shows one consent dialog with a screen picker and a switch labeled **Allow Remote Interaction**. That switch is **off by default**. Pick the screen, turn **Allow Remote Interaction** ON, then click **Share**. If you only click Share, the portal returns `devices=0` (view-only) and Opendive stops with a clear error instead of pretending input works. With `persist: true`, the portal returns a single-use restore token that Opendive stores in `~/.config/opendive/portal-session.json` (mode 0600) only when pointer and keyboard were granted. Later runs try to restore silently. If a saved token was screen-only, Opendive discards it and shows one fresh dialog. If the stored token is rejected, GNOME prompts again.

---

## Requirements

- Node.js 20 or newer (developed on Node 24.18)
- npm 10 or newer
- Linux with `gst-launch-1.0` and the GStreamer `pipewiresrc` element
- `google-chrome` or `chromium` on `PATH` for URL launches and tests
- A DeepSeek API key (`DEEPSEEK_API_KEY`) or an NVIDIA NIM API key (`NVIDIA_API_KEY`) for live model calls
- GNOME 46 or newer on Wayland with `xdg-desktop-portal-gnome`

Optional diagnostics: `gdbus`, `xwininfo`.

---

## Install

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
3. **Live:** leave Simulate unchecked and press **Start** after adding `DEEPSEEK_API_KEY` to `.env`. In the GNOME portal dialog, pick the screen, turn ON **Allow Remote Interaction** (it is off by default), then click **Share**. Opendive releases keyboard focus from its bar before injecting keys.
4. Watch status in the bar. For consequential actions, click **Approve** or **Deny** in the panel that slides up under the bar.
5. Stop with the bar **Stop** button, `Ctrl+Shift+Escape`, or `opendive stop` from another terminal.

### CLI

```bash
npm run cli -- doctor
npm run cli -- run --task "type hello from opendive" --virtual
npm run cli -- run --task "play 2048" --model mock --virtual
npm run cli -- run --task "open https://example.com" --image runs/portal-capture/sample.jpg --virtual
npm run cli -- portal-capture --seconds 6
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
| `Ctrl+Shift+Escape` | Emergency stop |

Registration is best effort under GNOME Wayland. The bar Stop button and `opendive stop` always work.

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
| `src/platform/injector.ts` | `PortalExecutor` (real desktop), `VirtualExecutor` (dry run), launch whitelist |
| `src/model/schema.ts` | `computer_action` tool definition and strict validator |
| `src/model/prompts.ts` | System prompt and per-step user prompt |
| `src/model/deepseek.ts` | DeepSeek Flash streaming client, retries, error taxonomy, timing |
| `src/model/mock.ts` | Scripted actor for Simulate and tests |
| `src/core/session.ts` | Observe, decide, gate, execute loop with abort handling and timings |
| `src/core/policy.ts` | Confirmation rules and instant local commands |
| `src/core/frames.ts` | Synthetic and static frames for virtual runs |
| `src/core/logger.ts` | `runs/<run>/events.jsonl` writer |
| `src/electron/main.ts` | Electron windows, IPC, portal and session orchestration, shortcuts |
| `src/electron/preload.ts` | Context-isolated bridge for bar and overlay |
| `src/electron/renderer/` | Bar and overlay HTML, CSS, and JavaScript |
| `src/cli.ts` | `doctor`, `run`, `portal-capture`, `stop` |
| `test/` | Node test runner suites for core, platform, and model logic |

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
npm test             # build + node --test dist/test/*.test.js
npm run cli -- doctor
npm run cli -- run --task "play 2048" --model mock --virtual
npm run cli -- portal-capture --seconds 6
npm start            # Electron bar and overlay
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
    electron/    main.ts, preload.ts, renderer/
  test/          core.test.ts, model.test.ts
  docs/          REFERENCES.md, PLAN.md, security.md
  .github/workflows/ci.yml
  CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, SUPPORT.md, CHANGELOG.md, LICENSE
```

### Status

Verified on this laptop:

- Strict TypeScript build passes.
- 26 unit tests pass: schema validation, prompts, fractional coordinate and missing action normalization, streaming against a local mock HTTP server, retries, abort, keysyms, JPEG stream parser, FrameBus, launch mapping, policy, session loop, local commands, approval and denial paths, and errors.
- `doctor` reports ScreenCast v5, RemoteDesktop v2, GStreamer `pipewiresrc`, Chrome, session type, and `provider=nim` with a key present.
- Live portal session with restore token works: 1280x800 JPEG frames at about 4.3 fps, first frame in about 80 ms.
- Electron Simulate run completes all mock steps; the bar and overlay are visible under XWayland when launched with `ELECTRON_OZONE_PLATFORM_HINT=x11 --ozone-platform=x11` and software compositing.
- Live NVIDIA NIM calls through the real gateway work:
  - `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` streamed a `computer_action` tool call with fractional coordinates and TTFT between 3.6 s and 6.4 s across runs. After normalization it produced `click x=227 y=126` for the README tab in the test screenshot and ran through the virtual CLI loop.
  - `nvidia/nemotron-3.5-super-vl-120b-a12b` returned `click x=240 y=126` in about 4.1 s after inferring the missing `action` field and normalizing fractions.
  - `nvidia/nemotron-3.5-lightning-30b-a3b` returned an empty stream and `nvidia/nemotron-3.5-bolt-e4b` returned HTTP 400 (degraded), so neither is used.
- DeepSeek Flash stays available through the same gateway and is tested against a local mock server. The repository `.env` sets `OPENDIVE_PROVIDER=nim`, so DeepSeek is not called on the primary path.

Pending live verification:

- Real pointer and keyboard injection into a Wayland-native target, such as Chrome focusing a field, typing, and clicking a button. The GNOME Remote Desktop dialog leaves **Allow Remote Interaction** off by default; the portal returns `devices=0` and every `Notify*` call is rejected until that switch is turned on. Opendive now rejects that grant with a clear error and retries once without the screen-only token. The injection test is waiting on a dialog approval with the switch on.
- End-to-end live task through the Electron bar with the NIM actor.

Known limitations and next steps:

- One action per model step. Batching or line-streamed commands are planned to reduce model round trips.
- No voice input yet.
- No AT-SPI semantic lane yet; input is coordinate based.
- Overlay shows halos and simple ring or label annotations only.
- GNOME 46 Wayland is the validated target. KDE and wlroots adapters are future work.

---

## Design notes from reference projects

We read the leading open-source alternatives and adopted the strongest ideas. Details are in [docs/REFERENCES.md](./docs/REFERENCES.md).

- **opensky** (`saadkamal/opensky`, MIT): Electron bar and overlay, instant local commands, action batches, permission doctor, honest latency docs. Adopted: local reflexes, bar and halo UX, doctor, JSONL timings.
- **freefall** (`walidboulanouar/freefall`, MIT): change-gated frames, line-streamed commands, centralized safety gate, dry-run default, six-clock timing. Adopted: local policy gate, virtual mode, per-stage timings, roadmap for change gating and streaming.
- **opendyv** (`OttoOps/opendyv`, Apache-2.0): third-party teardown of the Skydive protocol showing streamed command batches, results with timings, NACK for stale batches, safety events, confirm, inspect, and overlay primitives. Used as a design reference only. Its ChatGPT auth and signalling path is not used.
- **openskydive** (`wr-web/openskydive`): deterministic tier-1 safety, escalate-only tier-2 monitor, keyframe policy, audit trail. Adopted: deterministic gate with denial feedback; optional NIM guard model later.

---

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) first. Security issues go through [SECURITY.md](./SECURITY.md), not public issues. Support expectations are in [SUPPORT.md](./SUPPORT.md). Notable changes are tracked in [CHANGELOG.md](./CHANGELOG.md).

---

## License

MIT. See [LICENSE](./LICENSE).

Copyright (c) 2026 BOT-HARI-01.
