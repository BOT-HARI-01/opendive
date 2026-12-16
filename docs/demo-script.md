# Opendive demo storyboard (30 to 60 seconds)

A short, Opensky-style screen recording: start with a plain desktop and a spoken request, show the agent visibly driving the browser, include a local command and an accessibility beat, and end on the approval gate. Target length: 45 to 55 seconds.

Opendive does not speak replies yet. Use a human voiceover or on-screen captions for the user's words; `say` and `done` tool calls appear only as bar text. Every voice command below is written out so it can be spoken, captioned, or shown as overlay text.

## Setup before recording

- Ubuntu 24.04, GNOME 46 Wayland, 1920x1080 display scaling, clean desktop.
- A Chromium or Chrome window or dock icon with a fresh profile.
- `.env` with `GEMINI_API_KEY` for the live voice and screen run. Configure a legacy actor provider as well (`DEEPSEEK_API_KEY`, `NVIDIA_API_KEY`, or `OPENDIVE_PROVIDER=ollama|openrouter|compatible`) if you will record the local-command beat from the island; local commands skip the model call, but the Electron legacy task path still requires a configured actor provider to open the screen session.
- Optional: local Whisper installed in `~/.local/share/opendive/whisper/` for a voice-driven local-command variant.
- Portal grant approved once: pick the screen, turn **Allow Remote Interaction** ON, click **Share**. Hide notifications and close private windows. Do not show `.env`, keys, or `~/.config/opendive`.
- Record at 30 or 60 fps with the island and lime overlay visible. Add captions in post.
- Optional offline voice clips: `scripts/make-demo-clips.sh [out-dir]` uses ffmpeg's built-in flite voice to generate short WAV clips for a compact variant (open Chrome, play a solar system video, scroll down, show controls). The recording still needs the real microphone or a routed audio input for the app to hear them.

## Storyboard

| Time | Visual | Voice command (text) | What Opendive does | Caption |
| --- | --- | --- | --- | --- |
| 0:00 to 0:05 | Clean GNOME desktop. The Opendive island sits top center; orb pulses while listening. | "Opendive, open the browser." | The lime beacon cursor glides to the browser icon in the dock and clicks it. No background spawn. | Cursor only. Every action is visible. |
| 0:05 to 0:13 | Browser window opens. Cursor moves to the new-tab button, then the address bar. | "Open a new tab and search for Opendive open source desktop agent." | Clicks new tab, clicks the address bar, presses Ctrl+A, types the query, presses Return. Wait for changed pixels and the settled results frame. | Live voice and changed screen frames with Gemini Live. |
| 0:13 to 0:22 | Search results page. Cursor aims at the first result with a box center; then the demo video page. | "Open the first result and play the demo video." | Clicks the result, waits for the page to settle, clicks the play button. Video starts playing with sound. The local speech gate and echo cancellation keep playback from being treated as speech. | Fresh frames after each action. Echo cancellation ignores video audio. |
| 0:22 to 0:30 | Video is playing on screen. Hover the island to expand it, type the command into the prompt, press Enter. Show the "Instant local command" status on the bar. | On-screen text: "scroll down 5" (typed, or spoken when using the local Whisper fallback). | The local command parser handles `scroll down 5` directly and scrolls via the portal without a model call. A model-free CLI alternative for the recording is `npm run cli -- run --task "scroll down 5" --model mock --virtual`. | Instant local command: `scroll down 5`. No model call. |
| 0:30 to 0:40 | Page with several visible controls. Overlay badges numbered 1, 2, 3 appear on clickable controls for a few seconds, then disappear. | "Show me the clickable controls on this page." Then: "Find the search box." | `show_numbers()` calls the Linux AT-SPI helper, draws numbered badges, and returns click boxes. `find("search box")` returns the matching box; the model clicks its center. If an app exposes no accessibility tree, the model uses the visible frame. | Linux AT-SPI targeting with visual fallback. |
| 0:40 to 0:50 | A subscribe or send button is targeted. The beacon cursor stops on it and the island expands to show the confirmation card with Approve and Deny. | "Click subscribe and confirm it." | The deterministic local policy pauses before the consequential click. A hand clicks **Deny** (or presses the island Stop button). Nothing is submitted. | Consequential actions pause outside the model. You approve or deny. |
| 0:50 to 0:55 | End card over the desktop: island and lime cursor mark. Show the title and links. | No voice command. | Static end card. | Opendive: open-source Skydive alternative. MIT. Linux GNOME Wayland validated; macOS and Windows experimental. |

## Optional alternate beat (keep under 60 seconds)

- **Background delegate:** say "Delegate the long download and install steps to the background planner." Show the island note when the planner finishes. Requires `DEEPSEEK_API_KEY` or `NVIDIA_API_KEY`. Cut the earlier search-result beat shorter to fit.
- **Stop controls:** while the cursor is moving, press `Ctrl+Shift+Escape` and show the session stopping immediately. This can replace the Deny click if you want a shorter safety beat.

## Production notes

- Keep the cursor teleport-free: let the beacon glide finish before each click so viewers can follow it.
- Show the bar's status and captions for every voice request. Viewers should be able to watch muted.
- Do not fake background launch. If the browser is already open, show the model clicking its dock icon or window instead of claiming a launch shortcut.
- The local command beat should be honest about the path: it runs through `parseLocalCommand`, not the live model. In the current Electron build, local scroll from the island still needs a configured legacy actor provider (`DEEPSEEK_API_KEY`, `NVIDIA_API_KEY`, or `OPENDIVE_PROVIDER=ollama|openrouter|compatible`); with none configured, record the CLI `--virtual` variant shown in the storyboard instead.
- End on Deny or Stop, not on a submitted action. That matches the trust story in [SECURITY.md](../SECURITY.md).
- Suggested caption language: short sentences, no em dashes, no invented latency numbers. If you show timings, use values measured with the commands in [docs/BENCHMARKS.md](./BENCHMARKS.md).
