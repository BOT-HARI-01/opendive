# Opendive security notes

This file collects implementation security behavior beyond [SECURITY.md](../SECURITY.md).

## Secrets and local files

- `.env` is gitignored and should be mode `0600`. It is read by the app process only.
- Keys entered in Settings are stored in `~/.config/opendive/keys.json` with mode `0600` and directory mode `0700`. Key values are write-only from the renderer: `opendive:settings` returns only a `configured` boolean, never the key.
- Provider and model preferences live in `~/.config/opendive/settings.json` mode `0600`.
- The rolling session history lives in `~/.config/opendive/live-history.json` mode `0600`. It expires entries older than 24 hours, keeps at most 40 entries, and can be cleared from Settings.
- Portal restore tokens live in `~/.config/opendive/portal-session.json` mode `0600`.
- Keys never appear in logs, tool results, renderer events, or error messages.

## Live data flow

```text
ffmpeg PCM16 16 kHz mic stream
  -> WebSocket realtime provider (Gemini Live / OpenAI Realtime / OpenRouter)
screen portal -> GStreamer 1920x1080 JPEG frames (changed frames, ~1 fps)
  -> same WebSocket provider
provider tool calls: act(lines) / say(text) / apps(query)
  -> local line parser
  -> PortalExecutor -> RemoteDesktop portal -> desktop input
  -> fresh frame pushed back to provider
```

- The configured realtime provider receives continuous microphone audio and desktop screen frames while a live session is active. This is required for the continuous interaction model.
- No other outbound telemetry or update requests are made by the app.
- Frames stay in memory in a three-frame `FrameBus` ring unless the user runs a capture probe or CLI log explicitly.
- Portal sessions use `persist: true` and save the restore token only when both pointer and keyboard devices are granted (`devices & 3 === 3`). Screen-only grants are rejected and retried once with a fresh consent dialog.

## Tool actions and safety

- Live `act(lines)` parses commands locally before execution. Invalid or out-of-bounds lines are rejected and returned to the model.
- Clicks on the Opendive bar rectangle are rejected so the model cannot press its own controls.
- The legacy planner (`AgentSession`) runs every model action through `requiresConfirmation` in `src/core/policy.ts` before execution. Risky context (`send`, `submit`, `delete`, `pay`, `purchase`, `post`, and similar) requires human Approve in the bar. Three denials stop the task. `--no-confirm` and `OPENDIVE_CONFIRM=0` are test-only switches.
- Stop paths: bar stop, `Ctrl+Shift+Escape`, `opendive stop` via `SIGUSR1`, and abort checks inside typed/drag sequences. Held buttons and modifiers are released in `finally` blocks.
- The live session currently executes `act` batches without the legacy risk classifier. This is a known gap and planned for the next iteration.

## App launch restrictions

`launchCommand` in `src/platform/injector.ts`:

1. Detects URLs and domains and hands them to `xdg-open` on Linux, so the desktop's default browser is used.
2. For app names, scans installed application entries from `~/.local/share/applications`, `XDG_DATA_DIRS`, Snap, and Flatpak application directories.
3. Matches against Name, GenericName, Keywords, desktop id, generic metadata, executable basename, and arguments. It does not hardcode user apps or browsers.
4. If more than one installed entry matches at the same score, it throws an ambiguity error listing candidates; it never guesses between multiple apps or browsers.
5. A simple unregistered token may be passed to `gtk-launch` as a separate argument. No shell is used.
6. URLs, domains, and app names are passed as argument arrays to `spawn`, never interpolated into a shell string.

The `apps(query)` live tool returns up to 40 matching installed entries (name, desktop id, generic name, executable) so the model can ask the user which one to use.

## Voice

- Live mode streams microphone PCM to the selected realtime provider continuously while enabled.
- Non-live mode uses ffmpeg PCM capture and adaptive VAD; auto transcription uses local Whisper when installed, then DeepSeek ASR, then NIM Omni.
- Raw audio is kept in memory. Only `opendive listen --save` writes a clip, and only when explicitly requested.
- The system microphone gain is never changed automatically by Opendive.
- Pause voice with the microphone button or `Ctrl+Shift+M`; pause ends the live session and stops the mic stream.

## Electron hardening

- `contextIsolation: true`, `nodeIntegration: false`, and a preload bridge exposing explicit functions: `info`, `start`, `stop`, `voiceToggle`, `quit`, `resize`, `history`, `openSettings`, `settings`, `saveSettings`, `clearHistory`, `closeSettings`, `confirmRespond`, `onEvent`, and overlay `onOverlay`.
- Renderer pages use a Content Security Policy restricted to local scripts and styles.
- Overlay is non-focusable, ignores mouse events, and only draws cursor/status marks.
- Bar uses `setFocusable(false)` and `blur()` while a task runs so injected keys reach the target app.
- Settings window is frameless, transparent, non-resizable, and uses the same context-isolated preload.
- `--no-sandbox` is used by the development `npm start` script on this machine. Enable the Chromium sandbox in packaged builds where supported.

## Known gaps

- Live `act` batches do not yet have local risk confirmation.
- No target-app window masking or screen redaction before live frames are sent to the provider.
- No OS-enforced sandbox around the agent process.
- No AT-SPI semantic action lane yet; clicks rely on visual coordinates and fresh-frame verification.
- Provider privacy terms apply to screenshot and audio streams sent to the configured realtime provider.
