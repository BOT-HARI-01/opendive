# Opendive mobile

Kotlin Multiplatform mobile app for Opendive, starting with Android. Desktop remains in the repository root (`src/`); mobile lives here in `mobile/`.

The Android app talks directly to the same live providers as the desktop app: Gemini Live and OpenAI Realtime, using the same model names and the user's own API keys. Shared Kotlin code holds provider/model selection, command parsing, editor policy, targeting, and the microphone speech gate so an iOS target can be added later.

## Requirements

- JDK 21
- Android SDK Platform 37.0 (compileSdk 37), Build Tools 36.0.0 or newer
- `ANDROID_HOME` pointing at the SDK
- An ARM64 phone running Android 14 (API 34) or later

Set `JAVA_HOME` to JDK 21 before building. CI verifies the debug build, shared tests, release lint, and install/launch smoke tests on Android 14 through 17 (API 34 to 37.0).

## Build

```sh
./gradlew :androidApp:assembleDebug
adb install -r androidApp/build/outputs/apk/debug/androidApp-debug.apk
```

Tests, assembly, and lint:

```sh
./gradlew :shared:testAndroidHostTest :androidApp:assembleDebug :androidApp:lintRelease
```

`assembleDebug` produces `androidApp/build/outputs/apk/debug/androidApp-debug.apk` with application id `inc.fun.opendive.debug`.

## How to use

1. Install and open the app.
2. Tap **Get started**, choose a provider preference (Auto, Gemini, or OpenAI) and models, paste the API key for the provider you want, and tap **Save and continue**.
   - Gemini keys use the same `GEMINI_API_KEY` as desktop. Models: `gemini-4-live`, `gemini-3.8-live`.
   - OpenAI keys use the same `OPENAI_API_KEY` as desktop. Models: `gpt-realtime-2.1`, `gpt-realtime-2.1-mini`.
   - Auto uses Gemini when both keys are saved, then OpenAI.
   - Keys are encrypted with Android Keystore AES-GCM and stored only on the device. The app does not bundle a `.env` file or log key values. Key drafts are kept only while the Providers page is open and are not saved in instance state.
3. Tap **Enable app access** and turn on **Opendive Controls** in Android Accessibility settings. If Android hides the entry, open app info and allow restricted settings first.
4. On Home, tap **Start**. Grant microphone access when asked, then approve screen sharing.
5. During a session the overlay shows the cursor, ink, announcements, and the **Connecting** state. Return to Opendive and tap **Stop session**, or tap the ongoing notification, to end sharing.

The **More** menu can add the Quick Settings tile, add the home screen widget, and open **Providers**. Sessions end automatically after 10 minutes. If no provider key is saved, Home shows **Set up providers**.

## Live session behavior

- **Providers:** One persistent TLS WebSocket to Gemini Live or OpenAI Realtime using OkHttp. The provider preference and model allowlists mirror desktop.
- **Screen:** MediaProjection renders into a VirtualDisplay and ImageReader. Capture runs locally at 4 FPS, scaled to a maximum long edge of 1280 pixels, encoded as JPEG quality 72, with a 160 px grayscale thumbnail for fast diffing. Only visually changed frames are streamed: at 1 FPS for 8 seconds after speech or an action, otherwise at most once every 2 seconds, with a 60 second keepalive. Tool results attach a fresh frame only for `act` and `check`. Frames are withheld while a password or sensitive field has focus.
- **Voice:** The microphone captures PCM16 mono at the provider rate (16 kHz for Gemini, 24 kHz for OpenAI). The shared `LiveAudioGate` drops idle audio and sends speech with 300 ms pre-roll and 500 ms trailing silence. Gemini model audio is decoded into a blocking AudioTrack queue that wakes immediately when a chunk arrives. Late provider speech-start events are ignored when microphone audio is stale, so they do not cancel a running tool call. OpenAI runs text output.
- **Settle and tools:**
  - `act`: runs ordered 0 to 1000 grid lines for move, click, click box, click at a control name, double, rightclick, drag, scroll, type, press key/chords, wait, and say. It waits for the screen to settle and returns `screenChanged` and `controlsAdded`/`controlsRemoved` facts with a fresh frame. Normal actions wait at least 80 ms, require 120 ms of quiet, and cap at 450 ms. Launch actions wait at least 120 ms, require 260 ms of quiet, and cap at 1200 ms. Do not add wait lines; the wait is built in.
  - `find`: visible named controls in the focused window from Android accessibility, with click boxes and centers. It does not change the screen.
  - `check`: compares the frame before the last action with the newest frame and accessible-control diffs, and only answers simple screen-change questions locally. Call it only when `act` reported no visible change or the user asks for verification.
  - `apps`: installed launcher apps matching an optional query, with running state. Rarely needed; only for unknown or ambiguous app names or icons that are not visible.
  - `say`: shows a short message card on the overlay only when the user asks for a written note or message. Normal answers are spoken directly, without calling `say`.
  - `press spotlight`: goes Home and swipes up to open the app grid with launcher search focused. The prompt encourages batching predictable steps such as `press spotlight` plus `type "SimpMusic"` in one `act` call to reduce provider roundtrips.
- **Policy:** Touch and keyboard actions go through the visible cursor and focused window. There is no background app or URL launch tool. Scrolling is a visible swipe; positive dx/dy scrolls the view right/down.

## Project layout

```
mobile/
  shared/                  Kotlin Multiplatform shared module
    commonMain/            commands, editor policy, live selection, model, targeting, voice gate
    androidMain/           Android actual for EditorPolicy
    commonTest/            host unit tests
  androidApp/              Android application module
    src/main/kotlin/       activity, foreground service, provider store, live WebSocket
                          backends, screen/mic/audio capture, tool runner, accessibility
                          service, overlays, widget, tile
    src/main/res/          manifest resources
  scripts/release.sh       signed release build and verification
  docs/benchmark.md        capture, audio, settle timings, and session counter notes
```

### Shared module

- `commands/CommandParser.kt`, `commands/Wire.kt`, and `commands/CommandEvents.kt`: command grammar, wire command model, and batch sequencing from the desktop local lane.
- `editor/EditorPolicy.kt`: password and sensitive input-type classification, with an Android `actual` for variations `0x81`, `0x91`, `0xe1`, and `0x12`.
- `live/LiveProviders.kt`: provider/model allowlists, preference cycling, and selection resolution matching desktop.
- `live/LiveCommands.kt`: parser for live tool lines, including grid validation, click boxes, control targeting, scroll ticks, text, keys, and waits.
- `targeting/NavigationPolicy.kt`: display and package policy for addressable windows.
- `session/TypedSession.kt`: single-use session state machine and command reporting, kept for shared command semantics.
- `voice/LiveAudioGate.kt`: streaming speech gate with adaptive noise floor, pre-roll, and hangover.
- `voice/VoiceGate.kt`: shared energy-based speech gate helper.
- `model/Models.kt`: frame size, point, command result, and status types.

### Android module

- `MainActivity.kt`: Welcome, Providers, Access, and Home screens, permission and screen-capture flow, provider/model controls, and the More menu.
- `ProviderStore.kt`: Android Keystore AES-GCM encryption for API keys and SharedPreferences for provider/model settings.
- `LiveBackend.kt`: OkHttp WebSocket implementations for Gemini Live and OpenAI Realtime, matching the desktop setup, audio, video, tool, and resumption messages.
- `LiveCapture.kt`: MediaProjection 4 FPS JPEG screen capture with grayscale thumbnails, microphone PCM16 capture with the speech gate, and streaming AudioTrack playback.
- `LiveSession.kt`: session lifecycle, changed-frame streaming and pace, stale speech filtering, settle waits, audio dispatch, event handling, tool call serialization, cancellation, and cleanup.
- `LiveToolRunner.kt`: tool execution and verification for `act`, `say`, `find`, `check`, and `apps`, including frame diffs, control diffs, and the desktop-style settle waits.
- `ScreenDiff.kt`: shared 160 px grayscale thumbnail comparison used by frame streaming and tool verification.
- `LiveTools.kt`: system prompt and tool schemas.
- `SkydiveForeground.kt`: foreground service for MediaProjection and microphone, session deadlines, overlays, gestures, command execution, and end-of-session counters.
- `SkydiveWindows.kt`: AccessibilityService, focused window target, input binding, sensitive-focus detection, and control listing.
- `SkydiveEditor.kt`: editor commits, selection, and key chords.
- `CommandExecutor.kt`: translates validated wire commands into device actions.
- `SkydiveGesture.kt`, `SkydivePointer.kt`, `SkydiveInk.kt`, `SkydiveOverlays.kt`, `SkydiveAnnouncement.kt`: continued drag strokes, cursor, ink, announcements, and overlays.
- `ControlsWait.kt`, `CursorIdle.kt`, `Timing.kt`: accessibility reconnect wait, cursor idle motion, and shared timeouts.
- `StartWidget.kt` and `StartTile.kt`: home widget and Quick Settings tile.

## Security behavior

- Only the foreground service starts the provider session and executes commands. Commands run through the current focused accessibility target on display 0.
- The lock screen, keyguard, navigation panels, permission controllers, and package installers are excluded.
- Text input is refused for password and sensitive field variations (mask `0x81`, `0x91`, `0xe1`, `0x12`), and screen frames are withheld while such a field has focus.
- The clipboard is never read or written.
- An uncertain edit is never retried.
- API keys are encrypted at rest with an Android Keystore key and are redacted from provider error text. Key values are never logged or written to saved instance state.
- Provider endpoints, headers, models, prompts, and tool lists are fixed by the client. No remote peer can supply them.
- Touch and typing happen visibly through the accessibility service; there is no background launch of apps or URLs.

## Continuous integration

The `Mobile CI` workflow in `.github/workflows/mobile.yml` runs for changes under `mobile/`:

- Uses JDK 21, Android SDK Platform 37.0, and Build Tools 36.0.0.
- Runs `:shared:testAndroidHostTest`, `:androidApp:assembleDebug`, and `:androidApp:lintRelease`, with up to five attempts and exponential backoff for transient Maven Central rate limits.
- Uploads the debug APK as the `opendive-mobile-debug` artifact.
- Installs and launches the debug APK on Android 14 (API 34), 15 (API 35), 16 (API 36), and 17 (API 37.0) emulators and checks that the activity stays resumed with no fatal exception.

CI needs no API keys and makes no provider calls. Live provider checks stay manual on a physical device. Never commit `.env`, `local.properties`, keystores, or APKs; the root `.gitignore` covers mobile build output and signing files.

## Release

Bump `versionCode` and `versionName` in `androidApp/build.gradle.kts`. Put the signing keystore at `SKYDROID_KEY_DIR/release.p12` (default `~/.local/share/skydroid`) with alias `skydroid` and a one-line `password` file, or export `SKYDROID_STORE` and `SKYDROID_PASSWORD` directly.

```sh
./scripts/release.sh
```

The script runs shared host tests, Android lint and release assembly, verifies zip alignment and the signature, and writes `opendive.apk` plus `opendive.apk.sha256` under `androidApp/build/outputs/apk/release/`.

No paid signing account is required. Keep desktop release verification (Sigstore, cosign, GitHub attestations) on the desktop release workflow.
