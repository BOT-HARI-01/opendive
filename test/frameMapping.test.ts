import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boxCenter,
  decideFrameGate,
  gridToScreen,
  gridToStreamPixels,
  mapActionToScreen,
  screenToGrid,
  verifyTargetPatches,
  type GrayImage,
  type ScreenGeometryLike,
} from "../src/core/frameMapping";

const geom: ScreenGeometryLike = { width: 1920, height: 1080, offsetX: 0, offsetY: 0 };

function gray(width: number, height: number, fill = 0): GrayImage {
  return { data: new Uint8Array(width * height).fill(fill), width, height };
}

test("frame mapping: grid, screen, stream, and box conversions", () => {
  assert.deepEqual(gridToScreen(500, 500, geom), { x: 960, y: 540 });
  assert.deepEqual(gridToScreen(0, 1000, geom), { x: 0, y: 1080 });
  assert.deepEqual(gridToScreen(1200, -50, geom), { x: 1920, y: 0 });

  const offset: ScreenGeometryLike = { width: 1000, height: 500, offsetX: 100, offsetY: 50 };
  assert.deepEqual(gridToScreen(250, 500, offset), { x: 350, y: 300 });
  const back = screenToGrid(350, 300, offset);
  assert.ok(Math.abs(back.x - 250) < 0.001);
  assert.ok(Math.abs(back.y - 500) < 0.001);
  assert.deepEqual(screenToGrid(-500, 5000, offset), { x: 0, y: 1000 });

  assert.deepEqual(gridToStreamPixels(500, 500, 1280, 720), { x: 640, y: 360 });

  assert.deepEqual(boxCenter([100, 400, 300, 200]), { x: 200, y: 300 });
  assert.deepEqual(boxCenter([-100, 0, 500, 1500]), { x: 200, y: 750 });
  assert.equal(boxCenter([1, 2, 3]), null);
  assert.equal(boxCenter(null as unknown as number[]), null);
  assert.equal(boxCenter([NaN, 1, 2, 3]), null);
});

test("frame mapping: mapActionToScreen converts every coordinate pair", () => {
  const mapped = mapActionToScreen(
    { type: "drag", from_x: 500, from_y: 500, to_x: 250, to_y: 750, text: "keep" },
    geom,
  );
  assert.deepEqual(mapped, {
    type: "drag",
    from_x: 960,
    from_y: 540,
    to_x: 480,
    to_y: 810,
    text: "keep",
  });
  const partial = mapActionToScreen({ type: "click", x: 500 }, geom);
  assert.deepEqual(partial, { type: "click", x: 500 });
});

test("frame gate: pacing, idle gap, keepalive, and inactive states", () => {
  const base = {
    changed: true,
    ready: true,
    now: 10_000,
    lastSentAt: 0,
    active: true,
    maxFps: 2,
    idleGapMs: 3000,
    keepaliveMs: 60_000,
  };
  assert.equal(decideFrameGate({ ...base, ready: false }).action, "skip");
  assert.equal(decideFrameGate(base).action, "send");

  // Active changed frame inside the 500 ms provider cap waits.
  const paced = decideFrameGate({ ...base, lastSentAt: 9_800 });
  assert.equal(paced.action, "wait");
  assert.equal(paced.waitMs, 300);
  assert.equal(decideFrameGate({ ...base, lastSentAt: 9_400 }).action, "send");

  // Quiet screen uses the slower idle gap.
  const idlePaced = decideFrameGate({ ...base, active: false, lastSentAt: 8_000 });
  assert.equal(idlePaced.action, "wait");
  assert.equal(idlePaced.waitMs, 1000);
  assert.equal(decideFrameGate({ ...base, active: false, lastSentAt: 6_000 }).action, "send");

  // Unchanged screen skips except when the keepalive is due.
  assert.equal(decideFrameGate({ ...base, changed: false, lastSentAt: 9_500 }).action, "skip");
  const keepalive = decideFrameGate({ ...base, changed: false, lastSentAt: 9_000, now: 70_000 });
  assert.equal(keepalive.action, "keepalive");
  assert.equal(decideFrameGate({ ...base, changed: false, lastSentAt: 0 }).action, "skip");
  assert.equal(decideFrameGate({ ...base, changed: false, lastSentAt: 1_000, keepaliveMs: 0 }).action, "skip");
});

test("frame mapping: stale target patch verification", () => {
  const reference = gray(160, 90, 60);
  const same = gray(160, 90, 60);
  // Targets are normalized 0..1000 grid coordinates.
  assert.deepEqual(verifyTargetPatches(reference, same, [{ x: 500, y: 500 }]), { stale: false });
  assert.equal(verifyTargetPatches(reference, same, []).stale, false);
  assert.equal(verifyTargetPatches(null, same, [{ x: 500, y: 500 }]).stale, false);
  assert.equal(verifyTargetPatches(reference, gray(80, 45), [{ x: 500, y: 500 }]).stale, false);

  const changed = gray(160, 90, 60);
  for (let y = 35; y < 55; y += 1) {
    for (let x = 70; x < 90; x += 1) changed.data[y * 160 + x] = 240;
  }
  const result = verifyTargetPatches(reference, changed, [{ x: 500, y: 500 }], 18);
  assert.equal(result.stale, true);
  assert.equal(result.nx, 500);
  assert.equal(result.ny, 500);
  // A target far from the changed region is still clean.
  assert.equal(verifyTargetPatches(reference, changed, [{ x: 50, y: 900 }], 12).stale, false);
});
