/**
 * Emergency stop and user-input interrupt primitives.
 *
 * KillSwitch: press Esc once to arm (with feedback), press Esc again within
 * 1.0 s to stop everything. Non-Esc input clears an armed first press.
 *
 * InputArbiter: distinguishes agent input from user input while an action is
 * running. Any user key/scroll/click interrupts; three pointer moves within
 * 250 ms or a jump away from the expected agent pointer interrupts too.
 */
import type { PixelPoint } from "./frameMapping";

export const KILL_SWITCH_WINDOW_MS = 1000;
export const USER_MOVE_WINDOW_MS = 250;
export const USER_MOVE_LIMIT = 3;
export const USER_POINTER_TOLERANCE_PX = 36;

export interface KillSwitchState {
  armedAt: number | null;
}

export type KillSwitchOutcome = "ignored" | "armed" | "killed" | "cleared";

export interface KillSwitchStep {
  state: KillSwitchState;
  outcome: KillSwitchOutcome;
}

export function isEscapeKey(key: string): boolean {
  const clean = String(key || "").trim().toLowerCase();
  return clean === "escape" || clean === "esc";
}

/**
 * Feed one key event into the kill switch. The returned state is always a new
 * object so callers can keep the reducer pure.
 */
export function stepKillSwitch(
  state: KillSwitchState,
  key: string,
  now: number,
  windowMs = KILL_SWITCH_WINDOW_MS,
): KillSwitchStep {
  if (!isEscapeKey(key)) {
    if (state.armedAt !== null) return { state: { armedAt: null }, outcome: "cleared" };
    return { state: { armedAt: null }, outcome: "ignored" };
  }
  if (state.armedAt !== null && now >= state.armedAt && now - state.armedAt <= windowMs) {
    return { state: { armedAt: null }, outcome: "killed" };
  }
  return { state: { armedAt: now }, outcome: "armed" };
}

export interface InterruptDecision {
  interrupt: boolean;
  reason?: "user-key" | "user-scroll" | "user-click" | "user-pointer-move" | "user-pointer-burst";
}

export type UserInputKind = "key" | "scroll" | "click" | "move";

function distance(a: PixelPoint, b: PixelPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** True when the pointer moved away from where the agent left it. */
export function pointerMovedByUser(
  expected: PixelPoint | null | undefined,
  current: PixelPoint,
  tolerancePx = USER_POINTER_TOLERANCE_PX,
): boolean {
  if (!expected) return false;
  return distance(expected, current) > Math.max(0, tolerancePx);
}

/**
 * Tracks one acting batch. Call beginAgentInput before the batch, update
 * noteAgentPointer after each agent pointer move, and feed noteUserInput with
 * observed user key/mouse activity.
 */
export class InputArbiter {
  private busy = false;
  private expectedPointer: PixelPoint | null = null;
  private moveTimes: number[] = [];
  private readonly tolerancePx: number;
  private readonly moveWindowMs: number;
  private readonly moveLimit: number;

  constructor(
    opts: { tolerancePx?: number; moveWindowMs?: number; moveLimit?: number } = {},
  ) {
    this.tolerancePx = opts.tolerancePx ?? USER_POINTER_TOLERANCE_PX;
    this.moveWindowMs = opts.moveWindowMs ?? USER_MOVE_WINDOW_MS;
    this.moveLimit = opts.moveLimit ?? USER_MOVE_LIMIT;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  get agentPointer(): PixelPoint | null {
    return this.expectedPointer;
  }

  beginAgentInput(): void {
    this.busy = true;
    this.moveTimes = [];
  }

  endAgentInput(): void {
    this.busy = false;
    this.moveTimes = [];
    this.expectedPointer = null;
  }

  noteAgentPointer(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.expectedPointer = { x, y };
  }

  noteUserInput(kind: UserInputKind, at: number, pointer?: PixelPoint): InterruptDecision {
    if (!this.busy) return { interrupt: false };
    if (kind === "key") return { interrupt: true, reason: "user-key" };
    if (kind === "scroll") return { interrupt: true, reason: "user-scroll" };
    if (kind === "click") return { interrupt: true, reason: "user-click" };
    if (pointer && this.expectedPointer && distance(pointer, this.expectedPointer) > this.tolerancePx) {
      return { interrupt: true, reason: "user-pointer-move" };
    }
    this.moveTimes = [...this.moveTimes.filter((t) => at - t <= this.moveWindowMs), at];
    if (this.moveTimes.length >= this.moveLimit) {
      this.moveTimes = [];
      return { interrupt: true, reason: "user-pointer-burst" };
    }
    return { interrupt: false };
  }
}
