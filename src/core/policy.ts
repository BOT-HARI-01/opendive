/**
 * Deterministic safety policy. This runs outside the model and decides when a
 * human must approve before the executor is allowed to act.
 */
import type { Action, ActionRecord } from "../types";

export const RISKY_WORD_RE =
  /\b(send|submit|delete|remove|erase|purchase|buy|pay|payment|checkout|order|publish|post|tweet|transfer|book|subscribe|unsubscribe|drop|truncate|confirm|sign|archive|reset)\b/i;

export const DANGEROUS_TYPED_RE =
  /^\s*(rm\s+-[a-z]*[rf]|sudo\b|dd\s+if=|mkfs|chmod\s+-R|chown\s+-R|shutdown|reboot|poweroff|systemctl\s+(stop|disable)|curl\b[^|]*\|\s*(ba)?sh|wget\b[^|]*\|\s*(ba)?sh)/i;

function textSinceLastClick(history: ActionRecord[]): string {
  const recent = history.slice(-5);
  return recent
    .filter((r) => r.action.type === "type" && r.action.text)
    .map((r) => r.action.text)
    .join("\n");
}

/** True when the task or recently typed content is about a consequential action. */
export function isRiskyContext(task: string, history: ActionRecord[]): boolean {
  if (RISKY_WORD_RE.test(task)) return true;
  return RISKY_WORD_RE.test(textSinceLastClick(history));
}

/**
 * Decide if an action needs explicit human confirmation before execution.
 * Kept intentionally simple and deterministic for the MVP:
 *  - Enter/Return in a risky context (send, submit, pay, delete, ...)
 *  - a click after typing in a risky context (e.g. clicking Send)
 *  - typing an obviously destructive shell command
 */
export function requiresConfirmation(action: Action, task: string, history: ActionRecord[]): boolean {
  if (action.type === "type" && action.text && DANGEROUS_TYPED_RE.test(action.text)) return true;
  if (action.type === "key") {
    const chord = (action.keys || []).join("+").toLowerCase();
    if (/(^|\+)(enter|return)(\+|$)/.test(chord) && isRiskyContext(task, history)) return true;
  }
  if (action.type === "click" || action.type === "double_click" || action.type === "right_click") {
    const typedRecently = history.slice(-4).some((r) => r.action.type === "type");
    if (typedRecently && isRiskyContext(task, history)) return true;
  }
  return false;
}

export function confirmationQuestion(action: Action, task: string): string {
  if (action.type === "key") return `Approve pressing ${(action.keys || []).join("+")} to continue with a consequential action?`;
  if (action.type === "click" || action.type === "double_click" || action.type === "right_click") {
    return "Approve this click? It looks like a consequential action (send/submit/delete/pay).";
  }
  if (action.type === "type") return "Approve typing this text? It looks like a dangerous command.";
  return `Approve this ${action.type} action? Task: ${task.slice(0, 120)}`;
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

  let m = /^type\s+([\s\S]+)$/i.exec(raw);
  if (m) {
    return {
      action: { type: "type", text: m[1] },
      summary: `Typed ${m[1].length} characters.`,
    };
  }

  m = /^label\s+([\s\S]+)$/i.exec(raw);
  if (m) {
    return {
      action: { type: "annotate", text: m[1].slice(0, 200), x: 500, y: 400, color: "#c8ff4d" },
      summary: "Label shown.",
    };
  }

  m = /^press\s+([a-z0-9+_\-\s]+)$/i.exec(raw);
  if (m) {
    const keys = m[1].trim().split(/\s*\+\s*/).map((k) => k.trim()).filter(Boolean);
    if (keys.length > 0) return { action: { type: "key", keys }, summary: `Pressed ${keys.join("+")}.` };
  }

  const openRaw = raw
    .replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/i, "")
    .replace(/^(?:can you |could you |would you |will you )/i, "")
    .replace(/^please[, ]+/i, "")
    .trim();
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

  m = /^scroll\s+(up|down)(?:\s+(\d+))?$/i.exec(raw);
  if (m) {
    const ticks = Math.min(20, Math.max(1, Number(m[2] || 3)));
    return {
      action: { type: "scroll", dy: m[1].toLowerCase() === "down" ? ticks : -ticks },
      summary: `Scrolled ${m[1].toLowerCase()} ${ticks} ticks.`,
    };
  }

  return null;
}
