# Opendive security notes

This file collects security-relevant behavior beyond what the README covers. Reporting instructions and the full threat model are in [SECURITY.md](../SECURITY.md).

## Where approvals happen

Every model-requested action passes through `requiresConfirmation` in `src/core/policy.ts` inside `AgentSession.run` before `PortalExecutor` or `VirtualExecutor` receives it. The check runs in the local Node process, not in the model and not in the renderer.

The Electron main process shows an approval panel in the bar through `requestConfirmation`. The panel's Approve and Deny buttons send a response over IPC. A pending request resolves as denied when the task is aborted, the user presses Stop, or the app quits. There is no auto-approve path while `confirm` is true. `--no-confirm` and `OPENDIVE_CONFIRM=0` are test-only switches.

### What requires approval

| Situation | Example | Gate |
| --- | --- | --- |
| Enter or Return in a risky context | Task asks to send an email, actor presses `["enter"]` after typing | Required |
| Click after typing in a risky context | Task asks to submit a form, actor types an answer then clicks the submit button | Required |
| Destructive shell text | Actor types `rm -rf ...`, `sudo ...`, `dd if=...`, `curl ... | sh` | Required |
| Navigation, typing, scrolling, benign Enter | Task asks to open a site and search, actor presses Enter in the address bar | Not required |
| Annotate, wait, move, scroll, done | Any task | Not required |

Risk words are matched by `RISKY_WORD_RE` in `src/core/policy.ts`. This is a deterministic heuristic. It can miss novel risky wording and can over-block benign tasks. Improve the list through reviewed pull requests with tests.

### Denial feedback

A denied action is appended to history with `ok: false` and `error: "denied by user"`, so the next model prompt includes it. The model is instructed not to retry blindly. After three denials the session stops with reason `denied by user`.

### Instant local commands

Exact commands such as `type ...`, `open chrome`, `press ctrl+l`, `scroll down 5`, and `label ...` bypass the model. They still pass `requiresConfirmation` when the action is risky, for example typing a destructive shell command. Local command parsing is strict and anchored; anything ambiguous falls through to the actor.

## Input release and abort

`PortalExecutor` wraps every press in `try` and `finally`:

- `click` releases the button if an error or abort happens between press and release.
- `drag` releases the left button in `finally`, including when a step fails partway through interpolation.
- `key` releases pressed modifier keysyms in reverse order in `finally`.

`AgentSession` checks `signal.aborted` before every step, before executing an action, and at await boundaries. `PortalExecutor` also checks `signal.aborted` between typed characters, drag steps, click repeats, and modifiers. Stop paths call `AbortController.abort()`, cancel pending confirmations as denied, and send `SIGUSR1` to the Electron process from `opendive stop`.

## Data flow

```text
GNOME portal ScreenCast -> PipeWire node -> GStreamer pipewiresrc
  -> JPEG frames (1280x800) -> FrameBus (in memory only)
  -> latest frame base64 data URL + task + last 8 actions
  -> https://api.deepseek.com (or DEEPSEEK_BASE_URL)
  -> assistant tool call -> validateAction -> policy gate -> UI approval if required
  -> PortalExecutor -> RemoteDesktop portal -> desktop input
```

- Frames are held only in memory in the `FrameBus` ring (three frames by default). No frame files are written unless the user saves a capture probe output under `runs/portal-capture/`.
- Model requests go only to the configured endpoint. There is no telemetry, update check, or other outbound request.
- Event logs are written under `runs/<run>/events.jsonl`. They contain action metadata, timings, task text, and text previews, but never API keys, request bodies, or images.
- Portal restore tokens are stored in `~/.config/opendive/portal-session.json` with mode 0600 and directory mode 0700.

## Launch restrictions

`launchCommand` in `src/platform/injector.ts` resolves a target to one of:

1. A fixed app map: `chrome`, `google-chrome`, `chromium`, `browser`, `terminal`, `files`, `nautilus`, `text editor`, `texteditor`, `gnome-text-editor`, `calculator`, `settings`.
2. A full `https://` or `http://` URL, launched as `google-chrome --new-window <url>`.
3. A domain-shaped target, launched as `google-chrome --new-window https://<target>`.
4. A single safe token matching `[a-z0-9][a-z0-9._-]{0,60}` passed to `gtk-launch` as a separate argument.

Everything else is rejected. No shell is used. Model output cannot inject extra arguments or commands into a launch.

## Portal session notes

- The combined session is created with `RemoteDesktop.CreateSession`, configured with `SelectDevices` (keyboard and pointer) and `ScreenCast.SelectSources` (monitor, single source), and started through `RemoteDesktop.Start` as required by the portal specification.
- `RemoteDesktop.Start` returns a `devices` bitmask. GNOME returns 0 when the **Allow Remote Interaction** switch was left off in the dialog (the switch is off by default). Opendive never defaults this value to 3: when input is required and `(devices & 3) !== 3`, it closes the session and throws `PortalError` code 1001.
- If a saved screen-only restore token causes code 1001, `PortalSession.open` retries once without the token so the user gets a fresh dialog with remote control available. Tokens are saved only when pointer and keyboard were granted.
- Request responses are matched by `handle_token` in the portal Request object path. A request that times out rejects with a `PortalError`; the session handle is closed on failure.
- `OpenPipeWireRemote` is not needed for local capture because GStreamer connects to the portal's PipeWire node by path. The method is exposed on `PortalSession` for future use.
- If `persist: true` succeeds, the new single-use restore token is saved immediately after Start and is used on the next run.

## Voice data flow

```text
Mic button / Ctrl+Shift+M / opendive listen
  -> ffmpeg -f pulse -i default -ac 1 -ar 16000 -f s16le pipe:1
  -> VoiceActivityCollector in memory (pre-roll 200 ms, 900 ms silence end, 15 s max)
  -> PCM16 WAV in memory -> base64 data URL
  -> POST NVIDIA NIM /chat/completions with audio_url + text prompt
  -> cleaned transcript -> bar prompt -> optional auto-start of AgentSession
```

- Microphone capture starts only on explicit user action. There is no wake-word engine and no background listening.
- Raw audio stays in memory in the `VoiceRecorder`/`VoiceActivityCollector`. The bar and Electron path never write audio files. The CLI writes a file only with `opendive listen --save <path>`.
- The transcript becomes the task prompt and is logged in `events.jsonl` through normal session events. Treat the `runs/` directory as private.
- Speaking while a task runs aborts the current task before listening for the replacement command, so voice outranks the running agent.
- If `NVIDIA_API_KEY` is missing, the Mic button is disabled and the CLI exits with a clear error; voice never falls back to an unauthenticated endpoint.
- Voice prompts are fixed English instructions. The setting `OPENDIVE_VOICE_AUTOSTART=0` fills the prompt without starting the task, which lets the user review the transcript before any desktop action.

## Logging and redaction

- The bar logs step events and timings to stderr only when `OPENDIVE_DEBUG=1`.
- `EventLogger` uses `appendFileSync` in a `try` block so a failed log write never stops the agent loop.
- API keys appear only in the `Authorization` header sent to the model endpoint. `GatewayError` messages include the HTTP status and a truncated provider message only. Unit tests assert the key is absent from error text.
- The model prompt asks the actor never to type passwords, API keys, card numbers, or 2FA codes, and the policy gates destructive shell text. This is best-effort, not a guarantee. Close sensitive windows before sharing a monitor.

## Electron hardening

- `contextIsolation: true`, `nodeIntegration: false`, and a preload bridge exposing only `info`, `start`, `stop`, `quit`, `confirmRespond`, `onEvent`, and `onOverlay`.
- Renderer HTML includes a Content Security Policy limited to local scripts and styles.
- Overlay is non-focusable, ignores mouse events, and only receives display events.
- The bar uses `setFocusable(false)` and `blur()` while a task runs so portal-injected keys go to the target app instead of the prompt field.
- `--no-sandbox` is used by the development `npm start` script because the npm Electron binary lacks a setuid sandbox helper on this machine. Enable the Chromium sandbox in packaged builds where the distribution supports it.

## Known gaps

- No pointer or typing takeover detection yet.
- No target-app window masking or screen redaction before sending frames to the model.
- No OS-enforced sandbox around the agent process; policy is enforced in-process.
- No verification that the target app actually performed the requested action beyond taking a new screenshot and letting the model decide the next step.
- Model provider privacy terms apply to screenshots and prompts sent to the configured endpoint.
