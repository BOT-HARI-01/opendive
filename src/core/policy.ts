/**
 * Deterministic safety policy. This runs outside the model and decides when a
 * human must approve before the executor is allowed to act.
 */
import type { Action, ActionRecord } from "../types";

export const RISKY_WORD_RE =
  /\b(send|submit|delete|remove|erase|purchase|buy|pay|payment|checkout|order|publish|post|tweet|transfer|book|subscribe|unsubscribe|drop|truncate|confirm|sign|archive|reset|message|msg|messaging|reply|respond|email|e-mail|mail|text|sms|dm|chat|whatsapp|telegram|signal|slack|discord|comment|share|upload|invite|contact|tell|inform|notify|ping|wipe|clear|discard|overwrite|replace|uninstall|refund|withdraw|allow|grant|approve|accept|reject|decline|report|block|ban|merge|deploy|release)\b/i;

export const DANGEROUS_TYPED_RE =
  /^\s*(?:rm\s+-[a-z]*[rf]|sudo\b|su\b|dd\s+if=|mkfs|fdisk|parted|shred\b|chmod\s+-R|chown\s+-R|shutdown|reboot|poweroff|halt\b|init\s+[06]|systemctl\s+(?:stop|disable|mask|poweroff|reboot)|kill\s+-9|pkill\b|killall\b|curl\b[^|]*\|\s*(?:ba|z)?sh|wget\b[^|]*\|\s*(?:ba|z)?sh|git\s+(?:reset\s+--hard|push\s+-f|push\s+--force|clean\s+-[a-z]*f)|npm\s+publish|terraform\s+destroy|kubectl\s+delete|docker\s+system\s+prune|>\s*\/dev\/sd[a-z]|:\(\)\s*\{|crontab\s+-r|passwd\b)/i;

/** Actions that close current work and can lose unsaved state. */
const CLOSE_WORD_RE = /\b(close|quit|exit|discard|unsaved|log ?out|shut ?down)\b/i;

/**
 * Control labels that are consequential even when the task and typed text
 * carry no risky keywords. Used with resolved AT-SPI labels and OCR labels.
 */
export const SEMANTIC_RISK_WORD_RE =
  /\b(send|submit|delete|remove|trash|buy|pay|checkout|post|tweet|publish|confirm|sign[\s-]?out|log[\s-]?out|unsubscribe|archive|reset|erase|purchase|order|transfer|withdraw|deactivate|disable account|revoke|discard|clear all)\b/i;

/** Reset/erase labels that are only risky when they read as whole controls. */
export const SEMANTIC_RESET_RE = /^(?:reset|erase|clear|wipe)(?:\s+(?:all|form|settings|password|history|everything))?$/i;

/** Key chords that are always consequential regardless of task wording. */
export const DANGEROUS_CHORDS: ReadonlySet<string> = new Set([
  "shift+delete",
  "shift+del",
  "ctrl+shift+delete",
  "cmd+shift+delete",
  "command+shift+delete",
  "alt+f4",
  "ctrl+alt+delete",
  "ctrl+alt+del",
  "super+delete",
]);

/** Resolved accessibility/OCR labels for the action target, when available. */
export interface ActionSemanticContext {
  label?: string;
  role?: string;
  ocrLabel?: string;
}

const CLOSE_CHORDS = new Set([
  "ctrl+w",
  "ctrl+shift+w",
  "ctrl+q",
  "cmd+w",
  "cmd+q",
  "command+w",
  "command+q",
  "alt+f4",
  "super+q",
]);

function truncate(value: string, max = 60): string {
  const clean = String(value || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 3))}...` : clean;
}

function textSinceLastClick(history: ActionRecord[]): string {
  const recent = history.slice(-5);
  return recent
    .filter((r) => r.action.type === "type" && r.action.text)
    .map((r) => r.action.text)
    .join("\n");
}

function recentTypedText(history: ActionRecord[]): string {
  const recent = history.slice(-4);
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const record = recent[i];
    if (record.action.type === "type" && record.action.text) return record.action.text;
  }
  return "";
}

/** True when the task or recently typed content is about a consequential action. */
export function isRiskyContext(task: string, history: ActionRecord[]): boolean {
  if (RISKY_WORD_RE.test(task)) return true;
  return RISKY_WORD_RE.test(textSinceLastClick(history));
}

function keyChordParts(keys: string[] | undefined): string[] {
  return (keys || [])
    .flatMap((k) => String(k).split("+"))
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
}

/** Concise human-readable summary of an action for approval prompts. */
export function describeAction(action: Action): string {
  const at =
    action.x != null && action.y != null
      ? ` at (${Math.round(action.x)}, ${Math.round(action.y)})`
      : "";
  switch (action.type) {
    case "click":
    case "double_click":
    case "right_click": {
      const verb =
        action.type === "double_click" ? "double click" : action.type === "right_click" ? "right click" : "click";
      if (action.target) return `${verb} "${truncate(action.target, 40)}"${at}`;
      return `${verb}${at}`;
    }
    case "move":
      return `move pointer${at}`;
    case "drag":
      return `drag from (${Math.round(action.from_x ?? 0)}, ${Math.round(action.from_y ?? 0)}) to (${Math.round(action.to_x ?? 0)}, ${Math.round(action.to_y ?? 0)})`;
    case "scroll": {
      const dy = action.dy ?? 0;
      const dx = action.dx ?? 0;
      if (Math.abs(dy) >= Math.abs(dx)) return `scroll ${dy >= 0 ? "down" : "up"} ${Math.abs(dy)} ticks`;
      return `scroll ${dx >= 0 ? "right" : "left"} ${Math.abs(dx)} ticks`;
    }
    case "type":
      return `type "${truncate(action.text ?? "", 60)}"`;
    case "key":
      return `press ${keyChordParts(action.keys).join("+") || "(no keys)"}`;
    case "launch":
      return `launch "${truncate(action.target ?? "", 60)}"`;
    case "annotate":
      return `label "${truncate(action.text ?? "", 40)}"`;
    case "wait":
      return `wait ${action.ms ?? 500} ms`;
    case "done":
      return `done: ${truncate(action.summary ?? "", 60)}`;
    default:
      return String(action.type);
  }
}

export type RiskKind =
  | "none"
  | "dangerous-command"
  | "dangerous-chord"
  | "semantic-click"
  | "risky-enter"
  | "risky-click"
  | "risky-key"
  | "risky-type";

export interface RiskAssessment {
  risky: boolean;
  kind: RiskKind;
  reason: string;
  /** Concise action summary, suitable for the confirmation bar. */
  summary: string;
  /** Short approval question with the action summary, empty when not risky. */
  question: string;
}

/**
 * Deterministic risk heuristic. It flags consequential actions from context
 * even when the wording misses one exact keyword: Enter after typing a
 * message, a click right after typing in a risky context, closing chords for
 * risky/close tasks, and destructive typed shell commands.
 */
function isClickLike(action: Action): boolean {
  return action.type === "click" || action.type === "double_click" || action.type === "right_click";
}

/** Best available human label for a control target (AX label, OCR, or action target). */
export function semanticLabelFor(action: Action, meta?: ActionSemanticContext): string {
  const parts = [meta?.label, action.target, meta?.ocrLabel, action.summary].filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0,
  );
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** True when an accessible/OCR control label is semantically consequential. */
export function isSemanticRiskyLabel(label: string | undefined): boolean {
  const clean = String(label || "").replace(/\s+/g, " ").trim();
  if (!clean) return false;
  if (SEMANTIC_RISK_WORD_RE.test(clean)) return true;
  return SEMANTIC_RESET_RE.test(clean.toLowerCase());
}

/** Semantic risk check independent of a risky task or typed-text keyword. */
export function assessSemanticRisk(action: Action, meta?: ActionSemanticContext): RiskAssessment | null {
  const summary = describeAction(action);
  if (isClickLike(action)) {
    const label = semanticLabelFor(action, meta);
    if (label && isSemanticRiskyLabel(label)) {
      return {
        risky: true,
        kind: "semantic-click",
        reason: `control "${truncate(label, 48)}" looks consequential`,
        summary,
        question: `Approve clicking "${truncate(label, 40)}"? ${summary}`,
      };
    }
  }
  if (action.type === "key") {
    const chord = keyChordParts(action.keys).join("+");
    if (DANGEROUS_CHORDS.has(chord)) {
      return {
        risky: true,
        kind: "dangerous-chord",
        reason: `shortcut ${chord} is destructive or closes work`,
        summary,
        question: `Run dangerous shortcut ${chord}? ${summary}`,
      };
    }
  }
  return null;
}

export function assessRisk(action: Action, task: string, history: ActionRecord[]): RiskAssessment;
export function assessRisk(
  action: Action,
  task: string,
  history: ActionRecord[],
  meta?: ActionSemanticContext,
): RiskAssessment;
export function assessRisk(
  action: Action,
  task: string,
  history: ActionRecord[],
  meta?: ActionSemanticContext,
): RiskAssessment {
  const summary = describeAction(action);
  const none = (): RiskAssessment => ({ risky: false, kind: "none", reason: "", summary, question: "" });
  const risky = (kind: RiskKind, reason: string, question: string): RiskAssessment => ({
    risky: true,
    kind,
    reason,
    summary,
    question,
  });

  if (action.type === "type" && action.text) {
    if (DANGEROUS_TYPED_RE.test(action.text)) {
      return risky(
        "dangerous-command",
        "typed shell command is destructive",
        `Run this dangerous command? ${summary}`,
      );
    }
    return none();
  }

  if (action.type === "key") {
    const semantic = assessSemanticRisk(action, meta);
    if (semantic) return semantic;
    const parts = keyChordParts(action.keys);
    const chord = parts.join("+");
    if (CLOSE_CHORDS.has(chord) && (isRiskyContext(task, history) || CLOSE_WORD_RE.test(task))) {
      return risky(
        "risky-key",
        `shortcut ${chord} closes a tab, window, or app`,
        `Close with ${chord}? ${summary}`,
      );
    }
    if (parts.includes("enter") || parts.includes("return")) {
      const typed = recentTypedText(history) || textSinceLastClick(history);
      if (isRiskyContext(task, history)) {
        const suffix = typed ? ` after typing "${truncate(typed, 40)}"` : "";
        return risky(
          "risky-enter",
          "Enter after typing in a consequential context can send or submit",
          `Send or submit? Press ${chord || "enter"}${suffix}`,
        );
      }
    }
    return none();
  }

  if (action.type === "click" || action.type === "double_click" || action.type === "right_click") {
    const recent = history.slice(-4);
    const typedRecently = recent.some((r) => r.action.type === "type" && (r.action.text ?? "").trim().length > 0);
    const targetText = `${action.target ?? ""} ${action.summary ?? ""}`.trim();
    const targetRisky = RISKY_WORD_RE.test(targetText);
    if (typedRecently && (isRiskyContext(task, history) || targetRisky)) {
      const typed = recentTypedText(history);
      const suffix = typed ? ` after typing "${truncate(typed, 40)}"` : "";
      return risky(
        "risky-click",
        "click after typing may send, submit, delete, or pay",
        `Approve this consequential click${suffix}? ${summary}`,
      );
    }
    const semantic = assessSemanticRisk(action, meta);
    if (semantic) return semantic;
  }

  return none();
}

/**
 * Decide if an action needs explicit human confirmation before execution.
 * Kept intentionally simple and deterministic for the MVP:
 *  - Enter/Return in a risky context (send, submit, pay, delete, ...)
 *  - a click after typing in a risky context (e.g. clicking Send)
 *  - typing an obviously destructive shell command
 */
export function requiresConfirmation(
  action: Action,
  task: string,
  history: ActionRecord[],
  meta?: ActionSemanticContext,
): boolean {
  return assessRisk(action, task, history, meta).risky;
}

export function confirmationQuestion(
  action: Action,
  task: string,
  history: ActionRecord[] = [],
  meta?: ActionSemanticContext,
): string {
  const assessment = assessRisk(action, task, history, meta);
  if (assessment.question) return assessment.question;
  return `Approve this action? ${describeAction(action)}`;
}

export interface LocalCommandResult {
  action: Action;
  /** Summary shown when the local command finishes. */
  summary: string;
}

/** Normalize spoken phrasing for local matching. */
function spokenTarget(input: string): string {
  return input
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/, "")
    .replace(/^(?:can you |could you |would you |will you )/, "")
    .replace(/^please[, ]+/, "")
    .replace(/[, ]+please$/, "")
    .replace(/^(?:the|my)\s+/, "")
    .replace(/\s+(?:app|application)$/, "")
    .trim();
}

/** Strip wake word and polite filler before matching a short command. */
function stripCommandWrapper(input: string): string {
  return input
    .trim()
    .replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/i, "")
    .replace(/^(?:can you |could you |would you |will you )/i, "")
    .replace(/^please[, ]+/i, "")
    .replace(/[, ]+please$/i, "")
    .trim();
}

/**
 * Instant local commands that skip the model entirely. Only exact,
 * unambiguous commands are matched; everything else goes to the actor.
 */
export function parseLocalCommand(input: string): LocalCommandResult | null {
  let raw = input.trim();
  if (!raw) return null;
  // ASR can repeat a short command ("Open WhatsApp. Open WhatsApp."). Collapse
  // identical consecutive "open ..." sentences to the first one.
  const parts = raw.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1 && parts.every((p) => /^open\s+/i.test(p))) {
    const targets = parts.map((p) => p.replace(/^open\s+/i, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
    if (targets.every((t) => t === targets[0])) raw = parts[0];
  }

  const wrapped = stripCommandWrapper(raw);
  const command = wrapped
    .replace(/[.!?,;:]+$/g, "")
    .replace(/[, ]+please$/i, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim();

  let m = /^type\s+([\s\S]+)$/i.exec(wrapped);
  if (m) {
    return {
      action: { type: "type", text: m[1] },
      summary: `Typed ${m[1].length} characters.`,
    };
  }

  m = /^label\s+([\s\S]+)$/i.exec(wrapped);
  if (m) {
    return {
      action: { type: "annotate", text: m[1].slice(0, 200), x: 500, y: 400, color: "#c8ff4d" },
      summary: "Label shown.",
    };
  }

  m = /^(double\s+click|right\s*click|rightclick|click|tap)\s+(?:at\s+)?(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/i.exec(command);
  if (m) {
    const x = Number(m[2]);
    const y = Number(m[3]);
    if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1000 && y >= 0 && y <= 1000) {
      const verb = m[1].toLowerCase().replace(/\s+/g, "");
      const type: Action["type"] = verb.startsWith("double") ? "double_click" : verb.startsWith("right") ? "right_click" : "click";
      const action: Action = { type, x: Math.round(x), y: Math.round(y) };
      const label = type === "double_click" ? "Double clicked" : type === "right_click" ? "Right clicked" : "Clicked";
      return { action, summary: `${label} at (${action.x}, ${action.y}).` };
    }
    return null;
  }

  m = /^(double\s+click|right\s*click|rightclick|click|tap)\s+@([\s\S]+)$/i.exec(wrapped);
  if (m) {
    const target = m[2].trim().replace(/^["'`]+|["'`]+$/g, "").replace(/[.!?,;:]+$/g, "").trim();
    if (!target) return null;
    const verb = m[1].toLowerCase().replace(/\s+/g, "");
    const type: Action["type"] = verb.startsWith("double") ? "double_click" : verb.startsWith("right") ? "right_click" : "click";
    return { action: { type, target }, summary: `Clicked control "${target}".` };
  }

  m = /^wait(?:\s+for)?\s+(\d+(?:\.\d+)?)\s*(ms|msec|milliseconds?|s|secs?|seconds?)?$/i.exec(command);
  if (m) {
    const value = Number(m[1]);
    const unit = (m[2] || "ms").toLowerCase();
    const ms = Math.min(10_000, Math.max(0, Math.round(unit.startsWith("s") ? value * 1000 : value)));
    return { action: { type: "wait", ms }, summary: `Waited ${ms} ms.` };
  }

  m = /^press\s+([a-z0-9+_\-\s]+)$/i.exec(command);
  if (m) {
    const keys = m[1].trim().split(/\s*\+\s*/).map((k) => k.trim()).filter(Boolean);
    if (keys.length > 0) return { action: { type: "key", keys }, summary: `Pressed ${keys.join("+")}.` };
  }

  // Built-in editor/browser shortcuts that do not need a model round trip.
  if (/^(?:go to |switch to )?(?:the )?next tab$/i.test(command)) {
    return { action: { type: "key", keys: ["ctrl", "tab"] }, summary: "Switched to the next tab." };
  }
  if (/^(?:go to |switch to )?(?:the )?(?:previous|prev) tab$/i.test(command)) {
    return { action: { type: "key", keys: ["ctrl", "shift", "tab"] }, summary: "Switched to the previous tab." };
  }
  if (/^zoom(?: the page)? in$/i.test(command)) {
    return { action: { type: "key", keys: ["ctrl", "plus"] }, summary: "Zoomed in." };
  }
  if (/^zoom(?: the page)? out$/i.test(command)) {
    return { action: { type: "key", keys: ["ctrl", "minus"] }, summary: "Zoomed out." };
  }
  if (/^(?:reset|actual) zoom$/i.test(command)) {
    return { action: { type: "key", keys: ["ctrl", "0"] }, summary: "Reset zoom." };
  }

  // Common single-purpose editor and browser shortcuts. They stay local in the
  // legacy planner; the live lane still gates arbitrary chords behind its own
  // allowlist (see localLane.ts).
  const hotkeys: Array<[RegExp, string[], string]> = [
    [/^copy$/i, ["ctrl", "c"], "Copied."],
    [/^cut$/i, ["ctrl", "x"], "Cut."],
    [/^paste$/i, ["ctrl", "v"], "Pasted."],
    [/^undo$/i, ["ctrl", "z"], "Undid the last change."],
    [/^redo$/i, ["ctrl", "shift", "z"], "Redid the last change."],
    [/^select all$/i, ["ctrl", "a"], "Selected all."],
    [/^(?:save|save (?:the )?file)$/i, ["ctrl", "s"], "Saved."],
    [/^find(?: (?:in|on) (?:the )?page)?$/i, ["ctrl", "f"], "Opened find."],
    [/^(?:refresh|reload)(?: (?:the )?(?:page|tab))?$/i, ["ctrl", "r"], "Refreshed."],
    [
      /^(?:(?:focus|open|go to|edit) (?:the )?(?:address|url)(?: bar)?|(?:address|url) bar)$/i,
      ["ctrl", "l"],
      "Focused the address bar.",
    ],
    [/^(?:open )?(?:a )?new tab$/i, ["ctrl", "t"], "Opened a new tab."],
    [/^close (?:the )?(?:current |this )?tab$/i, ["ctrl", "w"], "Closed the tab."],
    [/^(?:reopen|restore) (?:(?:the )?(?:closed )?tab|closed tab)$/i, ["ctrl", "shift", "t"], "Reopened the closed tab."],
    [/^full ?screen$/i, ["f11"], "Toggled full screen."],
    [/^(?:go )?back$/i, ["alt", "left"], "Went back."],
    [/^(?:go )?forward$/i, ["alt", "right"], "Went forward."],
  ];
  for (const [pattern, keys, summary] of hotkeys) {
    if (pattern.test(command)) return { action: { type: "key", keys }, summary };
  }

  const openRaw = strippedOpenInput(raw);
  m = /^open\s+([\s\S]+)$/i.exec(openRaw);
  if (m) {
    const rawTarget = m[1].trim().replace(/^["'`]+|["'`]+$/g, "").replace(/[.!?,;:]+$/g, "").trim();
    const lower = spokenTarget(m[1]);
    if (/^https?:\/\//i.test(rawTarget) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(rawTarget)) {
      return { action: { type: "launch", target: rawTarget }, summary: `Opened ${rawTarget}.` };
    }
    // Any simple app name is attempted locally. The platform launcher resolves
    // it against installed desktop entries instead of a growing hardcoded map.
    // Compound requests ("open X and do Y") still go to the model.
    const compound = /\b(and|then|to|with|for|in|on|at|from|search|find|play|type|click|send|write|tell|show|scroll|press|delete|buy|pay)\b/i;
    if (/^[a-z0-9][a-z0-9 ._'-]{0,60}$/i.test(lower) && !compound.test(lower)) {
      return { action: { type: "launch", target: lower }, summary: `Opened ${lower}.` };
    }
  }

  m = /^scroll(?:\s+(up|down|left|right))?(?:\s+the\s+page)?(?:\s+(a\s+bit|a\s+little|slightly|more))?(?:\s+(\d+))?$/i.exec(command);
  if (m) {
    const dir = (m[1] || "down").toLowerCase();
    const ticks = Math.min(20, Math.max(1, Number(m[3] || (/more/i.test(m[2] || "") ? 8 : 3))));
    const dx = dir === "left" ? -ticks : dir === "right" ? ticks : 0;
    const dy = dir === "down" ? ticks : dir === "up" ? -ticks : 0;
    const action: { type: "scroll"; dx?: number; dy?: number } = { type: "scroll" };
    if (dx) action.dx = dx;
    if (dy) action.dy = dy;
    return { action, summary: `Scrolled ${dir} ${ticks} ticks.` };
  }

  return null;
}

function strippedOpenInput(raw: string): string {
  return raw
    .replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/i, "")
    .replace(/^(?:can you |could you |would you |will you )/i, "")
    .replace(/^please[, ]+/i, "")
    .trim();
}
