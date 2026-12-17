# Contributing to Opendive

Thanks for your interest in improving Opendive. This document covers how to set up a development environment, how the repository is laid out, and what we look for in a pull request.

By participating you agree to follow the [Code of Conduct](./CODE_OF_CONDUCT.md).

## Development setup

**Requirements:** Node.js 20 or newer, npm 10 or newer, Linux with GNOME 46 on Wayland, GStreamer with `pipewiresrc`, and `google-chrome` or `chromium` on `PATH`. A DeepSeek API key is optional for development: the mock actor and virtual mode need no key and no portal consent.

```bash
git clone git@github-bothari:BOT-HARI-01/opendive.git
cd opendive
npm install
npm run build
npm test
npm run doctor
```

If npm skips install scripts, fetch the Electron binary manually:

```bash
node node_modules/electron/install.js
```

Run the app without touching your desktop:

```bash
OPENDIVE_AUTOSTART="play 2048 in chrome" OPENDIVE_SIMULATE=1 OPENDIVE_DEBUG=1 npm start
```

Run the CLI probes:

```bash
npm run cli -- doctor
npm run cli -- run --task "play 2048" --model mock --virtual
npm run cli -- portal-capture --seconds 6
```

`portal-capture` and live tasks open the GNOME screen sharing and remote control dialog. Only run them when you are ready to approve that dialog.

### Mobile (Android)

The `mobile/` directory is a separate Kotlin Multiplatform Android app. It needs JDK 21 and Android SDK Platform 37.0 with Build Tools 36.0.0. No API key is needed to build, lint, or run shared tests.

```bash
cd mobile
JAVA_HOME=/path/to/jdk-21 ./gradlew :shared:testAndroidHostTest :androidApp:assembleDebug :androidApp:lintRelease
```

See [mobile/README.md](./mobile/README.md) for device install, live session behavior, security, and release signing.

## Common commands

| Command | What it does |
| --- | --- |
| `npm run build` | Strict TypeScript build to `dist/` and copies renderer assets |
| `npm test` | Build then run all Node test runner suites |
| `npm run cli -- doctor` | Check session type, portals, GStreamer, Chrome, and key presence |
| `npm run cli -- portal-capture --seconds 6` | Open a real portal session and report frame rate and latency |
| `npm start` | Build and launch the Electron bar and overlay |
| `npm run clean` | Remove `dist/` |
| `cd mobile && ./gradlew :androidApp:assembleDebug` | Build the Android debug APK |
| `cd mobile && ./gradlew :shared:testAndroidHostTest :androidApp:lintRelease` | Run mobile shared tests and release lint |

## Repository structure

```text
opendive/
  mobile/
    shared/                  # Kotlin Multiplatform provider, policy, gate, and geometry code
    androidApp/              # Android app, accessibility service, live capture and session
    README.md                # Android setup, session behavior, security, CI, release
    docs/benchmark.md        # measured capture, audio, settle, and session notes
  src/
    types.ts                 # shared Action, Frame, Actor, Executor, UiHooks contracts
    config.ts                # .env loading, runtime config, portal token storage
    cli.ts                   # doctor, run, portal-capture, stop
    core/
      session.ts             # observe, decide, gate, execute loop
      policy.ts              # confirmation rules and instant local commands
      frames.ts              # synthetic and static frame providers
      logger.ts              # runs/<id>/events.jsonl writer
    model/
      schema.ts              # computer_action tool schema and validator
      prompts.ts             # system and per-step prompts
      deepseek.ts            # streaming DeepSeek Flash client and retries
      mock.ts                # scripted actor for Simulate and tests
      index.ts
    platform/
      portal.ts              # ScreenCast and RemoteDesktop portal over dbus-next
      capture.ts             # GStreamer pipewiresrc to FrameBus
      keys.ts                # X11 keysym table and chord parser
      injector.ts            # PortalExecutor, VirtualExecutor, launch whitelist
    voice/
      recorder.ts            # ffmpeg mic capture, WAV encoder, VAD collector
      asr.ts                 # NVIDIA NIM Nemotron Omni transcription
      index.ts
    electron/
      main.ts                # windows, IPC, session orchestration, shortcuts
      preload.ts             # context-isolated bridge
      renderer/              # bar and overlay HTML, CSS, JS
  test/
    core.test.ts             # keys, capture, policy, session, injector
    model.test.ts            # schema, prompts, DeepSeek streaming and retries
    voice.test.ts            # WAV, VAD, transcript cleanup, NIM ASR
  site/
    index.html               # landing page source, published from gh-pages
    assets/                  # styles.css, main.js, og-card.svg
  docs/
    PLAN.md                  # scope, work split, verification gates
    security.md              # security implementation notes
  .github/workflows/ci.yml
  .github/workflows/mobile.yml
  CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, SUPPORT.md, CHANGELOG.md, LICENSE
```

## Ways to contribute

- **Bug reports:** open an issue with the Opendive version, Node version, desktop session, GNOME version, and steps to reproduce. Include relevant lines from `runs/<run>/events.jsonl` after checking that no secrets are present.
- **Security issues:** read [SECURITY.md](./SECURITY.md) and report privately. Do not file public issues for vulnerabilities.
- **Platform adapters:** KDE Plasma, wlroots, and other compositors are welcome behind the existing `FrameProvider` and `Executor` contracts. Keep compositor-specific code in `src/platform/`.
- **Model providers:** new actors must implement `Actor` and return a validated `Action`. Keep provider-specific request and retry logic inside `src/model/`.
- **Docs:** improvements to the README and security notes are welcome, especially after live testing on new desktops.

## Writing style

- Do not use em dashes in documentation, UI strings, code comments, or commit messages. Use a colon, semicolon, comma, period, or hyphen instead.
- Do not use emojis in documentation, UI, or code.
- Do not add Lucide React or other icon libraries. Opendive uses plain HTML, CSS, and text glyphs in its Electron renderers.
- Keep claims precise. State what was verified on which machine, and mark untested items as pending.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/). Write:

```text
<type>(<optional scope>): <imperative summary>
```

Types in use:

| Type | Use for |
| --- | --- |
| `feat` | new user-visible capability |
| `fix` | bug fixes |
| `docs` | documentation only |
| `chore` | tooling, dependencies, packaging, CI |
| `refactor` | behavior-preserving restructuring |
| `test` | tests only |

Examples:

```text
feat(platform): add RemoteDesktop portal pointer injection
fix(capture): keep the final byte of a split JPEG marker
docs(security): document confirmation gate behavior
chore(ci): add Node 24 build and test workflow
```

## Pull request process

1. Fork the repo and create a topic branch off `main`. Contributors with write access may branch in the repository, for example `feat/wayland-input`.
2. Make your change in `src/` and add or update tests in `test/` when behavior changes.
3. Verify locally:
   ```bash
   npm run build
   npm test
   npm run cli -- run --task "play 2048" --model mock --virtual
   ```
   For `mobile/` changes, run `./gradlew :shared:testAndroidHostTest :androidApp:assembleDebug :androidApp:lintRelease` from `mobile/` and state which Android version you tested on device.
4. Run `npm run doctor` and any relevant live probe. If you touched the portal, capture, or injection code, state clearly whether you tested with real consent and a Wayland-native target.
5. Update `README.md`, `CHANGELOG.md`, or docs when behavior, commands, environment variables, or safety rules change.
6. Open the PR against `main` with what changed and why, how you tested it, and any follow-up work you left out.
7. A maintainer will review. Security-sensitive changes get the closest look: portal session handling, launch whitelist, confirmation policy, key handling, and logging.

## Code style notes

- TypeScript `strict` is on. Avoid `any` where a real type exists. The OpenAI SDK request object currently uses `any` at the boundary because streamed tool-call chunk shapes are provider-specific.
- Keep shared contracts in `src/types.ts` dependency-free.
- Keep safety logic in `src/core/policy.ts` and outside the model. The model may request an action, but it cannot approve its own action or edit policy.
- Never log or include `DEEPSEEK_API_KEY`, `NVIDIA_API_KEY`, portal restore tokens, or typed secrets.
- Use `VirtualExecutor` and `StaticFrameProvider` in tests. Unit tests must not move the pointer, open apps, or require portal consent.
- Use `spawn` or `execFile` with argument arrays. Never interpolate model output or task text into a shell command.
- Add runtime dependencies only after discussion in an issue.
- Keep changes focused: one concern per pull request.

## Testing notes

- Tests run with the built-in Node test runner: `npm test` builds and runs `dist/test/*.test.js`.
- `test/core.test.ts` covers keysyms, JPEG extraction, `FrameBus`, launch mapping, policy, local commands, session loop, approval and denial paths, abort, and error handling.
- `test/model.test.ts` starts a local HTTP server and speaks OpenAI-style SSE to verify the DeepSeek actor without any network call: request shape, image data URL, streaming tool-call assembly, retries on 5xx, no retry on 4xx, validation errors, and no key leakage in errors.
- Live portal and live model checks are manual. Record the machine, desktop version, portal versions, measured timings, and any skipped checks in the PR description.

## License

By contributing you agree that your contributions are licensed under the [MIT License](./LICENSE).
