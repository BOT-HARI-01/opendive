# Security Policy

Opendive is a deliberately powerful tool: it can see your desktop and inject pointer and keyboard input into your session. That power is why this policy exists. Please read it before running live tasks, and especially before pointing Opendive at a desktop that contains private accounts or data you cannot lose.

## Threat model

Opendive runs as your normal user with no root privileges. After you approve the GNOME portal dialog, it can:

- capture the monitor you shared and send JPEG frames to the configured model endpoint,
- capture microphone audio only while voice listening is active and send the WAV clip to the configured NVIDIA NIM endpoint for transcription,
- move the pointer, click, drag, scroll, and type into whichever app has focus,
- launch whitelisted applications, URLs, domains, and simple desktop IDs,
- read and act on everything visible on the shared screen.

Untrusted content on screen (web pages, emails, documents, chat messages) can try to influence the model. Opendive treats screen content as data in its prompt and enforces consequential-action approval outside the model, but prompt injection remains a residual risk in any computer-use agent.

## Supported versions

Only the latest released version receives security fixes. The project is pre-1.0; fixes land on `main` and ship in the next release. There are no long-term support branches.

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Report privately through GitHub private vulnerability reporting:

https://github.com/BOT-HARI-01/opendive/security/advisories/new

Include a description of the issue, reproduction steps, the affected version, and the desktop environment. You can expect an acknowledgement within a reasonable time frame (target: 72 hours), an assessment, and either a fix timeline or a reason the report is not considered a vulnerability. Please give us a reasonable window to fix the issue before public disclosure.

## Security design

### Consent and the portal boundary

- Capture and input require a combined XDG ScreenCast and RemoteDesktop portal session. GNOME shows a dialog; Opendive cannot open a session without your approval.
- Remote control / input must be enabled in that dialog. GNOME labels the switch **Allow Remote Interaction** and leaves it off by default. If GNOME returns `devices=0` (screen sharing without input), Opendive closes the session and reports that remote control was not enabled. It does not pretend input is available.
- `persist: true` returns a single-use restore token. Opendive stores it in `~/.config/opendive/portal-session.json` with mode 0600 inside a mode 0700 directory only when pointer and keyboard were granted. If a saved token restores a screen-only grant, Opendive discards it and shows one fresh dialog. If the portal rejects the token or permissions are revoked, GNOME prompts again.
- Delete `~/.config/opendive/portal-session.json` or revoke screen recording and remote control permissions in GNOME Settings to reset access.
- Opendive does not use XTEST as a primary input path on GNOME Wayland, does not require `/dev/uinput`, and does not run `ydotool` or any root helper.

### Model and API keys

- `DEEPSEEK_API_KEY` is read from the environment or the gitignored `.env` file. It is never written to logs, events, prompts, or UI.
- DeepSeek error messages are truncated and checked in tests to confirm the key does not appear.
- Screen frames are sent only to the configured model endpoint (`DEEPSEEK_BASE_URL`, default `https://api.deepseek.com`). No telemetry or other network destination is used.
- Frames and prompts leave your machine for the model call. Do not share a monitor containing data you are not willing to send to that provider.
- Voice clips are sent to NVIDIA NIM (`NVIDIA_BASE_URL`, model from `OPENDIVE_VOICE_ASR_MODEL`) only after you start listening from the bar, `Ctrl+Shift+M`, or `opendive listen`. The app does not write microphone audio to disk; only `opendive listen --save path.wav` saves a clip, and only when you pass that flag. There is no wake-word or always-on listening mode.

### Approval gate outside the model

`src/core/policy.ts` runs in the local process. It requires explicit UI approval before:

- pressing Enter or Return in a risky context (`send`, `submit`, `delete`, `remove`, `purchase`, `pay`, `checkout`, `order`, `publish`, `post`, `transfer`, `book`, `subscribe`, `confirm`, `sign`, `archive`, `reset`, and similar words in the task or recently typed text),
- clicking after typing in that risky context, which catches pressing Send after composing a message,
- typing obviously destructive shell commands (`rm -rf`, `sudo`, `dd if=`, `mkfs`, recursive `chmod` or `chown`, shutdown or reboot, stopping system services, piping `curl` or `wget` into a shell).

A denied action is recorded, shown to the model on the next step, and counted. Three denials stop the task. The gate is enforced by the executor and UI, not by prompt text. The prompt asks the model to cooperate as a second layer only.

### Input release and abort

- Pointer buttons, drag buttons, held modifier keys, and key chords are released in `finally` blocks, including on abort or executor error.
- Abort is checked before each action and between typed characters, drag steps, and repeated clicks.
- Stop paths: the bar Stop button, `Ctrl+Shift+Escape` (best effort), `opendive stop` (`SIGUSR1`), and window quit. Pending confirmation requests resolve as denied on stop.

### Launch restrictions

- Launch targets are limited to a fixed application map, `https://` URLs, domain-shaped targets, and simple one-token desktop IDs passed to `gtk-launch`.
- All launches use `spawn(cmd, args)` with arrays. No shell is involved.
- Unknown targets, paths, spaces, shell metacharacters, and flags are rejected.

### Electron shell

- The bar and overlay renderers load only local files, use `contextIsolation: true`, `nodeIntegration: false`, and a narrow preload bridge.
- Content Security Policy restricts scripts and styles to local files.
- The fullscreen overlay is click-through (`setIgnoreMouseEvents(true)`) and cannot receive keyboard focus.
- The dev start script passes `--no-sandbox` because the npm Electron download does not provide a setuid `chrome-sandbox` helper on this machine. Packaged builds should enable the Chromium sandbox where the distribution supports it. The renderer loads only bundled local content.

### Logging

- Every run writes `runs/<timestamp>-<label>/events.jsonl` with action types, coordinates, text previews for prompts and events, timings, and errors.
- Event logs never contain API keys. They can contain task text and typed text, so treat the `runs/` directory as private and it is gitignored.
- Error messages from the model API are truncated to 300 characters. Request bodies and images are never logged.

## Hardening recommendations

1. Use a dedicated desktop user or VM for untrusted tasks and test accounts for browser automation.
2. Close password managers, banking, and private windows before sharing a monitor. Prefer sharing a single purpose-built monitor when possible.
3. Review the approval card before clicking Approve. The model can make mistakes even when it is trying to help.
4. Never paste API keys into the task input. Put them in `.env` or the environment only.
5. Keep `OPENDIVE_CONFIRM=1`. `--no-confirm` and `OPENDIVE_CONFIRM=0` are for tests only.
6. Remove `~/.config/opendive/portal-session.json` when you want to force fresh portal consent.
7. Stop long-running tasks when you leave the machine.

## Known limitations

- Approval rules are deterministic regex heuristics. They can miss novel risky actions and can over-block benign ones.
- Opendive has no pointer or typing takeover detection yet. Stop manually while a task runs.
- The model receives full-shared-monitor screenshots. Redaction or target-app masking is not implemented.
- The Electron overlay and bar run through XWayland. A malicious local process running as your user can interact with your X session regardless of Opendive.
- Same-user agents cannot be sandboxed by policy alone. Anything running as your user can read your files and control your session.
- The model provider processes your screenshots and prompts under its own terms.
