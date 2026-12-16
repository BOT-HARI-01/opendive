# Opendive security notes

This file collects implementation security behavior beyond [SECURITY.md](../SECURITY.md).

## Secrets and local files

- `.env` is gitignored and should be mode `0600`. It is read by the app process only.
- Keys entered in Settings are stored in `~/.config/opendive/keys.json` with mode `0600` and directory mode `0700`. When Electron safeStorage is available (after `app.whenReady()`), the file is an encrypted envelope with `format: "opendive-keys"`, `version: 1`, `encrypted: true`, and base64 `ciphertext` from `safeStorage.encryptString(JSON.stringify(keys))`. Writes go through a temporary file in the same directory with mode `0600`, are renamed into place, and tighten directory mode to `0700`.
- Legacy plaintext `keys.json` files are read, normalized to string key entries, and migrated in place to the encrypted envelope on first read when safeStorage is available. If safeStorage is unavailable, the file is rewritten with mode `0600` plaintext, the app logs a warning, and Settings reports that encryption is unavailable. If decryption fails or safeStorage is missing for an encrypted file, no keys are loaded and an error is logged rather than silently discarding the file.
- Key values are write-only from the renderer: `opendive:settings` returns only `configured` booleans (`geminiKeySet`, `openaiKeySet`, `openrouterKeySet`, `deepseekKeySet`, `compatibleKeySet`) and `keyStorage.encrypted`, never the key. Settings fields accept new values; they do not read back stored keys.
- Provider and model preferences, `firstRunCompleted`, `offlineDemo`, and actor preset values live in `~/.config/opendive/settings.json` mode `0600`.
- The rolling session history lives in `~/.config/opendive/live-history.json` mode `0600`. It expires entries older than 24 hours, keeps at most 40 entries, and can be cleared from Settings.
- Portal restore tokens live in `~/.config/opendive/portal-session.json` mode `0600`.
- Keys never appear in logs, tool results, renderer events, or error messages.
- **Log and error scrubbing (`src/core/scrub.ts`):** the Electron main process wraps `console.error` to scrub every stderr argument line, CLI errors pass through `safeError`, UI debug events and extension errors are scrubbed before logging or display, and `EventLogger` scrubs both structured values and the serialized JSONL line. Scrubbing masks common provider key formats (`sk-`, `sk-proj-`, `sk-or-v1-`, `AIza`, `nvapi-`, GitHub, Slack), Bearer and Basic authorization values, query-string credentials, header or assignment credentials, and literal secret values longer than six characters from configured keys and secret-named environment variables. It also redacts values of secret-named object fields and removes secret-named variables from child process environments via `sanitizedChildEnv()`.
- **Child process environment:** AT-SPI helper spawns, GStreamer capture, ffmpeg, Whisper server, tesseract, desktop launchers, Codex detection, and command probes receive `sanitizedChildEnv()` instead of the full parent environment. Variables whose names contain `API_KEY`, `API_TOKEN`, `ACCESS_TOKEN`, `AUTH_TOKEN`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIALS`, or `PRIVATE_KEY` are stripped before spawning helpers.

## Live data flow

```text
ffmpeg PCM16 16 kHz mic stream
  -> Linux echo-cancel source (optional) -> LiveAudioGate (speech only)
  -> WebSocket realtime provider (Gemini Live / OpenAI Realtime / OpenRouter)
screen portal -> GStreamer logical-resolution JPEG frames (changed pixels, ~1 fps)
  -> grayscale thumbnail diff -> same WebSocket provider
provider tool calls: act(lines) / say(text) / apps(query) /
                     show_numbers() / find(target) / task(op, text)
  -> local line parser + policy gate + cursor-only launch block
  -> PortalExecutor -> RemoteDesktop portal -> desktop input
  -> settle wait + fresh frame pushed back to provider
```

- The configured realtime provider receives gated microphone audio around speech and changed desktop screen frames while a live session is active. Idle audio and cursor-only pixel changes are not forwarded.
- No other outbound telemetry is made by the app. Packaged builds check GitHub Releases through `electron-updater` when launched or when you request an update check; source runs report updates as unsupported.
- Frames stay in memory in a three-frame `FrameBus` ring unless the user runs a capture probe or CLI log explicitly.
- Portal sessions use `persist: true` and save the restore token only when both pointer and keyboard devices are granted (`devices & 3 === 3`). Screen-only grants are rejected and retried once with a fresh consent dialog.
- Linux echo cancellation loads a transient PulseAudio/PipeWire `module-echo-cancel` source with `aec_method=webrtc`, removes stale Opendive modules, restores default devices if they moved, and unloads its module when the live session ends. `OPENDIVE_LIVE_AEC=0` disables it.
- The local speech gate uses an adaptive noise floor, pre-roll, and trailing silence so speech is not clipped while steady background audio is dropped.

## Tool actions and safety

- Live `act(lines)` parses commands locally before execution. Invalid or out-of-bounds lines are rejected and returned to the model.
- Live `act` batches run `requiresConfirmation` from `src/core/policy.ts` before each action when confirmation is enabled. The risk heuristic pauses for Approve or Deny in the island on consequential Enter/Return, click-after-typing in a risky context or on a risky target, closing shortcuts in a risky or close task, and destructive typed shell commands. Approval prompts include a concise action summary and a compact 16:9 crop of the latest frame around the target box or point with a highlighted rectangle and control label.
- Semantic risk checks inspect click labels from the nearest active-window AT-SPI control, the action target, or local tesseract OCR when the point is not near an accessible control, and always flag dangerous chords such as `shift+delete` and `alt+f4`.
- The optional typed decider (`OPENDIVE_DECIDER=local|structured|jev|openrouter-jev`, timeout `OPENDIVE_DECIDER_TIMEOUT_MS` default 1500 ms) runs only for ambiguous labelled clicks after typing and non-simple `check` questions. `local` makes no network call; unconfigured backends make no network call; errors and timeouts fall back to local heuristics. Deciders never run on the audio hot path.
- The background delegate (`task op=delegate`) runs the legacy `AgentSession` on the shared live frames and executor through a proxy that rejects `launch`, so it follows the same cursor-only policy and confirmation gate. It holds the acting-turn lock so live `act` calls cannot interleave with it. Both the delegate and legacy `runSession` paths pass a fresh coordinate-review fetcher into `AgentSession`, so unlabelled coordinate clicks get the same review decision as live `act`.
- The streaming planner (`OPENDIVE_STREAM_PLANNER`, on by default for the DeepSeek planner) dispatches command lines as they arrive, drops queued lines on major external screen changes, rebases its frame baseline after its own actions, and re-plans after stale or refused plans. The acting-turn lock remains held across the streamed run.
- `check(question?)` compares the newest frame with the frame before the last action and returns changed-pixel, elapsed-time, and accessible-control facts. The done verifier refuses unverified success claims from `say`, `done`, and the delegate and feeds the failure note back for re-planning instead of reporting false success.
- Clicks on the Opendive bar rectangle are rejected so the model cannot press its own controls.
- The legacy planner (`AgentSession`) runs every model action through `requiresConfirmation` plus the shared unlabelled-click review before execution. Risky context (`send`, `submit`, `delete`, `pay`, `purchase`, `post`, and similar) requires human Approve in the bar. Three denials stop the task. `--no-confirm` and `OPENDIVE_CONFIRM=0` are test-only switches.
- Stop paths: bar stop, `Ctrl+Shift+Escape`, `opendive stop` via `SIGUSR1`, tray Stop session, and abort checks inside typed/drag sequences. Held buttons and modifiers are released in `finally` blocks. Pending confirmations resolve as denied on stop. Pressing Esc twice to hide the bar is not implemented.
- Stale-target rejection uses `roiDiff` on downscaled grayscale thumbnails: a raw coordinate click/click-box (or other pointer action) is refused if the target patch changed between the frame the model actually saw and the current frame right before dispatch. A third identical batch on an unchanged screen is skipped. After an action, `waitForSettledFrame` waits for a real pixel change and visual quiet, then returns the newest frame.
- With confirmation enabled, unlabelled coordinate clicks (no AX token) also get a review preview through the same bar confirmation flow when the context is risky (via `assessRisk`/risky context) or when the point is not near any accessible control from a fresh active-window list query that bypasses the find/list cache. Benign clicks near accessible controls, and clicks in apps that expose no AT-SPI controls, stay frictionless by design (a deliberate false-negative tradeoff when no AX tree exists).
- Duplicate tool calls replayed after a reconnect are answered from a bounded cache instead of running side effects again.
- Confirmation rules are deterministic regex heuristics, not a semantic risk classifier.

## Accessibility helper (`native/linux/atspi_find.py`)

- `find(target)` and `show_numbers()` call the optional AT-SPI helper through Python 3 with PyGObject. Results prefer the frontmost window's application: X11 `_NET_ACTIVE_WINDOW` / `_NET_WM_PID` via optional `python-xlib` only on a real X11 session; Wayland/XWayland sessions prefer AT-SPI `ACTIVE` window roles. Opendive's own pid (`OPENDIVE_PID`), the helper's process/parent, and Python processes are excluded. If no active window can be determined, the helper scans apps and tags each hit with its own real window token. If the helper or binding is missing, results are empty and the live model falls back to visible-frame targeting (or OCR).
- The helper walks the accessibility tree with depth, child, and node budgets (fast timeouts), keeps controls with visible, showing, and enabled states, filters implausible bounds, and ignores `gnome-shell`.
- Control names matching secret-like patterns (password, OTP, secret, token, recovery, CVV, card number, seed phrase, and similar) are filtered out before results reach the model.
- Each hit includes stable `window` and `control` tokens (X11 pid+xid or the owning window's AT-SPI object path). Sibling-window fallback hits carry their own real window token, not the active window's token. `show_numbers()` draws numbered badges over clickable controls and returns their boxes converted to the 0 to 1000 grid plus those tokens. `find`/`show_numbers` results are cached for about 2 seconds; review list queries bypass the cache, and dispatch verification is never cached.
- `click @"Control name"` (and `double` / `rightclick` target forms, optionally pinned with `window=<token> control=<token>`) resolves fresh at dispatch time and updates coordinates from the re-query. Pinned tokens use one `atspi_find.py --matches <window> <control>` call (tokens are control identity, with fuzzy case/word name matching when a name is supplied); text-only targets use one combined `--resolve <query>` invocation for find plus verification. Helper calls get a 2.5 s timeout and are abortable on stop/barge-in. If the window or control vanished or changed, the action fails with a clear note and fresh frame instead of clicking stale coordinates.
- Optional OCR fallback: when AT-SPI returns no match and `tesseract` exists on `PATH`, `find` runs it locally on the live frame (stdin/stdout TSV, 1.5 s timeout, abortable on stop) and returns OCR boxes marked `source: "ocr"`. Matching is Unicode-aware and multi-word queries group Tesseract words into combined line boxes. It is never treated as AX-verified. If tesseract is unavailable, the fallback is skipped with a note.
- `check(question?)` compares the newest frame with the frame before the last action and returns `{changed, sinceActionMs, controls}` facts using a fresh control query. The live prompt requires the model to verify those facts before claiming a mutating task succeeded.
- Chrome accessibility check: Opendive detects Chrome/Chromium from `/proc/*/exe` or `cmdline` basenames and runs `atspi_find.py --apps` to see whether Chrome exposes at least one accessible child/control. If the helper itself cannot run, the status reports the helper as unavailable rather than blaming Chrome. It only reads process/app state and never restarts Chrome automatically, logs a warning once, and surfaces a notice/bar message, onboarding check, and Settings card. An explicit **Enable Chrome accessibility** button in Settings or onboarding can restart Chrome after a warning that tabs will reopen; the button is hidden when Chrome already exposes controls or the helper is unavailable. Onboarding also receives Chrome accessibility updates over `opendive:event`.
- AT-SPI originates from model tool calls; the helper does not execute actions itself.

## Onboarding and offline demo

- First-run onboarding is a separate frameless, context-isolated window (`onboarding.html`, `onboarding.css`, `onboarding.js`) that reuses the glass Settings styling. It opens on launch unless `settings.json` has `firstRunCompleted: true` or `OPENDIVE_SKIP_ONBOARDING=1` is set. Settings has an **Open setup guide** button to reopen it.
- Onboarding and Settings share provider presets: Gemini Live, OpenAI Realtime, OpenRouter, Ollama on localhost, custom OpenAI-compatible gateway, ChatGPT via Codex CLI, and Skip for now. Validation rejects missing or malformed keys (length 4 to 500, no whitespace or control characters), non-http(s) base URLs, URLs with embedded credentials, non-loopback Ollama URLs, and missing keys for non-loopback custom gateways. Existing saved keys can be kept without re-entering them, and validation errors never echo submitted keys.
- Codex CLI is detected by looking up `codex` on `PATH` and running `codex --version` with a timeout and sanitized environment. The preset reports installed status and path but `routeSupported` is always false; selecting it saves nothing and shows the honest install or routing hint. No in-app Codex route is simulated.
- Skipping onboarding sets `offlineDemo: true` and `firstRunCompleted: true`. Offline mode accepts local commands only: `label`, `show numbers`, `scroll`, `type`, `press`, `next tab`, `previous tab`, `zoom in`, `zoom out`, and `reset zoom`, with `show numbers` drawing numbered AT-SPI badges through the overlay. App and URL launches stay rejected by the cursor-only policy, and unsupported commands fail with a clear local-command-only message. The offline demo makes no model request.
- `OPENDIVE_OFFLINE_DEMO=1` enables the same offline mode from the environment. None of the onboarding actions enable background app launch or bypass the approval gate.

## App launch restrictions

`launchCommand` and `spawnLaunch` in `src/platform/injector.ts` remain the legacy launcher helpers:

1. Detects URLs and domains and hands them to `xdg-open` on Linux, so the desktop's default browser is used.
2. For app names, scans installed application entries from `~/.local/share/applications`, `XDG_DATA_DIRS`, Snap, and Flatpak application directories.
3. Matches against Name, GenericName, Keywords, desktop id, generic metadata, executable basename, and arguments. It does not hardcode user apps or browsers.
4. If more than one installed entry matches at the same score, it throws an ambiguity error listing candidates; it never guesses between multiple apps or browsers.
5. Matches launch through `gtk-launch` with the desktop entry id so GLib expands field codes and sets startup notification. No shell is used.
6. URLs, domains, and app names are passed as argument arrays to `spawn`, never interpolated into a shell string.

The current runtime applies a **cursor-only policy**:

- `executeLiveLines` rejects `launch` actions and tells the model to open things visibly with the cursor and keyboard.
- The background delegate wraps the executor and rejects `launch` the same way.
- `LocalLaunchExecutor.launch` rejects background launch for CLI and legacy local commands.
- `listInstalledApps` also reports whether an installed app is already running by scanning `/proc`, so the model can focus an existing window instead of opening another copy.

The `apps(query)` live tool returns up to 40 matching installed entries (name, desktop id, generic name, executable, running status) so the model can ask the user which one to use.

## Voice

- Live mode streams gated microphone PCM to the selected realtime provider while enabled. The local gate forwards pre-roll, speech, and a short trailing silence window, and drops idle or steady background audio. On Linux, the echo-cancel source subtracts speaker playback before gating.
- Non-live mode uses ffmpeg PCM capture and adaptive VAD; auto transcription uses local Whisper when installed, then DeepSeek ASR, then NIM Omni.
- Raw audio is kept in memory. Only `opendive listen --save` writes a clip, and only when explicitly requested.
- The system microphone gain is never changed automatically by Opendive.
- Pause voice with the microphone button or `Ctrl+Shift+M`; pause ends the live session, stops the mic stream, and unloads the echo-cancel module.

## Electron hardening

- `contextIsolation: true`, `nodeIntegration: false`, and a preload bridge exposing explicit functions: `info`, `start`, `stop`, `voiceToggle`, `quit`, `resize`, `barInteractive`, `audioChunk`, `audioError`, `history`, `openSettings`, `onboarding`, `onboardingChecks`, `openOnboarding`, `closeOnboarding`, `settings`, `saveSettings`, `enableChromeAccessibility`, `clearHistory`, `updateState`, `checkForUpdates`, `downloadUpdate`, `installUpdate`, `closeSettings`, `confirmRespond`, `onEvent`, plus `opendiveOverlay.onOverlay`.
- Renderer pages use a Content Security Policy restricted to local scripts and styles.
- Overlay is non-focusable, ignores mouse events, and only draws cursor/status marks and numbered badges.
- Bar uses `setFocusable(false)` and `blur()` while a task runs so injected keys reach the target app. Clicking the prompt explicitly opts the bar into focus until it blurs.
- Settings and onboarding windows are frameless, transparent, non-resizable, and use the same context-isolated preload. Onboarding exposes no arbitrary credential getter: `onboarding` returns preset metadata, checks, Codex status, and only key-set booleans through `settings`.
- Updater checks are opt-in or automatic only in packaged builds; downloads require a user action, and install happens on restart.
- `--no-sandbox` is used by the development `npm start` script on this machine. Packaged builds should keep the Chromium sandbox enabled where the OS supports it.

## Release verification and assets

- Tag releases publish `SHA256SUMS` generated by `scripts/release-checksums.mjs` along with per-artifact keyless Sigstore bundles (`*.sigstore.json`), `SHA256SUMS.sigstore.json`, and GitHub artifact provenance attestation bundles (`*.attestation.json`). The checksum script excludes `SHA256SUMS`, Sigstore bundles, and attestation bundles from the manifest and rejects path separators or traversal names when parsing.
- Keyless Sigstore signing uses `cosign sign-blob --yes --bundle` with GitHub Actions OIDC (`id-token: write`). Build provenance uses `actions/attest-build-provenance@v2` with `attestations: write`. No long-lived private signing key or paid account is required.
- Windows signing is optional and gated behind `SIGNPATH_API_TOKEN` plus `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, and `SIGNPATH_SIGNING_POLICY_SLUG` repository variables (and optional `SIGNPATH_ARTIFACT_CONFIG_SLUG`). When absent, the Windows installer remains unsigned and the workflow logs that SignPath is skipped. Windows builds never need a fake or placeholder token.
- macOS builds are ad-hoc signed or unsigned and not notarized because Apple notarization needs a paid Apple Developer account.
- Linux builds are unsigned binaries verified by checksums, keyless Sigstore signatures, and build provenance.
- Older `v0.2.x` releases remain published and unchanged; they are superseded by v0.3.0 and do not contain the full v0.3.0 verification asset set. See [SIGNING.md](./SIGNING.md).

## Known gaps

- Confirmation rules are regex heuristics and can miss novel risky actions; semantic checks and the optional typed decider reduce but do not eliminate this.
- If Electron safeStorage is unavailable, saved keys fall back to a mode 0600 plaintext file with warnings instead of refusing to save.
- Log scrubbing is best-effort regex and literal replacement; avoid putting secrets in task text or typed text, and do not post unredacted debug logs.
- No target-app window masking or screen redaction is implemented before live frames are sent to the provider.
- No OS-enforced sandbox around the agent process.
- AT-SPI targeting is Linux-only and depends on an optional Python helper; some apps and browsers expose no useful tree.
- In-app routing through Codex CLI is not implemented; onboarding and Settings only detect the CLI and explain the limitation.
- No spoken agent replies (TTS) and no Esc-twice hide gesture.
- macOS and Windows native bridges and screen capture remain experimental.
- Provider privacy terms apply to screenshot and audio streams sent to the configured provider.
