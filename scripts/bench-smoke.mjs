#!/usr/bin/env node
/**
 * Reproducible local micro-smoke benchmark for Opendive hot paths.
 *
 * Measures:
 *   1. Instant local command parsing (parseLocalCommand and live line parsing).
 *   2. Frame change detection (diffGray and roiDiff on a 160x90 grayscale thumbnail).
 *
 * These are local CPU timings only. They do not measure provider latency,
 * model round trips, speech recognition, or end-to-end task success.
 *
 * Usage:
 *   npm run build
 *   node scripts/bench-smoke.mjs
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function distUrl(rel) {
  const file = resolve(root, "dist", rel);
  if (!existsSync(file)) {
    console.error(`Missing ${file}. Run "npm run build" first.`);
    process.exit(1);
  }
  return pathToFileURL(file).href;
}

const { parseLocalCommand } = await import(distUrl("src/core/policy.js"));
const { parseLiveLine, parseLiveLines } = await import(distUrl("src/core/liveCommands.js"));
const { diffGray, roiDiff } = await import(distUrl("src/core/frameDiff.js"));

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

const localInputs = [
  "scroll down 5",
  "scroll up 3",
  "type hello from opendive",
  "press ctrl+l",
  "label Ship it",
];
for (const input of localInputs) {
  if (!parseLocalCommand(input)) {
    console.error(`parseLocalCommand regression: expected a match for ${JSON.stringify(input)}`);
    process.exit(1);
  }
}

const liveInputs = [
  "click box 100 200 300 400",
  "click 500 500 left",
  "scroll 500 500 0 -300",
  'type "hello from opendive"',
  "press ctrl+l",
  "wait 250",
  'say "Done"',
];
for (const input of liveInputs) {
  if (!parseLiveLine(input)) {
    console.error(`parseLiveLine regression: expected a match for ${JSON.stringify(input)}`);
    process.exit(1);
  }
}
const batch = parseLiveLines(liveInputs);
if (batch.commands.length !== liveInputs.length || batch.rejected.length !== 0) {
  console.error("parseLiveLines regression: batch did not parse cleanly");
  process.exit(1);
}

// Deterministic 160x90 grayscale thumbnails for frameDiff.
const width = 160;
const height = 90;
const base = new Uint8Array(width * height).fill(40);
const cursorOnly = new Uint8Array(base);
// A moved cursor overlay touches a handful of pixels only (same shape as the test suite).
for (let y = 2; y < 5; y += 1) {
  for (let x = 4; x < 7; x += 1) cursorOnly[y * width + x] = 230;
}
const dialog = new Uint8Array(base);
// A new dialog or tab strip changes a real region.
for (let y = 20; y < 50; y += 1) {
  for (let x = 40; x < 100; x += 1) dialog[y * width + x] = 220;
}
const roiTargetX = 32;
const roiTargetY = 64;
const roiDialog = new Uint8Array(base);
// A replaced control inside the ROI around the normalized target (32, 64).
for (let y = 0; y < 8; y += 1) {
  for (let x = 2; x < 10; x += 1) roiDialog[y * width + x] = 220;
}
if (diffGray(base, cursorOnly, width, height).changed) {
  console.error("diffGray regression: cursor-sized noise must not count as a screen change");
  process.exit(1);
}
if (!diffGray(base, dialog, width, height).changed) {
  console.error("diffGray regression: a real dialog change must be detected");
  process.exit(1);
}
if (roiDiff(base, cursorOnly, width, height, roiTargetX, roiTargetY).changed) {
  console.error("roiDiff regression: a small cursor near the target must not count");
  process.exit(1);
}
if (!roiDiff(base, roiDialog, width, height, roiTargetX, roiTargetY).changed) {
  console.error("roiDiff regression: a replaced control must be detected");
  process.exit(1);
}

const results = [
  bench(
    "parseLocalCommand (mixed local commands)",
    (i) => parseLocalCommand(localInputs[i % localInputs.length]),
    30000,
  ),
  bench(
    "parseLiveLine (mixed live commands)",
    (i) => parseLiveLine(liveInputs[i % liveInputs.length]),
    30000,
  ),
  bench("parseLiveLines (7-line batch)", () => parseLiveLines(liveInputs), 10000),
  bench("diffGray (160x90, cursor-only change)", () => diffGray(base, cursorOnly, width, height), 5000),
  bench("diffGray (160x90, dialog change)", () => diffGray(base, dialog, width, height), 5000),
  bench("roiDiff (160x90, target region)", () => roiDiff(base, roiDialog, width, height, roiTargetX, roiTargetY), 5000),
];

const report = {
  date: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  benchmark: results,
};

console.log(`Node ${report.node}, ${report.platform}, ${report.date}`);
console.log("");
console.log("| Case | Iterations | Mean ms/call | Calls/sec |");
console.log("| --- | ---: | ---: | ---: |");
for (const r of results) {
  console.log(`| ${r.label} | ${r.iterations} | ${r.meanMs} | ${r.opsPerSec} |`);
}
console.log("");
console.log(JSON.stringify(report, null, 2));
