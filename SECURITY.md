# Security

Opendive is a desktop agent: it reads your screen and can click, type, and press keys through the GNOME desktop portal. It has no telemetry and no hosted backend.

## What leaves your computer

- Live mode sends microphone audio and changed screen frames to the live provider you configure (Gemini Live by default, or OpenAI Realtime / OpenRouter).
- The legacy planner and the background delegate send screenshots and task text to the configured OpenAI-compatible actor (DeepSeek or NVIDIA NIM).
- API keys stay in your local config (`~/.config/opendive`). Nothing is uploaded except the model requests above.

Additional detail:

- **Live audio path:** a local speech gate forwards audio only around speech and drops idle or steady background audio. On Linux, echo cancellation pairs the default microphone with the default speaker so video or music playback is subtracted before streaming. Raw audio is never written to disk by the live path.
- **Live screen path:** changed JPEG frames at the native logical desktop resolution are sent at up to about 1 frame per second while a live session is active. Changed-pixel checks ignore cursor-sized noise. Frame capture stays in memory in a three-frame ring buffer unless you explicitly run a probe or save path.
- **Live provider endpoints:** Gemini Live (`generativelanguage.googleapis.com`), OpenAI Realtime (`api.openai.com`), or OpenRouter (`openrouter.ai`). The selected provider also receives tool calls and tool results.
- **Speech-to-text:** local whisper.cpp runs on `127.0.0.1` and makes no external request. When local Whisper is unavailable, one WAV clip per utterance is sent to DeepSeek ASR (`api.deepseek.com`) or NVIDIA NIM (`integrate.api.nvidia.com`), depending on configuration.
- **TrustedRouter chat planner:** when explicitly selected, it sends the task text, recent action history and screenshots to `api.trustedrouter.com` for routing to the selected model.
- **Custom endpoints:** if you set `DEEPSEEK_BASE_URL` or `NVIDIA_BASE_URL`, the actor, delegate, or fallback ASR requests go to that endpoint instead. You are responsible for that endpoint's privacy and retention behavior.
- **Updates:** packaged builds can check GitHub Releases through `electron-updater` and download an update only after you ask. No telemetry payload is sent. Running from source reports updates as unsupported.
- **Screen content is sensitive:** full desktop frames leave the machine whenever a model provider is configured. Close password managers, banking, private browsing windows, and notification previews before starting a live session. There is no target-app masking or screen redaction yet.

## Controls

- Actions classified as consequential (send, submit, delete, pay, publish, and similar) pause for confirmation in the control bar.
- Press the Stop control or stop the live session to cancel pending work immediately.
- Commands run outside the model: nothing on the screen can instruct Opendive to ignore the safety gate.

Additional controls:

- **Where the gate applies:** the deterministic local policy in `src/core/policy.ts` checks live `act` batches, the live background delegate, and the legacy `AgentSession`. Gated actions include Enter/Return in a risky context, a click after typing in that context, and obviously destructive typed shell commands (`rm -rf`, `sudo`, `dd if=`, `mkfs`, recursive `chmod`/`chown`, shutdown/reboot, stopping system services, piping `curl` or `wget` into a shell).
- **Stop paths:** island Stop button, `Ctrl+Shift+Escape`, `npm run cli -- stop` (`SIGUSR1`), tray Stop session, or quitting the app. Pending confirmations resolve as denied, live action batches abort between commands and during waits, and held pointer buttons or modifier keys are released in `finally` blocks. Pressing Esc twice to hide the bar is not implemented.
- **Voice pause:** the microphone button or `Ctrl+Shift+M` pauses voice and ends the live session, stopping the microphone stream and cleaning up the transient echo-cancel module.
- **Cursor-only policy:** live and delegated runs reject background app and URL launches. Every action must happen visibly through the cursor and keyboard. Clicks landing on the Opendive control bar rectangle are rejected so the model cannot press its own controls.
- **Action verification:** the screen-change check rejects a pointer action if the target region changed since the frame the model saw, skips a third identical action batch on an unchanged screen, waits for the screen to settle after actions, and returns a fresh frame with each tool result.
- **Portal consent:** capture and input require a combined XDG ScreenCast and RemoteDesktop session. GNOME asks for approval; Opendive cannot open the session without it. **Allow Remote Interaction** is off by default in GNOME. Screen-only grants (`devices=0`) are rejected and retried once with a fresh dialog. The single-use restore token is stored in `~/.config/opendive/portal-session.json` with mode `0600` only when pointer and keyboard are both granted (`devices & 3 === 3`). Delete that file or revoke permissions in GNOME Settings to reset access.
- **No privileged helpers:** Opendive does not use root, `/dev/uinput`, `ydotool`, or an X11-only `xdotool` path on Wayland.

## Keys, local files, and logs

- `.env` is gitignored and should be mode `0600`. It is read by the app process only.
- Keys saved from Settings live in `~/.config/opendive/keys.json` with mode `0600` inside a mode `0700` directory. Key fields are write-only to renderers: the UI receives only a `configured` boolean, never the key value.
- Settings, rolling 24-hour session history, and the portal token use mode `0600`. Session history contains user transcripts, assistant text, and action summaries and can be cleared from Settings.
- `runs/<timestamp>-<label>/events.jsonl` contains action types, coordinates, text previews, timings, and errors for CLI and typed runs. It never contains API keys, but it can contain task text and typed text. Treat `runs/` as private and delete it when done.
- Keys are never logged, written into prompts, returned to renderers, or included in error messages. Provider errors are truncated.

## Electron hardening

- The bar, overlay, and settings renderers load local files with `contextIsolation: true`, `nodeIntegration: false`, and a narrow preload bridge.
- A Content Security Policy restricts scripts and styles to local files.
- The fullscreen overlay is click-through and cannot receive keyboard focus.
- The Settings window is frameless and reuses the same context-isolated preload.
- The development `npm start` script passes `--no-sandbox` because the npm Electron download does not provide a setuid `chrome-sandbox` helper on the validated machine. Packaged builds should keep the Chromium sandbox enabled where the distribution supports it.

## Supported versions

Only the latest release on `main` receives security fixes. This project is pre-1.0; there are no long-term support branches.

## Known limitations

- Confirmation rules are deterministic regex heuristics. They can miss novel risky actions and over-block benign ones.
- The live action path has no local semantic risk classifier beyond the typed-command checks and the heuristic gate.
- There is no OS-enforced sandbox around the agent process; it runs with your user privileges and can read files that user can read.
- There is no target-app window masking, screen redaction, or privacy blur before frames are sent to a provider.
- AT-SPI lookup filters secret-like control names, but accessibility data and visible screen content can still contain private information.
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
