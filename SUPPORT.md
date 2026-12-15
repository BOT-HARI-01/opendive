# Support

Opendive is maintained on a best-effort basis. Here is how to get help, roughly in the order most likely to answer your question quickly.

## 1. Check the docs first

- **[README.md](./README.md):** features, install, usage, commands, environment variables, architecture, and current status.
- **[docs/PLAN.md](./docs/PLAN.md):** sprint scope, work split, and verification gates.
- **[SECURITY.md](./SECURITY.md)** and **[docs/security.md](./docs/security.md):** threat model, approval gate, portal permissions, and private reporting.
- **`runs/<run>/events.jsonl`:** per-step timings and action records for your last run. Check it for private text before sharing.

## 2. Search existing issues

Someone may have hit the same problem:

https://github.com/BOT-HARI-01/opendive/issues

## 3. Open an issue

Please include:

- Opendive version (`opendive version` or the bar info tooltip)
- Node version (`node -v`) and npm version (`npm -v`)
- Linux distribution, GNOME version, and session type (`echo $XDG_SESSION_TYPE`)
- Portal versions and GStreamer status from `npm run cli -- doctor`
- Whether the task used Simulate, `--virtual`, or a live model
- What you expected, what happened, and the smallest steps that reproduce it
- Relevant event log lines, after redacting any private text

**Never paste your DeepSeek API key, NVIDIA API key, or a portal restore token into an issue.** Remove `~/.config/opendive/portal-session.json` if you need to revoke a shared token.

For screen or input issues, also say whether you approved the GNOME screen sharing and remote control dialog, and whether the target app was Wayland native or XWayland.

If you see `Remote control was not enabled in the portal dialog (granted devices=0)`, the GNOME dialog closed without **Allow Remote Interaction** turned on. That switch is off by default. Run the task again, click **Allow Remote Interaction** so it turns orange, then click **Share**. Delete `~/.config/opendive/portal-session.json` if you want to force a fresh dialog.

If voice fails, include the output of `ffmpeg -version | head -n 1`, `pactl info | grep "Default Source"`, and `opendive doctor`. Common causes: missing `NVIDIA_API_KEY`, ffmpeg without PulseAudio input, the wrong source in `OPENDIVE_AUDIO_INPUT`, or a quiet microphone whose input stays below the RMS threshold of 500. Increase `OPENDIVE_VOICE_START_TIMEOUT_MS` or set the correct source name; `opendive listen --save clip.wav` captures a clip for inspection.

## 4. Security issues

Do **not** open a public issue for vulnerabilities. Follow [SECURITY.md](./SECURITY.md) and use GitHub private vulnerability reporting:

https://github.com/BOT-HARI-01/opendive/security/advisories/new

## Scope

This is a free, open-source project. There is no paid support, no SLA, and no hosted backend. Features are discussed in public issues, and contributions are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the development workflow.
