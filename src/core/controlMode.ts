/**
 * Whole-computer control modes. The mode gate runs locally before any action
 * or system tool executes, independent of model output.
 *
 * - dry-run: preview/explain only; nothing is executed.
 * - guide: overlay annotations only (point and explain); no input or tools.
 * - background: allow background system tools and launches, block all pointer
 *   and keyboard input.
 * - drive: allow every class of action subject to the existing confirmation
 *   policy.
 */
import type { Action } from "../types";
import { describeAction } from "./policy";

export type ControlMode = "dry-run" | "guide" | "background" | "drive";
export const CONTROL_MODES: readonly ControlMode[] = ["dry-run", "guide", "background", "drive"];
export const DEFAULT_CONTROL_MODE: ControlMode = "drive";

export type ControlEffect = "passive" | "overlay" | "background" | "visible";

export interface ControlModeDecision {
  allowed: boolean;
  effect: ControlEffect;
  dryRun: boolean;
  reason?: string;
  note?: string;
}

export interface ControlModeInfo {
  id: ControlMode;
  label: string;
  description: string;
}

export const CONTROL_MODE_INFO: readonly ControlModeInfo[] = [
  { id: "dry-run", label: "Dry run", description: "Preview and explain actions without executing anything." },
  { id: "guide", label: "Guide", description: "Point and label on screen; never clicks, types, or runs tools." },
  {
    id: "background",
    label: "Background",
    description: "Use files, terminal, settings, and app tools; blocks pointer and keyboard input.",
  },
  { id: "drive", label: "Drive", description: "Full visible pointer and keyboard control with confirmations." },
];

/** Normalize env/settings spelling to a known mode. */
export function normalizeControlMode(value: unknown): ControlMode | null {
  if (typeof value !== "string") return null;
  const clean = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (!clean) return null;
  if (clean === "dry-run" || clean === "dryrun" || clean === "preview" || clean === "plan") return "dry-run";
  if (clean === "guide" || clean === "explain" || clean === "pointer") return "guide";
  if (clean === "background" || clean === "bg") return "background";
  if (clean === "drive" || clean === "live" || clean === "control") return "drive";
  return null;
}

/** Read the configured mode from the environment, defaulting to drive. */
export function parseControlModeEnv(env: Record<string, string | undefined> = process.env): ControlMode {
  const dry = String(env.OPENDIVE_DRY_RUN ?? "")
    .trim()
    .toLowerCase();
  if (["1", "true", "yes", "on"].includes(dry)) return "dry-run";
  return normalizeControlMode(env.OPENDIVE_CONTROL_MODE) ?? DEFAULT_CONTROL_MODE;
}

/** Classify an action into the privilege class the mode gate checks. */
export function classifyAction(action: Action): ControlEffect {
  if (action.type === "wait" || action.type === "done") return "passive";
  if (action.type === "annotate") return "overlay";
  if (action.type === "launch") return "background";
  return "visible";
}

export function controlModeInfo(mode: ControlMode): ControlModeInfo {
  return CONTROL_MODE_INFO.find((item) => item.id === mode) ?? CONTROL_MODE_INFO[3];
}

/** Decide whether an action is allowed in a mode. Never executes anything itself. */
export function checkControlMode(mode: ControlMode, action: Action): ControlModeDecision {
  const effect = classifyAction(action);
  if (effect === "passive") return { allowed: true, effect, dryRun: false };
  if (mode === "dry-run") {
    return {
      allowed: false,
      effect,
      dryRun: true,
      reason: "dry-run",
      note: `Dry run: would ${describeAction(action)}. Nothing was executed.`,
    };
  }
  if (mode === "guide") {
    if (effect === "overlay") return { allowed: true, effect, dryRun: false };
    return {
      allowed: false,
      effect,
      dryRun: true,
      reason: "guide-only",
      note: `Guide mode: would ${describeAction(action)}. Guide only points and explains; nothing was executed.`,
    };
  }
  if (mode === "background") {
    if (effect === "visible") {
      return {
        allowed: false,
        effect,
        dryRun: false,
        reason: "background-input-blocked",
        note: `Background mode blocks pointer and keyboard input (${describeAction(action)}). Switch to Drive to act visibly.`,
      };
    }
    return { allowed: true, effect, dryRun: false };
  }
  return { allowed: true, effect, dryRun: false };
}

/** Background system tools are permitted in background and drive modes. */
export function modeAllowsSystemTools(mode: ControlMode): boolean {
  return mode === "background" || mode === "drive";
}

/** Visible pointer/keyboard input is permitted only in drive mode. */
export function modeAllowsVisibleInput(mode: ControlMode): boolean {
  return mode === "drive";
}
