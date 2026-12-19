/**
 * Element reference verification for accessibility targets. Tokens are the
 * control identity; a fresh lookup must still resolve to the same window,
 * control, process (when supplied), name (when supplied), and geometry within
 * the allowed tolerance before an action is dispatched.
 */
import type { Action } from "../types";

export interface ElementRef {
  window?: string;
  control?: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  pid?: number;
  startTime?: number;
}

export interface ElementRefOptions {
  /** Allowed rectangle drift in pixels (default 1). */
  rectTolerancePx?: number;
  /** Require both tokens to be present in the fresh match (default false). */
  requireFreshTokens?: boolean;
  /** Compare control names case-insensitively after trimming (default true). */
  matchName?: boolean;
}

export interface ElementRefResult {
  ok: boolean;
  error?: string;
  window?: string;
  control?: string;
}

function cleanToken(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanName(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Extract verification fields from a model action. */
export function extractElementRef(action: Action): ElementRef {
  return {
    window: cleanToken(action.window),
    control: cleanToken(action.control),
    name: cleanName(action.target),
    x: finite(action.x) ? action.x : undefined,
    y: finite(action.y) ? action.y : undefined,
  };
}

/**
 * Verify a pinned element reference against a fresh lookup. Missing fresh
 * tokens are tolerated unless `requireFreshTokens` is set, but when a fresh
 * token is present it must match the pinned one.
 */
export function verifyElementRef(
  pinned: ElementRef,
  fresh: ElementRef,
  opts: ElementRefOptions = {},
): ElementRefResult {
  const tolerance = Math.max(0, opts.rectTolerancePx ?? 1);
  const pinnedWindow = cleanToken(pinned.window);
  const pinnedControl = cleanToken(pinned.control);
  const freshWindow = cleanToken(fresh.window);
  const freshControl = cleanToken(fresh.control);

  if (pinnedWindow && freshWindow && pinnedWindow !== freshWindow) {
    return { ok: false, error: "active window changed" };
  }
  if (pinnedControl && freshControl && pinnedControl !== freshControl) {
    return { ok: false, error: "control changed since it was located" };
  }
  if (opts.requireFreshTokens) {
    if (pinnedWindow && !freshWindow) return { ok: false, error: "window token missing from fresh lookup" };
    if (pinnedControl && !freshControl) return { ok: false, error: "control token missing from fresh lookup" };
  }

  if (finite(pinned.pid) && finite(fresh.pid) && Math.round(pinned.pid) !== Math.round(fresh.pid)) {
    return { ok: false, error: "owning process changed" };
  }
  if (finite(pinned.startTime) && finite(fresh.startTime) && pinned.startTime !== fresh.startTime) {
    return { ok: false, error: "owning process was replaced" };
  }

  const pinnedName = cleanName(pinned.name);
  const freshName = cleanName(fresh.name);
  if (opts.matchName !== false && pinnedName && freshName) {
    if (pinnedName.toLowerCase() !== freshName.toLowerCase()) {
      return { ok: false, error: "control name changed since it was located" };
    }
  }

  if (finite(pinned.x) && finite(fresh.x) && Math.abs(pinned.x - fresh.x) > tolerance) {
    return { ok: false, error: "control moved since it was located" };
  }
  if (finite(pinned.y) && finite(fresh.y) && Math.abs(pinned.y - fresh.y) > tolerance) {
    return { ok: false, error: "control moved since it was located" };
  }
  if (finite(pinned.width) && finite(fresh.width) && Math.abs(pinned.width - fresh.width) > tolerance) {
    return { ok: false, error: "control resized since it was located" };
  }
  if (finite(pinned.height) && finite(fresh.height) && Math.abs(pinned.height - fresh.height) > tolerance) {
    return { ok: false, error: "control resized since it was located" };
  }

  return {
    ok: true,
    window: freshWindow || pinnedWindow,
    control: freshControl || pinnedControl,
  };
}

/** Build an ElementRef from a fresh AT-SPI match shape. */
export function freshRefFromMatch(match: {
  window?: string;
  control?: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  pid?: number;
  startTime?: number;
}): ElementRef {
  return {
    window: cleanToken(match.window),
    control: cleanToken(match.control),
    name: cleanName(match.name),
    x: finite(match.x) ? match.x : undefined,
    y: finite(match.y) ? match.y : undefined,
    width: finite(match.width) ? match.width : undefined,
    height: finite(match.height) ? match.height : undefined,
    pid: finite(match.pid) ? match.pid : undefined,
    startTime: finite(match.startTime) ? match.startTime : undefined,
  };
}
