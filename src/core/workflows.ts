/**
 * Local live workflows: named sequences of live command lines stored under
 * ~/.config/opendive/workflows.json (mode 0600). Commands stay cursor-only:
 * launch lines ("open ...", "launch ...") are rejected when saving or running.
 *
 * Pure parser plus small disk store so tests can use a temp directory.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseLiveLine, parseLiveLines, type LiveLine } from "./liveCommands";

export interface Workflow {
  name: string;
  lines: string[];
  updatedAt?: string;
}

export interface WorkflowFile {
  version: 1;
  workflows: Workflow[];
}

export const WORKFLOW_MAX_LINES = 40;
export const WORKFLOW_MAX_NAME = 48;

export function defaultWorkflowsFile(configDir = path.join(os.homedir(), ".config", "opendive")): string {
  return path.join(configDir, "workflows.json");
}

export function normalizeWorkflowName(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 _-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, WORKFLOW_MAX_NAME);
}

export function splitWorkflowLines(raw: string | string[]): string[] {
  if (Array.isArray(raw)) return raw.map((line) => String(line || "").trim()).filter(Boolean);
  return String(raw || "")
    .split(/\s*;\s*|\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface WorkflowLineCheck {
  ok: boolean;
  lines: string[];
  error?: string;
}

/**
 * Validate workflow lines using the live command grammar. Reject launches
 * (cursor-only policy) and terminal control lines that would end a batch.
 */
export function validateWorkflowLines(raw: string | string[]): WorkflowLineCheck {
  const lines = splitWorkflowLines(raw);
  if (!lines.length) return { ok: false, lines: [], error: "A workflow needs at least one command line." };
  if (lines.length > WORKFLOW_MAX_LINES) {
    return { ok: false, lines: [], error: `A workflow can hold at most ${WORKFLOW_MAX_LINES} lines.` };
  }
  const accepted: string[] = [];
  for (const line of lines) {
    const parsed = parseLiveLine(line);
    if (!parsed) return { ok: false, lines: [], error: `Unsupported workflow line: ${line.slice(0, 60)}` };
    if (parsed.kind === "action" && parsed.action.type === "launch") {
      return {
        ok: false,
        lines: [],
        error: "Launch lines are not allowed in workflows. Use visible cursor actions instead (cursor-only policy).",
      };
    }
    if (parsed.kind === "done" || parsed.kind === "say") {
      return { ok: false, lines: [], error: "Workflows hold desktop action lines only; done and say are not allowed." };
    }
    accepted.push(parsed.raw);
  }
  return { ok: true, lines: accepted };
}

export type WorkflowCommand =
  | { kind: "save"; name: string; lines: string[]; error?: string }
  | { kind: "run"; name: string }
  | { kind: "list" }
  | { kind: "delete"; name: string };

/**
 * Parse local workflow phrases:
 *   "workflow save scroll test: scroll down 2; zoom in"
 *   "save workflow scroll test: ..."
 *   "run workflow scroll test"
 *   "list workflows"
 *   "delete workflow scroll test"
 */
export function parseWorkflowCommand(input: string): WorkflowCommand | null {
  const text = String(input || "")
    .trim()
    .replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/i, "")
    .replace(/^(?:please\s+)/i, "")
    .replace(/[, ]+please$/i, "")
    .trim();
  if (!text) return null;

  let m = /^(?:workflow\s+save|save\s+workflow)\s+([^:]+?)\s*[:]\s*([\s\S]+)$/i.exec(text);
  if (m) {
    const name = normalizeWorkflowName(m[1]);
    if (!name) return null;
    const check = validateWorkflowLines(m[2].replace(/[.!?]+$/g, ""));
    if (!check.ok) return { kind: "save", name, lines: [], error: check.error };
    return { kind: "save", name, lines: check.lines };
  }
  m = /^(?:run|play|start)\s+(?:the\s+)?workflow\s+(.+)$/i.exec(text);
  if (m) {
    const name = normalizeWorkflowName(m[1].replace(/[.!?]+$/g, ""));
    return name ? { kind: "run", name } : null;
  }
  if (/^(?:list|show)\s+(?:the\s+)?workflows$/i.test(text.replace(/[.!?]+$/g, ""))) {
    return { kind: "list" };
  }
  m = /^delete\s+(?:the\s+)?workflow\s+(.+)$/i.exec(text);
  if (m) {
    const name = normalizeWorkflowName(m[1].replace(/[.!?]+$/g, ""));
    return name ? { kind: "delete", name } : null;
  }
  return null;
}

export interface WorkflowStoreFs {
  existsSync(p: string): boolean;
  readFileSync(p: string, encoding: "utf8"): string;
  mkdirSync(p: string, options: { recursive: true; mode?: number }): void;
  writeFileSync(p: string, data: string, options: { encoding: "utf8"; mode?: number }): void;
  renameSync(from: string, to: string): void;
  chmodSync(p: string, mode: number): void;
}

const defaultFs: WorkflowStoreFs = fs;

export function loadWorkflows(file: string, fops: WorkflowStoreFs = defaultFs): Workflow[] {
  try {
    if (!fops.existsSync(file)) return [];
    const parsed = JSON.parse(fops.readFileSync(file, "utf8")) as Partial<WorkflowFile>;
    const list = Array.isArray(parsed?.workflows) ? parsed.workflows : [];
    const out: Workflow[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const name = normalizeWorkflowName(String((item as Workflow).name || ""));
      const lines = Array.isArray((item as Workflow).lines) ? (item as Workflow).lines.map(String) : [];
      if (!name || !lines.length) continue;
      const check = validateWorkflowLines(lines);
      if (!check.ok) continue;
      out.push({
        name,
        lines: check.lines,
        updatedAt: typeof (item as Workflow).updatedAt === "string" ? (item as Workflow).updatedAt : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveWorkflows(file: string, workflows: Workflow[], fops: WorkflowStoreFs = defaultFs): void {
  const dir = path.dirname(file);
  fops.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const payload: WorkflowFile = {
    version: 1,
    workflows: workflows.map((w) => ({ name: w.name, lines: w.lines, updatedAt: w.updatedAt })),
  };
  const tmp = `${file}.tmp-${process.pid}`;
  fops.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    fops.chmodSync(tmp, 0o600);
  } catch {
    /* non-fatal on filesystems without POSIX modes */
  }
  fops.renameSync(tmp, file);
  try {
    fops.chmodSync(file, 0o600);
  } catch {
    /* non-fatal */
  }
  try {
    fops.chmodSync(dir, 0o700);
  } catch {
    /* non-fatal */
  }
}

export function upsertWorkflow(
  file: string,
  name: string,
  lines: string[],
  fops: WorkflowStoreFs = defaultFs,
  now = new Date(),
): { ok: boolean; error?: string; workflow?: Workflow; workflows: Workflow[] } {
  const normalized = normalizeWorkflowName(name);
  if (!normalized) return { ok: false, error: "Workflow name is required.", workflows: loadWorkflows(file, fops) };
  const check = validateWorkflowLines(lines);
  if (!check.ok) return { ok: false, error: check.error, workflows: loadWorkflows(file, fops) };
  const workflows = loadWorkflows(file, fops);
  const workflow: Workflow = { name: normalized, lines: check.lines, updatedAt: now.toISOString() };
  const index = workflows.findIndex((w) => w.name === normalized);
  if (index >= 0) workflows[index] = workflow;
  else workflows.push(workflow);
  saveWorkflows(file, workflows, fops);
  return { ok: true, workflow, workflows };
}

export function deleteWorkflow(
  file: string,
  name: string,
  fops: WorkflowStoreFs = defaultFs,
): { ok: boolean; removed: boolean; workflows: Workflow[] } {
  const normalized = normalizeWorkflowName(name);
  const workflows = loadWorkflows(file, fops);
  const next = workflows.filter((w) => w.name !== normalized);
  const removed = next.length !== workflows.length;
  if (removed) saveWorkflows(file, next, fops);
  return { ok: removed, removed, workflows: next };
}

export function findWorkflow(workflows: Workflow[], name: string): Workflow | null {
  const normalized = normalizeWorkflowName(name);
  return workflows.find((w) => w.name === normalized) || null;
}

/** Parse a stored workflow into executable live lines (validated cursor-only). */
export function workflowLiveLines(workflow: Workflow): { commands: LiveLine[]; rejected: string[] } {
  return parseLiveLines(workflow.lines);
}
