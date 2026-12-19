# Benchmarks and measurements

This page records reproducible local measurements, published provider comparisons, and real-app test runs. Numbers from other machines or other runs will differ. Each section states its hardware, runtime, sample count, and caveats; read the caveats before quoting a number.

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

## Previous local model runtime benchmarks (LFM3-Omni-2B via llama.cpp)

LFM3-Omni-2B was the local live model until 2026-12-19, when Qwen3-VL-4B-Instruct replaced it and the LFM3 files were removed. This section and the 2026-12-18 head-to-head and real-app sections are kept as historical measured results.

These runs measure the local live model and runtime prepared for the opt-in `local` live provider. Hardware: Lenovo 82S9 (IdeaPad Gaming), Intel i5-12450H (8 cores / 12 threads), 15 GB RAM, NVIDIA RTX 3050 Laptop 4 GB (driver 595.112.07, compute capability 8.6). Power profile `performance`, battery (AC offline), fan speed not forced because the controls are root-only.

Runtime and files:

- llama.cpp b13418, CUDA libraries from `/usr/local/lib/ollama/cuda_v12`.
- `LFM3-Omni-2B-requant-Q4_0.gguf` (1,049,623,488 bytes) plus `mmproj-requant-Q4_0.gguf` (270,584,832 bytes), locally requantized with `llama-quantize --allow-requantize`. The official Q4_0 download was incomplete (66/126 chunks), so the requant was used for the GPU and comparison runs.
- Originals: `LFM3-Omni-2B-Q4_K_M.gguf` (1,099,630,080 bytes) plus `mmproj-LFM3-Omni-2B-Q4_K_M.gguf` (291,586,720 bytes).
- Qwen3-VL-2B was never benchmarked; Qwen3-VL-4B-Instruct was evaluated separately in the section below.

Harness: one `llama-server` with `--reasoning off --temp 0 -c 4096`, one uncounted warmup per path, three measured runs per path, median reported, unique nonces to defeat prefix caches. Voice is a 5.12 s 24 kHz WAV over `/v1/realtime` measured from end of upload to first text, first audio, and `response.done`. TTS is a roughly 5 s sentence from `/v1/audio/speech`. `img1024` and `imgFull` are chat completions with a 1024x597 downscaled and the original 1852x1080 screenshot. All runs returned the expected answers: "The capital of France is Paris." and "The application shown is YouTube."

| Config | Load ms | Voice ttft | Voice ttfa | Voice done | Voice RTF | TTS ms | TTS RTF | Img1024 ms | ImgFull ms | RSS load/peak MB | VRAM load/peak MB | CPU util |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |
| CPU default (-t 4 effective) | 1294 | 239 | 513 | 3378 | 1.084 | 5557 | 1.120 | 9196 | 33554 | 2185 / 3146 | 12 / 12 | 349% |
| Vulkan t8 Q4_K_M | 2565 | 186 | 289 | 1081 | 0.364 | 1227 | 0.267 | 530 | 1448 | 571 / 1286 | 2031 / 2092 | 46% |
| CUDA t8 Q4_K_M | 1296 | 47 | 112 | 676 | 0.235 | 929 | 0.200 | 427 | 1328 | 721 / 1582 | 2134 / 2190 | 61% |
| CUDA t12 Q4_0 requant | 2814 | 51 | 110 | 599 | 0.208 | 882 | 0.178 | 418 | 1304 | 720 / 1577 | 2034 / 2088 | 66% |
| CUDA t12 Q4_0 repeat | 1035 | 50 | 108 | 547 | 0.214 | 862 | 0.177 | 416 | 1310 | 721 / 1579 | 2034 / 2088 | 65% |

Speedups against the rebuilt CPU baseline (suite sum 51,685 ms; a 15x threshold is 3,446 ms):

- Vulkan t8 Q4_K_M: suite sum 4,286 ms, 12.06x overall (voice 3.13x, TTS 4.53x, image1024 17.35x, imageFull 23.17x).
- CUDA t8 Q4_K_M: suite sum 3,360 ms, 15.38x overall (voice 5.00x, TTS 5.98x, image1024 21.54x, imageFull 25.27x).
- CUDA t12 Q4_0 requant: suite sum 3,203 ms, 16.14x overall (voice 5.64x, TTS 6.30x, image1024 22.00x, imageFull 25.73x).
- CUDA t12 Q4_0 repeat: suite sum 3,135 ms, 16.49x overall (voice 6.18x, TTS 6.45x, image1024 22.11x, imageFull 25.61x).

Additional measurements on the CUDA Q4_0 requant configuration:

- `llama-bench`: pp512 3875.8 t/s, tg128 106.8 t/s.
- `llama-tts`: 62 audio frames (4.96 s audio) in 0.89 s generation, about 70 frames/s or 5.36x realtime.
- Roofline: 1.041 GB model, 128-bit GDDR6 at 12 Gbps (192 GB/s theoretical) gives about 184 model passes/s at best. A 15x per-path speedup on voice done and TTS is at or beyond that memory-bandwidth limit on this GPU (for example 32 voice frames read at least 173.5 ms plus prefill before any vocoder or attention time). The 4-workload aggregate crosses 15x because the image paths are 22x to 26x, not because voice or TTS reached 15x.
- Thermals sampled every 2 s: CPU baseline max system sensor 76.0 C, max GPU 51 C; GPU sweep max system sensor 79.0 C, max GPU 57 C.

Raw files: `/home/botbox/Code/models/bench/bench-*.json`, `server-*.log`, `temps-*.log`, and `README.md` in the bench directory.

## Local model evaluation: Qwen3-VL-4B-Instruct (2026-12-19)

Date: 2026-12-19, same laptop, `performance` profile. This is the evaluation that replaced LFM3-Omni-2B as the opt-in local model. Runtime: llama.cpp b13418 CUDA. Model files:

- `/home/botbox/Code/models/Qwen3-VL-4B-Instruct-GGUF/Qwen3VL-4B-Instruct-Q4_K_M.gguf` (2,497,281,664 bytes)
- `/home/botbox/Code/models/Qwen3-VL-4B-Instruct-GGUF/mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf` (453,974,304 bytes)

Same 57-run synthetic suite as the head-to-head below. Unless noted, the local config used 1024 px input with `--image-min-tokens 1024 --image-max-tokens 1024` and `-c 2304 -ngl 99`.

| Configuration | Overall | Clicks | Plan tasks | Median latency | p95 latency | Median click center error |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Published Gemini Live baseline | 93.0% (53/57) | 100% (39/39) | 77.8% (14/18) | 1236 ms | 1570 ms | 2 px |
| Published local LFM3 1024 baseline | 78.9% (45/57) | 100% (39/39) | 33.3% (6/18) | 477 ms | 841 ms | 130.6 px |
| Qwen3-VL-4B 1024, original schema | 70.2% (40/57) | 79.5% (31/39) | 50% (9/18) | 2013 ms | 2915 ms | 8.8 px |
| Qwen3-VL-4B 1024, coordinate-required schema | **94.7% (54/57)** | **100% (39/39)** | **83.3% (15/18)** | **1908 ms** | **2689 ms** | **7.7 px** |
| Local LFM3 1024, same coordinate-required schema | 71.9% (41/57) | 97.4% (38/39) | 16.7% (3/18) | 474 ms | 799 ms | 130.6 px |
| GUI-Owl-1.5-4B 1024, original schema (rejected) | 45.6% (26/57) | 51.3% (20/39) | 33.3% (6/18) | 1619 ms | 1981 ms | 5.4 px |

The original harness schema allowed action objects with only `type` required. Qwen3-VL-4B often answered label-backed clicks such as `{"type":"click","x":222,"text":"Open File"}` without `y`, which the evaluator rejected. The coordinate-required schema uses per-action `oneOf` variants with `required: ["type","x","y"]` for `click`, `double_click`, `right_click`, and `move`, and explicit required fields for `drag`, `scroll`, `type`, `press`, and `wait`. It does not loosen the benchmark: LFM3 scored lower under the same schema (71.9%).

Qwen3-VL-4B with the original schema and no minimum image tokens scored 64.9% (37/57); adding `--image-min-tokens 1024` raised that to 70.2%. It still lost to the published LFM3 78.9% on that schema, so the schema and model are installed together.

Runtime and fit:

- 1024 px, `-c 2304`: 3548 MiB VRAM. About 925 prompt tokens/s and 50 generated tokens/s; median 1908 ms per benchmark step (about 1112 ms prompt eval and 772 ms generation).
- Real Electron app prompt plus tool schema, `-c 3584 --image-min-tokens 1024 --image-max-tokens 1024 -ctk q8_0 -ctv q8_0 -fa on`: 3488 MiB VRAM and about 2.5 to 3.9 s per model step in the real-app runs.
- Full 1920x1080 vision, `-c 3584 --image-min-tokens 1024 --image-max-tokens 2116 -ctk q8_0 -ctv q8_0 -fa on`: 3654 MiB VRAM and about 3.8 s per step in a one-task probe; 1024 px is the practical live config.

Qwen3-VL-4B failed only `draw-rectangle` (0/3); its drag began at the rectangle tool icon instead of inside the canvas. It passed every other task. The model is about 4x slower per step than LFM3 and requires the `performance` power profile; under `power-saver` the GPU memory clock stayed at 810 MHz and measured throughput dropped about 7x.

### Real Electron app check (2026-12-19)

Same real-app method as the 2026-12-18 section below, using Qwen3-VL-4B with the coordinate-required `act` schema plus an `open` action at 1024 px vision.

| Task | Result |
| --- | --- |
| open brave | PASS, 18.3 s; Brave launched; 3 model steps (open, wait, final reply noting Brave was not yet visible) |
| open youtube and play a video (clean) | FAIL, 33.5 s; opened youtube.com in Firefox, then a click was interrupted by pointer-move arbitration and the model repeated the same click/type/Return batch until the 6-step cap |

The local backend still exposes only `act` (no `apps`, `find`, `show_numbers`, `check`, or `system`); `act` can now `open`/launch apps or URLs. Keep Gemini Live as the default for unattended real desktop work.

Raw files: `LOCAL-MODEL-EVAL-2026-12-19.md`, `compare-live-v2.mjs`, `compare-qwen3vl4b-1024-v2.json`, `compare-lfm3-1024-v2.json`, `compare-qwen3vl4b-1024-t1024.json`, `compare-qwen3vl4b-1024.json`, `compare-guiowl4b-1024.json`, and `compare-summary-candidates.txt` in the bench directory.

## Head-to-head vs Gemini Live on synthetic screens (2026-12-18, previous local model)

Date: 2026-12-18, same laptop, `performance` profile on battery. 19 deterministic tasks on 14 synthetic 1920x1080 desktop screenshots: 13 single-target click tasks (settings buttons, menu items, radio options, numbered plan cards, toolbar, confirm dialog, WhatsApp search, video play) and 6 multi-step plan tasks (search the web, open YouTube, draw a rectangle in Excalidraw, scroll down, switch to next tab, zoom in).

Each configuration ran 3 trials per task: 57 measured runs (39 click runs, 18 plan runs) plus one uncounted warmup. Both models received the same shared `act({actions:[...]})` schema with 0 to 1000 full-screen coordinates. Gemini Live used `gemini-4-live`, temperature 0, a fresh WebSocket per task, and a 1500 ms frame ingest wait (800 ms produced stale-frame false failures). Gemini latency is text-send to `toolCall` and excludes the 1500 ms frame wait, so it is optimistic for Gemini. Local latency includes screenshot prefill and generation. Local configurations used the CUDA LFM3 requant server above at temperature 0.

| Configuration | Input | Overall | Click tasks | Plan tasks | Median latency | p95 latency | Median click center error |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gemini Live `gemini-4-live` | 1920x1080 screenshot | 93.0% (53/57) | 100% (39/39) | 77.8% (14/18) | 1236 ms | 1570 ms | 2 px |
| Local LFM3 full | 1920x1080 screenshot | 73.7% (42/57) | 92.3% (36/39) | 33.3% (6/18) | 1280 ms | 1737 ms | 160.8 px |
| Local LFM3 1024 | 1024x576 downscaled | 78.9% (45/57) | 100% (39/39) | 33.3% (6/18) | 477 ms | 841 ms | 130.6 px |
| Local fast lane | command text only | 18/18 parser cases | n/a | n/a | 1.534 us per parse | n/a | exact numeric action |

Per-task failures:

- Gemini Live: `search-solar` 0/3 (omits the focus click or emits a malformed first type action), `draw-rectangle` 2/3 (missing drag end y2). All other 17 tasks 3/3.
- Local full: `delete` 0/3 (systematically lands about 19 px left of the Delete box), `search-solar` 0/3, `draw-rectangle` 0/3, `next-tab` 0/3, `zoom-in` 0/3. Passes all other click tasks, `open-youtube`, and `scroll-down`.
- Local 1024: no click failures. Fails the same plan tasks: `search-solar`, `draw-rectangle`, `next-tab`, `zoom-in` (0/3 each). Passes `open-youtube` and `scroll-down`.

Reading the table:

- Local 1024 is about 2.6x faster at the median than Gemini Live and 1.9x faster at p95, and matched Gemini on large synthetic click targets. Its 130 px median center error is still too large for dense real UIs, and it is much worse on multi-step plans.
- Local full is neither faster nor more accurate overall on this hardware.
- Gemini Live is the stronger screen-understanding model and the better default for real work.

Fast lane caveat: `lane-bench.json` is an older 18-case run with mean 1.534 us per parse (about 650,000 parses/s). It predates the expanded local lane. Commands listed there as negative controls for the old fast lane, including `open Chrome`, `type hello world`, `scroll left`, and `press ctrl+t`, now parse locally. Treat 18/18 as coverage of that historical case list, not as the current negative-control set; re-run the lane benchmark before citing current coverage counts.

Caveats: synthetic clean UIs with large controls, text commands rather than voice or ASR, and a shared structured tool schema. The earlier flat/lines tool variants probed before the main run gave inconsistent accuracy; the shared schema isolates vision and planning rather than tool-grammar compliance. The local model was locally requantized Q4_0, not the incomplete official Q4_0 download. Thermals during this sweep: max system sensor 81.0 C, max GPU 68 C. Raw files: `compare-summary.txt`, `compare-summary.json`, `compare-gemini.json`, `compare-local-full.json`, `compare-local-1024.json`, `compare-live.mjs`, `lane-bench.mjs`, `lane-bench.json`, `screens.json`, `gen-screens.py` in the bench directory.

## Real Opendive Electron app test (2026-12-18, previous local model)

Date: 2026-12-18, same laptop. The real Electron app was driven on GNOME Wayland with real XDG portal capture and input, a temporary config, and typed commands injected through `OPENDIVE_LIVE_TEST_TEXT` about 1200 ms after `[live] ready`. This exercises the live screen loop, tool calls, safety gates, and portal input, but not microphones or ASR. `OPENDIVE_CONFIRM=0` disabled the per-action approval island for unattended runs; the control-bar skip guard, duplicate suppression, parser, done-claim verification, and other gates stayed active. Brave, Firefox, and the Proton VPN window were closed and live history was cleared before each case. Qwen3-VL-4B real-app results are in the 2026-12-19 section above.

Starting state: OpenCode terminal visible, with the Opendive app icon added to the dock. Success was checked externally: Brave or Firefox process launch for "open brave"; a loaded video page plus an active PulseAudio sink input and Brave title containing "Audio playing" for YouTube. One clean run per case.

| Task | Gemini Live | Local LFM3 (640 px default) | Local LFM3 (1024 px tuned) |
| --- | --- | --- | --- |
| open brave | PASS, Brave running, final reply 18.56 s, 6 tool calls (`apps` x1, `act` x5) | FAIL, 4.27 s; clicked its own bar area, two clicks skipped, one duplicate suppressed, then asked the user | FAIL (false success), 1.80 s; clicked 0 0, misread terminal text, claimed complete |
| open youtube and play a video (clean) | PASS, video audio playing, 38.35 s, 12 tool calls (`apps` x1, `act` x10, `check` x1) | FAIL, 0.58 s; refused with no tool calls | FAIL, 0.71 s; refused with no tool calls |
| open youtube and play a video (Brave already open) | PASS, video audio playing, 18.87 s, 4 tool calls (`act` x3, `check` x1) | not run | FAIL, 0.80 s; called the open Brave window "Firefox" and refused |

Observed latency and behavior:

- Local model time per step was about 0.39 to 1.10 s. Total model generation was about 3.05 s for the 640 px open-brave failure and 1.09 s for the 1024 px failure, so the local lane is fast per step but did not complete the work.
- Gemini waits between tool calls were typically 2 to 4 s, while individual tool call to result took about 0.5 to 1.0 s. Brave launched at 12.95 s in the clean open-brave run and at 15.91 s in the clean YouTube run.
- The local live backend exposes only `act`, without `apps`, `find`, `show_numbers`, or `check`, and without a direct app launch action. The local model neither planned an app launch for an unopened app nor verified its own clicks; at 1024 px it accepted a no-op click at 0 0 as success. Opendive's `press` action also rejects a modifier-only `Super_L` chord.
- Gemini completed both tasks on the real desktop, including YouTube playback, though it is slower and uses more tool calls. An exploratory run clicked Firefox before recovering; the clean run did not. One exploratory Gemini run emitted malformed line syntax (`click x:18 y:406`), which Opendive rejected.

Takeaway: keep Gemini Live as the default for unattended real desktop work. Local 1024 remains useful for fast simple clicks in the synthetic benchmark, but it failed every real-app task here. Full timelines, failure analysis, recommendations, screenshots, and logs are in `REAL-APP-GEMINI-VS-LOCAL.md` in the bench directory.

## Unit test suite

`npm test` builds TypeScript, copies renderer assets, and runs seventeen Node test runner suites:

```bash
npm test
```

Suites cover core parsing and policy, session loop with action batching, early completion and adaptive settle, AT-SPI coordinate review cache, frame diff, live line grammar, renderer syntax, model gateway/schema/prompts including image downscaling and thinking controls, voice capture/VAD/ASR/audio gate, optional GigaAM v4 transport validation and setup checks, AT-SPI targeting and the Python `--serve` mock, the persistent AT-SPI bridge protocol, live local command decisions expanded shortcut/workflow parsing, the Phase 2 approval preview, semantic risk, typed deciders, done verifier, check facts, streaming planner dispatch, stale-plan detection, plus the Phase 3 safeStorage key vault migration and fallback, secret scrubbing, log scrubbing, sanitized child environment, onboarding checks and first-run decisions, offline demo policy, Codex detection, provider preset validation, and release checksum generation and verification. Newer suites cover control-mode parsing and the mode matrix, element ref extraction and verification, grid/screen/stream/frame mapping and stale target patches, the double-Esc kill switch and input arbiter, local model inventory and VRAM fit estimates, planner/decider lane routing, system tool validation, risk, confirmation, mode gating and workflow orchestration, and the local live lane.

Measured in this workspace on 2026-12-19 with `npm test`:

- `tests 177`, `pass 177`, `fail 0`, `cancelled 0`, `skipped 0`
- Node test runner `duration_ms` 5252.83128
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

- Provider numbers above cover only the configurations and dates listed. Local latency, synthetic accuracy, and the single-run real-app results are not guarantees for other hardware, models, or tasks.
- No macOS or Windows benchmark is included; those native paths remain experimental.
- No token-cost estimate is included.
- Earlier notes in [CHANGELOG.md](../CHANGELOG.md) and [README.md](../README.md) describe local validation on the development laptop (for example Whisper warm transcription times and Gemini Live handshake checks). Those are historical notes from that machine, not results produced by `scripts/bench-smoke.mjs`.
