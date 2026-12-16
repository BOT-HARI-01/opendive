/**
 * Local command lane for live voice sessions.
 *
 * Only a small, safe set of commands runs locally while the realtime model is
 * connected: vertical scroll, tab switching, page zoom, and a clear stop.
 * Open, launch, type, click and arbitrary key chords stay with the model.
 */
import { parseLocalCommand } from "./policy";
import { findWorkflow, parseWorkflowCommand, type Workflow } from "./workflows";
import type { Action } from "../types";

export const LOCAL_SUPPRESS_WINDOW_MS = 2500;
/** How long a show_numbers list stays valid for spoken "click number N". */
export const NUMBERED_SELECTION_TTL_MS = 60_000;

export interface NumberedControl {
  n: number;
  click_x: number;
  click_y: number;
  name?: string;
  box?: number[];
}

export type LiveLocalCommand =
  | { kind: "scroll"; action: Action; summary: string; phrase: string; signature: string }
  | { kind: "key"; action: Action; summary: string; phrase: string; signature: string }
  | { kind: "click-number"; action: Action; n: number; summary: string; phrase: string; signature: string }
  | { kind: "workflow-run"; workflow: string; lines: string[]; summary: string; phrase: string; signature: string }
  | { kind: "workflow-save"; workflow: string; lines: string[]; summary: string; phrase: string; signature: string }
  | { kind: "workflow-delete"; workflow: string; summary: string; phrase: string; signature: string }
  | { kind: "workflow-list"; summary: string; phrase: string; signature: "workflow-list" }
  | { kind: "stop"; action: null; summary: string; phrase: string; signature: "stop" };

export interface LiveLocalParseContext {
  numbered?: NumberedControl[];
  workflows?: Workflow[];
}

export interface NumberedSelection {
  n: number;
  control: NumberedControl;
}

/** Parse "click number 3", "click 3", "press 3" against the latest badge list. */
export function parseNumberedSelection(input: string, numbered: NumberedControl[] | undefined): NumberedSelection | null {
  if (!numbered?.length) return null;
  const text = stripWrapper(input)
    .toLowerCase()
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const m = /^(?:click|press|choose|select|tap)\s+(?:number\s+|#\s*)?(\d{1,2})$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  const control = numbered.find((item) => item.n === n);
  if (!control) return null;
  if (!Number.isFinite(control.click_x) || !Number.isFinite(control.click_y)) return null;
  return { n, control };
}

const ALLOWED_LOCAL_CHORDS = new Set(["ctrl+tab", "ctrl+shift+tab", "ctrl+plus", "ctrl+minus", "ctrl+0"]);
const STOP_PHRASES = new Set([
  "stop",
  "stop it",
  "stop now",
  "stop that",
  "stop acting",
  "stop the task",
  "stop everything",
  "halt",
]);

function stripWrapper(input: string): string {
  return String(input || "")
    .trim()
    .replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/i, "")
    .replace(/^(?:can you |could you |would you |will you )/i, "")
    .replace(/^please[, ]+/i, "")
    .replace(/[, ]+please$/i, "")
    .trim();
}

function cleanStopPhrase(input: string): string {
  return stripWrapper(input)
    .toLowerCase()
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Stable signature used to match local executions against model act batches. */
export function localActionSignature(action: Action): string {
  if (action.type === "scroll") {
    return `scroll:${Math.round(action.dx ?? 0)}:${Math.round(action.dy ?? 0)}`;
  }
  if (action.type === "key") {
    const keys = (action.keys || []).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
    return `key:${keys.join("+")}`;
  }
  return `${action.type}:${action.target ?? ""}:${action.text ?? ""}:${action.x ?? ""}:${action.y ?? ""}`;
}

/** Parse a spoken transcript into an allowed live local command, or null. */
export function parseLiveLocalCommand(input: string, context: LiveLocalParseContext = {}): LiveLocalCommand | null {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const stop = cleanStopPhrase(raw);
  if (STOP_PHRASES.has(stop)) {
    return { kind: "stop", action: null, summary: "Stopped.", phrase: raw, signature: "stop" };
  }
  const numbered = parseNumberedSelection(raw, context.numbered);
  if (numbered) {
    const label = numbered.control.name ? ` "${numbered.control.name}"` : "";
    const action: Action = { type: "click", x: numbered.control.click_x, y: numbered.control.click_y };
    return {
      kind: "click-number",
      action,
      n: numbered.n,
      summary: `Clicked control ${numbered.n}${label}.`,
      phrase: raw,
      signature: `click-number:${numbered.n}`,
    };
  }
  const workflowCommand = parseWorkflowCommand(raw);
  if (workflowCommand) {
    if (workflowCommand.kind === "list") {
      const names = (context.workflows || []).map((w) => w.name);
      return {
        kind: "workflow-list",
        summary: names.length ? `Workflows: ${names.join(", ")}.` : "No workflows saved.",
        phrase: raw,
        signature: "workflow-list",
      };
    }
    if (workflowCommand.kind === "save") {
      if (workflowCommand.error) return null;
      return {
        kind: "workflow-save",
        workflow: workflowCommand.name,
        lines: workflowCommand.lines,
        summary: `Saved workflow ${workflowCommand.name} with ${workflowCommand.lines.length} line${workflowCommand.lines.length === 1 ? "" : "s"}.`,
        phrase: raw,
        signature: `workflow-save:${workflowCommand.name}`,
      };
    }
    if (workflowCommand.kind === "delete") {
      return {
        kind: "workflow-delete",
        workflow: workflowCommand.name,
        summary: `Deleted workflow ${workflowCommand.name}.`,
        phrase: raw,
        signature: `workflow-delete:${workflowCommand.name}`,
      };
    }
    const found = findWorkflow(context.workflows || [], workflowCommand.name);
    if (!found) return null;
    return {
      kind: "workflow-run",
      workflow: found.name,
      lines: found.lines,
      summary: `Running workflow ${found.name} (${found.lines.length} line${found.lines.length === 1 ? "" : "s"}).`,
      phrase: raw,
      signature: `workflow-run:${found.name}`,
    };
  }
  const parsed = parseLocalCommand(raw);
  if (!parsed) return null;
  const action = parsed.action;
  if (action.type === "scroll") {
    // Only vertical scroll at the current pointer; horizontal scroll stays remote.
    if (!action.dy || action.dx) return null;
    const normalized: Action = { type: "scroll", dx: 0, dy: Math.round(action.dy) };
    return {
      kind: "scroll",
      action: normalized,
      summary: parsed.summary,
      phrase: raw,
      signature: localActionSignature(normalized),
    };
  }
  if (action.type === "key") {
    const keys = (action.keys || []).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
    const chord = keys.join("+");
    if (!ALLOWED_LOCAL_CHORDS.has(chord)) return null;
    // Generic "press KEY" commands remain model-owned; only built-in tab/zoom
    // phrases run locally.
    const phrase = stripWrapper(raw).replace(/[.!?,;:]+$/g, "").trim();
    if (/^press\b/i.test(phrase)) return null;
    const normalized: Action = { type: "key", keys };
    return {
      kind: "key",
      action: normalized,
      summary: parsed.summary,
      phrase: raw,
      signature: localActionSignature(normalized),
    };
  }
  // launch/open, type, click, annotate and arbitrary actions are never local in live mode.
  return null;
}

export interface LocalExecutionRecord {
  signature: string;
  summary: string;
  at: number;
}

export function recordLocalExecution(
  records: LocalExecutionRecord[],
  signature: string,
  summary: string,
  now: number,
  keepMs = 10_000,
  max = 12,
): LocalExecutionRecord[] {
  const next = [...records, { signature, summary, at: now }].filter((r) => now - r.at <= keepMs);
  return next.slice(-Math.max(1, max));
}

/**
 * Return the recent local execution that already covers a model act batch, or
 * null. Every action in the batch must match a local execution inside the
 * suppression window so unrelated actions in a mixed batch still run.
 */
export function findDuplicateLocalExecution(
  actionSignatures: string[],
  records: LocalExecutionRecord[],
  now: number,
  windowMs = LOCAL_SUPPRESS_WINDOW_MS,
): LocalExecutionRecord | null {
  if (!actionSignatures.length) return null;
  const fresh = records.filter((r) => now >= r.at && now - r.at <= windowMs);
  if (!fresh.length) return null;
  let last: LocalExecutionRecord | null = null;
  for (const signature of actionSignatures) {
    const hit = fresh.find((r) => r.signature === signature);
    if (!hit) return null;
    last = hit;
  }
  return last;
}

export function localCommandNote(command: LiveLocalCommand): string {
  return `Already handled locally: ${command.summary} Do not repeat this action.`;
}

export interface EarlyTranscriptLike {
  text: string;
  latencyMs?: number;
  model?: string;
}

export interface LocalTranscriptResult {
  text: string;
  source: "early" | "fallback" | "none";
}

/**
 * Use the speculative early Whisper transcript when it produced text; only
 * fall back to a fresh local transcription if early transcription was skipped,
 * aborted or empty.
 */
export async function resolveLiveLocalTranscript(
  early: Promise<EarlyTranscriptLike | null | undefined> | undefined,
  fallback?: ((signal?: AbortSignal) => Promise<EarlyTranscriptLike | null | undefined>) | null,
  signal?: AbortSignal,
): Promise<LocalTranscriptResult> {
  if (early) {
    try {
      const result = await early;
      const text = String(result?.text ?? "").trim();
      if (text) return { text, source: "early" };
    } catch {
      /* fall back below */
    }
  }
  if (signal?.aborted) return { text: "", source: "none" };
  if (fallback) {
    try {
      const result = await fallback(signal);
      const text = String(result?.text ?? "").trim();
      if (text) return { text, source: "fallback" };
    } catch {
      /* ignore */
    }
  }
  return { text: "", source: "none" };
}
