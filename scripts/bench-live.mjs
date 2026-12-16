#!/usr/bin/env node
/**
 * Opendive live latency benchmark harness.
 *
 * Dependency-free Node ESM. It does two independent jobs:
 *
 *   1. Microbenchmark local hot paths (parseLocalCommand, frameDiff,
 *      assessRisk, parseLiveLine) and write one JSONL record per case.
 *   2. Parse app logs for `[live] latency speech->call Nms` and
 *      `[live] latency call->result Nms`, then report count, p50 and p95.
 *
 * Micro results are local CPU timings only. Log results are whatever the app
 * actually printed on the machine that produced the log. `--simulate` emits
 * clearly marked synthetic numbers for CI smoke tests; never cite them as
 * measurements.
 *
 * Usage:
 *   npm run build
 *   node scripts/bench-live.mjs
 *   node scripts/bench-live.mjs --log ~/.local/state/opendive/app.log
 *   node scripts/bench-live.mjs --simulate
 *   node scripts/bench-live.mjs --out /tmp/opendive-bench --iterations 20000
 *   node scripts/bench-live.mjs --tasks
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  console.log(`Usage: node scripts/bench-live.mjs [options]

Options:
  --log <path>        Parse app logs for live latency lines.
  --out <dir>         Directory for raw JSONL output (default: results).
  --iterations <n>    Microbenchmark iterations per case (default: 20000).
  --simulate          Run a CI smoke with synthetic latency values.
  --tasks             Print the fixed benchmark task list and exit.
  --help              Show this message.
`);
}

function parseArgs(argv) {
  const options = { log: "", out: "results", iterations: 20000, simulate: false, tasks: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--simulate") {
      options.simulate = true;
    } else if (arg === "--tasks") {
      options.tasks = true;
    } else if (arg === "--log") {
      options.log = argv[++i] || "";
    } else if (arg.startsWith("--log=")) {
      options.log = arg.slice("--log=".length);
    } else if (arg === "--out") {
      options.out = argv[++i] || "results";
    } else if (arg.startsWith("--out=")) {
      options.out = arg.slice("--out=".length);
    } else if (arg === "--iterations") {
      options.iterations = Number(argv[++i]);
    } else if (arg.startsWith("--iterations=")) {
      options.iterations = Number(arg.slice("--iterations=".length));
    } else {
      console.error(`Unknown argument: ${arg}`);
      usage();
      process.exit(2);
    }
  }
  if (!Number.isFinite(options.iterations) || options.iterations < 100) options.iterations = 20000;
  options.iterations = Math.min(1_000_000, Math.round(options.iterations));
  if (options.simulate) options.iterations = Math.min(options.iterations, 2000);
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  usage();
  process.exit(0);
}
if (options.tasks) {
  const tasks = JSON.parse(readFileSync(resolve(root, "scripts/bench-tasks.json"), "utf8"));
  console.log("| ID | Category | Phrase | Success criteria |");
  console.log("| --- | --- | --- | --- |");
  for (const task of tasks.tasks) {
    console.log(`| ${task.id} | ${task.category} | ${task.phrase} | ${task.success} |`);
  }
  process.exit(0);
}

function distUrl(rel) {
  const file = resolve(root, "dist", rel);
  if (!existsSync(file)) {
    console.error(`Missing ${file}. Run "npm run build" first.`);
    process.exit(1);
  }
  return pathToFileURL(file).href;
}

const { parseLocalCommand, assessRisk } = await import(distUrl("src/core/policy.js"));
const { parseLiveLine } = await import(distUrl("src/core/liveCommands.js"));
const { diffGray, roiDiff } = await import(distUrl("src/core/frameDiff.js"));

const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}${options.simulate ? "-simulated" : ""}`;
function expandHome(value) {
  if (value === "~") return process.env.HOME || value;
  if (value.startsWith("~/")) return resolve(process.env.HOME || "", value.slice(2));
  return value;
}
const outDir = resolve(process.cwd(), expandHome(options.out));
mkdirSync(outDir, { recursive: true });
const outFile = resolve(outDir, `bench-live-${runId}.jsonl`);
const records = [];
const startedAt = performance.now();

function record(entry) {
  records.push({ run: runId, ts: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`, ...entry });
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function latencyStats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    min: sorted.length ? sorted[0] : null,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted.length ? sorted[sorted.length - 1] : null,
    mean: sorted.length ? Number((sorted.reduce((sum, v) => sum + v, 0) / sorted.length).toFixed(1)) : null,
  };
}

function bench(label, fn, iterations, warmup = 200) {
  for (let i = 0; i < warmup; i += 1) fn(i);
  const started = performance.now();
  for (let i = 0; i < iterations; i += 1) fn(i);
  const totalMs = performance.now() - started;
  return {
    label,
    iterations,
    totalMs: Number(totalMs.toFixed(3)),
    meanMs: Number((totalMs / iterations).toFixed(6)),
    opsPerSec: Math.round(iterations / (totalMs / 1000)),
  };
}

// ---------------------------------------------------------------------------
// Local microbenchmarks
// ---------------------------------------------------------------------------

const localInputs = ["scroll down", "scroll up 3", "next tab", "zoom in", "open chrome"];
const liveInputs = [
  "click box 100 200 300 400",
  "click 500 500 left",
  "scroll 500 500 0 -300",
  'type "hello from opendive"',
  "press ctrl+l",
  "wait 250",
];
const riskActions = [
  { type: "key", keys: ["ctrl", "w"] },
  { type: "type", text: "rm -rf /" },
  { type: "click", target: "Save", x: 10, y: 20 },
];

for (const input of localInputs) {
  if (!parseLocalCommand(input)) {
    console.error(`parseLocalCommand regression: expected a match for ${JSON.stringify(input)}`);
    process.exit(1);
  }
}
for (const input of liveInputs) {
  if (!parseLiveLine(input)) {
    console.error(`parseLiveLine regression: expected a match for ${JSON.stringify(input)}`);
    process.exit(1);
  }
}

const width = 160;
const height = 90;
const base = new Uint8Array(width * height).fill(40);
const changed = new Uint8Array(base);
for (let y = 20; y < 50; y += 1) {
  for (let x = 40; x < 100; x += 1) changed[y * width + x] = 220;
}
if (diffGray(base, base, width, height).changed || !diffGray(base, changed, width, height).changed) {
  console.error("diffGray regression: frame diff must detect a real screen change");
  process.exit(1);
}
if (roiDiff(base, base, width, height, 440, 390).changed || !roiDiff(base, changed, width, height, 440, 390).changed) {
  console.error("roiDiff regression: ROI diff must detect a change inside the target region");
  process.exit(1);
}

const microResults = [
  bench("parseLocalCommand", (i) => parseLocalCommand(localInputs[i % localInputs.length]), options.iterations),
  bench("parseLiveLine", (i) => parseLiveLine(liveInputs[i % liveInputs.length]), options.iterations),
  bench("assessRisk", (i) => assessRisk(riskActions[i % riskActions.length], "delete the draft", []), options.iterations),
  bench("diffGray (160x90)", () => diffGray(base, changed, width, height), Math.max(100, Math.floor(options.iterations / 4))),
  bench("roiDiff (160x90)", () => roiDiff(base, changed, width, height, 440, 390), Math.max(100, Math.floor(options.iterations / 4))),
];

for (const result of microResults) {
  record({ kind: "micro", benchmark: result.label, ...result, simulated: options.simulate });
}

// ---------------------------------------------------------------------------
// App log parsing
// ---------------------------------------------------------------------------

const SPEECH_RE = /\[live\] latency speech->call (\d+)ms(?:\s+\(([^)]+)\))?/;
const RESULT_RE = /\[live\] latency call->result (\d+)ms(?:\s+\(([^)]+)\))?/;

function parseLog(text, simulated = false) {
  const speech = [];
  const result = [];
  const lines = String(text || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const speechMatch = SPEECH_RE.exec(line);
    if (speechMatch) {
      const ms = Number(speechMatch[1]);
      if (Number.isFinite(ms)) {
        speech.push(ms);
        record({ kind: "latency", metric: "speech->call", ms, tool: speechMatch[2] || null, line: i + 1, simulated });
      }
    }
    const resultMatch = RESULT_RE.exec(line);
    if (resultMatch) {
      const ms = Number(resultMatch[1]);
      if (Number.isFinite(ms)) {
        result.push(ms);
        record({ kind: "latency", metric: "call->result", ms, tool: resultMatch[2] || null, line: i + 1, simulated });
      }
    }
  }
  return { speech: latencyStats(speech), result: latencyStats(result) };
}

let latency = { speech: latencyStats([]), result: latencyStats([]) };
let latencySource = "none";

if (options.simulate) {
  // Deterministic synthetic values. CI only. These are not provider numbers.
  const simulatedSpeech = [720, 810, 900, 980, 1120, 1260, 1340, 1180, 940, 1520];
  const simulatedResult = [160, 210, 190, 240, 300, 220, 260, 280, 230, 340];
  for (const ms of simulatedSpeech) record({ kind: "latency", metric: "speech->call", ms, tool: "simulate", line: null, simulated: true });
  for (const ms of simulatedResult) record({ kind: "latency", metric: "call->result", ms, tool: "simulate", line: null, simulated: true });
  latency = { speech: latencyStats(simulatedSpeech), result: latencyStats(simulatedResult) };
  latencySource = "simulated";
} else if (options.log) {
  const logPath = resolve(process.cwd(), expandHome(options.log));
  let text = "";
  try {
    text = readFileSync(logPath, "utf8");
  } catch (err) {
    console.error(`Could not read log ${logPath}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  latency = parseLog(text);
  latencySource = logPath;
}

const elapsedMs = Number((performance.now() - startedAt).toFixed(1));
record({ kind: "summary", elapsedMs, log: options.log || null, simulated: options.simulate });
writeFileSync(outFile, records.map((entry) => JSON.stringify(entry)).join("\n") + "\n");

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

console.log(`Node ${process.version}, ${process.platform}-${process.arch}`);
console.log(`Raw JSONL: ${outFile}`);
if (options.simulate) {
  console.log("Mode: SIMULATED (synthetic latencies for CI; not a measurement)");
} else if (latencySource !== "none") {
  console.log(`Latency source: ${latencySource}`);
} else {
  console.log("Latency source: none (pass --log <path> to parse app logs)");
}
console.log("");

console.log("| Micro benchmark | Iterations | Mean ms/call | Calls/sec |");
console.log("| --- | ---: | ---: | ---: |");
for (const result of microResults) {
  console.log(`| ${result.label} | ${result.iterations} | ${result.meanMs} | ${result.opsPerSec} |`);
}
console.log("");

console.log("| Latency metric | Count | p50 ms | p95 ms | Min | Max |");
console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
for (const [label, stat] of [
  ["speech->call", latency.speech],
  ["call->result", latency.result],
]) {
  console.log(`| ${label} | ${stat.count} | ${stat.p50 ?? "-"} | ${stat.p95 ?? "-"} | ${stat.min ?? "-"} | ${stat.max ?? "-"} |`);
}
console.log("");
if (!options.simulate && latency.speech.count + latency.result.count === 0) {
  console.log('No `[live] latency speech->call` or `call->result` lines found. Start the app with OPENDIVE_DEBUG=1 and use a live session, then pass its log with --log.');
}
console.log(`Total harness time: ${elapsedMs} ms`);
