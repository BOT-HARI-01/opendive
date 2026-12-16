/**
 * Pure done verifier: compares pre-action and post-action thumbnails plus
 * accessible controls, reports clear facts, and refuses success claims when a
 * mutating action produced no visible change and was not verified by `check`.
 */
import type { ActionType } from "../types";
import { diffGray, type FrameDiff } from "./frameDiff";

export interface GrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface ControlFact {
  name: string;
  role?: string;
  window?: string;
  control?: string;
}

export interface CompletionInput {
  before: GrayImage | null;
  after: GrayImage | null;
  /** Pre-action controls; omit when unknown so control diff is skipped. */
  beforeControls?: ControlFact[];
  afterControls?: ControlFact[];
  sinceActionMs: number | null;
  /** True only when `check` ran after the last mutating action. */
  checkedSinceAction: boolean;
  lastAction?: { type: ActionType; ok: boolean; summary?: string } | null;
}

export type CompletionVerdict =
  | "no-action"
  | "action-failed"
  | "changed"
  | "controls-added"
  | "controls-removed"
  | "unchanged";

export interface CompletionEvaluation {
  changed: boolean;
  sinceActionMs: number | null;
  controls: {
    before: number | null;
    after: number;
    added: string[];
    removed: string[];
    kept: string[];
  };
  diff: { mean: number; fraction: number; box: { x: number; y: number; w: number; h: number } | null } | null;
  verdict: CompletionVerdict;
  /** True when a check happened and the evidence is consistent. */
  verified: boolean;
  /** True when pixels or accessible controls changed after the action. */
  hasEvidence: boolean;
  facts: string[];
}

const MUTATING_TYPES: ReadonlySet<ActionType> = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "type",
  "key",
  "launch",
]);

/** Actions that can change application state (scroll/move/annotate do not). */
export function isMutatingAction(type: ActionType): boolean {
  return MUTATING_TYPES.has(type);
}

function controlKey(c: ControlFact): string {
  return `${c.window ?? ""}|${c.control ?? ""}|${c.role ?? ""}|${c.name.trim().toLowerCase()}`;
}

function controlDiff(
  before: ControlFact[] | undefined,
  after: ControlFact[] | undefined,
): { before: number | null; after: number; added: string[]; removed: string[]; kept: string[] } {
  const afterList = after ?? [];
  const afterNames = afterList.map((c) => c.name).filter(Boolean);
  if (!before) return { before: null, after: afterList.length, added: [], removed: [], kept: afterNames.slice(0, 12) };
  const beforeMap = new Map<string, ControlFact>();
  for (const c of before) beforeMap.set(controlKey(c), c);
  const afterMap = new Map<string, ControlFact>();
  for (const c of afterList) afterMap.set(controlKey(c), c);
  const added: string[] = [];
  const removed: string[] = [];
  const kept: string[] = [];
  for (const [key, c] of afterMap) {
    if (beforeMap.has(key)) kept.push(c.name);
    else added.push(c.name);
  }
  for (const [key, c] of beforeMap) {
    if (!afterMap.has(key)) removed.push(c.name);
  }
  const cap = <T>(list: T[]) => list.filter(Boolean).slice(0, 8);
  return { before: before.length, after: afterList.length, added: cap(added), removed: cap(removed), kept: cap(kept) };
}

function formatSince(ms: number | null): string {
  if (ms == null) return "since action unknown";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms since the last action`;
  return `${(ms / 1000).toFixed(1)} s since the last action`;
}

/** Compare frames and controls into facts + a verdict. */
export function evaluateCompletion(input: CompletionInput): CompletionEvaluation {
  let changed = false;
  let diff: FrameDiff | null = null;
  if (input.before && input.after) {
    if (input.before.width === input.after.width && input.before.height === input.after.height) {
      diff = diffGray(input.before.data, input.after.data, input.before.width, input.before.height);
      changed = diff.changed;
    } else {
      changed = true;
    }
  }
  const controls = controlDiff(input.beforeControls, input.afterControls);
  const addedCount = controls.added.length;
  const removedCount = controls.removed.length;
  const controlEvidence = addedCount > 0 || removedCount > 0;
  const last = input.lastAction ?? null;
  let verdict: CompletionVerdict;
  if (!last) verdict = "no-action";
  else if (!last.ok && !changed) verdict = "action-failed";
  else if (changed) verdict = "changed";
  else if (addedCount > 0) verdict = "controls-added";
  else if (removedCount > 0) verdict = "controls-removed";
  else verdict = "unchanged";
  const hasEvidence = changed || controlEvidence;
  const verified = input.checkedSinceAction && (last ? last.ok : true);

  const facts: string[] = [];
  if (last) {
    facts.push(`Last mutating action: ${last.type}${last.summary ? ` (${last.summary})` : ""}, ${last.ok ? "reported ok" : "failed"}.`);
  } else {
    facts.push("No mutating action has run yet.");
  }
  if (diff) {
    facts.push(
      `Frame ${changed ? "changed" : "unchanged"} (mean ${diff.mean.toFixed(3)}, fraction ${diff.fraction.toFixed(4)}).`,
    );
  } else if (input.before && input.after) {
    facts.push("Frame size changed between captures.");
  } else {
    facts.push("Frame comparison unavailable (missing pre-action or post-action thumbnail).");
  }
  if (controls.before != null) {
    const delta = controls.after - controls.before;
    const sign = delta > 0 ? `+${delta}` : String(delta);
    const details = [
      addedCount ? `added: ${controls.added.join(", ")}` : "",
      removedCount ? `removed: ${controls.removed.join(", ")}` : "",
    ].filter(Boolean);
    facts.push(
      `Accessible controls ${controls.before} before, ${controls.after} after (${sign})${details.length ? `; ${details.join("; ")}` : ""}.`,
    );
  } else {
    facts.push(`Accessible controls visible now: ${controls.after}${controls.kept.length ? ` (${controls.kept.slice(0, 6).join(", ")})` : ""}.`);
  }
  facts.push(input.checkedSinceAction ? "check() ran after the last action." : "check() has not run since the last action.");
  facts.push(formatSince(input.sinceActionMs));

  return {
    changed,
    sinceActionMs: input.sinceActionMs,
    controls,
    diff: diff ? { mean: Number(diff.mean.toFixed(3)), fraction: Number(diff.fraction.toFixed(4)), box: diff.box } : null,
    verdict,
    verified,
    hasEvidence,
    facts,
  };
}

const FAILURE_CLAIM_RE =
  /\b(failed|error|could not|couldn't|did not|didn't|cannot|can't|unable|not found|nothing changed|no visible change|denied|blocked|impossible|not possible|didn't work|did not work|no effect)\b/i;
const SUCCESS_CLAIM_RE =
  /\b(done|sent|submitted|deleted|removed|posted|published|tweeted|purchased|bought|paid|saved|updated|changed|opened|closed|completed|finished|success|succeeded|added|created|confirmed|unsubscribed|archived|reset|erased|scheduled|booked|transferred|installed)\b/i;

export type ClaimKind = "success" | "failure" | "neutral";

/** Classify a short `say`/done claim for verification gating. */
export function classifyClaim(text: string): ClaimKind {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "neutral";
  if (FAILURE_CLAIM_RE.test(clean)) return "failure";
  if (SUCCESS_CLAIM_RE.test(clean)) return "success";
  return "neutral";
}

export interface DoneClaimInput {
  claim: string;
  lastAction: { type: ActionType; ok: boolean } | null;
  /** True when pixels/controls changed after the last mutating action. */
  hasEvidence: boolean;
  checkedSinceAction: boolean;
}

export interface DoneClaimDecision {
  allowed: boolean;
  warning: string;
  /** Tool result text to return to the model. */
  result: string;
}

/**
 * Decide whether a success claim may be shown/returned. Honest failure
 * reports are allowed with an explicit warning; unverified success claims
 * after a no-change action are refused until `check` is called.
 */
export function verifyDoneClaim(input: DoneClaimInput): DoneClaimDecision {
  const kind = classifyClaim(input.claim);
  const last = input.lastAction;
  if (!last || !isMutatingAction(last.type)) {
    return { allowed: true, warning: "", result: "Shown" };
  }
  const unverified = !input.checkedSinceAction;
  if (kind === "failure") {
    const warning = input.hasEvidence
      ? ""
      : "Warning: the last action produced no visible change and check has not confirmed it.";
    return {
      allowed: true,
      warning,
      result: warning ? `Shown with warning: ${warning}` : "Shown",
    };
  }
  if (kind === "success") {
    if (!last.ok && !input.hasEvidence) {
      return {
        allowed: false,
        warning: "",
        result:
          "Not verified: the last action failed and no visible change or accessible-control change was observed. Do not claim success. Call check(question) or report the failure honestly.",
      };
    }
    if (!input.hasEvidence) {
      if (unverified) {
        return {
          allowed: false,
          warning: "",
          result:
            "Not verified: the last mutating action produced no visible change and check has not been called since it ran. Call check(question) first, then report the true result; do not claim success yet.",
        };
      }
      return {
        allowed: false,
        warning: "",
        result:
          "Not verified: check reports no visible change (changed=false) and no accessible controls changed. Do not claim success; report what you observed or try another approach.",
      };
    }
    return { allowed: true, warning: "", result: "Shown" };
  }
  // Neutral statement: allow, but append an explicit warning when unverified.
  if (!input.hasEvidence && unverified && last.ok) {
    const warning =
      "Not verified: the last action produced no visible change and check has not been called. Call check(question) before claiming the task is done.";
    return { allowed: true, warning, result: `Shown with warning: ${warning}` };
  }
  return { allowed: true, warning: "", result: "Shown" };
}

const SIMPLE_DIFF_QUESTION_RE =
  /^(?:did|has|was)\b.*\b(?:change|changed|work|worked|update|updated)\b|did anything change|anything changed|screen changed|did the (?:click|action) work/i;

/** True for simple did-it-change questions local rules can answer. */
export function questionIsSimpleDiff(question: string): boolean {
  const clean = String(question || "").trim();
  if (!clean) return true;
  if (clean.length > 70) return false;
  return SIMPLE_DIFF_QUESTION_RE.test(clean);
}
