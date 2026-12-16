/**
 * Shared action review wrapper used by live `act`, the background delegate,
 * the legacy AgentSession and the streaming planner. Combines the
 * deterministic policy, semantic control-label risk, unlabelled coordinate
 * review, and an optional typed decider for ambiguous mutating clicks.
 */
import type { Action, ActionRecord } from "../types";
import type { Decider, DeciderAnswer } from "./decider";
import {
  assessRisk,
  describeAction,
  type ActionSemanticContext,
} from "./policy";
import { decideActionReview, isRawCoordinateClick, pointNearBox } from "./targeting";

export interface GridControl {
  box: number[];
  name?: string;
  role?: string;
  window?: string;
  control?: string;
}

export interface ReviewInput {
  action: Action;
  task: string;
  history: ActionRecord[];
  gridBoxes?: GridControl[];
  meta?: ActionSemanticContext;
  decider?: Decider;
  signal?: AbortSignal;
  /** Minimum decider confidence to escalate to human confirmation. */
  deciderThreshold?: number;
}

export type ReviewKind = "none" | "risky" | "semantic" | "coordinate" | "decider";

export interface ActionReviewResult {
  review: boolean;
  risky: boolean;
  kind: ReviewKind;
  reason: string;
  question: string;
  /** Control label resolved from accessibility/OCR/action for preview. */
  label?: string;
  decider?: DeciderAnswer;
}

function isClickLike(action: Action): boolean {
  return action.type === "click" || action.type === "double_click" || action.type === "right_click";
}

/** Nearest accessible control box to a pointer action, if any is close. */
export function nearestGridControl(
  action: Action,
  boxes: GridControl[] | undefined,
  margin = 18,
): { box: number[]; name: string; role: string } | null {
  if (!isClickLike(action) || action.x == null || action.y == null || !boxes?.length) return null;
  const x = action.x;
  const y = action.y;
  let best: { box: number[]; name: string; role: string; distance: number } | null = null;
  for (const g of boxes) {
    const b = g.box || [];
    if (b.length < 4) continue;
    if (!pointNearBox(x, y, b[0], b[1], b[2], b[3], margin)) continue;
    const cx = (b[0] + b[2]) / 2;
    const cy = (b[1] + b[3]) / 2;
    const distance = Math.hypot(x - cx, y - cy);
    if (!best || distance < best.distance) {
      best = { box: b, name: g.name || "", role: g.role || "", distance };
    }
  }
  return best ? { box: best.box, name: best.name, role: best.role } : null;
}

/** Merge explicit semantic metadata with the nearest accessible control. */
export function resolveSemanticContext(
  action: Action,
  gridBoxes?: GridControl[],
  meta?: ActionSemanticContext,
): { meta: ActionSemanticContext; nearest: { box: number[]; name: string; role: string } | null } {
  const nearest = nearestGridControl(action, gridBoxes);
  const merged: ActionSemanticContext = { ...meta };
  if (!merged.label && nearest?.name) merged.label = nearest.name;
  if (!merged.role && nearest?.role) merged.role = nearest.role;
  if (!merged.label && action.target) merged.label = action.target;
  return { meta: merged, nearest };
}

const AMBIGUOUS_LABEL_RE = /^(?:ok|okay|continue|apply|confirm|yes|done|next|go|proceed|save|accept|agree|dismiss|close|update|keep|change|move|copy|replace|overwrite|allow|enable|turn on|try|retry)$/i;

function typedRecently(history: ActionRecord[]): boolean {
  return history.slice(-4).some((r) => r.action.type === "type" && (r.action.text ?? "").trim().length > 0);
}

/** Only ambiguous, labelled clicks after typing ask the decider; benign clicks never do. */
export function needsDecider(action: Action, history: ActionRecord[], meta: ActionSemanticContext): boolean {
  if (!isClickLike(action)) return false;
  const label = String(meta.label || action.target || meta.ocrLabel || "").trim();
  if (!label) return false;
  if (!typedRecently(history)) return false;
  return AMBIGUOUS_LABEL_RE.test(label);
}

/** Shared review decision for live, delegate, legacy and streaming planner paths. */
export async function reviewAction(input: ReviewInput): Promise<ActionReviewResult> {
  const { action, task, history } = input;
  const boxes = input.gridBoxes ?? [];
  const resolved = resolveSemanticContext(action, boxes, input.meta);
  const label = resolved.meta.label || action.target || resolved.meta.ocrLabel || undefined;

  // 1. Deterministic policy plus semantic control-label risk.
  const assessment = assessRisk(action, task, history, resolved.meta);
  if (assessment.risky) {
    const semantic = assessment.kind === "semantic-click" || assessment.kind === "dangerous-chord";
    return {
      review: true,
      risky: true,
      kind: semantic ? "semantic" : "risky",
      reason: assessment.reason,
      question: assessment.question || `Approve this action? ${assessment.summary}`,
      label,
    };
  }

  // 2. Unlabelled coordinate click review (fresh accessible boxes).
  const coordinate = decideActionReview(action, task, history, boxes);
  if (coordinate.review) {
    return {
      review: true,
      risky: coordinate.risky,
      kind: "coordinate",
      reason: coordinate.reason,
      question: coordinate.question,
      label,
    };
  }

  // 3. Optional decider for ambiguous mutating clicks only.
  if (input.decider && needsDecider(action, history, resolved.meta)) {
    const summary = describeAction(action);
    const facts = {
      label: label || "",
      typedRecently: true,
      actionType: action.type,
      taskConsequential: false,
    };
    try {
      const answered = await input.decider.answer(
        {
          name: "risk",
          kind: "predicate",
          instructions: `After typing, does clicking the control "${label}" submit, send, delete, purchase, or otherwise commit something consequential?`,
          facts,
          input: label,
        },
        input.signal,
      );
      const threshold = input.deciderThreshold ?? 0.6;
      // A decider that returns an error or is not confident enough that the
      // action is benign must fail closed: this path only runs for ambiguous
      // labelled clicks after typing, so escalation is the safe outcome.
      if (answered.error || answered.confidence < threshold) {
        return {
          review: true,
          risky: true,
          kind: "decider",
          reason: `decider ${answered.backend} failed or was not confident (${answered.error || `confidence ${answered.confidence}`})`,
          question: `Approve clicking "${String(label).slice(0, 40)}"? It may submit or change data. ${summary}`,
          label,
          decider: answered,
        };
      }
      if (answered.answer === true) {
        return {
          review: true,
          risky: true,
          kind: "decider",
          reason: `decider ${answered.backend} flagged "${label}" as consequential`,
          question: `Approve clicking "${String(label).slice(0, 40)}"? It may submit or change data. ${summary}`,
          label,
          decider: answered,
        };
      }
      return { review: false, risky: false, kind: "none", reason: "", question: "", label, decider: answered };
    } catch (err) {
      // Fail closed: ambiguous typed-context click with an unreachable or
      // timed-out decider requires human confirmation instead of silent allow.
      const why = err instanceof Error ? err.message : String(err);
      return {
        review: true,
        risky: true,
        kind: "decider",
        reason: `decider unavailable (${why.slice(0, 120)})`,
        question: `Approve clicking "${String(label).slice(0, 40)}"? It may submit or change data. ${summary}`,
        label,
      };
    }
  }

  return { review: false, risky: false, kind: "none", reason: "", question: "", label };
}

/** Convenience for callers that only need a boolean gate. */
export async function actionNeedsReview(input: ReviewInput): Promise<boolean> {
  return (await reviewAction(input)).review;
}

export { isRawCoordinateClick };
