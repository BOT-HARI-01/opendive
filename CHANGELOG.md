# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Settings > Appearance: accent color presets and a custom color, plus cursor style and size. Lime stays the default.
- `OPENDIVE_ACCENT`, `OPENDIVE_CURSOR_STYLE` and `OPENDIVE_CURSOR_SIZE` set the defaults.

### Changed

- **Local live model switched to Qwen3-VL-4B-Instruct:** `OPENDIVE_LOCAL_LIVE_MODEL` now defaults to `qwen3-vl-4b`. Model discovery and `doctor` now look for `Qwen3-VL-4B-Instruct-GGUF/Qwen3VL-4B-Instruct-Q4_K_M.gguf` plus `mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf`, report a VRAM estimate at 2.3k context and 1024 px vision, and warn when that pair is absent. The LFM3-Omni-2B model files were deleted and its current-model references removed; historical LFM3 benchmark results remain published in `docs/BENCHMARKS.md`.
- **Coordinate-required local `act` schema:** the local live tool schema now uses per-action `oneOf` variants that require numeric `x` and `y` for `click`, `double_click`, `right_click`, and `move`, with explicit required fields for `drag`, `scroll`, `type`, `press`, `wait`, and `open`. The prompt and tool description forbid label-only clicks. The new `open` action lets the local model launch apps or URLs through the existing launch-policy gate.
- **Measured Qwen3-VL-4B results and real-app checks:** with the coordinate-required schema at 1024 px, Qwen3-VL-4B scored 94.7% (54/57) on the synthetic benchmark with 7.7 px median click error at 1908 ms median latency (p95 2689 ms), versus 70.2% on the original schema. Real-app check: "open brave" passed in 18.3 s; "open youtube and play a video" failed in 33.5 s (click interrupted by pointer-move arbitration, repeated batch to the 6-step cap). Gemini Live remains the default for unattended real desktop work. Launch requirements: `powerprofilesctl set performance`; the real-app prompt fits at `-c 3584 --image-min-tokens 1024 --image-max-tokens 1024 -ctk q8_0 -ctv q8_0 -fa on`.

### Windows

- `npm start` now works on Windows; Linux launch flags are unchanged.
- Local voice finds `whisper-server.exe` and captures the microphone with DirectShow.
- Emergency stop is Ctrl+Alt+Escape on Windows, where Ctrl+Shift+Escape opens Task Manager.
- Fixed key names, Enter and Tab in typed text, quoted command arguments and non-ASCII clipboard text.
- Added window list, focus and close. `opendive stop` now works.

### Tests

- Updated local model inventory and local live tests for Qwen3-VL-4B defaults and added an assertion that the `click` schema variant requires `["type","x","y"]`. `npm test` passes 177 tests across 17 suites on 2026-12-19.

## [0.4.0] - 2026-12-19

### Added

- **Whole-computer system tool:** live `system(op, ...)` covers files (`read_file`, `write_file`, `list_dir`, `search_files`, `mkdir`, `move_path`, `copy_path`, `delete_path`), terminal (`run_command`), GNOME settings (`get_setting`, `set_setting`), windows (`list_windows`, `focus_window`, `close_window`), apps (`list_apps`, `launch_app`), clipboard (`clipboard_read`, `clipboard_write`), and ordered `workflow_run` sequences that mix system ops with visible `{act:[lines]}` batches. Validation, risk, protected paths, confirmations, mode gating, output caps, timeouts, and sanitized child environments run in the local backend.
- **Control modes:** deterministic local gate in `src/core/controlMode.ts` with `dry-run`, `guide`, `background`, and `drive` (default), enforced before actions, launches, and system tools. Settings includes a Control mode card; `OPENDIVE_CONTROL_MODE` and truthy `OPENDIVE_DRY_RUN` override saved settings and lock conflicting saves.
- **Double-Esc kill switch and input arbitration:** the first Esc arms with a bar notice, the second within one second stops active work, duplicate observations within 80 ms are coalesced, and `InputArbiter` interrupts active batches on user keys, scroll, clicks, or pointer bursts. The global Esc shortcut is registered only while an action batch is active.
- **Launch policy update:** live `act` `open`/`launch`, live local `open` shortcuts, and system `launch_app` are allowed in `background` and `drive` and blocked in `dry-run` and `guide`. The background delegate proxy, saved/runnable workflows, and offline demo still reject launches. `LocalLaunchExecutor.launch` uses the shared `spawnLaunch` resolver.
- **Element refs, frame mapping, and planner split:** new pure modules for element reference extraction and verification, grid/screen/stream/frame mapping with stale target patches, and planner/decider lane routing.
- **Expanded local lane and workflows:** local fast-lane parsing handles more safe commands and shortcuts, numbered picks, typed commands, and workflow save/list/run/delete with blocking validation for launch, `done`, and `say` lines. Saved workflows live in `~/.config/opendive/workflows.json`.
- **Opt-in local live provider (experimental):** env-only `OPENDIVE_LIVE_PROVIDER=local` with loopback-only `OPENDIVE_LOCAL_LIVE_URL` validation, local Whisper transcripts, and structured `act` calls through the normal mode, confirmation, stale-frame, and verification gates. `auto` never selects it. `doctor` reports LFM3-Omni-2B model files and VRAM fit, and warns when Qwen3-VL 2B files are absent.
- **Optional local GigaAM v4 transcription:** explicit-only `OPENDIVE_VOICE_ASR_PROVIDER=gigaam` with `OPENDIVE_GIGAAM_DIR`, SHA-256 verification of the four sherpa-onnx model files, serialized PCM16 decoding, normalized transcripts, UI labels, and `doctor` setup checks. Selecting it disables live audio providers.
- **Published benchmarks and docs:** README and `docs/BENCHMARKS.md` now publish the local LFM3 runtime benchmarks (CPU, Vulkan, CUDA), synthetic head-to-head versus Gemini Live, real Electron app runs, and unit suite counts. README FAQ and comparison sections were replaced with measured benchmarks and updated provider, control-mode, system-tool, and launch-policy documentation across `docs/providers.md`, `docs/security.md`, `docs/linux.md`, and `SECURITY.md`.

### Tests

- Added suites for control modes, element refs, frame mapping, kill switch and input arbiter, local model inventory and VRAM fit, planner split, system tools, and local live behavior; extended voice tests for GigaAM validation, cancellation, caching, and setup checks. `npm test` passes 177 tests across 17 suites on 2026-12-19.

## [0.2.2] - 2026-12-16

### Fixed

- **AT-SPI token/name mismatch:** `--matches` now identifies pinned controls by stable token/path first, walks the owning window, and uses case-insensitive token/word name matching instead of an exact `name[:80]` compare. Pinned clicks send one `--matches <window> <control>` verification call (no separate find spawn); text-only targets use the new combined `--resolve <query>` mode so fresh find plus verify happen in a single helper invocation. Unverified pinned tokens return `{ok: false, error}` with a clear reason. Helper calls use a 2.5 s timeout and receive an AbortSignal on cancellation/barge-in.
- **Sibling-window tokens:** when the active frame has no matches and the helper falls back to sibling windows under the same app, each hit carries its own real window token (AT-SPI window path) and `--matches` resolves that exact window node.
- **Active-window scoping:** X11 `_NET_ACTIVE_WINDOW` is only consulted on real X11 sessions; Wayland/XWayland prefers the AT-SPI `ACTIVE` window role. Opendive's pid (`OPENDIVE_PID`), the helper's own process/parent, and Python processes are excluded. With no active window, find scans apps with distinct per-window tokens.
- **Coordinate-click review parity and cache:** delegate and legacy `AgentSession` paths now pass a fresh coordinate-review fetcher, so unlabelled clicks get the same `assessRisk` decision and bar confirmation as live `act`; benign clicks near accessible controls stay frictionless. Review bypasses the AT-SPI list cache; `--matches` is never cached. Multi-monitor geometry preserves legitimate zero portal offsets.
- **OCR:** tokenization is Unicode-aware and case/diacritic-folded, multi-word queries group Tesseract words into line boxes, the tesseract timeout is 1.5 s, and the child process is killed on abort.
- **Chrome accessibility check:** requires at least one accessible Chrome child/control, not just a window node; derives Chrome/Chromium from `/proc/*/exe` or `cmdline` basenames; distinguishes an unavailable AT-SPI helper from Chrome lacking accessibility.
- **Docs:** removed all unverified comparison-table cells with Freefall facts verified from its README, LICENSE, docs, and v0.2.0 release notes (2026-12-16); updated Linux/security docs and download references.

### Tests

- Added coverage for token-first fuzzy `--matches`, combined `--resolve`, sibling-window fallback tokens, own-pid exclusion, Wayland/X11 scoping decisions, zero-offset geometry, helper-missing/windows-without-children Chrome decisions, Unicode/phrase OCR parsing, and delegate/legacy session coordinate review.

## [0.2.1] - 2026-12-16

### Added

- **Active-window AT-SPI targeting:** `native/linux/atspi_find.py` scopes results to the frontmost window's application using X11 `_NET_ACTIVE_WINDOW` / `_NET_WM_PID` via optional `python-xlib`, with an AT-SPI `ACTIVE` window-role fallback. Hits include stable `window` and `control` tokens. New `--matches <window> <control> <name>` mode re-queries the active window and prints `{ok, x, y, width, height}`; new `--apps` mode lists AT-SPI applications.
- **Fresh dispatch verification:** `click @"Name"` / `double` / `rightclick` support optional `window=<token> control=<token>` pinning and always re-query `--matches` at dispatch time, updating coordinates or failing with a fresh-frame note if the control vanished or changed. Only `find`/`show_numbers` queries are cached (~2 s).
- **Unlabelled click review:** with confirmation enabled, raw coordinate clicks get a concise preview through the existing bar confirmation flow when the context is risky or the target is not near any accessible control from the cached active-window list.
- **OCR fallback for `find`:** when AT-SPI misses and `tesseract` is on `PATH`, `find` returns local OCR text boxes/click coordinates from the live frame (marked `source: "ocr"`); unavailable tesseract is skipped gracefully with a note.
- **Chrome accessibility check:** startup/runtime detection warns once, sends a bar notice, and shows a Settings card when Chrome is running without AT-SPI. Docs include `--force-renderer-accessibility` and `chrome://accessibility`; Chrome is never restarted.
- **Tests:** pure helper tests for token parsing/matching, review/stale/Chrome decisions, OCR parsing, plus a node-invoked Python mock test for `--list`, `--matches`, and `--apps`.

### Fixed

- Stale-target ROI rejection uses the shared pure guard helper against the frame the model actually saw.

## [0.3.3] - 2026-12-16

### Added

- **Password and secure-field frame protection:** the persistent AT-SPI helper reports the focused control and password/secure fields in the active window. Frames sent to a model get black boxes over sensitive field regions and are withheld when a focused password field cannot be located safely.
- **Focused-field Return safety:** pressing Return/Enter while a password or secret field is focused goes through confirmation.
- **Numbered local selection:** local commands such as `click number N` / `press N` reuse the latest numbered AT-SPI controls and inform the live model.
- **Local workflows:** a small named-workflow store (`~/.config/opendive/workflows.json`) supports `workflow save`, `run workflow`, `list workflows`, and `delete workflow X`; cursor-only policy is enforced by rejecting blocked launches.
- **Provider discovery:** loopback Ollama detection and local provider key hints for Settings and onboarding.
- **Latency budgets and microbench:** pure latency constants and tests to pin settle and per-line waits.

### Fixed

- **IPC sender validation:** key reveal/clear, clipboard writes, dependency installs, and onboarding checks validate the sending window's webContents. Key reveal/clear are restricted to the Settings window.
- **Child process environment:** spawned helpers (AT-SPI bridge, tesseract, dependency install, Chrome relaunch, ffmpeg/Whisper) receive a minimal sanitized environment without API keys.
- **safeStorage:** Linux `basic_text` is treated as weak and does not mark keys as encrypted.
- **Decider fail-closed:** decider errors and low confidence on ambiguous typed-context clicks now require confirmation.
- **frameGuard scaling:** field boxes use outward ceil scaling so redaction never leaves a partial edge.
- **Release tests:** fixed TypeScript errors in `test/phase4.test.ts` that failed CI on the first v0.3.3 tag attempt. 124 tests pass on Node 22 and 24.

### Docs

- Aligned README and `docs/SIGNING.md` to v0.3.3 and recorded the real release status.

## [0.3.2] - 2026-12-16

### Fixed

- **Release attestations:** removed electron-builder debug metadata (`builder-debug.yml` and related files) before signing and attested explicit artifact globs instead of the `SHA256SUMS` manifest, fixing the Windows provenance failure that blocked v0.3.0 and v0.3.1 releases.
- **README:** corrected version, Linux asset names, and the v0.3.0 plan link.

## [0.3.1] - 2026-12-16

### Added

- **Unified Settings:** one Provider card matching onboarding, with permissions and environment checks embedded in the single Settings window as a flat checks list.
- **Key management UI:** saved API keys are masked with a dots placeholder and expose eye, copy, and remove actions.
- **Dependency install hints:** icon-only copy and install buttons with OS-specific install commands, plus an in-app dependency install option from onboarding.

### Fixed

- **Node 22 cancellation:** removed `.unref()` from awaited timers in the decider and AT-SPI bridge so cancelled requests settle correctly.

## [0.3.0] - 2026-12-16

Opendive v0.3.0 tightens Linux GNOME Wayland first. It adds first-run onboarding, an offline local-command demo, one-click provider presets, safeStorage key encryption, log scrubbing, and a fully verifiable free-signing release pipeline. Older `v0.2.x` releases remain published for history and are superseded by v0.3.0.

### Added

- **First-run onboarding and offline demo (v0.3.0 Phase 3):** a separate glass onboarding window picks a provider, checks Python/AT-SPI, GStreamer `pipewiresrc`, `ffmpeg`, local Whisper, tesseract, GNOME ScreenCast and RemoteDesktop portals, and Chrome accessibility, and stores `firstRunCompleted` in `settings.json`. Reopen it from Settings with **Open setup guide**; `OPENDIVE_SKIP_ONBOARDING=1` suppresses the automatic first-run window. **Skip for now (offline demo)** sets `offlineDemo: true` and supports local commands only: `label`, `show numbers` (numbered AT-SPI badges through the overlay), `scroll`, `type`, `press`, next/previous tab, and zoom. App and URL launches remain rejected by the cursor-only policy. `OPENDIVE_OFFLINE_DEMO=1` enables the same mode from the environment.
- **One-click provider presets:** onboarding and Settings share validated presets for Gemini Live, OpenAI Realtime, OpenRouter (live provider plus planner base URL and model), Ollama on localhost (loopback URL enforced), custom OpenAI-compatible gateway (key required on non-loopback), and Skip for now. Existing saved keys can be kept without re-entering them. **ChatGPT via Codex CLI** is detected honestly by locating `codex` on `PATH` and reading `codex --version` with a sanitized environment; `routeSupported` is false and the UI states that in-app routing is not implemented in this build.
- **safeStorage key encryption and migration:** `src/core/keyVault.ts` writes `keys.json` as a versioned encrypted envelope (`format: "opendive-keys"`, `version: 1`, base64 `ciphertext`) using Electron `safeStorage.encryptString` when available, migrates legacy plaintext keys files in place on read, writes through a temporary mode `0600` file inside a mode `0700` directory, and falls back to a mode `0600` plaintext file with a warning when safeStorage is unavailable. `applyStoredSettings()` now runs in `app.whenReady()` so safeStorage is ready before keys load. Settings reports whether keys are encrypted at rest.
- **Log, error, and child-environment scrubbing:** `src/core/scrub.ts` masks common provider key formats, Bearer/Basic authorization values, query-string credentials, header or assignment credentials, and literal secret values from configured keys and secret-named environment variables. The Electron main process scrubs stderr logs, UI debug events, and extension errors; CLI errors use `safeError`; `EventLogger` scrubs structured events and JSONL lines; child processes for AT-SPI, GStreamer, ffmpeg, Whisper, tesseract, launchers, tool probes, and Codex detection receive `sanitizedChildEnv()` with secret-named variables removed.
- **Free release signing and verification:** `.github/workflows/release.yml` now builds `SHA256SUMS` with `scripts/release-checksums.mjs` (generate and verify, excluding checksum/signature/attestation files and rejecting path traversal names), signs packaged artifacts and `SHA256SUMS` with keyless Sigstore (`cosign sign-blob --yes --bundle`), and creates GitHub build provenance attestations with `actions/attest-build-provenance@v2` for each platform and `SHA256SUMS`. Assets include per-artifact `*.sigstore.json` bundles and `*.attestation.json` bundles. Windows Authenticode signing through the free SignPath Foundation is env/vars-gated (`SIGNPATH_API_TOKEN`, `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, optional `SIGNPATH_ARTIFACT_CONFIG_SLUG`) and stays honestly unsigned when unconfigured. macOS builds remain ad-hoc signed or unsigned without paid Apple notarization. Release notes include verification commands and platform caveats. See `docs/SIGNING.md`.
- **Community and release docs:** added `.github/CODEOWNERS`, issue templates (`bug_report.yml`, `feature_request.yml`, `config.yml`), pull request template, `docs/SIGNING.md`, `docs/RELEASE_CHECKLIST.md`, and `docs/PINNED_TESTERS.md` with a pinned distro testing issue template. Updated README download links and verification steps, `SECURITY.md`, `docs/security.md`, `docs/providers.md`, `docs/linux.md`, and `docs/BENCHMARKS.md` with measured v0.3.0 local values and a clearly labeled simulated section.
- **Persistent AT-SPI bridge (v0.3.0 Phase 1):** `native/linux/atspi_find.py --serve` now runs one long-lived line-delimited JSON worker (`find`, `list`, `resolve`, `matches`, `apps`) that recomputes the active window per request, keeps token verification, visibility/secret filters, and Wayland/X11 scoping, and preserves all existing CLI modes. New `src/core/atspiBridge.ts` manages the child with a 1.5 s configurable timeout, abort support, exponential restart backoff and shutdown; Electron AT-SPI helpers use it and fall back to a one-shot helper only when the bridge cannot start. Find/list caching stays at 2 s; matches/resolve verification is never cached.
- **Chrome accessibility setup flow:** detect Chrome/Chromium main processes and whether they carry `--force-renderer-accessibility`, show that state in Settings and onboarding, and add an explicit **Enable Chrome accessibility** button. The button warns that Chrome will restart and reopen tabs; only a click sends SIGTERM, waits for exit, relaunches the same binary/profile with `--force-renderer-accessibility --restore-last-session`, then rechecks AT-SPI. Chrome is never restarted automatically.
- **Live local command lane:** while a live session runs, a separate capture stream reuses early local Whisper for safe commands only (vertical scroll, next/previous tab, zoom in/out/reset, and stop). They execute through the live executor without waiting for the cloud model, and the live model is told the action already ran; an identical model act batch is suppressed for 2.5 s. Open, launch, type, click and arbitrary chords stay with the model.
- **Benchmark harness and measured v0.3.0 smoke runs:** `scripts/bench-live.mjs` measures `parseLocalCommand`, `parseLiveLine`, `assessRisk`, `diffGray` and `roiDiff` into raw JSONL, parses `[live] latency speech->call` / `call->result` app logs into count/p50/p95 tables, and supports `--simulate`, `--log`, `--out` and `--tasks`. `scripts/bench-tasks.json` fixes the 10 benchmark tasks, and `docs/BENCHMARKS.md` records how to run the harness, v0.3.0 target thresholds, actual local smoke numbers measured on 2026-12-16, and a clearly labeled simulated run that is not a measurement.
- **Approval preview and semantic risk (v0.3.0 Phase 2):** confirmation cards for live `act`, delegated runs, and legacy `AgentSession` now show a compact 16:9 crop of the latest live frame around the target box or point, with a highlighted target rectangle and control label. Pure `planApprovalPreview` geometry and the injected image ops are covered by tests. Semantic risk checks inspect click labels from the nearest AT-SPI control, the action target, or local tesseract OCR when the point is not near an accessible control, and always-dangerous chords such as `shift+delete` and `alt+f4` now require review.
- **Typed decider and shared review:** `reviewAction` combines deterministic policy, semantic label risk, unlabelled coordinate review, and an optional decider for ambiguous labelled clicks after typing or non-simple `check` questions. `OPENDIVE_DECIDER=local|structured|jev|openrouter-jev` selects the backend (local heuristic by default), `OPENDIVE_DECIDER_TIMEOUT_MS` defaults to 1500 ms, structured mode asks the configured actor gateway for strict JSON, Jev posts to `TYPESAFE_BASE_URL` (`https://api.typesafe.ai/v1` by default) `/systemone`, and `openrouter-jev` uses `OPENROUTER_API_KEY` with `typesafe/jev-1.14`. Unconfigured backends make no network calls; errors and timeouts fall back to local heuristics; deciders never run on the audio hot path.
- **Done verifier and `check` facts:** `evaluateCompletion` compares before and after frames plus visible accessible controls, `check` returns structured facts and controls, and success claims from `say`, `done`, and the delegate are refused without evidence or an explicit check. Refused done claims feed a failure note back and re-plan instead of reporting false success.
- **Streaming background planner:** `OPENDIVE_STREAM_PLANNER` (on by default for the DeepSeek planner, off otherwise) streams command lines from the planner and dispatches them as they arrive, up to 6 lines per round and 8 rounds. The dispatcher rebases its frame baseline after its own actions so own clicks are not flagged, drops the queue on major external screen changes, re-plans after stale or refused plans, and falls back to the legacy `AgentSession` loop only when the stream fails before executing any action.

### Tests

- Added Phase 3 coverage for safeStorage key migration, encrypted envelope round trips, plaintext fallback and permissions, secret scrubbing patterns and literal values, logger JSONL scrubbing, sanitized child environments, onboarding environment checks and summaries, first-run visibility decisions, offline demo and `show numbers` policy, honest Codex detection, provider preset validation and defaults, onboarding renderer syntax, and `SHA256SUMS` generation and verification. Suite is now 113 tests across eight suites.
- Added fake-child tests for AT-SPI bridge framing, timeouts, abort, exit/restart backoff and shutdown; a node-invoked `--serve` mock test; Chrome process/relaunch decision tests; and live local command decision, signature, suppression and early-transcript tests.
- Added Phase 2 coverage for approval preview geometry and image ops, semantic labels and OCR lookup, shared review and decider gating, local, structured, Jev, and OpenRouter Jev deciders with timeout and fallback behavior, done verification and `check` facts, streamed line parsing, line dispatch, stale-plan detection, delegate streaming, and session decider and refused-done flows.

### Earlier v0.3.0 work folded into this release

- **AT-SPI accessibility targeting on Linux:** `find(target)` and `show_numbers()` backed by an optional Python helper (`native/linux/atspi_find.py`) that filters secret-like control names and returns click boxes in the 0 to 1000 grid, with visual fallback. Live `click @"Control name"`, `double @"..."`, and `rightclick @"..."` resolve controls through a fresh AT-SPI lookup at dispatch time.
- **`check(question?)` verification tool:** compares the newest frame with the frame before the last action, waits up to 600 ms for a fresh frame, and returns `{changed, sinceActionMs, controls}` facts the live model must verify before claiming success.
- **Background delegate planner:** live `task(op="delegate"|"status"|"stop", text)` runs the legacy DeepSeek/NIM planner on shared live frames and executor under an acting-turn lock and reports a note when finished.
- **Live confirmation gate:** live `act` batches and delegated runs now pause for Approve or Deny on consequential actions through the deterministic local policy.
- **Echo cancellation and speech gate:** Linux transient PulseAudio/PipeWire `module-echo-cancel` source (`OPENDIVE_LIVE_AEC=0` disables it) plus `LiveAudioGate` that forwards only audio around speech.
- **Pixel-aware frame loop:** grayscale thumbnail diff, stale-target ROI rejection, wait-for-settled-frame, duplicate batch guard, activity pacing, idle keepalive, Gemini Live session resumption, and answered-call caching across reconnects.
- **`click box x1 y1 x2 y2`** live command to aim at a target rectangle center.
- **Generic legacy actor providers:** `OPENDIVE_PROVIDER=openrouter|ollama|compatible` with `OPENDIVE_API_KEY`, `OPENDIVE_BASE_URL`, and `OPENDIVE_MODEL`; CLI `--model` and `--provider` accept the new values.
- **Built-in local commands** for `next tab`, `previous tab`, `zoom in`, `zoom out`, and `reset zoom`, with wake-word and polite filler stripping.
- **Speculative local Whisper transcription** during the trailing silence pause, discarded if speech resumes.
- **Tag-driven release workflow** for Linux AppImage/tar.gz, macOS dmg/zip (arm64 and x64), and Windows NSIS builds, with artifacts attached to the tag release.
- **Docs and trust material:** restructured README with comparison table, plus `docs/linux.md`, `docs/providers.md`, `docs/BENCHMARKS.md`, `docs/demo-script.md`, expanded `SECURITY.md` and `docs/security.md`, and `scripts/bench-smoke.mjs`.

### Changed

- **Cursor-only policy:** live, delegated, and local launch paths reject background app and URL launches; the model must act visibly through the cursor and keyboard.
- Linux installed-app listing reports running status from `/proc`; desktop entries launch through `gtk-launch`.
- Bar prompt focuses only after an explicit click and returns keyboard focus to the target app while acting.
- OpenRouter tool name `desktop` is treated as `act`; tool-call cancellations and interrupted turns are handled.

### Security

- Keys saved from onboarding or Settings are encrypted at rest with Electron safeStorage when available, legacy plaintext `keys.json` files migrate on read, and unavailable safeStorage falls back to a mode `0600` file with visible warnings.
- Logs, CLI errors, UI debug events, and JSONL event logs are scrubbed for provider key formats, authorization values, query credentials, and literal secret values; child helper processes receive a sanitized environment without secret-named variables.
- Provider preset validation rejects malformed keys, non-http(s) URLs, URLs with credentials, non-loopback Ollama URLs, and missing keys for non-loopback custom gateways without echoing submitted secrets.
- Tag releases publish `SHA256SUMS`, keyless Sigstore bundles, and GitHub build provenance attestations, with Windows SignPath Foundation signing gated by repository variables and secret and no paid signing account required.
- Live confirmation gate applies the same local policy as the legacy planner and background delegate.
- Expanded risk rules cover more consequential wording, closing shortcuts in risky or close tasks, risky click targets, and destructive commands, with a readable action summary in the approval prompt.
- Approval previews, semantic label and OCR risk checks, dangerous key chords, the optional typed decider, and done verification reduce false success and unlabelled click risk without running on the audio hot path.
- Stale-target checks prevent clicking a target that changed since the model saw its frame.
- Expanded security notes cover update checks, AT-SPI secret-name filtering, audio gating, cursor-only policy, key storage, scrubbing, onboarding, and release verification.

### Fixed

- Replayed tool calls after a reconnect no longer repeat side effects.
- Live frame updates ignore cursor-sized noise and return settled frames after actions.
- Renderer microphone path applies the same local speech gate as the Linux ffmpeg path.

### Planned

- Recorded live provider latency and fixed 10-task success runs in `docs/BENCHMARKS.md` using `--log` from real sessions.
- Live verification of the onboarding and Settings windows in a running Electron session on a test desktop.
- Best-effort pointer and typing takeover detection.
- Spoken agent replies (TTS), wake-word listening, and non-English speech tuning.
- Esc twice hide gesture.
- Dynamic installed-app discovery on macOS and Windows.
- Optional NIM verifier and tier-2 safety guard off the hot path.
- In-app Codex CLI routing (currently detection only) and KDE Plasma or wlroots adapters.

## [0.2.0] - 2026-12-15

Realtime live voice and screen release for GNOME Wayland.

### Added

- **Realtime live path (`src/live.ts`):** Gemini Live (default `gemini-4-live`), OpenAI Realtime (`gpt-realtime-2.1`), and OpenRouter realtime (`google/gemini-3.8-live`) with continuous microphone PCM, changed screen JPEG frames, server VAD, barge-in, transcripts, and tool calls.
- **Live tools and line grammar:** `act(lines)`, `apps(query)`, `say(text)` with click, double, right click, move, drag, scroll, type, press, open, wait, done, and note lines on a 0 to 1000 grid.
- **Portal desktop control:** combined XDG ScreenCast v5 and RemoteDesktop v2 session, GStreamer `pipewiresrc` capture at native logical resolution, interpolated pointer glide, keysym typing, chords, click ripples, and the lime beacon overlay.
- **Dynamic island and settings:** hover-expanded control bar with task input, live status, today's session history, confirmation card, glass settings panel with write-only keys, and rolling 24-hour `live-history.json`.
- **Speech:** local whisper.cpp server on loopback with DeepSeek ASR and NVIDIA NIM Omni fallbacks, ffmpeg 16 kHz capture, and adaptive VAD.
- **Live CLI and dry runs:** `doctor`, `run` (`--virtual`, `--model mock`, `--image`), `portal-capture`, `transcribe`, `listen`, and `stop`, with JSONL logs under `runs/`.
- **In-app updates:** packaged builds check GitHub Releases through `electron-updater` and install on restart.
- **Cross-platform packaging:** electron-builder targets Linux AppImage/tar.gz, macOS dmg/zip (x64 and arm64), and Windows NSIS x64; experimental Electron `desktopCapturer` and JXA/PowerShell bridges for macOS and Windows.
- **Site and workflows:** landing page, Skydive alternative page, GitHub Pages deployment, and CI workflow.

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
