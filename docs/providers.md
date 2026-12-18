# Providers, keys, and environment variables

Opendive has three provider paths:

1. **Live voice + screen (primary):** Gemini Live (default), OpenAI Realtime, or OpenRouter realtime over one WebSocket. The model receives gated microphone PCM and changed screen frames at up to about 1 frame per second.
2. **Background planner and legacy actor:** a DeepSeek-compatible actor gateway that sends a screenshot and task text and returns one `computer_action` tool call per step. DeepSeek, NVIDIA NIM, OpenRouter chat, Ollama, and custom OpenAI-compatible endpoints are built in.
3. **Speech-to-text (when no live provider is active):** local whisper.cpp on loopback, then DeepSeek ASR, then NVIDIA NIM Omni. An optional local GigaAM v4 recognizer is explicit-only (`OPENDIVE_VOICE_ASR_PROVIDER=gigaam`).

Values come from the process environment, the repo's gitignored `.env` file, and keys or settings saved in `~/.config/opendive/`. Keys saved from onboarding or Settings are stored in `keys.json` and take precedence over `.env` for that provider. When Electron safeStorage is available, `keys.json` is an encrypted versioned envelope; legacy plaintext files are migrated on read. If safeStorage is unavailable, keys stay in a mode `0600` plaintext file and Settings shows that encryption is unavailable. Environment variables are loaded from `.env` only when not already set in the process environment.

## Onboarding and one-click provider presets

First-run onboarding opens on launch until it is completed (`firstRunCompleted` in `settings.json`) or skipped with `OPENDIVE_SKIP_ONBOARDING=1`. Reopen it from Settings with **Open setup guide**. Onboarding and Settings share the same presets:

| Preset | Kind | What it configures | Notes |
| --- | --- | --- | --- |
| Gemini Live | Live realtime | `geminiApiKey`, `liveProvider: "gemini"`, `offlineDemo: false` | Google AI Studio key, default live provider |
| OpenAI Realtime | Live realtime | `openaiApiKey`, `liveProvider: "openai"`, `offlineDemo: false` | OpenAI Realtime key |
| OpenRouter | Live realtime + planner | `openrouterApiKey`, `liveProvider: "openrouter"`, `actorProvider: "openrouter"`, base URL `https://openrouter.ai/api/v1`, model `deepseek/deepseek-chat`, `offlineDemo: false` | One key for OpenRouter realtime, planner, and `openrouter-jev` decider |
| Ollama (localhost) | Local planner | `actorProvider: "ollama"`, loopback base URL default `http://127.0.0.1:11434/v1`, model default `qwen2.5vl:7b`, `offlineDemo: false` | No key required; model must accept images and tool calls; loopback URLs only |
| Custom OpenAI-compatible | Planner gateway | `actorProvider: "compatible"`, base URL, model, optional `compatibleApiKey`, `offlineDemo: false` | Non-loopback gateways require a key; loopback gateways do not |
| ChatGPT via Codex CLI | Detected, unavailable in-app | Nothing is saved | Detection only (`codex` on `PATH` plus `codex --version`). `routeSupported` is false and the UI states that in-app routing is not implemented in this build. |
| Skip for now | Offline local demo | `offlineDemo: true`, `firstRunCompleted: true` | No key or model needed; runs local commands only |

Preset validation rejects empty or malformed API keys (length 4 to 500, no whitespace or control characters), non-`http`/`https` base URLs, base URLs containing credentials, whitespace or control characters in model names, URLs longer than 300 characters, non-loopback Ollama base URLs, and missing keys for non-loopback custom gateways. Saved keys can be kept without re-entering them, and validation errors never echo submitted keys.

Offline demo mode accepts local commands only: `label`, `show numbers` (AT-SPI numbered badges), `scroll`, `type`, `press`, `next tab`, `previous tab`, `zoom in`, `zoom out`, and `reset zoom`. App and URL launches remain rejected by the cursor-only policy. `OPENDIVE_OFFLINE_DEMO=1` enables offline demo mode from the environment.

## Live provider selection

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENDIVE_LIVE_PROVIDER` | `auto` | `auto`, `gemini`, `openai`, `openrouter`, or `none`. `auto` prefers Gemini, then OpenRouter, then OpenAI, based on which key is present. An explicit provider without its key resolves to `none`. |
| `OPENDIVE_ALWAYS_LISTEN` | `1` | Start the live session (or local voice listening) on launch and keep listening between tasks. |
| `OPENDIVE_LIVE_AEC` | enabled | Set to `0` to disable the Linux PulseAudio/PipeWire echo-cancel source. |
| `OPENDIVE_LIVE_DEBUG` | `0` | Set to `1` to log raw live WebSocket messages to stderr (debug only; may include screen or transcript content). |
| `OPENDIVE_LIVE_TEST_TEXT` | none | Test hook: send this text to the live model a moment after it becomes ready. |

The Settings panel can also switch the live provider and model. The Settings dropdowns only accept these model IDs: `gemini-4-live`, `gemini-3.8-live`, `gpt-realtime-2.1`, `gpt-realtime-2.1-mini`, and `google/gemini-3.8-live`. Environment variables can name other model IDs, but only the listed IDs are restored from `settings.json`.

## Live providers

| Provider | Key variable | Default model | Model variable | Endpoint |
| --- | --- | --- | --- | --- |
| Gemini Live (default) | `GEMINI_API_KEY` (alias `GOOGLE_API_KEY`) | `gemini-4-live` | `OPENDIVE_GEMINI_LIVE_MODEL` | `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent` |
| OpenAI Realtime | `OPENAI_API_KEY` | `gpt-realtime-2.1` | `OPENDIVE_OPENAI_REALTIME_MODEL` | `wss://api.openai.com/v1/realtime?model=...` |
| OpenRouter realtime | `OPENROUTER_API_KEY` | `google/gemini-3.8-live` | `OPENDIVE_OPENROUTER_LIVE_MODEL` | `wss://openrouter.ai/api/alpha/realtime?model=...` |

Notes:

- Gemini Live expects 16 kHz mono PCM16 audio. OpenAI and OpenRouter expect 24 kHz; Opendive resamples 16 kHz microphone capture before sending.
- A live session streams only audio around speech (local speech gate) and only frames whose pixels changed meaningfully (downscaled grayscale change check). Idle sessions send a keepalive frame about once a minute.
- Live tools: `act(lines)`, `apps(query)`, `show_numbers()`, `find(target)`, `check(question?)`, `task(op, text)`, and `say(text)`. `check` compares the newest frame with the frame before the last action and returns `{changed, sinceActionMs, controls}` facts plus a verdict and accessible-control diff. OpenRouter's tool named `desktop` is treated as `act`.
- Approval cards include a compact crop preview of the target and its label. Semantic label checks and dangerous key chords require review, and the done verifier refuses unverified success claims from `say` and `done` until `check` or screen evidence confirms them.
- Gemini Live supports session resumption handles for reconnects. Repeated tool calls after a reconnect are answered from cache instead of being executed twice.
- Live sessions require a live key. Without one, the Electron app falls back to local voice + the legacy planner loop if a speech-to-text provider is configured.

## Speech-to-text

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENDIVE_VOICE_ASR_PROVIDER` | `auto` | `auto`, `whisper` (or `local`), `gigaam`, `deepseek`, or `nim` (or `nvidia`). `auto` prefers local Whisper when installed, then DeepSeek ASR, then NVIDIA NIM; `gigaam` is never selected automatically. With local Whisper, a speculative transcription can start during the trailing silence pause and is discarded if speech resumes. |
| `OPENDIVE_GIGAAM_DIR` | none | Extracted GigaAM v4 directory (`encoder.int8.onnx`, `decoder.onnx`, `joiner.onnx`, `tokens.txt`); required when `OPENDIVE_VOICE_ASR_PROVIDER=gigaam`. |
| `OPENDIVE_VOICE_AUTOSTART` | `1` | Auto-submit a finished transcript as a task. |
| `OPENDIVE_WHISPER_SERVER` | auto-detected | Path to `whisper-server`. Discovery also checks `~/.local/share/opendive/whisper/whisper-server` and `<repo>/whisper/whisper-server`. |
| `OPENDIVE_WHISPER_MODEL` | auto-detected | Path to a ggml model. Discovery checks `ggml-tiny.en.bin` then `ggml-base.en.bin` in the same directories. |
| `OPENDIVE_WHISPER_PORT` | `8178` | Loopback port for the local whisper server (`127.0.0.1`). |
| `OPENDIVE_AUDIO_INPUT` | `default` | PulseAudio/PipeWire source name for `ffmpeg`. |
| `OPENDIVE_AUDIO_FORMAT` | `pulse` | Input format passed to `ffmpeg -f`. |
| `OPENDIVE_FFMPEG` | `ffmpeg` | Path or name of the ffmpeg binary. |
| `OPENDIVE_VOICE_SILENCE_MS` | `400` | Trailing silence that ends an utterance (200 to 5000 ms). |
| `OPENDIVE_VOICE_START_TIMEOUT_MS` | `8000` | Give up if speech does not start within this window (1000 to 30000 ms). |
| `OPENDIVE_VOICE_MAX_MS` | `15000` | Maximum utterance length (1000 to 60000 ms). |
| `OPENDIVE_VOICE_ASR_MODEL` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | Model used by the NVIDIA NIM Omni transcriber. |
| `OPENDIVE_VOICE_DEBUG` | `0` | Voice debug logging. |

Provider details:

- **Local Whisper:** Opendive starts `whisper-server` on `127.0.0.1:<port>` on demand and reuses it. Audio never leaves the machine on this path.
- **DeepSeek ASR:** uses `DEEPSEEK_API_KEY` and `DEEPSEEK_BASE_URL` (default `https://api.deepseek.com`). Uploads a WAV clip to `/v1/tools/asr` (or `/tools/asr` when the base URL already ends in `/v1`).
- **NVIDIA NIM Omni:** uses `NVIDIA_API_KEY`, `NVIDIA_BASE_URL` (default `https://integrate.api.nvidia.com/v1`), and `OPENDIVE_VOICE_ASR_MODEL`. Sends a WAV data URL to `/chat/completions`.
- **GigaAM v4:** uses `OPENDIVE_GIGAAM_DIR` and the optional `sherpa-onnx-node@2.0.4` binding, loaded only when `gigaam` is selected. All four model files are SHA-256 checked before the CPU recognizer loads. Audio stays on the machine; selecting it forces `liveProvider` to `none`.

## Legacy actor and background planner

The legacy `AgentSession` handles CLI runs, virtual dry runs, environments without a live key, and the live `task(op="delegate")` background planner. It sends a screenshot and task text to an OpenAI-compatible `/chat/completions` endpoint and expects one `computer_action` tool call per step.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENDIVE_PROVIDER` | `auto` | `auto`, `deepseek`, `nim` (or `nvidia`), `openrouter`, `ollama`, or `compatible` (aliases `custom`, `openai`, `openai-compatible`). `auto` prefers DeepSeek when `DEEPSEEK_API_KEY` exists, then NVIDIA NIM. |
| `DEEPSEEK_API_KEY` | none | Key for the DeepSeek actor and DeepSeek ASR. |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | Base URL for the DeepSeek actor and DeepSeek ASR. `OPENDIVE_BASE_URL` also overrides the actor base URL when set. |
| `OPENDIVE_MODEL` | `deepseek-flash` for DeepSeek; provider defaults otherwise | Model ID for the actor slot. |
| `NVIDIA_API_KEY` | none | Key for NVIDIA NIM actor and fallback ASR. |
| `NVIDIA_BASE_URL` | `https://integrate.api.nvidia.com/v1` | Base URL for NVIDIA NIM. |
| `OPENDIVE_NIM_MODEL` | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | Model ID for the NVIDIA NIM actor slot. |
| `OPENDIVE_API_KEY` | none | Generic actor key for the `openrouter`, `ollama`, and `compatible` actor slots. |
| `OPENDIVE_BASE_URL` | provider-specific | Generic actor base URL override for `openrouter`, `ollama`, `compatible`, and the DeepSeek slot. |
| `NVIDIA_VERIFIER_MODEL` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | Config value for the optional NIM verifier slot. |
| `OPENDIVE_STREAM_PLANNER` | on for `deepseek`, off otherwise | Set to `1` or `0` to force streaming line planning for the background delegate. |

Actor slot details:

| `OPENDIVE_PROVIDER` | Default base URL | Default model | Key |
| --- | --- | --- | --- |
| `deepseek` | `DEEPSEEK_BASE_URL` or `https://api.deepseek.com` | `OPENDIVE_MODEL` or `deepseek-flash` | `DEEPSEEK_API_KEY` |
| `nim` / `nvidia` | `NVIDIA_BASE_URL` or `https://integrate.api.nvidia.com/v1` | `OPENDIVE_NIM_MODEL` or `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` | `NVIDIA_API_KEY` |
| `openrouter` | `OPENDIVE_BASE_URL` or `https://openrouter.ai/api/v1` | `OPENDIVE_MODEL` or `deepseek/deepseek-chat` | `OPENDIVE_API_KEY` or `OPENROUTER_API_KEY` |
| `ollama` | `OPENDIVE_BASE_URL` or `http://127.0.0.1:11434/v1` | `OPENDIVE_MODEL` or `qwen2.5vl:7b` | `OPENDIVE_API_KEY` optional; defaults to `ollama` |
| `compatible` | requires `OPENDIVE_BASE_URL` | `OPENDIVE_MODEL` or `gpt-4o-mini` | `OPENDIVE_API_KEY`; for loopback URLs it defaults to `not-needed` |

CLI `run` also accepts `--model mock|auto|deepseek|nim|openrouter|ollama|compatible` and `--provider deepseek|nim|openrouter|ollama|compatible` to override the provider for one run.

When `OPENDIVE_STREAM_PLANNER` is active, the live `task(op="delegate")` background planner streams plain command lines from the same actor gateway and dispatches them as each line arrives, up to 6 lines per round and 8 rounds. After every own action it rebases the frame baseline, drops the remaining queue when an external screen change is detected, feeds outcomes into the next round, verifies `done` claims, and re-plans after a refused claim. If the stream errors before any action executes, the delegate falls back to the legacy `AgentSession` loop. The acting-turn lock is held across either path.

## Typed decider

The approval and verification layer uses a typed decider for ambiguous cases only: labelled clicks on commit-like controls shortly after typing, and non-simple `check(question)` queries. It never runs on the microphone or live audio hot path, and deterministic policy and coordinate review still run first.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENDIVE_DECIDER` | `local` | `local`, `structured`, `jev`, or `openrouter-jev`. Unknown values use `local`. |
| `OPENDIVE_DECIDER_TIMEOUT_MS` | `1500` | Per-request decider timeout in milliseconds (50 to 10000). |
| `TYPESAFE_API_KEY` | none | TypeSafe key for `jev` System One decisions. |
| `TYPESAFE_BASE_URL` | `https://api.typesafe.ai/v1` | Base URL for `jev`; requests post to `<base>/systemone`. |
| `OPENROUTER_API_KEY` | none | Key for `openrouter-jev`, which calls OpenRouter chat completions with model `typesafe/jev-1.14`. |

- `local`: offline heuristic rules, no network, sub-millisecond answers.
- `structured`: asks the configured actor gateway (`OPENDIVE_PROVIDER`, its key, `OPENDIVE_BASE_URL`, and `OPENDIVE_MODEL`) for strict JSON at `/chat/completions`. If the actor gateway is not configured, it uses `local`.
- `jev`: posts the question to TypeSafe System One at `/systemone` with `TYPESAFE_API_KEY`. Without a key, no network request is sent.
- `openrouter-jev`: calls `https://openrouter.ai/api/v1/chat/completions` with `OPENROUTER_API_KEY` and model `typesafe/jev-1.14`. Without a key, no network request is sent.
- Any backend error, timeout, or malformed response falls back to the local heuristic and reports the backend as `fallback:local` with a short error. Unconfigured backends never call the network.

### Custom OpenAI-compatible endpoint or Ollama

The `ollama` and `compatible` actor slots speak OpenAI Chat Completions with image input and tool calls. They are legacy planner paths, not realtime voice + screen WebSocket providers.

Example for a local Ollama server:

```bash
OPENDIVE_PROVIDER=ollama
OPENDIVE_BASE_URL=http://127.0.0.1:11434/v1
OPENDIVE_MODEL=qwen2.5vl:7b
OPENDIVE_VOICE_ASR_PROVIDER=whisper
npm start
```

Or use the explicit compatible slot with any endpoint:

```bash
OPENDIVE_PROVIDER=compatible
OPENDIVE_BASE_URL=https://gateway.example.com/v1
OPENDIVE_API_KEY=your-key
OPENDIVE_MODEL=your-vision-model
```

Replace the model with an installed vision model that supports tool calls. Pair it with local Whisper for voice. Live `find` / `show_numbers` accessibility targeting and the continuous WebSocket live loop require a live provider key.

## Capture, runtime, and testing

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENDIVE_CAPTURE_FPS` | `4` | GStreamer capture frame rate (1 to 15). Live upload pacing is capped by the provider, about 1 fps. |
| `OPENDIVE_CAPTURE_WIDTH` | `1920` | Capture width fallback (640 to 2560). The live portal uses the native logical desktop size. |
| `OPENDIVE_CAPTURE_HEIGHT` | `1080` | Capture height fallback (480 to 1600). |
| `OPENDIVE_JPEG_QUALITY` | `75` | JPEG quality (30 to 95). |
| `OPENDIVE_SAVE_FRAMES` | `0` | Save captured frames for debugging. |
| `OPENDIVE_GLASS_LEVEL` | `35` | UI glass intensity (0 to 100). |
| `OPENDIVE_MAX_STEPS` | `25` | Maximum legacy planner steps (1 to 100). |
| `OPENDIVE_SETTLE_MS` | `250` | Legacy action settle delay (0 to 5000 ms). |
| `OPENDIVE_CONFIRM` | `1` | Set to `0` to disable the confirmation gate. Tests only. |
| `OPENDIVE_VIRTUAL` | `0` | Force virtual executor for dry runs. |
| `OPENDIVE_DEBUG` | `0` | Echo UI events to stderr. |
| `OPENDIVE_RUNS_DIR` | `runs/` | Output directory for CLI JSONL event logs. |
| `OPENDIVE_AUTOSTART` | none | Electron test hook: run this task text shortly after launch. |
| `OPENDIVE_SIMULATE` | `0` | With `OPENDIVE_AUTOSTART`, use the virtual executor. |
| `OPENDIVE_OFFLINE_DEMO` | `0` | Enable offline local-command demo mode from the environment. |
| `OPENDIVE_SKIP_ONBOARDING` | `0` | Set to `1` to skip opening first-run onboarding automatically. |
| `DISPLAY` | session | Standard X11 display variable used by Electron on XWayland. |
| `WAYLAND_DISPLAY`, `XDG_SESSION_TYPE`, `XDG_CURRENT_DESKTOP` | session | Read by `doctor` and platform checks. |
| `XDG_CONFIG_HOME`, `XDG_DATA_HOME` | `~/.config`, `~/.local/share` | Base directories for Opendive config and Whisper discovery. |

## Local files under `~/.config/opendive/`

`XDG_CONFIG_HOME` overrides `~/.config`. Files are written with mode `0600` in a mode `0700` directory.

| File | Purpose |
| --- | --- |
| `keys.json` | Keys saved from onboarding or Settings (`geminiApiKey`, `openaiApiKey`, `openrouterApiKey`, `deepseekApiKey`, `compatibleApiKey`, `nvidiaApiKey`), never returned to the renderer. Encrypted with Electron safeStorage when available (envelope `format: "opendive-keys"`, `version: 1`, base64 `ciphertext`); legacy plaintext files are migrated on read; falls back to mode `0600` plaintext with a warning if safeStorage is unavailable. |
| `settings.json` | Live provider preference, model IDs, always-listen, microphone input, glass level, actor preset values (`actorProvider`, `actorBaseURL`, `actorModel`), `firstRunCompleted`, and `offlineDemo`. |
| `live-history.json` | Rolling 24-hour / 40-entry session history (user transcripts, agent replies, action summaries). |
| `portal-session.json` | Single-use GNOME portal restore token, saved only when pointer and keyboard are both granted. |
| `opendive.pid` | Running Electron PID used by `npm run cli -- stop`. |

## What each provider receives

- **Live provider:** gated microphone PCM around speech plus changed screen JPEG frames while the live session is active. The configured provider also sees tool calls and results. See [SECURITY.md](../SECURITY.md).
- **Legacy actor / background planner:** the task text, recent action history, and a screenshot per step to the DeepSeek, NVIDIA NIM, OpenRouter chat, Ollama, or compatible endpoint you configured. The live delegate uses the same shared live frames and executor.
- **Optional decider:** only when `OPENDIVE_DECIDER` is set to a non-local backend, short classification questions with facts such as control labels, screen-change verdicts, or accessible control names go to the configured structured, TypeSafe, or OpenRouter Jev endpoint. `local` makes no network request.
- **DeepSeek or NIM ASR:** only a WAV clip of one utterance per transcription request.
- **Local Whisper:** no network request; audio stays on the machine.
- **GigaAM v4:** no network request; audio stays on the machine. Selecting it disables live audio providers.
- **Updater:** packaged builds may check GitHub Releases through `electron-updater`. No other telemetry or hosted backend is used.
- **Release downloads:** verify checksums, keyless Sigstore bundles, and GitHub build provenance as described in [SIGNING.md](./SIGNING.md). Older `v0.2.x` releases remain published but are superseded by v0.3.0.
