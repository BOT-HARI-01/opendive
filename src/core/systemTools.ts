/**
 * General whole-computer system tool layer.
 *
 * Pure validation, mode gating, safety classification and execution
 * orchestration over an injectable backend. Used by the live `system` tool and
 * by tests with a fake backend; the real fs/process/desktop backend lives in
 * src/platform/systemTools.ts.
 */
import { DANGEROUS_TYPED_RE } from "./policy";
import { controlModeInfo, modeAllowsSystemTools, modeAllowsVisibleInput, type ControlMode } from "./controlMode";
import { parseLiveLines } from "./liveCommands";

export type SystemOp =
  | "read_file"
  | "write_file"
  | "list_dir"
  | "search_files"
  | "mkdir"
  | "move_path"
  | "copy_path"
  | "delete_path"
  | "run_command"
  | "get_setting"
  | "set_setting"
  | "list_windows"
  | "focus_window"
  | "close_window"
  | "list_apps"
  | "launch_app"
  | "clipboard_read"
  | "clipboard_write"
  | "workflow_run";

export const SYSTEM_OPS: readonly SystemOp[] = [
  "read_file",
  "write_file",
  "list_dir",
  "search_files",
  "mkdir",
  "move_path",
  "copy_path",
  "delete_path",
  "run_command",
  "get_setting",
  "set_setting",
  "list_windows",
  "focus_window",
  "close_window",
  "list_apps",
  "launch_app",
  "clipboard_read",
  "clipboard_write",
  "workflow_run",
];

export type SystemCall =
  | { op: "read_file"; path: string }
  | { op: "write_file"; path: string; content: string; append?: boolean }
  | { op: "list_dir"; path: string }
  | { op: "search_files"; query: string; root?: string; maxResults?: number }
  | { op: "mkdir"; path: string }
  | { op: "move_path"; from: string; to: string }
  | { op: "copy_path"; from: string; to: string }
  | { op: "delete_path"; path: string }
  | { op: "run_command"; command: string; cwd?: string; timeoutMs?: number }
  | { op: "get_setting"; schema: string; key: string }
  | { op: "set_setting"; schema: string; key: string; value: string }
  | { op: "list_windows" }
  | { op: "focus_window"; window: string }
  | { op: "close_window"; window: string }
  | { op: "list_apps"; query?: string }
  | { op: "launch_app"; target: string }
  | { op: "clipboard_read" }
  | { op: "clipboard_write"; text: string }
  | { op: "workflow_run"; description?: string; steps: WorkflowStep[] };

export type WorkflowStep =
  | { kind: "call"; call: Exclude<SystemCall, { op: "workflow_run" }> }
  | { kind: "act"; lines: string[] };

export interface SystemDirEntry {
  name: string;
  type: "file" | "dir" | "other";
  size?: number;
}

export interface SystemWindow {
  id: string;
  title: string;
  app?: string;
  pid?: number;
}

export interface SystemCommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SystemBackend {
  readonly home?: string;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string, opts?: { append?: boolean }): Promise<void>;
  listDir(path: string): Promise<SystemDirEntry[]>;
  searchFiles(query: string, root?: string, maxResults?: number): Promise<string[]>;
  mkdir(path: string): Promise<void>;
  movePath(from: string, to: string): Promise<void>;
  copyPath(from: string, to: string): Promise<void>;
  deletePath(path: string): Promise<void>;
  runCommand(command: string, cwd?: string, timeoutMs?: number): Promise<SystemCommandResult>;
  getSetting(schema: string, key: string): Promise<string>;
  setSetting(schema: string, key: string, value: string): Promise<void>;
  listWindows(): Promise<SystemWindow[]>;
  focusWindow(window: string): Promise<void>;
  closeWindow(window: string): Promise<void>;
  listApps(query?: string): Promise<Array<{ name: string; id: string; running?: boolean }>>;
  launchApp(target: string): Promise<void>;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;
}

export interface ParseSystemResult {
  ok: boolean;
  call?: SystemCall;
  error?: string;
}

export interface ValidateSystemOptions {
  home?: string;
}

const PROTECTED_DELETE_PATHS = new Set([
  "/",
  "/*",
  "/home",
  "/home/*",
  "/users",
  "/users/*",
  "/usr",
  "/usr/*",
  "/etc",
  "/etc/*",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/boot",
  "/var",
  "/dev",
  "/proc",
  "/sys",
  "~",
  "~/",
  "$home",
  "${home}",
  "c:\\",
  "c:/",
]);

function cleanString(value: unknown, field: string, max: number, allowEmpty = false): string | { error: string } {
  if (typeof value !== "string") return { error: `${field} must be a string` };
  if (value.includes("\0")) return { error: `${field} contains a NUL byte` };
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) return { error: `${field} is required` };
  if (value.length > max) return { error: `${field} is too long (max ${max})` };
  return trimmed;
}

function cleanPath(value: unknown, field = "path"): string | { error: string } {
  const clean = cleanString(value, field, 1024);
  if (typeof clean !== "string") return clean;
  if (/[\r\n]/.test(clean)) return { error: `${field} must be a single-line path` };
  return clean;
}

function cleanIdentifier(value: unknown, field: string): string | { error: string } {
  const clean = cleanString(value, field, 200);
  if (typeof clean !== "string") return clean;
  if (!/^[A-Za-z0-9_.-]+$/.test(clean)) return { error: `${field} is not a valid identifier` };
  return clean;
}

function isProtectedDelete(path: string, home?: string): boolean {
  const lower = path.trim().toLowerCase().replace(/\/+$/, "") || "/";
  if (PROTECTED_DELETE_PATHS.has(lower)) return true;
  if (/^\/home\/[^/]+$/i.test(lower) || /^\/users\/[^/]+$/i.test(lower)) return true;
  if (lower === "/home" || lower === "/users" || lower === "/usr" || lower === "/etc" || lower === "/var") return true;
  if (home) {
    const h = home.trim().toLowerCase().replace(/\/+$/, "");
    if (h && lower === h) return true;
  }
  return false;
}

function stepFromRaw(
  raw: unknown,
  opts: ValidateSystemOptions,
): { ok: true; step: WorkflowStep } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "workflow steps must be objects" };
  const obj = raw as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(obj, "act")) {
    if (!Array.isArray(obj.act) || obj.act.length === 0 || obj.act.length > 20) {
      return { ok: false, error: "act step needs an array of 1-20 lines" };
    }
    const lines: string[] = [];
    for (const line of obj.act) {
      if (typeof line !== "string" || !line.trim() || line.length > 600) {
        return { ok: false, error: "act lines must be non-empty strings up to 600 chars" };
      }
      lines.push(line.trim());
    }
    const parsed = parseLiveLines(lines);
    if (parsed.rejected.length || !parsed.commands.length) {
      return { ok: false, error: `invalid act lines: ${parsed.rejected.join(" | ") || "no commands"}` };
    }
    return { ok: true, step: { kind: "act", lines } };
  }
  const parsed = parseSystemCall(obj, opts, true);
  if (!parsed.ok || !parsed.call) return { ok: false, error: parsed.error || "invalid workflow step" };
  if (parsed.call.op === "workflow_run") return { ok: false, error: "nested workflows are not allowed" };
  return { ok: true, step: { kind: "call", call: parsed.call } };
}

/** Validate and normalize an untrusted tool-call object. */
export function parseSystemCall(raw: unknown, opts: ValidateSystemOptions = {}, allowWorkflow = true): ParseSystemResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "system tool request must be an object" };
  const a = raw as Record<string, unknown>;
  const opRaw = typeof a.op === "string" ? a.op.trim().toLowerCase() : "";
  if (!SYSTEM_OPS.includes(opRaw as SystemOp)) return { ok: false, error: `unsupported system op "${opRaw || "(missing)"}"` };
  const op = opRaw as SystemOp;

  switch (op) {
    case "read_file":
    case "list_dir":
    case "mkdir":
    case "delete_path": {
      const path = cleanPath(a.path);
      if (typeof path !== "string") return { ok: false, error: path.error };
      if (op === "delete_path" && isProtectedDelete(path, opts.home)) {
        return { ok: false, error: `refusing to delete protected path ${JSON.stringify(path)}` };
      }
      return { ok: true, call: { op, path } as SystemCall };
    }
    case "write_file": {
      const path = cleanPath(a.path);
      if (typeof path !== "string") return { ok: false, error: path.error };
      const content = cleanString(a.content, "content", 1_000_000, true);
      if (typeof content !== "string") return { ok: false, error: content.error };
      if (a.content === undefined || a.content === null) return { ok: false, error: "content is required" };
      // Preserve leading/trailing whitespace exactly; only reject NUL/length.
      const rawContent = String(a.content);
      if (rawContent.length > 1_000_000) return { ok: false, error: "content is too long (max 1000000)" };
      if (rawContent.includes("\0")) return { ok: false, error: "content contains a NUL byte" };
      return { ok: true, call: { op, path, content: rawContent, append: a.append === true } };
    }
    case "search_files": {
      const query = cleanString(a.query, "query", 200);
      if (typeof query !== "string") return { ok: false, error: query.error };
      let root: string | undefined;
      if (a.root !== undefined && a.root !== null && a.root !== "") {
        const clean = cleanPath(a.root, "root");
        if (typeof clean !== "string") return { ok: false, error: clean.error };
        root = clean;
      }
      let maxResults: number | undefined;
      if (a.maxResults !== undefined) {
        const n = Number(a.maxResults);
        if (!Number.isFinite(n) || n < 1) return { ok: false, error: "maxResults must be a positive number" };
        maxResults = Math.min(100, Math.round(n));
      }
      return { ok: true, call: { op, query, root, maxResults } };
    }
    case "move_path":
    case "copy_path": {
      const from = cleanPath(a.from, "from");
      if (typeof from !== "string") return { ok: false, error: from.error };
      const to = cleanPath(a.to, "to");
      if (typeof to !== "string") return { ok: false, error: to.error };
      if (from === to) return { ok: false, error: "from and to must differ" };
      if (op === "move_path" && isProtectedDelete(from, opts.home)) {
        return { ok: false, error: `refusing to move protected path ${JSON.stringify(from)}` };
      }
      return { ok: true, call: { op, from, to } as SystemCall };
    }
    case "run_command": {
      const command = cleanString(a.command, "command", 4000);
      if (typeof command !== "string") return { ok: false, error: command.error };
      let cwd: string | undefined;
      if (a.cwd !== undefined && a.cwd !== null && a.cwd !== "") {
        const clean = cleanPath(a.cwd, "cwd");
        if (typeof clean !== "string") return { ok: false, error: clean.error };
        cwd = clean;
      }
      let timeoutMs = 30_000;
      if (a.timeoutMs !== undefined) {
        const n = Number(a.timeoutMs);
        if (!Number.isFinite(n)) return { ok: false, error: "timeoutMs must be a number" };
        timeoutMs = Math.min(120_000, Math.max(100, Math.round(n)));
      }
      return { ok: true, call: { op, command, cwd, timeoutMs } };
    }
    case "get_setting":
    case "set_setting": {
      const schema = cleanIdentifier(a.schema, "schema");
      if (typeof schema !== "string") return { ok: false, error: schema.error };
      const key = cleanIdentifier(a.key, "key");
      if (typeof key !== "string") return { ok: false, error: key.error };
      if (op === "get_setting") return { ok: true, call: { op, schema, key } };
      if (typeof a.value !== "string" || !a.value.trim()) return { ok: false, error: "value is required" };
      if (a.value.length > 1000 || a.value.includes("\0") || /[\r\n]/.test(a.value)) {
        return { ok: false, error: "setting value must be a single line up to 1000 chars" };
      }
      return { ok: true, call: { op, schema, key, value: a.value.trim() } };
    }
    case "list_windows":
      return { ok: true, call: { op } };
    case "focus_window":
    case "close_window": {
      const window = cleanString(a.window, "window", 200);
      if (typeof window !== "string") return { ok: false, error: window.error };
      if (/[\r\n]/.test(window)) return { ok: false, error: "window must be a single line" };
      return { ok: true, call: { op, window } as SystemCall };
    }
    case "list_apps": {
      let query: string | undefined;
      if (a.query !== undefined && a.query !== null) {
        const clean = cleanString(a.query, "query", 200, true);
        if (typeof clean !== "string") return { ok: false, error: clean.error };
        query = clean || undefined;
      }
      return { ok: true, call: { op, query } };
    }
    case "launch_app": {
      const target = cleanString(a.target, "target", 400);
      if (typeof target !== "string") return { ok: false, error: target.error };
      if (/[\r\n]/.test(target)) return { ok: false, error: "target must be a single line" };
      return { ok: true, call: { op, target } };
    }
    case "clipboard_read":
      return { ok: true, call: { op } };
    case "clipboard_write": {
      if (typeof a.text !== "string" || a.text.includes("\0")) return { ok: false, error: "text must be a string without NUL bytes" };
      if (a.text.length > 100_000) return { ok: false, error: "text is too long (max 100000 chars)" };
      return { ok: true, call: { op, text: a.text } };
    }
    case "workflow_run": {
      if (!allowWorkflow) return { ok: false, error: "nested workflows are not allowed" };
      if (!Array.isArray(a.steps) || a.steps.length === 0 || a.steps.length > 20) {
        return { ok: false, error: "workflow_run needs 1-20 steps" };
      }
      const steps: WorkflowStep[] = [];
      for (let i = 0; i < a.steps.length; i += 1) {
        const step = stepFromRaw(a.steps[i], opts);
        if (!step.ok) return { ok: false, error: `step ${i + 1}: ${step.error}` };
        steps.push(step.step);
      }
      let description: string | undefined;
      if (a.description !== undefined && a.description !== null) {
        const clean = cleanString(a.description, "description", 300, true);
        if (typeof clean !== "string") return { ok: false, error: clean.error };
        description = clean || undefined;
      }
      return { ok: true, call: { op, description, steps } };
    }
    default:
      return { ok: false, error: `unsupported system op "${op}"` };
  }
}

/** Validate an untrusted request, alias kept for callers. */
export function validateSystemCall(raw: unknown, opts: ValidateSystemOptions = {}): ParseSystemResult {
  return parseSystemCall(raw, opts);
}

function quoteValueForSummary(value: string, max = 60): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 3))}...` : clean;
}

export function describeSystemCall(call: SystemCall): string {
  switch (call.op) {
    case "read_file":
      return `read ${call.path}`;
    case "write_file":
      return `${call.append ? "append" : "write"} ${call.content.length} chars to ${call.path}`;
    case "list_dir":
      return `list ${call.path}`;
    case "search_files":
      return `search files for "${quoteValueForSummary(call.query, 40)}"${call.root ? ` under ${call.root}` : ""}`;
    case "mkdir":
      return `mkdir ${call.path}`;
    case "move_path":
      return `move ${call.from} to ${call.to}`;
    case "copy_path":
      return `copy ${call.from} to ${call.to}`;
    case "delete_path":
      return `delete ${call.path}`;
    case "run_command":
      return `run command "${quoteValueForSummary(call.command, 70)}"`;
    case "get_setting":
      return `get ${call.schema} ${call.key}`;
    case "set_setting":
      return `set ${call.schema} ${call.key} to "${quoteValueForSummary(call.value, 50)}"`;
    case "list_windows":
      return "list open windows";
    case "focus_window":
      return `focus window ${call.window}`;
    case "close_window":
      return `close window ${call.window}`;
    case "list_apps":
      return call.query ? `list apps matching "${quoteValueForSummary(call.query, 40)}"` : "list apps";
    case "launch_app":
      return `launch ${call.target}`;
    case "clipboard_read":
      return "read clipboard";
    case "clipboard_write":
      return `write ${call.text.length} chars to clipboard`;
    case "workflow_run":
      return call.description
        ? `run workflow "${quoteValueForSummary(call.description, 60)}" (${call.steps.length} steps)`
        : `run workflow (${call.steps.length} steps)`;
  }
}

export type SystemRiskLevel = "read" | "mutate" | "dangerous";

export interface SystemRisk {
  level: SystemRiskLevel;
  confirm: boolean;
  summary: string;
  reason: string;
  question: string;
}

type SystemCallWithoutWorkflow = Exclude<SystemCall, { op: "workflow_run" }>;

function riskForSingle(call: SystemCallWithoutWorkflow, prefix = ""): SystemRisk {
  const summary = `${prefix}${describeSystemCall(call)}`;
  const read = (): SystemRisk => ({ level: "read", confirm: false, summary, reason: "read-only", question: "" });
  const mutate = (why: string, confirm = true): SystemRisk => ({
    level: "mutate",
    confirm,
    summary,
    reason: why,
    question: confirm ? `Approve system action: ${summary}?` : "",
  });
  const dangerous = (why: string, question?: string): SystemRisk => ({
    level: "dangerous",
    confirm: true,
    summary,
    reason: why,
    question: question || `Approve dangerous system action: ${summary}?`,
  });
  switch (call.op) {
    case "read_file":
    case "list_dir":
    case "search_files":
    case "get_setting":
    case "list_windows":
    case "list_apps":
    case "clipboard_read":
      return read();
    case "write_file":
      return mutate("writes a file");
    case "mkdir":
      return mutate("creates a directory", false);
    case "move_path":
      return mutate("moves or renames a path");
    case "copy_path":
      return mutate("copies a path");
    case "delete_path":
      return dangerous("deletes a path recursively", `Approve permanently deleting ${call.path}?`);
    case "run_command": {
      const danger = DANGEROUS_TYPED_RE.test(call.command) || /\brm\s+-[^\s]*[rf]|\bsudo\b|\bchmod\s+777\b|\bkillall\b/i.test(call.command);
      return danger
        ? dangerous("terminal command looks destructive", `Approve destructive terminal command: "${quoteValueForSummary(call.command, 90)}"?`)
        : mutate("runs a terminal command");
    }
    case "set_setting":
      return mutate("changes a system setting");
    case "focus_window":
      return mutate("focuses a window", false);
    case "close_window":
      return dangerous("closes a window that may hold unsaved work", `Approve closing window ${call.window}?`);
    case "launch_app":
      return mutate("launches an app or URL", false);
    case "clipboard_write":
      return mutate("replaces the clipboard", false);
  }
}

/** Deterministic safety classification. Never executes anything. */
export function assessSystemRisk(call: SystemCall, _ctx: { pathExists?: boolean } = {}): SystemRisk {
  if (call.op !== "workflow_run") return riskForSingle(call);
  let level: SystemRiskLevel = "read";
  let confirm = false;
  const reasons: string[] = [];
  for (let i = 0; i < call.steps.length; i += 1) {
    const step = call.steps[i];
    if (step.kind === "act") {
      level = "mutate";
      confirm = true;
      reasons.push(`step ${i + 1} uses visible pointer/keyboard input`);
      continue;
    }
    const risk = riskForSingle(step.call, `step ${i + 1}: `);
    if (risk.level === "dangerous") level = "dangerous";
    else if (risk.level === "mutate" && level === "read") level = "mutate";
    if (risk.confirm) confirm = true;
    if (risk.confirm || risk.level !== "read") reasons.push(`step ${i + 1} ${risk.reason}`);
  }
  const label = describeSystemCall(call);
  return {
    level,
    confirm,
    summary: label,
    reason: reasons.join("; ") || "workflow",
    question: confirm ? `Approve ${label}? It includes consequential or visible steps.` : "",
  };
}

export interface SystemExecutionOptions {
  mode: ControlMode;
  backend: SystemBackend;
  /** Ask the human; defaults to true, matching OPENDIVE_CONFIRM=1. */
  confirmActions?: boolean;
  requestConfirmation?: (question: string, signal?: AbortSignal) => Promise<boolean>;
  act?: (lines: string[], signal?: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
}

export interface SystemExecutionResult {
  ok: boolean;
  output: string;
  summary: string;
  error?: string;
  gated?: boolean;
  dryRun?: boolean;
  denied?: boolean;
  risk?: SystemRiskLevel;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function getPath(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === "string" ? v : "";
}

async function runSingleCall(
  call: SystemCallWithoutWorkflow,
  opts: SystemExecutionOptions,
): Promise<SystemExecutionResult> {
  const risk = assessSystemRisk(call);
  const summary = risk.summary;
  if (opts.signal?.aborted) return { ok: false, summary, output: "Aborted.", error: "aborted", risk: risk.level };
  if ((opts.confirmActions ?? true) && risk.confirm) {
    if (!opts.requestConfirmation) {
      return {
        ok: false,
        summary,
        output: `Confirmation is required for ${summary}, but no confirmation channel is available. Nothing was executed.`,
        error: "confirmation unavailable",
        risk: risk.level,
      };
    }
    const approved = await opts.requestConfirmation(risk.question, opts.signal);
    if (!approved) {
      return { ok: false, summary, output: `Denied by user: ${summary} was not executed.`, denied: true, error: "denied by user", risk: risk.level };
    }
  }
  if (opts.signal?.aborted) return { ok: false, summary, output: "Aborted.", error: "aborted", risk: risk.level };
  const b = opts.backend;
  try {
    switch (call.op) {
      case "read_file": {
        const content = await b.readFile(call.path);
        return { ok: true, summary, output: content, risk: risk.level };
      }
      case "write_file": {
        await b.writeFile(call.path, call.content, { append: call.append });
        return {
          ok: true,
          summary,
          output: `${call.append ? "Appended" : "Wrote"} ${call.content.length} chars to ${call.path}.`,
          risk: risk.level,
        };
      }
      case "list_dir": {
        const entries = await b.listDir(call.path);
        return { ok: true, summary, output: JSON.stringify(entries), risk: risk.level };
      }
      case "search_files": {
        const hits = await b.searchFiles(call.query, call.root, call.maxResults);
        return { ok: true, summary, output: JSON.stringify(hits), risk: risk.level };
      }
      case "mkdir": {
        await b.mkdir(call.path);
        return { ok: true, summary, output: `Created directory ${call.path}.`, risk: risk.level };
      }
      case "move_path": {
        await b.movePath(call.from, call.to);
        return { ok: true, summary, output: `Moved ${call.from} to ${call.to}.`, risk: risk.level };
      }
      case "copy_path": {
        await b.copyPath(call.from, call.to);
        return { ok: true, summary, output: `Copied ${call.from} to ${call.to}.`, risk: risk.level };
      }
      case "delete_path": {
        await b.deletePath(call.path);
        return { ok: true, summary, output: `Deleted ${call.path}.`, risk: risk.level };
      }
      case "run_command": {
        const res = await b.runCommand(call.command, call.cwd, call.timeoutMs);
        const out = `exit ${res.code}${res.stdout ? `\nstdout:\n${res.stdout}` : ""}${res.stderr ? `\nstderr:\n${res.stderr}` : ""}`;
        return { ok: res.code === 0, summary, output: out, ...(res.code === 0 ? {} : { error: `exit ${res.code}` }), risk: risk.level };
      }
      case "get_setting": {
        const value = await b.getSetting(call.schema, call.key);
        return { ok: true, summary, output: value, risk: risk.level };
      }
      case "set_setting": {
        await b.setSetting(call.schema, call.key, call.value);
        return { ok: true, summary, output: `Set ${call.schema} ${call.key} to ${call.value}.`, risk: risk.level };
      }
      case "list_windows": {
        const windows = await b.listWindows();
        return { ok: true, summary, output: JSON.stringify(windows), risk: risk.level };
      }
      case "focus_window": {
        await b.focusWindow(call.window);
        return { ok: true, summary, output: `Focused window ${call.window}.`, risk: risk.level };
      }
      case "close_window": {
        await b.closeWindow(call.window);
        return { ok: true, summary, output: `Closed window ${call.window}.`, risk: risk.level };
      }
      case "list_apps": {
        const apps = await b.listApps(call.query);
        return { ok: true, summary, output: JSON.stringify(apps), risk: risk.level };
      }
      case "launch_app": {
        await b.launchApp(call.target);
        return { ok: true, summary, output: `Launched ${call.target}.`, risk: risk.level };
      }
      case "clipboard_read": {
        const text = await b.clipboardRead();
        return { ok: true, summary, output: text, risk: risk.level };
      }
      case "clipboard_write": {
        await b.clipboardWrite(call.text);
        return { ok: true, summary, output: `Wrote ${call.text.length} chars to clipboard.`, risk: risk.level };
      }
    }
  } catch (err) {
    const message = errorText(err);
    return { ok: false, summary, output: `Failed ${summary}: ${message}`, error: message, risk: risk.level };
  }
}

function hasActStep(call: SystemCall): boolean {
  return call.op === "workflow_run" && call.steps.some((s) => s.kind === "act");
}

/** Gate and execute a validated system workflow or single call. */
export async function executeSystemCall(raw: unknown, opts: SystemExecutionOptions): Promise<SystemExecutionResult> {
  const parsed = parseSystemCall(raw, { home: opts.backend.home });
  if (!parsed.ok || !parsed.call) {
    const error = parsed.error || "invalid system request";
    return { ok: false, summary: "Invalid system request", output: `Invalid system request: ${error}`, error };
  }
  const call = parsed.call;
  const risk = assessSystemRisk(call);
  const summary = risk.summary;
  if (!modeAllowsSystemTools(opts.mode)) {
    const info = controlModeInfo(opts.mode);
    const detail =
      opts.mode === "dry-run"
        ? `Dry run: would ${summary}. Nothing was executed.`
        : `${info.label} mode only points and explains; system actions are disabled (${summary}). Nothing was executed.`;
    return { ok: false, summary, output: detail, gated: true, dryRun: true, error: `${info.label} mode`, risk: risk.level };
  }
  if (hasActStep(call) && !modeAllowsVisibleInput(opts.mode)) {
    const info = controlModeInfo(opts.mode);
    return {
      ok: false,
      summary,
      output: `${info.label} mode blocks pointer and keyboard input, so this workflow with act steps was not executed.`,
      gated: true,
      error: "visible input blocked",
      risk: risk.level,
    };
  }
  if (call.op !== "workflow_run") return runSingleCall(call, opts);

  const outputs: string[] = [];
  let lastRisk: SystemRiskLevel = risk.level;
  for (let i = 0; i < call.steps.length; i += 1) {
    if (opts.signal?.aborted) {
      return { ok: false, summary, output: `${outputs.join("\n")}\nAborted at step ${i + 1}.`.trim(), error: "aborted", risk: lastRisk };
    }
    const step = call.steps[i];
    if (step.kind === "act") {
      if (!opts.act) {
        return {
          ok: false,
          summary,
          output: `${outputs.join("\n")}\nStep ${i + 1} needs visible input, but no act executor is available.`.trim(),
          error: "act unavailable",
          risk: lastRisk,
        };
      }
      if ((opts.confirmActions ?? true) && opts.requestConfirmation) {
        const q = `Approve workflow step ${i + 1}: run visible act lines "${step.lines.join(" ; ").slice(0, 120)}"?`;
        const approved = await opts.requestConfirmation(q, opts.signal);
        if (!approved) {
          return { ok: false, summary, output: `${outputs.join("\n")}\nDenied by user: workflow step ${i + 1} not executed.`.trim(), denied: true, error: "denied by user", risk: lastRisk };
        }
      }
      try {
        const res = await opts.act(step.lines, opts.signal);
        outputs.push(`step ${i + 1} act: ${res}`);
        if (/: failed\b|Denied by user|Rejected lines|No screen-control session|Stopped by user|not verified/i.test(res)) {
          return { ok: false, summary, output: outputs.join("\n"), error: `step ${i + 1} failed`, risk: lastRisk };
        }
      } catch (err) {
        const message = errorText(err);
        outputs.push(`step ${i + 1} act failed: ${message}`);
        return { ok: false, summary, output: outputs.join("\n"), error: message, risk: lastRisk };
      }
      continue;
    }
    const res = await runSingleCall(step.call, opts);
    lastRisk = res.risk ?? lastRisk;
    outputs.push(`step ${i + 1}: ${res.output}`);
    if (!res.ok) {
      return {
        ok: false,
        summary,
        output: outputs.join("\n"),
        error: res.error || `step ${i + 1} failed`,
        denied: res.denied,
        risk: lastRisk,
      };
    }
  }
  return { ok: true, summary, output: outputs.join("\n"), risk: lastRisk };
}

/** Human-readable summary used in UI notices. */
export function systemResultNotice(result: SystemExecutionResult): string {
  if (result.gated) return result.output.slice(0, 240);
  if (result.denied) return `Not approved: ${result.summary}`.slice(0, 240);
  return result.ok ? `System: ${result.summary}`.slice(0, 240) : `System failed: ${(result.error || result.summary).slice(0, 200)}`;
}

/** Kept exported for tests that build summaries from parsed objects. */
export function systemPathFromRaw(raw: Record<string, unknown>, key = "path"): string {
  return getPath(raw, key);
}
