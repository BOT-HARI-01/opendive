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

- Date: 2026-12-16 (06:47 UTC)
- Environment: Node v24.18.1, linux-x64
- Command: `node scripts/bench-smoke.mjs` after building `dist/`
- Note: single smoke run on a shared development machine; not a statistical benchmark.

| Case | Iterations | Mean ms/call | Calls/sec |
| --- | ---: | ---: | ---: |
| `parseLocalCommand` (mixed local commands) | 30000 | 0.000724 | 1381143 |
| `parseLiveLine` (mixed live commands) | 30000 | 0.000849 | 1178149 |
| `parseLiveLines` (7-line batch) | 10000 | 0.006116 | 163498 |
| `diffGray` (160x90, cursor-only change) | 5000 | 0.024825 | 40282 |
| `diffGray` (160x90, dialog change) | 5000 | 0.028311 | 35322 |
| `roiDiff` (160x90, target region) | 5000 | 0.000627 | 1594351 |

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

- Date: 2026-12-16 (09:50 UTC)
- Environment: Node v24.18.1, linux-x64
- Command: `node scripts/bench-live.mjs --iterations 30000`
- Note: local CPU timings only. No live session or provider log was recorded for this run, so the latency table stayed empty. Raw JSONL was written under `results/`.

| Micro benchmark | Iterations | Mean ms/call | Calls/sec |
| --- | ---: | ---: | ---: |
| `parseLocalCommand` | 30000 | 0.000836 | 1195614 |
| `parseLiveLine` | 30000 | 0.000849 | 1177573 |
| `assessRisk` | 30000 | 0.000555 | 1802972 |
| `diffGray` (160x90) | 7500 | 0.027084 | 36922 |
| `roiDiff` (160x90) | 7500 | 0.00059 | 1694270 |

The same run printed an empty latency table:

| Latency metric | Count | p50 ms | p95 ms |
| --- | ---: | ---: | ---: |
| speech->call | 0 | - | - |
| call->result | 0 | - | - |

That empty table is the honest result: this workspace run did not exercise a provider. Fill it by running the fixed tasks with a live session and passing the captured log with `--log`. Also record the model ID, provider, display resolution and network path next to any latency table.

## Unit test suite

`npm test` builds TypeScript, copies renderer assets, and runs seven Node test runner suites:

```bash
npm test
```

Suites cover core parsing and policy, session loop, frame diff, live line grammar, renderer syntax, model gateway/schema/prompts, voice capture/VAD/ASR/audio gate, AT-SPI targeting and the Python `--serve` mock, the persistent AT-SPI bridge protocol, live local command decisions, and the Phase 2 approval preview, semantic risk, typed deciders, done verifier, check facts, streaming planner dispatch, and stale-plan detection.

Measured in this workspace on 2026-12-16 with `npm test`:

- `tests 100`, `pass 100`, `fail 0`, `cancelled 0`, `skipped 0`
- Node test runner `duration_ms` 4889.404747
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
