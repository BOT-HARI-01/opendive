# Running Opendive on Linux (GNOME Wayland)

Ubuntu 24.04 with GNOME 46 on Wayland is the validated backend. Opendive captures the screen through the XDG ScreenCast portal and sends input through the XDG RemoteDesktop portal. It does not need root, `/dev/uinput`, `ydotool`, or an X11-only input path.

## Dependencies

Required for the Electron app and live session:

- Node.js 20 or newer (developed on Node 24) and npm.
- `ffmpeg` on `PATH` for microphone capture (16 kHz mono PCM16).
- GStreamer `gst-launch-1.0` and `gst-inspect-1.0` with the `pipewiresrc` element.
- A desktop portal provider that exposes ScreenCast v5 and RemoteDesktop v2 (GNOME's built-in portal on Ubuntu 24.04 does).

Check GStreamer and the portals with:

```bash
npm run cli -- doctor
```

`doctor` checks Node, the session type, portals, GStreamer `pipewiresrc`, `ffmpeg`, `gdbus`, optional keys, voice, the active control mode (and whether it comes from the environment), local model inventory (LFM3-Omni-2B GGUF plus mmproj sizes with a rough 4 GB VRAM fit estimate, and a warning when Qwen3-VL 2B files are absent), and any saved portal restore token.

Optional components:

- **Local speech-to-text:** whisper.cpp `whisper-server` and a `ggml-tiny.en.bin` or `ggml-base.en.bin` model (see below).
- **Local live provider (experimental):** a loopback llama.cpp-compatible server (for example `llama-server` on `127.0.0.1:8094`) with LFM3-Omni-2B GGUF and mmproj files under a discovered model root, or `OPENDIVE_MODELS_DIR`. It is enabled only with `OPENDIVE_LIVE_PROVIDER=local` and `auto` never selects it. Published tests show it is fast per step but fails real desktop tasks; keep Gemini Live as the default. Qwen3-VL 2B files were not present on the validated machine and are not claimed as installed.
- **Echo cancellation:** `pactl` from `pulseaudio-utils` (or PipeWire's PulseAudio compatibility layer). Opendive loads a transient `module-echo-cancel` source and unloads it when the live session stops. Set `OPENDIVE_LIVE_AEC=0` to disable.
- **AT-SPI target lookup (`find`, `show_numbers`, and `click @"Control name"`):** Python 3 with PyGObject and the AT-SPI 2.0 typelib. On Ubuntu 24.04 this is usually `python3-gi` and `gir1.2-atspi-2.0`. For active-window detection through X11 root properties, install `python3-xlib` as well. Verify with:

  ```bash
  python3 -c "import gi; gi.require_version('Atspi', '2.0'); from gi.repository import Atspi; print('AT-SPI ok')"
  python3 -c "import Xlib; print('python-xlib ok')"   # optional
  ```

  On Linux the helper prefers the frontmost window's application. It reads `_NET_ACTIVE_WINDOW` / `_NET_WM_PID` through `python-xlib` only on a real X11 session; on Wayland/XWayland it prefers the AT-SPI window-role node with the `ACTIVE`/`VISIBLE` states. Opendive's own pid (`OPENDIVE_PID`), the helper's process/parent, and Python processes are excluded, and if no active window can be determined it scans apps with distinct per-window tokens. Every hit includes stable `window` and `control` tokens (X11 pid+xid or the owning window's AT-SPI object path) alongside `name`, `role`, and screen-pixel `x`/`y`/`width`/`height`; sibling-window fallback hits carry their own window token. `atspi_find.py --apps` lists running AT-SPI applications, `--matches <window> <control> [name]` verifies a pinned control fresh by token first (with fuzzy case/word name matching when a name is supplied), and `--resolve <query> [--window <token>]` performs a fresh find plus verification in one helper invocation.

  This helper is optional. If it is missing or an app does not expose accessibility, `find` and `show_numbers` return no matches and the model falls back to visible-frame targeting (or OCR when tesseract is installed). The core app does not need Python. In the Electron app the helper runs as one long-lived `python3 atspi_find.py --serve` worker over newline-delimited JSON, so queries do not spawn Python each time. The worker recomputes the active window per request, defaults to a 1.5 s request timeout (`OPENDIVE_ATSPI_TIMEOUT_MS` overrides it), restarts with backoff after a crash, and falls back to a one-shot helper only when the bridge cannot start. Quit shuts the worker down.
- **OCR fallback for `find` (optional):** `tesseract` with TSV output on `PATH`. When AT-SPI has no match, `find` runs `tesseract --psm 11 tsv` locally on the newest live frame (1.5 s timeout, abortable on stop) and returns text boxes/click coordinates (marked `source: "ocr"`, not AX-verified). Matching is Unicode-aware and case-folded, and multi-word queries group Tesseract words into line boxes. If `tesseract` is not installed the fallback is skipped gracefully with a clear note in the tool result, and the model uses `click box` on the visible frame.
- **Diagnostics:** `gdbus`, `xwininfo`.

## First-run onboarding

On the first launch, Opendive opens a separate onboarding window before the main work starts. It has two steps and stores `firstRunCompleted` in `~/.config/opendive/settings.json` when you save a provider preset or choose **Skip for now (offline demo)**:

1. **Choose a provider:** one-click presets for Gemini Live, OpenAI Realtime, OpenRouter, Ollama on localhost, custom OpenAI-compatible gateway, ChatGPT via Codex CLI, and Skip for now. Existing saved keys can be kept by leaving the key field blank. Codex CLI is detected on `PATH` and its version is shown, but in-app routing through Codex is not implemented in this build; the preset says so and saves nothing.
2. **Permissions and environment:** checks Python/AT-SPI, GStreamer `pipewiresrc`, `ffmpeg`, local Whisper, tesseract OCR, the GNOME ScreenCast and RemoteDesktop portals, and Chrome accessibility. Required items are marked `fail` when missing on Linux; optional items are warnings. Use **Refresh checks** after installing something, or click **Enable Chrome accessibility** when Chrome is running without accessible controls.

Skipping onboarding enables offline demo mode with no API key. Supported local commands are `label`, `show numbers`, `scroll`, `type`, `press`, `next tab`, `previous tab`, `zoom in`, `zoom out`, and `reset zoom`. App and URL launches stay rejected by the offline demo policy. Reopen onboarding any time from Settings with **Open setup guide**; `OPENDIVE_SKIP_ONBOARDING=1` suppresses the automatic first-run window.

You can also enable offline demo mode from the environment with `OPENDIVE_OFFLINE_DEMO=1`. Keys saved in onboarding or Settings are encrypted with Electron safeStorage when available and fall back to a mode `0600` file with a warning when safeStorage is unavailable; legacy plaintext `keys.json` files are migrated on read.

## Control modes

Settings includes a Control mode card for the whole-computer gate: `dry-run` (preview only), `guide` (overlay labels only), `background` (background system tools and launches allowed, pointer and keyboard input blocked), and `drive` (full visible control plus tools, default). The mode is enforced locally before any action, launch, or system tool. Override saved Settings with `OPENDIVE_CONTROL_MODE=dry-run|guide|background|drive`; truthy `OPENDIVE_DRY_RUN` forces `dry-run` and takes precedence. While an environment lock is active, the card shows the locked mode and conflicting saves are rejected. `system` tool ops cover files, terminal commands, GNOME settings, windows, apps, clipboard, and workflows; see [providers.md](./providers.md) and [security.md](./security.md) for risk and confirmation details.

## Chrome accessibility (AT-SPI)

Chrome does not expose its accessibility tree to Linux AT-SPI unless accessibility is enabled. Opendive checks at startup and while running whether a Chrome/Chromium process is running (from `/proc/*/exe` or `cmdline` basenames), whether it carries `--force-renderer-accessibility`, and whether it appears in AT-SPI (`atspi_find.py --apps`) with at least one accessible child/control. If Chrome is running without accessible children, Opendive logs a warning once, shows a notice on the bar, and displays a card in Settings and onboarding. If the AT-SPI helper itself cannot run, the warning says the helper is unavailable instead of blaming Chrome. Opendive never restarts Chrome on its own.

Settings and onboarding have an explicit **Enable Chrome accessibility** button for the case where Chrome is running without accessibility. The card tells you that enabling it restarts Chrome and reopens your tabs, so save anything important first. Only after you click the button does Opendive send SIGTERM to the Chrome main process, wait for it to exit, relaunch the same binary with the same `--user-data-dir` and `--profile-directory` arguments plus `--force-renderer-accessibility --restore-last-session`, wait a few seconds, and re-check AT-SPI. If Chrome does not exit after SIGTERM, the button reports that and asks you to close Chrome manually; there is no second, non-graceful kill.

Start Chrome with the renderer accessibility flag manually if you prefer:

```bash
google-chrome --force-renderer-accessibility
```

or, for Chromium:

```bash
chromium --force-renderer-accessibility
```

Alternatively, open `chrome://accessibility` in the running browser and enable **Accessibility mode** (or enable it for the relevant tabs). With either method, `find`, `show_numbers`, and `click @"Control name"` can resolve Chrome controls through AT-SPI. Without it, Chrome still works through visible-frame `click box` targeting and the optional OCR fallback in `find`.

## GNOME portal setup

The first live run opens one GNOME consent dialog. Opendive cannot open the screen and input session without your approval.

1. Start the app (`npm start` on a source checkout).
2. When the portal dialog appears, pick the screen you want to share.
3. Turn **Allow Remote Interaction** ON. GNOME leaves this switch off by default. Capture alone is not enough: input calls are rejected without it.
4. Click **Share**.

What happens behind the dialog:

- Opendive requests a combined ScreenCast and RemoteDesktop session with `persist: true`.
- If GNOME returns a screen-only grant (`devices=0`), Opendive rejects it, explains that remote control was not enabled, and retries once with a fresh dialog.
- A single-use restore token is saved only when both pointer and keyboard are granted (`devices & 3 === 3`) to `~/.config/opendive/portal-session.json` with mode `0600` inside a mode `0700` directory.
- Later runs reuse the token. If permissions are revoked or GNOME rejects the token, the dialog appears again.

To reset portal access, quit Opendive, then delete the saved token:

```bash
rm -f ~/.config/opendive/portal-session.json
```

You can also revoke screen recording and remote control permissions in GNOME Settings. The screen capture stays at the compositor's logical resolution (1920x1080 on the validated laptop) with no scaling or aspect distortion.

The Electron windows use XWayland during development: `npm start` sets `ELECTRON_OZONE_PLATFORM_HINT=x11` and passes `--ozone-platform=x11 --class=Opendive --no-sandbox`. The `--no-sandbox` flag is a development convenience for the npm Electron download, which has no setuid `chrome-sandbox` helper on this machine.

## Running from source

```bash
git clone https://github.com/BOT-HARI-01/opendive.git
cd opendive
npm install
cp .env.example .env
chmod 600 .env
# Add GEMINI_API_KEY for the default live provider, or OPENAI_API_KEY / OPENROUTER_API_KEY.
npm run doctor
npm start
```

If npm skips Electron install scripts:

```bash
node node_modules/electron/install.js
```

Useful checks:

```bash
npm run cli -- doctor
npm run cli -- portal-capture --seconds 6
npm run cli -- run --task "type hello from opendive" --virtual
npm run cli -- run --task "play 2048" --model mock --virtual
```

`portal-capture` opens the real portal and reports frame rate and latency. `--virtual` and `--model mock` runs do not open the portal or call a model.

### Local Whisper (optional)

Place `whisper-server` and a model under `~/.local/share/opendive/whisper/`:

```text
~/.local/share/opendive/whisper/whisper-server
~/.local/share/opendive/whisper/ggml-tiny.en.bin
~/.local/share/opendive/whisper/ggml-base.en.bin
```

Or point to them explicitly with `OPENDIVE_WHISPER_SERVER` and `OPENDIVE_WHISPER_MODEL`. The app starts the server on `127.0.0.1:8178` on demand and reuses it. `tiny.en` is preferred when both models exist. `OPENDIVE_VOICE_ASR_PROVIDER=auto` (default) prefers local Whisper, then DeepSeek ASR, then NVIDIA NIM. Setting `OPENDIVE_VOICE_ASR_PROVIDER=gigaam` selects the optional local GigaAM v4 transducer instead (install `sherpa-onnx-node@2.0.4` and set `OPENDIVE_GIGAAM_DIR`); see [docs/providers.md](./providers.md#speech-to-text).

### Audio and echo cancellation

- The live path uses the default microphone and speaker unless `OPENDIVE_AUDIO_INPUT` or a saved Settings choice overrides it.
- On Linux, when the input is `default`, Opendive asks `pactl` to load a transient `module-echo-cancel` source pairing the default microphone with the default speaker, so video or music playback is subtracted before audio reaches the model. It cleans up stale `opendive_mic_*` / `opendive_aec_sink_*` modules and unloads its own module on stop.
- Set `OPENDIVE_LIVE_AEC=0` to turn this off. Custom input names are left alone.
- A local speech gate (`LiveAudioGate`) forwards audio only around speech and drops idle or steady background audio before it is sent to the live provider.

## Building the Linux AppImage and tar.gz

```bash
npm run dist:linux
```

This runs the strict TypeScript build, copies renderer assets into `dist/`, and runs electron-builder for `AppImage` and `tar.gz` on x64 with publishing disabled. Artifacts land in `release/`:

- `release/Opendive-Linux-<version>-x86_64.AppImage`
- `release/Opendive-Linux-<version>-x64.tar.gz`

Run the AppImage:

```bash
chmod +x release/Opendive-Linux-0.3.0-x86_64.AppImage
./release/Opendive-Linux-0.3.0-x86_64.AppImage
```

If your system does not have FUSE available, try:

```bash
./release/Opendive-Linux-0.3.0-x86_64.AppImage --appimage-extract-and-run
```

For the tarball, extract it and run the `opendive` executable inside.

Downloaded release assets include `SHA256SUMS`, keyless Sigstore bundles (`*.sigstore.json`), and build provenance attestations (`*.attestation.json`). Verify them before running, especially on a new machine:

```bash
sha256sum -c SHA256SUMS
cosign verify-blob \
  --bundle Opendive-Linux-0.3.0-x86_64.AppImage.sigstore.json \
  --certificate-identity-regexp 'https://github.com/BOT-HARI-01/opendive/.github/workflows/release.yml@refs/tags/.*' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  Opendive-Linux-0.3.0-x86_64.AppImage
gh attestation verify Opendive-Linux-0.3.0-x86_64.AppImage --repo BOT-HARI-01/opendive
```

See [SIGNING.md](./SIGNING.md) for all verification commands and platform caveats. Linux binaries are unsigned and verified by checksums and signatures. macOS builds are ad-hoc signed or unsigned and not notarized because Apple notarization needs a paid Apple Developer account. Windows installers are signed through the free SignPath Foundation only when the repository signing variables and secret are configured; otherwise they stay unsigned.

macOS and Windows packages use `npm run dist:mac` (run on macOS) and `npm run dist:win` (run on Windows). Those builds are experimental. Tag-driven CI builds are defined in `.github/workflows/release.yml`. Older `v0.2.x` releases remain published but are superseded by v0.3.0.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `Remote control was not enabled in the portal dialog (granted devices=0)` | The GNOME switch was left off. Delete `~/.config/opendive/portal-session.json`, run again, turn **Allow Remote Interaction** ON, then click **Share**. |
| Portal fails to start or no screen frame arrives | Run `npm run cli -- doctor` and confirm `ScreenCast v5`, `RemoteDesktop v2`, and GStreamer `pipewiresrc` are OK. Check `gst-inspect-1.0 pipewiresrc`. |
| Microphone does not start | Confirm `ffmpeg -version` works, check `pactl info` for the default source, and set `OPENDIVE_AUDIO_INPUT` to the correct source name. `npm run cli -- listen --save clip.wav` saves a clip for inspection. |
| Echo cancellation causes no microphone audio | Check `pactl list short modules` for `opendive_mic_*`; run with `OPENDIVE_LIVE_AEC=0` to compare. A stale module is removed at the next live start. |
| No matching controls from `find` or `show_numbers` | Run the Python AT-SPI check above. Some apps, including Chrome without accessibility enabled, do not expose a full accessibility tree. For Chrome, see [Chrome accessibility](#chrome-accessibility-at-spi). Install `tesseract` for the OCR fallback in `find`, or use visual frame targeting with `click box`. |
| `click @"Control"` fails saying the control vanished or changed | The control was re-verified against a fresh active-window query at dispatch time and no longer exists in the same window. Re-inspect the fresh frame and use `show_numbers` or `find` again; the model never clicks stale cached coordinates. |
| An unlabelled coordinate click asks for review | With confirmation enabled, raw coordinate clicks are previewed when the task context is risky or the point is not near any accessible control returned by the cached active-window list. Approve to proceed; use `find`/`show_numbers` or `click box` for labelled targets. |
| Chrome warning in Settings or log | Chrome is running without accessible AT-SPI controls. Click **Enable Chrome accessibility** in Settings, which restarts Chrome and reopens tabs after a confirmation prompt. You can also restart Chrome yourself with `google-chrome --force-renderer-accessibility` or enable Accessibility mode at `chrome://accessibility`. If the message says the AT-SPI helper is unavailable, install `python3-gi` and `gir1.2-atspi-2.0`. Opendive never restarts Chrome without a click. |
| Global shortcuts do nothing | Wayland compositors can reserve shortcuts. Use the bar controls, the tray menu, or `npm run cli -- stop`. During an active action batch, Esc is also registered globally for the double-Esc kill switch; press Esc twice within 1 second to stop everything. |
| `open` or launch is blocked | Live `open`/`act` launches and system `launch_app` are allowed in `background` and `drive` and blocked in `dry-run` and `guide` with a preview or refusal. Check the active control mode and any `OPENDIVE_CONTROL_MODE`/`OPENDIVE_DRY_RUN` environment lock. The background delegate, saved workflows, and offline demo still reject launches by design. |
| An action says dry run, guide, or background blocked it | The local control mode gate refused execution. Switch to `drive` in Settings for visible pointer/keyboard work, or to `background` for background system tools and launches. Unset conflicting `OPENDIVE_CONTROL_MODE` or `OPENDIVE_DRY_RUN` values to unlock the Settings control. |
| Local live provider does not start or `doctor` warns | Set `OPENDIVE_LIVE_PROVIDER=local`, start a loopback llama.cpp-compatible server at `OPENDIVE_LOCAL_LIVE_URL` (default `http://127.0.0.1:8094/v1`; only HTTP loopback hosts with no credentials are accepted), and keep local Whisper available for transcripts. `doctor` reports missing LFM3-Omni-2B GGUF/mmproj files and VRAM fit, and warns that Qwen3-VL 2B files are absent. The provider is experimental; use Gemini Live for real work. |
| Offline demo says it supports local commands only | Offline Skip for now mode accepts `label`, `show numbers`, `scroll`, `type`, `press`, `next tab`, `previous tab`, and zoom commands. Add a provider in Settings or reopen onboarding for full tasks. |
| Settings says safeStorage is unavailable | Electron safeStorage needs an OS keyring or secret service. Without it, keys stay in `~/.config/opendive/keys.json` with mode `0600`; install and unlock a keyring such as GNOME Keyring for encryption at rest. |
| Onboarding keeps opening on every launch | Complete a provider preset or click Skip for now so `firstRunCompleted` is saved in `settings.json`. For a temporary skip in tests set `OPENDIVE_SKIP_ONBOARDING=1`. Reopen onboarding from Settings with Open setup guide. |
| Codex CLI preset says routing is unavailable | This build detects `codex` on `PATH` and shows its version but does not route planner requests through Codex. Use OpenAI Realtime, OpenRouter, Ollama, or a custom gateway instead. |
| A click lands on the wrong element | Wait for the next frame, prefer `click box x1 y1 x2 y2` or `find`, and check that the target window is in front. |

## Privacy note

A shared screen is sent to your configured provider as changed JPEG frames while a live session runs, and results from the system tool (file contents, command output, settings values, window and app lists, clipboard text) are sent back to the model as tool output. The opt-in local live provider keeps transcripts and frames on loopback. With a cloud provider, close password managers, banking, and private windows before starting, and read [SECURITY.md](../SECURITY.md) and [docs/security.md](./security.md).


## Installing missing dependencies from the app

Onboarding checks show an OS-specific install command for each missing item (for example `tesseract-ocr` for OCR). On Ubuntu/Debian it uses apt, on Fedora dnf, on Arch pacman, on openSUSE zypper, on Alpine apk, on macOS Homebrew, and on Windows winget, Chocolatey, or Scoop. Use **Copy command** to run it in a terminal, or **Install with ...** to run the whitelisted package-manager command through the desktop authorization prompt (pkexec on Linux). The checks refresh automatically after install.
