# Pinned distro testing issue

Use this text for a pinned GitHub issue titled **"Pinned: distro testing for v0.3.0 (Linux GNOME Wayland first)"**. Pin the issue after publishing it and update the results table as reports arrive.

## Issue body

Opendive v0.3.0 targets Ubuntu 24.04 GNOME 46 Wayland first, and we want honest reports from other distros without claiming support that has not been tested. If you run a different GNOME Wayland distribution, please try the v0.3.0 AppImage or tar.gz and report what worked and what failed.

### What to test

1. Download the Linux assets from the v0.3.0 release and verify them using [docs/SIGNING.md](./SIGNING.md).
2. Run the AppImage (or extract the tar.gz) with a disposable config directory so you do not touch your normal setup:
   ```bash
   mkdir -p /tmp/opendive-test-config
   XDG_CONFIG_HOME=/tmp/opendive-test-config ./Opendive-Linux-0.3.0-x86_64.AppImage
   ```
   If FUSE is unavailable:
   ```bash
   XDG_CONFIG_HOME=/tmp/opendive-test-config ./Opendive-Linux-0.3.0-x86_64.AppImage --appimage-extract-and-run
   ```
3. Complete or reopen onboarding from Settings. Check:
   - provider preset selection and save,
   - environment checks (AT-SPI, GStreamer, ffmpeg, portal, Chrome accessibility),
   - Skip for now offline demo: `label Hello from Opendive`, `show numbers`, `scroll down`, `press ctrl+l`, `type hello`.
4. Run one real voice and screen task with Chrome accessibility enabled.
5. Run `npm run cli -- doctor` from a source checkout if available, or paste the matching checks from onboarding.

### What to report

Please copy this template into a comment:

```text
Distro and version:
GNOME version:
Session: Wayland (confirm XDG_SESSION_TYPE=wayland)
Display scale and resolution:
Install path: AppImage / tar.gz / source
Onboarding result:
Portal dialog result (Allow Remote Interaction on/off, any error):
AT-SPI and Chrome accessibility result:
Offline demo commands tried and results:
One live task tried and result:
Errors or warnings (redact keys, tokens, transcripts, and private screen content):
```

### Results so far

| Distribution | GNOME | Session | Result | Notes |
| --- | --- | --- | --- | --- |
| Ubuntu 24.04 | 46 | Wayland | Validated development target | Primary v0.3.0 target |
|  |  |  |  |  |

### Ground rules

- Do not post API keys, tokens, passwords, private screen recordings, or unredacted transcripts.
- Report exact error messages and whether they came from onboarding, the portal dialog, AT-SPI, or a provider request.
- Linux GNOME Wayland is the supported target. KDE Plasma, Hyprland, wlroots, X11, macOS, and Windows are not supported targets for v0.3.0.
- Older v0.2.x releases remain published for history and are superseded by v0.3.0.
