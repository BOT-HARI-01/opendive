/**
 * Persistent Linux AT-SPI helper client.
 *
 * Keeps one `python3 native/linux/atspi_find.py --serve` process alive and
 * talks newline-delimited JSON over stdin/stdout. The helper recomputes the
 * active window for every request so a focus change invalidates targets
 * naturally. Protocol framing, timeouts, aborting and automatic restarts are
 * kept pure enough to test with a fake child process.
 */
import { spawn } from "node:child_process";
import { minimalChildEnv } from "./scrub";

export type AtspiOp = "find" | "list" | "resolve" | "matches" | "apps" | "focused";

export interface AtspiBridgeRequestInput {
  op: AtspiOp;
  target?: string;
  window?: string;
  control?: string;
  name?: string;
  limit?: number;
  pid?: number;
  wayland?: boolean;
}

export interface AtspiBridgeRequest extends AtspiBridgeRequestInput {
  id: number;
}

export interface AtspiBridgeResponse {
  id: number | null;
  ok: boolean;
  hits?: unknown[];
  match?: Record<string, unknown>;
  apps?: unknown[];
  error?: string;
}

export type AtspiBridgeErrorCode = "aborted" | "timeout" | "spawn" | "exited" | "shutdown" | "write";

export class AtspiBridgeError extends Error {
  readonly code: AtspiBridgeErrorCode;
  constructor(code: AtspiBridgeErrorCode, message: string) {
    super(message);
    this.name = "AtspiBridgeError";
    this.code = code;
  }
}

export interface BridgeChildProcess {
  stdin: { write(chunk: string): boolean; end?: () => void } | null;
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  stderr?: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "error" | "exit", listener: (...args: any[]) => void): unknown;
  pid?: number;
}

export type BridgeSpawnFn = (
  command: string,
  args: string[],
  options: { stdio: ["pipe", "pipe", "pipe"]; env: NodeJS.ProcessEnv },
) => BridgeChildProcess;

/** Incremental newline-delimited JSON decoder; ignores partial or bad lines. */
export class JsonLineDecoder {
  private buffer = "";

  push(chunk: Buffer | string): Record<string, unknown>[] {
    this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const out: Record<string, unknown>[] = [];
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            out.push(parsed as Record<string, unknown>);
          }
        } catch {
          /* skip malformed line without breaking the stream */
        }
      }
      newline = this.buffer.indexOf("\n");
    }
    // Guard against an unbounded line without a newline.
    if (this.buffer.length > 1_000_000) this.buffer = "";
    return out;
  }

  reset(): void {
    this.buffer = "";
  }
}

/** Exponential restart delay for the bridge child process. */
export function bridgeRestartDelay(attempt: number, baseMs = 150, maxMs = 5000): number {
  const n = Math.max(0, Math.floor(attempt));
  return Math.min(maxMs, Math.round(baseMs * Math.pow(2, Math.min(n, 10))));
}

export interface AtspiBridgeOptions {
  scriptPath: string;
  pythonBin?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  spawnFn?: BridgeSpawnFn;
  restartBaseMs?: number;
  restartMaxMs?: number;
  stableMs?: number;
  killGraceMs?: number;
  onLog?: (line: string) => void;
}

interface PendingRequest {
  resolve: (response: AtspiBridgeResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
}

const defaultSpawn: BridgeSpawnFn = (command, args, options) =>
  spawn(command, args, options) as unknown as BridgeChildProcess;

export class AtspiBridge {
  private readonly opts: Required<Pick<AtspiBridgeOptions, "scriptPath" | "pythonBin" | "timeoutMs">> &
    AtspiBridgeOptions;
  private readonly spawnFn: BridgeSpawnFn;
  private readonly timeoutMs: number;
  private readonly restartBaseMs: number;
  private readonly restartMaxMs: number;
  private readonly stableMs: number;
  private readonly killGraceMs: number;
  private child: BridgeChildProcess | null = null;
  private decoder = new JsonLineDecoder();
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private restartTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private killTimer: NodeJS.Timeout | null = null;
  private restartAttempt = 0;
  private shutdownRequested = false;

  constructor(options: AtspiBridgeOptions) {
    this.opts = {
      ...options,
      pythonBin: options.pythonBin ?? "python3",
      timeoutMs: options.timeoutMs ?? 1500,
    };
    this.spawnFn = options.spawnFn ?? defaultSpawn;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.restartBaseMs = options.restartBaseMs ?? 150;
    this.restartMaxMs = options.restartMaxMs ?? 5000;
    this.stableMs = options.stableMs ?? 10_000;
    this.killGraceMs = options.killGraceMs ?? 800;
  }

  get running(): boolean {
    return Boolean(this.child);
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  private log(line: string): void {
    this.opts.onLog?.(line);
  }

  private ensureChild(): void {
    if (this.shutdownRequested || this.child) return;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    let child: BridgeChildProcess;
    try {
      child = this.spawnFn(this.opts.pythonBin, [this.opts.scriptPath, "--serve"], {
        stdio: ["pipe", "pipe", "pipe"],
        env: minimalChildEnv(process.env, {
          ...(this.opts.env ?? {}),
          OPENDIVE_PID: String(process.pid),
        }),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log(`[atspi] bridge spawn failed: ${message}`);
      this.scheduleRestart();
      return;
    }
    this.child = child;
    this.decoder = new JsonLineDecoder();
    const isCurrent = () => this.child === child;
    child.stdout?.on("data", (chunk) => {
      if (!isCurrent()) return;
      for (const msg of this.decoder.push(chunk)) this.handleMessage(child, msg);
    });
    child.stderr?.on("data", (chunk) => {
      if (!isCurrent()) return;
      const text = (typeof chunk === "string" ? chunk : chunk.toString("utf8")).trim();
      if (text) this.log(`[atspi] ${text.slice(-300)}`);
    });
    child.on("error", (err) => {
      if (!isCurrent()) return;
      const message = err instanceof Error ? err.message : String(err);
      this.log(`[atspi] bridge error: ${message}`);
      this.handleChildExit(child, new AtspiBridgeError("spawn", `AT-SPI bridge failed: ${message}`));
    });
    child.on("exit", (code: number | null, signal?: string | null) => {
      if (!isCurrent()) return;
      const detail = code != null ? `exit ${code}` : signal ? `signal ${signal}` : "exit";
      this.handleChildExit(child, new AtspiBridgeError("exited", `AT-SPI bridge stopped (${detail})`));
    });
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      if (isCurrent()) this.restartAttempt = 0;
    }, this.stableMs);
    this.stableTimer.unref?.();
  }

  private handleMessage(child: BridgeChildProcess, msg: Record<string, unknown>): void {
    if (this.child !== child) return;
    const id = typeof msg.id === "number" ? msg.id : typeof msg.id === "string" && /^\d+$/.test(msg.id) ? Number(msg.id) : null;
    if (id == null) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    const response: AtspiBridgeResponse = {
      id,
      ok: msg.ok === true,
    };
    if (Array.isArray(msg.hits)) response.hits = msg.hits;
    if (msg.match && typeof msg.match === "object" && !Array.isArray(msg.match)) {
      response.match = msg.match as Record<string, unknown>;
    }
    if (Array.isArray(msg.apps)) response.apps = msg.apps;
    if (typeof msg.error === "string") response.error = msg.error;
    entry.resolve(response);
  }

  private rejectAll(error: AtspiBridgeError): void {
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
      entry.reject(error);
    }
  }

  private clearTimers(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
  }

  private scheduleRestart(): void {
    if (this.shutdownRequested || this.restartTimer || this.child) return;
    const delay = bridgeRestartDelay(this.restartAttempt, this.restartBaseMs, this.restartMaxMs);
    this.restartAttempt += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.shutdownRequested || this.child) return;
      this.ensureChild();
    }, delay);
    this.restartTimer.unref?.();
  }

  private handleChildExit(child: BridgeChildProcess, error: AtspiBridgeError): void {
    if (this.child !== child) return;
    this.child = null;
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    this.decoder.reset();
    this.rejectAll(error);
    this.scheduleRestart();
  }

  private terminateChild(child: BridgeChildProcess, reason: AtspiBridgeError): void {
    if (this.child !== child) return;
    this.child = null;
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    this.decoder.reset();
    try {
      child.stdin?.end?.();
    } catch {
      /* ignore */
    }
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    this.killTimer = setTimeout(() => {
      this.killTimer = null;
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, this.killGraceMs);
    this.killTimer.unref?.();
    this.rejectAll(reason);
    this.scheduleRestart();
  }

  /** Send one request over the persistent helper, starting it if needed. */
  request(input: AtspiBridgeRequestInput, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<AtspiBridgeResponse> {
    if (this.shutdownRequested) {
      return Promise.reject(new AtspiBridgeError("shutdown", "AT-SPI bridge is shut down"));
    }
    if (opts.signal?.aborted) {
      return Promise.reject(new AtspiBridgeError("aborted", "AT-SPI request aborted"));
    }
    this.ensureChild();
    const child = this.child;
    if (!child) {
      return Promise.reject(new AtspiBridgeError("spawn", "AT-SPI bridge could not start"));
    }
    const id = this.nextId;
    this.nextId += 1;
    const timeoutMs = Math.max(1, Math.round(opts.timeoutMs ?? this.timeoutMs));
    const payload: AtspiBridgeRequest = { id, ...input };
    return new Promise<AtspiBridgeResponse>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
      };
      const settleError = (err: AtspiBridgeError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => settleError(new AtspiBridgeError("aborted", "AT-SPI request aborted"));
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        settleError(new AtspiBridgeError("timeout", `AT-SPI ${input.op} timed out after ${timeoutMs} ms`));
        // A stuck helper blocks every later request because it is single
        // threaded. Drop it so the next request gets a fresh process.
        if (this.child === child) {
          this.terminateChild(child, new AtspiBridgeError("timeout", `AT-SPI ${input.op} timed out`));
        }
      }, timeoutMs);
      const entry: PendingRequest = {
        resolve: (response) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(response);
        },
        reject: (err) => settleError(err as AtspiBridgeError),
        timer,
        signal: opts.signal,
        onAbort,
      };
      this.pending.set(id, entry);
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        if (!child.stdin) throw new Error("helper stdin is unavailable");
        child.stdin.write(JSON.stringify(payload) + "\n");
      } catch (err) {
        settleError(
          new AtspiBridgeError(
            "write",
            `could not write to AT-SPI bridge: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
    });
  }

  /** Stop the helper and prevent automatic restarts. Safe to call repeatedly. */
  shutdown(): void {
    this.shutdownRequested = true;
    this.clearTimers();
    const child = this.child;
    this.child = null;
    this.rejectAll(new AtspiBridgeError("shutdown", "AT-SPI bridge shut down"));
    if (child) {
      this.decoder.reset();
      try {
        child.stdin?.end?.();
      } catch {
        /* ignore */
      }
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    }
  }
}
