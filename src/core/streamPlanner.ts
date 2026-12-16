/**
 * Streaming planner line parser + dispatcher and stale-plan detection.
 *
 * Pure helpers: deltas are accumulated into complete lines, parsed with
 * parseLiveLine (tolerating code fences and JSON payloads), and dispatched in
 * order. Before each queued line the dispatcher compares the current frame
 * thumbnail with the baseline frame; a major pixel change drops the remaining
 * queue so the caller can re-plan from the fresh frame and action history.
 */
import type { GrayLike } from "./targeting";
import { diffGray, type FrameDiff } from "./frameDiff";
import { parseLiveLine, type LiveLine } from "./liveCommands";

export interface StreamParserOutput {
  lines: LiveLine[];
  rejected: string[];
}

export interface StreamLineParser {
  /** Feed a streamed text delta; returns commands completed by this delta. */
  push(delta: string): StreamParserOutput;
  /** Flush any buffered trailing line when the stream ends. */
  flush(): StreamParserOutput;
  /** Raw buffered text not yet emitted (for diagnostics). */
  pending(): string;
}

function parseOneLine(line: string, out: StreamParserOutput): void {
  const raw = line.trim();
  if (!raw || raw.startsWith("#") || raw.startsWith("//")) return;
  if (/^```/.test(raw)) return; // code fence markers are ignored
  if (raw.startsWith("[") || raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string") parseOneLine(item, out);
          else out.rejected.push(String(item));
        }
        return;
      }
      if (parsed && typeof parsed === "object") {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj.lines)) {
          for (const item of obj.lines) {
            if (typeof item === "string") parseOneLine(item, out);
            else out.rejected.push(String(item));
          }
          return;
        }
        for (const key of ["line", "command", "cmd", "raw"]) {
          if (typeof obj[key] === "string") {
            parseOneLine(obj[key] as string, out);
            return;
          }
        }
      }
      out.rejected.push(raw);
      return;
    } catch {
      out.rejected.push(raw);
      return;
    }
  }
  const cmd = parseLiveLine(raw);
  if (cmd) out.lines.push(cmd);
  else out.rejected.push(raw);
}

/** Create a streaming line parser: emits each complete line as soon as newline arrives. */
export function createStreamLineParser(): StreamLineParser {
  let buffer = "";
  const emitComplete = (out: StreamParserOutput): void => {
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      // Markdown fences may wrap a whole stream; skip an opening/closing
      // line only when it contains nothing else.
      parseOneLine(line, out);
      newline = buffer.indexOf("\n");
    }
  };
  return {
    push(delta: string): StreamParserOutput {
      const out: StreamParserOutput = { lines: [], rejected: [] };
      if (typeof delta === "string" && delta.length > 0) {
        buffer += delta;
        emitComplete(out);
      }
      return out;
    },
    flush(): StreamParserOutput {
      const out: StreamParserOutput = { lines: [], rejected: [] };
      if (buffer.trim()) parseOneLine(buffer, out);
      buffer = "";
      return out;
    },
    pending(): string {
      return buffer;
    },
  };
}

export interface FrameDiffLike {
  mean: number;
  fraction: number;
  changed: boolean;
}

export interface StalePlanCheck {
  stale: boolean;
  diff: FrameDiff | null;
}

/**
 * Major-change threshold for stale-plan detection: larger than the cursor /
 * caret / JPEG noise gate so our own moving cursor never drops a plan, while
 * a new dialog, page or window does.
 */
export function isMajorPlanChange(
  baseline: GrayLike | null,
  latest: GrayLike | null,
  thresholds: { mean?: number; fraction?: number } = {},
): StalePlanCheck {
  if (!baseline || !latest) return { stale: false, diff: null };
  if (baseline.width !== latest.width || baseline.height !== latest.height) {
    return { stale: true, diff: null };
  }
  const diff = diffGray(baseline.data, latest.data, baseline.width, baseline.height);
  const meanLimit = thresholds.mean ?? 1.0;
  const fractionLimit = thresholds.fraction ?? 0.015;
  const stale = diff.mean >= meanLimit || diff.fraction >= fractionLimit;
  return { stale, diff };
}

export interface StreamingPlannerLineResult {
  ok?: boolean;
  changed?: boolean;
  note?: string;
}

export interface StreamingPlanDeps {
  /** Current frame thumbnail, or null when no frame is available. */
  frameThumb: () => GrayLike | null;
  /** Execute one parsed command line (except `done`, which stops dispatch). */
  execute: (line: LiveLine, raw: string, signal: AbortSignal) => Promise<StreamingPlannerLineResult | void>;
  signal: AbortSignal;
  /** Maximum executed lines for this dispatch call (default 12). */
  maxLines?: number;
  onRejected?: (line: string) => void;
  onStale?: (line: string, diff: FrameDiff | null) => void;
  onLine?: (line: LiveLine, raw: string) => void;
}

export interface StreamingPlanResult {
  status: "done" | "stale" | "aborted" | "max_lines" | "ended" | "error";
  /** Number of command lines executed (done/stale/aborted lines excluded). */
  executed: number;
  rejected: string[];
  notes: string[];
  doneSummary?: string;
  staleAtLine?: string;
  staleDiff?: FrameDiff | null;
  error?: string;
  executedLines: string[];
  lastChanged?: boolean;
  lastOk?: boolean;
}

/**
 * Dispatch a stream of planner text deltas line-by-line. Stops on `done`,
 * abort, max lines, or when the screen changed enough to invalidate the plan.
 * After each own action the baseline moves to the current frame so our own
 * clicks are not mistaken for external screen changes.
 */
export async function dispatchStreamingPlan(
  stream: AsyncIterable<string>,
  deps: StreamingPlanDeps,
): Promise<StreamingPlanResult> {
  const parser = createStreamLineParser();
  const maxLines = Math.max(1, deps.maxLines ?? 12);
  const rejected: string[] = [];
  const notes: string[] = [];
  const executedLines: string[] = [];
  let executed = 0;
  let lastChanged: boolean | undefined;
  let lastOk: boolean | undefined;
  let baseline = deps.frameThumb();

  const consumeOutput = async (out: StreamParserOutput): Promise<StreamingPlanResult | null> => {
    for (const line of out.rejected) {
      rejected.push(line);
      deps.onRejected?.(line);
    }
    for (const line of out.lines) {
      if (deps.signal.aborted) {
        return { status: "aborted", executed, rejected, notes, executedLines, lastChanged, lastOk };
      }
      // Stale-plan check: external screen change since the baseline frame.
      const latestThumb = deps.frameThumb();
      const check = isMajorPlanChange(baseline, latestThumb);
      if (check.stale) {
        deps.onStale?.(line.raw, check.diff);
        return {
          status: "stale",
          executed,
          rejected,
          notes,
          staleAtLine: line.raw,
          staleDiff: check.diff,
          executedLines,
          lastChanged,
          lastOk,
        };
      }
      if (line.kind === "done") {
        return {
          status: "done",
          executed,
          rejected,
          notes,
          doneSummary: line.summary,
          executedLines,
          lastChanged,
          lastOk,
        };
      }
      if (executed >= maxLines) {
        return { status: "max_lines", executed, rejected, notes, executedLines, lastChanged, lastOk };
      }
      deps.onLine?.(line, line.raw);
      let result: StreamingPlannerLineResult | void;
      try {
        result = await deps.execute(line, line.raw, deps.signal);
      } catch (err) {
        return {
          status: "error",
          executed,
          rejected,
          notes,
          error: err instanceof Error ? err.message : String(err),
          executedLines,
          lastChanged,
          lastOk,
        };
      }
      executed += 1;
      executedLines.push(line.raw);
      if (result?.note) notes.push(result.note);
      if (result?.changed !== undefined) lastChanged = result.changed;
      if (result?.ok !== undefined) lastOk = result.ok;
      if (deps.signal.aborted) {
        return { status: "aborted", executed, rejected, notes, executedLines, lastChanged, lastOk };
      }
      // Own action may have changed the screen: move baseline past it.
      baseline = deps.frameThumb() ?? baseline;
    }
    return null;
  };

  try {
    for await (const delta of stream) {
      if (deps.signal.aborted) {
        return { status: "aborted", executed, rejected, notes, executedLines, lastChanged, lastOk };
      }
      const stopped = await consumeOutput(parser.push(String(delta)));
      if (stopped) return stopped;
    }
    const tail = await consumeOutput(parser.flush());
    if (tail) return tail;
  } catch (err) {
    return {
      status: "error",
      executed,
      rejected,
      notes,
      error: err instanceof Error ? err.message : String(err),
      executedLines,
      lastChanged,
      lastOk,
    };
  }
  return { status: "ended", executed, rejected, notes, executedLines, lastChanged, lastOk };
}

/** Convenience for tests and non-streaming callers: parse a full text chunk. */
export function parseStreamedPlannerText(text: string): StreamParserOutput {
  const parser = createStreamLineParser();
  const out = parser.push(text);
  const tail = parser.flush();
  out.lines.push(...tail.lines);
  out.rejected.push(...tail.rejected);
  return out;
}
