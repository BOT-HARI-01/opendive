# Live capture, latency, and session notes

Opendive mobile streams a live provider session directly over a TLS WebSocket using the same providers and models as desktop:

- Gemini Live (`gemini-4-live`, `gemini-3.8-live`) at 16 kHz audio input with model audio output.
- OpenAI Realtime (`gpt-realtime-2.1`, `gpt-realtime-2.1-mini`) at 24 kHz audio input with text output.

## Screen frames

`LiveScreenCapture` uses MediaProjection with a VirtualDisplay rendering into an ImageReader:

- Capture size: display bounds scaled so the long edge is at most 1280 pixels. On the test phone (720x1600) the capture is 576x1280.
- Format: RGBA_8888 from ImageReader, converted to an opaque Bitmap and JPEG quality 72.
- Local rate: at most one frame every 250 ms (4 FPS). The capture handler drains the newest image and cannot queue more than one pending drain.
- Thumbnail: each frame carries a 160 px wide grayscale thumbnail computed on the capture thread for diffing.
- Orientation: frames whose orientation does not match the current display orientation are dropped.
- Sensitive focus: frames are withheld while the accessibility focus is a password or sensitive field.

`LiveSession` streams only changed frames, paced like desktop:

- Changed frames are sent at the provider rate (1 FPS) while the user is speaking or for 8 seconds after an action.
- When idle, changed frames are sent at most once every 2 seconds.
- An unchanged screen gets a keepalive frame every 60 seconds.
- A frame is considered changed when the 160 px grayscale diff has a mean difference of at least 0.5 or at least 0.25 percent of pixels differ by more than 24 levels.

The newest frame is stored as `latestFrame()` for tool results and `check`. Tool results attach a fresh frame only for `act` and `check`; `apps`, `find`, and `say` do not change the screen, so they omit the image and avoid forcing the provider to re-ingest a screenshot.

## Microphone and gate

`LiveMic` captures PCM16LE mono at the provider sample rate (16 kHz Gemini, 24 kHz OpenAI) with `VOICE_COMMUNICATION` audio source. Reads are grouped into 20 ms frames and passed through the shared `LiveAudioGate`:

- Speech threshold: RMS 185 on int16 scale, raised to `max(185, noiseFloor * 2)` from a rolling window of recent RMS values.
- Open: 2 consecutive loud frames after a 200 ms warmup window.
- Pre-roll: 300 ms.
- Close: after 500 ms of quiet frames.

Idle audio is dropped before sending to the provider. The gate resets its rolling noise window after closing.

## Late provider speech events

Gemini `voiceActivity` messages can arrive late, after the user stopped speaking. `LiveSession` records the timestamp of the last microphone PCM chunk sent to the provider and ignores `ACTIVITY_START` events when that audio is older than 1500 ms. A stale event therefore cannot cancel a tool call that is already running. Fresh speech still cancels the active tool call and aborts input.

## Model audio

Gemini inline audio parts (`audio/pcm;rate=...`) are decoded from base64 and enqueued to an AudioTrack in `USAGE_ASSISTANT` speech mode. The playback thread blocks on a queue instead of polling every 100 ms, and the AudioTrack buffer holds about 40 ms of audio so playback starts as soon as the first chunk arrives. Interruptions flush the player and clear pending agent text. OpenAI sessions request text output and do not create an audio track.

## Settle waits and tool checks

`act` executes all lines in a batch and then calls `waitForSettledFrame` with desktop-style options:

| Action kind | Minimum wait | Quiet time after last change | Timeout |
| --- | --- | --- | --- |
| Normal action | 80 ms | 120 ms | 450 ms |
| Launch action (`press spotlight`) | 120 ms | 260 ms | 1200 ms |

The settle loop watches successive frame thumbnails, detects when the screen changed relative to the pre-action frame, tracks the last frame-to-frame change time, and returns when the screen has been visually quiet for the settle interval. Local capture at 4 FPS means a new action frame arrives within about 250 ms, so normal actions usually settle in 300 to 500 ms.

`check` no longer waits for another frame. By the time the model requests `check`, `act` has already settled and the newest captured frame is current, so the comparison runs immediately against `lastRun.beforeThumb` and the current controls.

`act` reports the same facts inline with its result: `screenChanged`, `controlsAdded`, `controlsRemoved`, and whether the visible change confirms the action. The prompt therefore tells the model not to call `check` after a confirmed `act`, not to add wait lines, and to batch predictable steps. `say` is reserved for written notes or messages and is not used for a normal spoken reply.

`press spotlight` performs the Android launcher path visibly: it goes Home, waits briefly, then swipes up to open the app grid with launcher search focused. An earlier `Intent.ACTION_ALL_APPS` launch did nothing on Motorola's launcher and cost a 2.8 second no-op settle wait.

Frame comparison mirrors desktop `diffGray`: 160-pixel wide grayscale thumbnails with threshold 24 per pixel, changed when mean difference is at least 0.5 or the changed-pixel fraction is at least 0.0025.

## End-of-session counters

`SkydiveForeground` counts usable accepted frames in one-second buckets and logs readiness, the first frame, and the session summary:

```text
Opendive: Live ready gemini gemini-4-live in 1864 ms
Opendive: First frame 576x1280 in 621 ms
Opendive: Session ended · 42 usable frames · peak 4 in one second
```

Collect them with:

```sh
adb logcat -s Opendive:I
```

The live session stops after 10 minutes. If no provider ready message arrives within 15 seconds of starting the foreground service, the session ends with a timeout.

## Device measurements

These are smoke measurements from one physical phone, a Motorola moto g45 5G on Android 15, 720x1600 display. They are not a benchmark suite. The debug APK exposes a debug-only broadcast receiver used to inject the text prompt deterministically without microphone input:

```sh
adb shell "am broadcast -n inc.fun.opendive.debug/inc.fun.opendive.DebugInjectReceiver \
  -a inc.fun.opendive.DEBUG_SEND_TEXT --es text 'Open SimpMusic'"
```

Controlled request: "Open SimpMusic", Gemini Live `gemini-4-live`, fresh session, no microphone speech.

| Metric | Before latency fixes | After latency fixes |
| --- | --- | --- |
| Tool calls before the spoken reply | 5: `apps`, `act`, `act`, `act`, `say` | 3: `act`, `act`, `act` |
| No-op `press spotlight` wait | 2816 ms | none (gesture opens app grid) |
| Local `act`/`say` time, summed | about 4045 ms | about 2822 ms |
| Request to first model audio | 15.46 s | 13.40 s |
| Request to final transcript / turn complete | 16.85 s | 15.16 s |

The after run log sequence:

```text
Live text request
Live toolCall act afterRequest=4252ms               batched press spotlight + type "SimpMusic"
Live act lines=2 exec=534ms wait=828ms changed=true
Live toolCall act afterResult=1757ms
Live act lines=1 exec=149ms wait=367ms changed=true
Live toolCall act afterResult=1385ms
Live act lines=1 exec=339ms wait=457ms changed=true
Live first audio afterResult=3170ms
Agent reply afterRequest=15151ms
```

The remaining delay is provider inference, not local waiting. Host WebSocket probes against Gemini measured roughly 1.0 to 1.8 seconds per tool-result roundtrip with a solid frame or a real screenshot, and a controlled run still showed 4.25 seconds before the first tool call and 3.17 seconds from the last tool result to the first audio chunk. Thinking configuration tests did not help: `thinkingBudget=0` is rejected, `thinkingLevel=LOW` replies without calling tools, and `thinkingLevel=MINIMAL` behaves like the default.

Known remaining issue: a click that cold-starts an app can return a settled frame from the launcher's touch ripple before the app paints, which makes the model click again. The third `act` in the after run was this second click. Extending only launch-certain actions with a wait for a window change would remove that roundtrip.
