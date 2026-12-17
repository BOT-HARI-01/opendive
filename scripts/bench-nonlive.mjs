#!/usr/bin/env node
/**
 * Opendive non-live (legacy planner) benchmark harness.
 *
 * Measures the controllable local overhead of the observe/decide/act loop with
 * an in-process mock OpenAI-compatible SSE endpoint and simulated 10-15 fps
 * frame timestamps. No provider key is used and no network call leaves
 * localhost. Wall times are local measurements, not model-predicted latency.
 *
 * Usage:
 *   npm run build
 *   node scripts/bench-nonlive.mjs
 *   node scripts/bench-nonlive.mjs --out /tmp/opendive-bench
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  console.log(`Usage: node scripts/bench-nonlive.mjs [options]

Options:
  --out <dir>   Directory for raw JSONL output (default: results).
  --help        Show this message.
`);
}

function parseArgs(argv) {
  const options = { out: "results" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--out") options.out = argv[++i] || "results";
    else if (arg.startsWith("--out=")) options.out = arg.slice("--out=".length);
    else {
      console.error(`Unknown argument: ${arg}`);
      usage();
      process.exit(2);
    }
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  usage();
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

const { loadConfig } = await import(distUrl("src/config.js"));
const { DeepSeekActor } = await import(distUrl("src/model/deepseek.js"));
const { AgentSession } = await import(distUrl("src/core/session.js"));
const { syntheticFrame } = await import(distUrl("src/core/frames.js"));

let reviewCacheModule = null;
try {
  const cachePath = resolve(root, "dist/src/core/atspiReviewCache.js");
  if (existsSync(cachePath)) reviewCacheModule = await import(pathToFileURL(cachePath).href);
} catch {
  reviewCacheModule = null;
}

const cfg = loadConfig();
const tmp = mkdtempSync(join(os.tmpdir(), "opendive-bench-"));
const framePath = join(tmp, "frame-1920x1080.jpg");
const smallPath = join(tmp, "frame-640x360.jpg");

function makeFrame() {
  try {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=1920x1080",
        "-frames:v",
        "1",
        "-q:v",
        "3",
        framePath,
      ],
      { timeout: 8000 },
    );
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        framePath,
        "-vf",
        "scale=640:-2",
        "-q:v",
        "5",
        smallPath,
      ],
      { timeout: 8000 },
    );
    return {
      full: readFileSync(framePath),
      fullWidth: 1920,
      fullHeight: 1080,
      small: readFileSync(smallPath),
      smallWidth: 640,
      smallHeight: 360,
    };
  } catch {
    const fallback = syntheticFrame(1920, 1080).jpeg;
    return {
      full: fallback,
      fullWidth: 1920,
      fullHeight: 1080,
      small: fallback,
      smallWidth: 1920,
      smallHeight: 1080,
    };
  }
}

const images = makeFrame();

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    min: sorted.length ? sorted[0] : null,
    max: sorted.length ? sorted[sorted.length - 1] : null,
    mean: sorted.length ? Number((sorted.reduce((a, b) => a + b, 0) / sorted.length).toFixed(1)) : null,
  };
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

// ---------------------------------------------------------------------------
// 1. Actor request shape and image payload
// ---------------------------------------------------------------------------

function sseChunk(delta, finish = null) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-bench",
    object: "chat.completion.chunk",
    created: 1797320000,
    model: "deepseek-flash",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

async function startMockGateway() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push(body);
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      res.write(
        sseChunk({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "computer_action", arguments: '{"action":"click","x":500,"y":500}' },
            },
          ],
        }),
      );
      res.write(sseChunk({}, "tool_calls"));
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const addr = server.address();
  return {
    baseURL: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

async function benchActorRequest() {
  const srv = await startMockGateway();
  try {
    const prepareFrame =
      images.smallWidth !== images.fullWidth
        ? (frame) => ({ ...frame, jpeg: images.small, width: images.smallWidth, height: images.smallHeight })
        : undefined;
    const actor = new DeepSeekActor({
      apiKey: "benchmark-local-key",
      baseURL: srv.baseURL,
      model: "deepseek-flash",
      retryBaseMs: 1,
      prepareFrame,
    });
    const frame = {
      id: 1,
      jpeg: images.full,
      width: images.fullWidth,
      height: images.fullHeight,
      capturedAt: Date.now(),
    };
    const started = performance.now();
    const decision = await actor.decide({ task: "click the button", frame, history: [], step: 1 });
    const wallMs = Number((performance.now() - started).toFixed(1));
    const body = srv.requests[0] || {};
    const user = body.messages?.[1]?.content || [];
    const imagePart = user.find?.((part) => part?.type === "image_url");
    const dataUrl = imagePart?.image_url?.url || "";
    const imageBase64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : "";
    const imageBytes = Buffer.from(imageBase64, "base64").length;
    return {
      model: decision.model,
      wallMs,
      fullImageBytes: images.full.length,
      sentImageBytes: imageBytes,
      sentPayloadBytes: JSON.stringify(body).length,
      imageDetail: imagePart?.image_url?.detail ?? null,
      thinking: body.thinking ?? null,
      hasFinishOnSuccessSchema: Boolean(
        body.tools?.[0]?.function?.parameters?.properties?.finish_on_success,
      ),
      actionsReturned: Array.isArray(decision.actions) ? decision.actions.length : 1,
    };
  } finally {
    await srv.close();
  }
}

// ---------------------------------------------------------------------------
// 2. Session loop with simulated frames, executor and AT-SPI review latency
// ---------------------------------------------------------------------------

class SimulatedFrames {
  constructor(jpeg, width, height, fps) {
    this.id = 1;
    this.currentJpeg = jpeg;
    this.otherJpeg = Buffer.from(jpeg);
    if (this.otherJpeg.length > 100) this.otherJpeg[100] = this.otherJpeg[100] ^ 0xff;
    this.frame = { id: this.id, jpeg: jpeg, width, height, capturedAt: Date.now() };
    this.waiters = [];
    const period = Math.max(20, Math.round(1000 / Math.max(1, fps)));
    this.timer = setInterval(() => this.push(), period);
    this.changeTimers = new Set();
  }
  push() {
    this.id += 1;
    this.frame = {
      id: this.id,
      jpeg: this.currentJpeg,
      width: this.frame.width,
      height: this.frame.height,
      capturedAt: Date.now(),
    };
    const remaining = [];
    for (const waiter of this.waiters) {
      if (this.frame.id > waiter.afterId) {
        clearTimeout(waiter.timer);
        waiter.resolve(this.frame);
      } else {
        remaining.push(waiter);
      }
    }
    this.waiters = remaining;
  }
  scheduleChange(delayMs) {
    const timer = setTimeout(() => {
      this.changeTimers.delete(timer);
      this.currentJpeg = this.currentJpeg === this.frame.jpeg ? this.otherJpeg : this.frame.jpeg;
    }, delayMs);
    this.changeTimers.add(timer);
  }
  latest() {
    return this.frame;
  }
  waitForNext(afterId, timeoutMs = 10_000) {
    if (this.frame.id > afterId) return Promise.resolve(this.frame);
    return new Promise((resolveWait) => {
      const waiter = {
        afterId,
        resolve: resolveWait,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          resolveWait(null);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }
  stop() {
    clearInterval(this.timer);
    for (const timer of this.changeTimers) clearTimeout(timer);
    for (const waiter of this.waiters) clearTimeout(waiter.timer);
    this.waiters = [];
  }
}

function makeSimExecutor(frames, record) {
  const exec = (name, extra) => async () => {
    record.actions.push(name);
    frames.scheduleChange(name === "type" ? 25 : 60);
    return { ok: true, ...extra };
  };
  return {
    move: exec("move"),
    click: exec("click"),
    drag: exec("drag"),
    scroll: exec("scroll"),
    type: exec("type"),
    key: exec("key"),
    launch: exec("launch"),
  };
}

class AdaptiveScriptedActor {
  constructor(actions, batched, delayMs) {
    this.name = "scripted-bench";
    this.actions = actions;
    this.batched = batched;
    this.delayMs = delayMs;
    this.calls = 0;
  }
  async decide(req) {
    this.calls += 1;
    if (this.delayMs > 0) await sleep(this.delayMs);
    const done = req.history.length;
    if (done >= this.actions.length) {
      return { action: { type: "done", summary: "Done." }, ttftMs: this.delayMs, totalMs: this.delayMs, model: this.name };
    }
    const rest = this.actions.slice(done);
    const chosen = rest.map((a) => ({ ...a }));
    // Mark the last action as finish_on_success so a session supporting early
    // completion skips a separate done model turn.
    if (chosen.length) chosen[chosen.length - 1].finish_on_success = true;
    return {
      action: chosen[0],
      actions: this.batched ? chosen : undefined,
      ttftMs: this.delayMs,
      totalMs: this.delayMs,
      model: this.name,
    };
  }
}

async function benchSession(label, batched) {
  const actions = [
    { type: "click", x: 500, y: 500 },
    { type: "type", text: "hello" },
    { type: "key", keys: ["enter"] },
  ];
  const frames = new SimulatedFrames(images.full, images.fullWidth, images.fullHeight, cfg.captureFps);
  const record = { actions: [] };
  const executor = makeSimExecutor(frames, record);
  const actor = new AdaptiveScriptedActor(actions, batched, 250);

  let loaderCalls = 0;
  const loader = async () => {
    loaderCalls += 1;
    await sleep(120);
    return [{ box: [400, 400, 600, 600], name: "Button" }];
  };
  let cache = null;
  if (reviewCacheModule?.createCoordinateReviewCache) {
    cache = reviewCacheModule.createCoordinateReviewCache(loader, { ttlMs: 3000, staleMs: 5000 });
  }
  let reviewBlockingMs = 0;
  const coordinateReview = async (action, signal) => {
    const started = performance.now();
    try {
      return cache ? await cache.get(action, signal) : await loader();
    } finally {
      reviewBlockingMs += performance.now() - started;
    }
  };
  const session = new AgentSession({
    actor,
    executor,
    frames,
    confirm: true,
    localCommands: false,
    settleMs: cfg.settleMs,
    coordinateReview,
    prefetchBeforeDecide: cache ? () => void cache.prefetch() : undefined,
    ui: {
      confirm: async () => true,
      done: () => {},
      status: () => {},
    },
  });
  const started = performance.now();
  let result;
  try {
    result = await session.run("click the button, type hello and press enter");
  } finally {
    frames.stop();
  }
  const wallMs = Number((performance.now() - started).toFixed(1));
  return {
    label,
    batched,
    wallMs,
    modelCalls: actor.calls,
    executedActions: record.actions.length,
    reviewLoaderCalls: loaderCalls,
    reviewBlockingMs: Number(reviewBlockingMs.toFixed(1)),
    decision: result.decision,
    steps: result.steps,
    captureFps: cfg.captureFps,
    settleMs: cfg.settleMs,
  };
}

// ---------------------------------------------------------------------------
// Run and report
// ---------------------------------------------------------------------------

const actorResult = await benchActorRequest();
const sequential = await benchSession("sequential", false);
const batched = await benchSession("batched", true);

const runId = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = resolve(process.cwd(), options.out);
mkdirSync(outDir, { recursive: true });
const outFile = resolve(outDir, `bench-nonlive-${runId}.jsonl`);
const records = [
  { kind: "actor.request", ...actorResult },
  { kind: "session", ...sequential },
  { kind: "session", ...batched },
].map((entry) => ({
  run: runId,
  ts: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  ...entry,
}));
writeFileSync(outFile, records.map((entry) => JSON.stringify(entry)).join("\n") + "\n");

console.log(`Node ${process.version}, ${process.platform}-${process.arch}`);
console.log(`Raw JSONL: ${outFile}`);
console.log("");

console.log("| Metric | Value |");
console.log("| --- | ---: |");
console.log(`| Original 1920x1080 JPEG bytes | ${actorResult.fullImageBytes} |`);
console.log(`| Image bytes sent in model request | ${actorResult.sentImageBytes} |`);
console.log(`| Request payload bytes | ${actorResult.sentPayloadBytes} |`);
console.log(`| Image detail hint | ${actorResult.imageDetail ?? "none"} |`);
console.log(`| DeepSeek thinking field | ${JSON.stringify(actorResult.thinking)} |`);
console.log(`| Schema exposes finish_on_success | ${actorResult.hasFinishOnSuccessSchema} |`);
console.log(`| Actions parsed from one tool call batch | ${actorResult.actionsReturned} |`);
console.log("");

console.log("| Session scenario | Wall ms | Model calls | Actions | Review loader calls | Review blocking ms | Decision |");
console.log("| --- | ---: | ---: | ---: | ---: | ---: | --- |");
for (const result of [sequential, batched]) {
  console.log(
    `| ${result.label} | ${result.wallMs} | ${result.modelCalls} | ${result.executedActions} | ${result.reviewLoaderCalls} | ${result.reviewBlockingMs} | ${result.decision} |`,
  );
}
console.log("");
console.log(`Config used: captureFps=${cfg.captureFps}, settleMs=${cfg.settleMs}`);
console.log("Simulated frame change delay: 60 ms (25 ms for type); model think delay: 250 ms; AT-SPI mock loader: 120 ms.");

rmSync(tmp, { recursive: true, force: true });
