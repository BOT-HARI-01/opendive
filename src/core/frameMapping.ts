/**
 * Normalized 0..1000 grid mapping and change-gated frame pacing.
 *
 * The grid origin is top-left across the full logical desktop. Mapping is kept
 * pure so portal stream offsets, multi-monitor positions, and scaling can be
 * tested without Electron.
 */
import { roiDiff, type FrameDiff } from "./frameDiff";

export interface ScreenGeometryLike {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

export interface PixelPoint {
  x: number;
  y: number;
}

export interface GridPoint {
  x: number;
  y: number;
}

export interface GrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

export function clampGrid(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1000, value));
}

/** Map a normalized 0..1000 grid point to logical desktop coordinates. */
export function gridToScreen(gx: number, gy: number, geom: ScreenGeometryLike): PixelPoint {
  const width = Number.isFinite(geom.width) && geom.width > 0 ? geom.width : 0;
  const height = Number.isFinite(geom.height) && geom.height > 0 ? geom.height : 0;
  const offsetX = Number.isFinite(geom.offsetX) ? geom.offsetX : 0;
  const offsetY = Number.isFinite(geom.offsetY) ? geom.offsetY : 0;
  return {
    x: offsetX + (clampGrid(gx) / 1000) * width,
    y: offsetY + (clampGrid(gy) / 1000) * height,
  };
}

/** Map logical desktop coordinates back to the 0..1000 grid. */
export function screenToGrid(px: number, py: number, geom: ScreenGeometryLike): GridPoint {
  const width = Number.isFinite(geom.width) && geom.width > 0 ? geom.width : 1;
  const height = Number.isFinite(geom.height) && geom.height > 0 ? geom.height : 1;
  const offsetX = Number.isFinite(geom.offsetX) ? geom.offsetX : 0;
  const offsetY = Number.isFinite(geom.offsetY) ? geom.offsetY : 0;
  return {
    x: clampGrid(((px - offsetX) / width) * 1000),
    y: clampGrid(((py - offsetY) / height) * 1000),
  };
}

/** Map a grid point to a captured stream's logical pixel dimensions (no offset). */
export function gridToStreamPixels(gx: number, gy: number, width: number, height: number): PixelPoint {
  return gridToScreen(gx, gy, { width, height, offsetX: 0, offsetY: 0 });
}

/** Center of a 0..1000 grid box as a click point. */
export function boxCenter(box: number[]): GridPoint | null {
  if (!Array.isArray(box) || box.length < 4) return null;
  const [x1, y1, x2, y2] = box.map(Number);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  return { x: clampGrid((left + right) / 2), y: clampGrid((top + bottom) / 2) };
}

/** Map every coordinate pair in an action to logical desktop pixels. */
export function mapActionToScreen<T extends object>(action: T, geom: ScreenGeometryLike): T {
  const out: Record<string, unknown> = { ...(action as Record<string, unknown>) };
  const mapPair = (xKey: string, yKey: string) => {
    const x = out[xKey];
    const y = out[yKey];
    if (typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)) {
      const p = gridToScreen(x, y, geom);
      out[xKey] = p.x;
      out[yKey] = p.y;
    }
  };
  mapPair("x", "y");
  mapPair("from_x", "from_y");
  mapPair("to_x", "to_y");
  return out as T;
}

export type FrameGateAction = "send" | "keepalive" | "wait" | "skip";

export interface FrameGateInput {
  /** True when the newest frame differs meaningfully from the last sent one. */
  changed: boolean;
  ready: boolean;
  now: number;
  /** Timestamp of the last frame sent to the model, 0 when none yet. */
  lastSentAt: number;
  /** True while the user speaks, the agent acts, or a delegate runs. */
  active: boolean;
  maxFps: number;
  /** Minimum gap between changed frames while the screen is quiet. */
  idleGapMs: number;
  /** Send an unchanged keepalive frame after this many ms (0 disables). */
  keepaliveMs: number;
}

export interface FrameGateDecision {
  action: FrameGateAction;
  waitMs: number;
  reason: string;
}

/**
 * Decide what the live frame loop should do right now: send a changed frame
 * (respecting the provider fps cap and idle gap), schedule a wait, send an
 * idle keepalive, or skip an unchanged frame.
 */
export function decideFrameGate(input: FrameGateInput): FrameGateDecision {
  if (!input.ready) return { action: "skip", waitMs: 0, reason: "not-ready" };
  const maxFps = Number.isFinite(input.maxFps) && input.maxFps > 0 ? input.maxFps : 1;
  const minGap = 1000 / maxFps;
  const idleGap = Math.max(minGap, Number.isFinite(input.idleGapMs) ? input.idleGapMs : minGap);
  const elapsed = input.lastSentAt > 0 ? Math.max(0, input.now - input.lastSentAt) : Number.POSITIVE_INFINITY;
  if (input.changed) {
    const gap = input.active ? minGap : Math.max(minGap, idleGap);
    if (Number.isFinite(elapsed) && elapsed < gap) {
      return { action: "wait", waitMs: Math.max(1, Math.ceil(gap - elapsed)), reason: "paced" };
    }
    return { action: "send", waitMs: 0, reason: input.active ? "changed-active" : "changed-idle" };
  }
  if (
    input.keepaliveMs > 0 &&
    input.lastSentAt > 0 &&
    Number.isFinite(elapsed) &&
    elapsed >= input.keepaliveMs
  ) {
    return { action: "keepalive", waitMs: 0, reason: "idle-keepalive" };
  }
  return { action: "skip", waitMs: 0, reason: "unchanged" };
}

export interface TargetPatchResult {
  stale: boolean;
  nx?: number;
  ny?: number;
  diff?: FrameDiff;
}

/**
 * Re-verify that the screen patch around each pointer target is unchanged
 * between the frame the model saw and the frame right before dispatch.
 */
export function verifyTargetPatches(
  reference: GrayImage | null,
  current: GrayImage | null,
  targets: Array<{ x: number; y: number }>,
  radius = 40,
): TargetPatchResult {
  if (
    !reference ||
    !current ||
    reference.width <= 0 ||
    reference.height <= 0 ||
    reference.width !== current.width ||
    reference.height !== current.height ||
    reference.data.length !== current.data.length
  ) {
    return { stale: false };
  }
  for (const target of targets) {
    const diff = roiDiff(
      reference.data,
      current.data,
      current.width,
      current.height,
      target.x,
      target.y,
      radius,
    );
    if (diff.changed) return { stale: true, nx: target.x, ny: target.y, diff };
  }
  return { stale: false };
}
