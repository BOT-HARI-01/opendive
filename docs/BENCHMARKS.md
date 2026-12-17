# Benchmarks and measurements

This page records only reproducible local measurements and explains how to measure the rest yourself. It does not contain provider latency claims, task success rates, or token-cost estimates. Numbers from other machines or other runs will differ.

## Reproduce the local smoke benchmark

The script measures two local hot paths:

- instant command parsing (`parseLocalCommand`, `parseLiveLine`, `parseLiveLines` from the compiled `dist/`), and
- frame change detection (`diffGray` and `roiDiff` on a 160x90 grayscale thumbnail).

```bash
npm run build
node scripts/bench-smoke.mjs
```

The script runs warmup iterations, checks expected behavior for each case, then reports mean time per call and calls per second as a markdown table and JSON. It exits non-zero if a regression check fails.

### Measured run on this workspace

- Date: 2026-12-16 (18:15 UTC)
- Environment: Node v24.18.1, linux-x64, 12th Gen Intel Core i5-12450H
- Command: `node scripts/bench-smoke.mjs` after building `dist/`
- Note: single smoke run on a shared development machine; not a statistical benchmark.

| Case | Iterations | Mean ms/call | Calls/sec |
| --- | ---: | ---: | ---: |
| `parseLocalCommand` (mixed local commands) | 30000 | 0.00068 | 1470554 |
| `parseLiveLine` (mixed live commands) | 30000 | 0.000759 | 1316969 |
| `parseLiveLines` (7-line batch) | 10000 | 0.005637 | 177389 |
| `diffGray` (160x90, cursor-only change) | 5000 | 0.023364 | 42801 |
| `diffGray` (160x90, dialog change) | 5000 | 0.026796 | 37319 |
| `roiDiff` (160x90, target region) | 5000 | 0.000524 | 1908863 |

These timings show that local parse and thumbnail diff work is sub-millisecond on this CPU; they say nothing about microphone capture, portal latency, model round trips, or screen settle time.

## Live path harness (`scripts/bench-live.mjs`)

The v0.3.0 harness measures the local fast path and parses real app logs for speech-end to first action latency. It needs no dependencies beyond Node and the built `dist/`.

```bash
npm run build
node scripts/bench-live.mjs
node scripts/bench-live.mjs --log ~/.local/state/opendive/app.log
node scripts/bench-live.mjs --simulate
node scripts/bench-live.mjs --tasks
```

What each mode does:

- Default: microbenchmarks `parseLocalCommand`, `parseLiveLine`, `assessRisk`, `diffGray` and `roiDiff`, writes one JSONL record per case to `results/bench-live-<timestamp>.jsonl`, and prints a table. Nothing about provider latency is claimed.
- `--log <path>`: also parses `[live] latency speech->call Nms` and `[live] latency call->result Nms` lines, writes the raw parsed records to the same JSONL, and prints count, p50 and p95 for each metric. Use `OPENDIVE_DEBUG=1 npm start`, run the fixed tasks, and pass the captured app log. Logs can contain transcripts and screen descriptions, so keep them on a test desktop.
- `--simulate`: deterministic synthetic values for CI smoke checks. The output and JSONL are marked `simulated: true`. Never cite these numbers as measurements.
- `--tasks`: prints the fixed 10 task list from `scripts/bench-tasks.json`.

Use `--out <dir>` to choose another JSONL directory and `--iterations <n>` to change the microbenchmark count. `results/` is ignored by git.

The fixed task list is `scripts/bench-tasks.json`: scroll down, scroll up, next tab, zoom in, open Chrome, open YouTube, search for the solar system, play the video, click search in WhatsApp, and draw a rectangle in Excalidraw. Categories are `local`, `live`, and `planner`, and each task records a success criterion and a verifier.

### Targets from the v0.3.0 plan

These are goals, not measured results:

| Metric | Target |
| --- | --- |
| Local command, speech end to action | p50 under 300 ms |
| Live voice, speech end to first correct action | p50 under 1.4 s, p95 under 2.5 s |
| Fixed 10 task success | at least 90 percent |
| Misclick retries per task | under 0.2 |

### Measured smoke run on this workspace

- Date: 2026-12-16 (18:15 UTC)
- Environment: Node v24.18.1, linux-x64, 12th Gen Intel Core i5-12450H
- Command: `node scripts/bench-live.mjs --iterations 30000`
- Note: local CPU timings only. No live session or provider log was recorded for this run, so the latency table stayed empty. Raw JSONL was written under `results/`.

| Micro benchmark | Iterations | Mean ms/call | Calls/sec |
| --- | ---: | ---: | ---: |
| `parseLocalCommand` | 30000 | 0.000778 | 1285922 |
| `parseLiveLine` | 30000 | 0.000841 | 1189538 |
| `assessRisk` | 30000 | 0.001033 | 967981 |
| `diffGray` (160x90) | 7500 | 0.026772 | 37352 |
| `roiDiff` (160x90) | 7500 | 0.000584 | 1713336 |

The same run printed an empty latency table:

| Latency metric | Count | p50 ms | p95 ms |
| --- | ---: | ---: | ---: |
| speech->call | 0 | - | - |
| call->result | 0 | - | - |

That empty table is the honest result: this workspace run did not exercise a provider. Fill it by running the fixed tasks with a live session and passing the captured log with `--log`. Also record the model ID, provider, display resolution and network path next to any latency table.

### Simulated smoke run (not a measurement)

`--simulate` is a deterministic synthetic check for CI and harness smoke tests, not a latency measurement. Never cite these values as real performance. Run on 2026-12-16 at 18:15 UTC with `node scripts/bench-live.mjs --simulate`; output and JSONL are marked `simulated: true`.

| Simulated metric | Iterations | Mean ms/call | Calls/sec |
| --- | ---: | ---: | ---: |
| `parseLocalCommand` | 2000 | 0.001333 | 750358 |
| `parseLiveLine` | 2000 | 0.001281 | 780370 |
| `assessRisk` | 2000 | 0.001396 | 716131 |
| `diffGray` (160x90) | 500 | 0.027171 | 36804 |
| `roiDiff` (160x90) | 500 | 0.000683 | 1464631 |

| Simulated latency metric | Count | p50 ms | p95 ms | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| speech->call (synthetic) | 10 | 980 | 1520 | 720 | 1520 |
| call->result (synthetic) | 10 | 230 | 340 | 160 | 340 |

## Non-live planner harness (`scripts/bench-nonlive.mjs`)

The legacy non-live planner harness measures the controllable local overhead of the observe/decide/act loop with an in-process OpenAI-compatible SSE endpoint on localhost and simulated capture timestamps. It needs no provider key and makes no network call outside localhost. The mock endpoint returns one fixed tool call; set `prepareFrame` to the small test image; session scenarios use a scripted actor with a 250 ms think delay, simulated frame change delays of 60 ms (25 ms for `type`), a mock AT-SPI loader that takes 120 ms, and the configured capture FPS and settle delay. Wall times are local measurements with a synthetic model delay, not provider latency.

```bash
npm run build
node scripts/bench-nonlive.mjs
node scripts/bench-nonlive.mjs --out /tmp/opendive-bench
```

Run on 2026-12-17 (12:48 UTC) with Node v24.18.1, linux-x64, using the default configuration for each build. Raw JSONL was written under `/tmp/opendive-bench-baseline/` and `/tmp/opendive-bench-after/`.

### Before and after

Before the non-live speed changes (captureFps 4, settleMs 250, full-resolution JPEG, no image detail hint, no DeepSeek thinking field, no `finish_on_success` schema, one action per model call, uncached AT-SPI review):

| Actor request metric | Before | After |
| --- | ---: | ---: |
| Original 1920x1080 JPEG bytes | 97895 | 97895 |
| Image bytes sent in model request | 97895 | 13490 |
| Request payload bytes | 135416 | 23785 |
| Image detail hint | none | low |
| DeepSeek thinking field | none | `{"type":"disabled"}` |
| Schema exposes `finish_on_success` | false | true |
| Actions parsed from one tool call batch | 1 | 1 |

| Session scenario | Wall ms before | Model calls before | Review blocking ms before | Wall ms after | Model calls after | Review blocking ms after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| sequential | 1884.0 | 4 | 121.2 | 923.4 | 3 | 0.1 |
| batched | 1874.5 | 4 | 120.3 | 292.9 | 1 | 0.0 |

Both scenarios executed 3 actions and triggered 1 AT-SPI review loader call. The after run used `captureFps=10`, `settleMs=80`, adaptive settle, prefetched coordinate review, early completion via `finish_on_success`, and batched multi-action turns. The batched scenario sends all three safe actions in one turn, so its single scripted model call replaces the four calls of the sequential run.

## Unit test suite

`npm test` builds TypeScript, copies renderer assets, and runs nine Node test runner suites:

```bash
npm test
```

Suites cover core parsing and policy, session loop with action batching, early completion and adaptive settle, AT-SPI coordinate review cache, frame diff, live line grammar, renderer syntax, model gateway/schema/prompts including image downscaling and thinking controls, voice capture/VAD/ASR/audio gate, AT-SPI targeting and the Python `--serve` mock, the persistent AT-SPI bridge protocol, live local command decisions, the Phase 2 approval preview, semantic risk, typed deciders, done verifier, check facts, streaming planner dispatch, and stale-plan detection, plus the Phase 3 safeStorage key vault migration and fallback, secret scrubbing, log scrubbing, sanitized child environment, onboarding checks and first-run decisions, offline demo policy, Codex detection, provider preset validation, onboarding renderer checks, and release checksum generation and verification.

Measured in this workspace on 2026-12-17 with `npm test`:

- `tests 138`, `pass 138`, `fail 0`, `cancelled 0`, `skipped 0`
- Node test runner `duration_ms` 4690.365663
- `npm run build` passed (strict TypeScript build plus renderer asset copy)

The count and time depend on the current tree; run the command yourself and record the output.

## Measuring the portal and screen path

`doctor` checks the local stack (Node, session type, portals, GStreamer `pipewiresrc`, `ffmpeg`, keys, voice, and saved portal token):

```bash
npm run cli -- doctor
```

`portal-capture` opens the real GNOME portal and prints frame timing while saving a probe log. It requires approving the portal dialog with **Allow Remote Interaction** ON:

```bash
npm run cli -- portal-capture --seconds 6
```

Read the printed frame count, dimensions, and latency lines. Only compare runs on the same display resolution and compositor.

## Measuring speech-to-text

`transcribe` prints JSON containing `latencyMs` and `model` for one WAV clip:

```bash
npm run cli -- transcribe --file voice.wav
```

Measure warm local Whisper (repeated runs after the server loads the model) separately from cold starts and from DeepSeek or NVIDIA NIM network calls. Do not compare a local transcription time with a hosted provider time without recording the provider and network path.

## Measuring live model latency and action settle

Start the app with debug logging to see live session timing lines on stderr:

```bash
OPENDIVE_LIVE_DEBUG=1 OPENDIVE_DEBUG=1 npm start
```

Useful log markers include `[live] latency speech->call`, `[live] latency call->result`, `[live] tool result`, and frame capture dimensions. `OPENDIVE_LIVE_DEBUG=1` prints raw provider messages and can include transcripts and screen data, so only use it on a test desktop and do not post unredacted logs.

For repeatable experiments, measure three separate phases:

1. End of user speech to the first valid tool call.
2. Tool call received to the action settling on screen (`waitForSettledFrame` returns a changed, quiet frame).
3. Next frame received by the provider.

Keep the task, display resolution, model ID, provider, and network path identical between runs. Report the median and sample count instead of a single best run.

## What is not measured here

- No provider latency or cost figures are claimed in this document.
- No end-to-end task success benchmark is included.
- No macOS or Windows benchmark is included; those native paths remain experimental.
- Earlier notes in [CHANGELOG.md](../CHANGELOG.md) and [README.md](../README.md) describe local validation on the development laptop (for example Whisper warm transcription times and Gemini Live handshake checks). Those are historical notes from that machine, not results produced by `scripts/bench-smoke.mjs`.
