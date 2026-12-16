# Security

Opendive is a desktop agent: it reads your screen and can click, type, and press keys through the GNOME desktop portal. It has no telemetry and no hosted backend.

## What leaves your computer

- Live mode sends microphone audio and changed screen frames to the live provider you configure (Gemini Live by default, or OpenAI Realtime / OpenRouter).
- The legacy planner and the background delegate send screenshots and task text to the configured OpenAI-compatible actor (DeepSeek, NVIDIA NIM, OpenRouter chat, Ollama, or a custom gateway).
- API keys stay in your local config (`~/.config/opendive`). Keys saved in Settings are encrypted with Electron safeStorage when the system provides it, with a mode 0600 plaintext fallback and a visible warning when it does not. Nothing is uploaded except the model requests above.

Additional detail:

- **Live audio path:** a local speech gate forwards audio only around speech and drops idle or steady background audio. On Linux, echo cancellation pairs the default microphone with the default speaker so video or music playback is subtracted before streaming. Raw audio is never written to disk by the live path.
- **Live screen path:** changed JPEG frames at the native logical desktop resolution are sent at up to about 1 frame per second while a live session is active. Changed-pixel checks ignore cursor-sized noise. Frame capture stays in memory in a three-frame ring buffer unless you explicitly run a probe or save path.
- **Live provider endpoints:** Gemini Live (`generativelanguage.googleapis.com`), OpenAI Realtime (`api.openai.com`), or OpenRouter (`openrouter.ai`). The selected provider also receives tool calls and tool results.
- **Speech-to-text:** local whisper.cpp runs on `127.0.0.1` and makes no external request. When local Whisper is unavailable, one WAV clip per utterance is sent to DeepSeek ASR (`api.deepseek.com`) or NVIDIA NIM (`integrate.api.nvidia.com`), depending on configuration.
- **Custom endpoints:** if you set `DEEPSEEK_BASE_URL` or `NVIDIA_BASE_URL`, the actor, delegate, or fallback ASR requests go to that endpoint instead. You are responsible for that endpoint's privacy and retention behavior.
- **Updates:** packaged builds can check GitHub Releases through `electron-updater` and download an update only after you ask. No telemetry payload is sent. Running from source reports updates as unsupported.
- **Screen content is sensitive:** full desktop frames leave the machine whenever a model provider is configured. Close password managers, banking, private browsing windows, and notification previews before starting a live session. There is no target-app masking or screen redaction yet.

## Controls

- Actions classified as consequential (send, submit, delete, pay, publish, and similar) pause for confirmation in the control bar.
- Press the Stop control or stop the live session to cancel pending work immediately.
- Commands run outside the model: nothing on the screen can instruct Opendive to ignore the safety gate.

Additional controls:

- **Where the gate applies:** the deterministic local policy in `src/core/policy.ts` checks live `act` batches, the live background delegate, and the legacy `AgentSession`. Gated actions include Enter/Return in a risky context, a click after typing in that context, closing shortcuts in risky or close tasks, and obviously destructive typed shell commands (`rm -rf`, `sudo`, `dd if=`, `mkfs`, recursive `chmod`/`chown`, shutdown/reboot, stopping system services, piping `curl` or `wget` into a shell).
- **Approval preview and semantic checks:** approval cards include a compact crop of the latest frame around the target point or box with a highlight and label. Semantic risk checks inspect accessible control labels, action targets, and local tesseract OCR labels when the target is not near an accessible control. An optional typed decider handles ambiguous labelled clicks after typing and non-simple `check` questions; it never runs on the audio hot path and falls back to local heuristics on error or timeout.
- **Done verification:** `check(question?)` compares the newest frame with the frame before the last action and returns changed-pixel, elapsed-time, accessible-control, and visible-control facts. Unverified success claims from `say`, `done`, or the delegate are refused and fed back as a failure note.
- **Onboarding and offline demo:** first-run onboarding stores `firstRunCompleted` after a provider preset is saved or Skip for now is chosen, and can be reopened from Settings. The offline demo executes only local commands (label, show numbers, scroll, type, press, next or previous tab, and zoom); app and URL launches remain rejected by the cursor-only policy. Provider presets validate keys, base URLs, and models before saving, and Codex CLI detection is honest: it reports installed status but does not fake an in-app Codex route.
- **Stop paths:** island Stop button, `Ctrl+Shift+Escape`, `npm run cli -- stop` (`SIGUSR1`), tray Stop session, or quitting the app. Pending confirmations resolve as denied, live action batches abort between commands and during waits, and held pointer buttons or modifier keys are released in `finally` blocks. Pressing Esc twice to hide the bar is not implemented.
- **Voice pause:** the microphone button or `Ctrl+Shift+M` pauses voice and ends the live session, stopping the microphone stream and cleaning up the transient echo-cancel module.
- **Cursor-only policy:** live and delegated runs reject background app and URL launches. Every action must happen visibly through the cursor and keyboard. Clicks landing on the Opendive control bar rectangle are rejected so the model cannot press its own controls.
- **Action verification:** the screen-change check rejects a pointer action if the target region changed since the frame the model saw, skips a third identical action batch on an unchanged screen, waits for the screen to settle after actions, and returns a fresh frame with each tool result.
- **Portal consent:** capture and input require a combined XDG ScreenCast and RemoteDesktop session. GNOME asks for approval; Opendive cannot open the session without it. **Allow Remote Interaction** is off by default in GNOME. Screen-only grants (`devices=0`) are rejected and retried once with a fresh dialog. The single-use restore token is stored in `~/.config/opendive/portal-session.json` with mode `0600` only when pointer and keyboard are both granted (`devices & 3 === 3`). Delete that file or revoke permissions in GNOME Settings to reset access.
- **No privileged helpers:** Opendive does not use root, `/dev/uinput`, `ydotool`, or an X11-only `xdotool` path on Wayland.

## Keys, local files, and logs

- `.env` is gitignored and should be mode `0600`. It is read by the app process only.
- Keys saved from Settings live in `~/.config/opendive/keys.json` with mode `0600` inside a mode `0700` directory. When Electron safeStorage is available, the file is a versioned encrypted envelope (`format: "opendive-keys"`, `version: 1`, `encrypted: true`, base64 `ciphertext`) created with `safeStorage.encryptString`. Legacy plaintext `keys.json` files are migrated in place to the encrypted envelope on read. If safeStorage is unavailable, for example in a headless Linux session without a keyring, keys stay in a mode `0600` plaintext file, the app logs a warning, and Settings shows that encryption is unavailable. Key fields are write-only to renderers: the UI receives only a `configured` boolean, never the key value.
- Settings, rolling 24-hour session history, and the portal token use mode `0600`. Session history contains user transcripts, assistant text, and action summaries and can be cleared from Settings.
- `runs/<timestamp>-<label>/events.jsonl` contains action types, coordinates, text previews, timings, and errors for CLI and typed runs. It is scrubbed before writing, never contains API keys, and can still contain task text and typed text. Treat `runs/` as private and delete it when done.
- Keys are never logged, written into prompts, returned to renderers, or included in error messages. Provider errors are truncated and scrubbed. Secret scrubbing covers common provider key formats, bearer and basic authorization values, query-string credentials, header or assignment style credentials, and literal values of secret-named environment variables and configured keys. Electron main-process stderr logging, UI debug logging, CLI errors, and event logger output pass through the scrubber. Regex scrubbing is best-effort defense in depth, not a guarantee against arbitrary secrets in user text.
- Child processes started for helpers (AT-SPI, GStreamer, ffmpeg, Whisper, tesseract, desktop launchers, and tool probes) receive a sanitized environment with secret-looking variables (`API_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIALS`, `PRIVATE_KEY`, and similar names) removed.

## Electron hardening

- The bar, overlay, settings, and onboarding renderers load local files with `contextIsolation: true`, `nodeIntegration: false`, and a narrow preload bridge.
- A Content Security Policy restricts scripts and styles to local files.
- The fullscreen overlay is click-through and cannot receive keyboard focus.
- The Settings and onboarding windows are frameless and reuse the same context-isolated preload.
- The development `npm start` script passes `--no-sandbox` because the npm Electron download does not provide a setuid `chrome-sandbox` helper on the validated machine. Packaged builds should keep the Chromium sandbox enabled where the distribution supports it.

## Release verification

Tag releases publish `SHA256SUMS`, keyless Sigstore bundles (`*.sigstore.json`), and GitHub build provenance attestations (`*.attestation.json`). Verify downloads with `sha256sum -c SHA256SUMS`, `cosign verify-blob`, and `gh attestation verify` as described in [docs/SIGNING.md](./docs/SIGNING.md). Linux binaries are unsigned and verified by checksums and signatures. macOS builds are ad-hoc signed or unsigned. Windows builds are signed through the free SignPath Foundation only when repository signing variables and secret are configured, otherwise they stay unsigned. Release workflows use GitHub OIDC and no paid signing accounts. Older `v0.2.x` releases remain published but are superseded by v0.3.0 and do not have the full v0.3.0 verification asset set.

## Supported versions

Only the latest release on `main` receives security fixes. v0.3.0 is the current release; older `v0.2.x` releases remain published for history and are superseded. This project is pre-1.0; there are no long-term support branches.

## Known limitations

- Confirmation rules are deterministic regex heuristics. They can miss novel risky actions and over-block benign ones.
- Semantic risk checks cover accessible labels, action targets, dangerous key chords, and OCR labels when available, but they are still heuristic, and the optional typed decider is not a complete safety classifier. There is no foundation-model safety classifier on the live hot path.
- If Electron safeStorage is unavailable, saved keys fall back to a mode 0600 plaintext file instead of failing closed; the app warns in logs and Settings, but disk encryption and OS account security still matter.
- Log scrubbing is best-effort pattern and literal matching. Avoid placing secrets in task text, typed text, or unredacted debug output.
- There is no OS-enforced sandbox around the agent process; it runs with your user privileges and can read files that user can read.
- There is no target-app window masking, screen redaction, or privacy blur before frames are sent to a provider.
- AT-SPI lookup filters secret-like control names, but accessibility data and visible screen content can still contain private information.
- macOS and Windows builds remain experimental and are not the validated target. In-app routing through Codex CLI is not implemented; only detection is shown.
- Prompt injection through untrusted screen content remains a residual risk in any computer-use agent. Keep consequential actions gated and review approvals.

## Hardening recommendations

1. Use a dedicated desktop user or a VM for untrusted tasks and test accounts for browser automation.
2. Close password managers, banking, and private windows before sharing a screen. Prefer a single-purpose monitor when possible.
3. Review the approval card before clicking Approve. The model can make mistakes even when acting in good faith.
4. Never paste API keys into the task input. Put them in `.env`, the environment, or the write-only Settings fields.
5. Keep `OPENDIVE_CONFIRM=1`. `--no-confirm` and `OPENDIVE_CONFIRM=0` are for tests only.
6. Delete `~/.config/opendive/portal-session.json` when you want to force fresh portal consent.
7. Do not run long unattended tasks against accounts or data you cannot afford to lose.

## Reporting

Please open a private security advisory on GitHub for vulnerabilities, including steps to reproduce and the affected version.

Use GitHub private vulnerability reporting: <https://github.com/BOT-HARI-01/opendive/security/advisories/new>. Do not open a public issue for a vulnerability. Include the affected version, desktop environment, steps to reproduce, and any relevant log lines with private text redacted. You can expect an acknowledgement within a reasonable time frame (target: 72 hours) and a fix timeline or assessment.
