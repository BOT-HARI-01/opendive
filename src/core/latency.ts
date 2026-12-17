/**
 * Live-path latency budgets and pacing constants.
 *
 * Cloud model round trips dominate end-to-end voice latency; these values
 * reduce the controllable local overhead after an action (screen settle
 * wait), between batched command lines, and in the frame loop. Launch still
 * uses the longer stable window because a newly opened window paints slowly.
 */
export const LIVE_SETTLE_NORMAL = { minMs: 80, settleMs: 120, timeoutMs: 450 } as const;
export const LIVE_SETTLE_LAUNCH = { minMs: 150, settleMs: 320, timeoutMs: 2800 } as const;

/** Per-command beat after pointer actions and after keyboard actions. */
export const LIVE_POINTER_WAIT_MS = 50;
export const LIVE_KEYBOARD_WAIT_MS = 16;

/** Frames may stream at the provider max fps for this long after an action. */
export const LIVE_ACTIVE_WINDOW_MS = 8000;
/** Quiet-screen keepalive frame gap while idle. */
export const LIVE_IDLE_FRAME_GAP_MS = 2000;

export interface LiveSettleOptions {
  minMs: number;
  settleMs: number;
  timeoutMs: number;
}

export function liveSettleOptions(launchesWindow: boolean): LiveSettleOptions {
  return launchesWindow ? { ...LIVE_SETTLE_LAUNCH } : { ...LIVE_SETTLE_NORMAL };
}

export function liveLineWaitMs(actionType: string): number {
  return actionType === "type" || actionType === "key" || actionType === "launch"
    ? LIVE_KEYBOARD_WAIT_MS
    : LIVE_POINTER_WAIT_MS;
}

/** Legacy planner adaptive-settle profiles (bounded poll and change timeout). */
export interface LegacyAdaptiveSettleProfile {
  timeoutMs: number;
  pollMs: number;
}

export const LEGACY_ADAPTIVE_SETTLE_NORMAL: LegacyAdaptiveSettleProfile = { timeoutMs: 900, pollMs: 25 };
export const LEGACY_ADAPTIVE_SETTLE_LAUNCH: LegacyAdaptiveSettleProfile = { timeoutMs: 2400, pollMs: 25 };
/** Short beat between actions executed from one batched assistant message. */
export const LEGACY_BATCH_BEAT_MS = 20;

export function legacyAdaptiveSettleProfile(actionType: string): LegacyAdaptiveSettleProfile {
  const profile = actionType === "launch" ? LEGACY_ADAPTIVE_SETTLE_LAUNCH : LEGACY_ADAPTIVE_SETTLE_NORMAL;
  return { timeoutMs: profile.timeoutMs, pollMs: profile.pollMs };
}
