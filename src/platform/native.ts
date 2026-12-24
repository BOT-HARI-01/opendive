/**
 * Experimental macOS and Windows executors.
 *
 * - macOS: a JXA (osascript -l JavaScript) helper drives CoreGraphics for the
 *   pointer, scroll, and key chords, and System Events for typing.
 * - Windows: a PowerShell helper uses user32 mouse_event/SetCursorPos and
 *   SendKeys for typing and chords.
 * Both need OS permissions: Accessibility on macOS and an interactive
 * desktop session on Windows. Linux uses PortalExecutor instead.
 */
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { minimalChildEnv } from "../core/scrub";
import type { ExecResult, Executor, MouseButton } from "../types";

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Map normalized 0..1000 coordinates to screen pixels for the native bridge. */
export function resolveNativePoint(nx: number, ny: number, width: number, height: number): { x: number; y: number } {
  return {
    x: Math.round((clamp(Number.isFinite(nx) ? nx : 0, 0, 1000) / 1000) * width),
    y: Math.round((clamp(Number.isFinite(ny) ? ny : 0, 0, 1000) / 1000) * height),
  };
}

export interface NativeExecutorOptions {
  platform: NodeJS.Platform;
  /** Screen width and height in the units used by the OS input bridge. */
  width: number;
  height: number;
  /** Directory containing macos/ and windows/ helper folders. */
  helpersDir: string;
  timeoutMs?: number;
}

type LaunchTarget = { bin: string; args: string[] };

/** Choose a launch command for macOS or Windows without using a shell. */
export function nativeLaunchCommand(platform: NodeJS.Platform, target: string): LaunchTarget {
  const trimmed = target.trim();
  if (!trimmed) throw new Error("launch target is empty");
  const lower = trimmed.toLowerCase();
  // "notepad.exe" looks like a domain name; on Windows it is a program.
  const isWindowsProgram = platform === "win32" && /^[^/]+\.(exe|msc|msi|cpl|bat|cmd)$/i.test(trimmed);
  const url = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : !isWindowsProgram && /^[\w-]+(\.[\w-]+)+(\/[^\s]*)?$/.test(trimmed)
      ? `https://${trimmed}`
      : null;

  if (platform === "darwin") {
    if (url) return { bin: "open", args: [url] };
    if (/\.app$/i.test(trimmed) && fs.existsSync(trimmed)) return { bin: "open", args: [trimmed] };
    const apps: Record<string, string> = {
      chrome: "Google Chrome",
      "google-chrome": "Google Chrome",
      chromium: "Google Chrome",
      browser: "Google Chrome",
      terminal: "Terminal",
      files: "Finder",
      nautilus: "Finder",
      "text editor": "TextEdit",
      texteditor: "TextEdit",
      calculator: "Calculator",
      settings: "System Settings",
    };
    if (apps[lower]) return { bin: "open", args: ["-a", apps[lower]] };
    if (/^[a-z0-9][a-z0-9 ._()+-]{0,80}$/i.test(trimmed)) return { bin: "open", args: ["-a", trimmed] };
    throw new Error(`unsupported launch target ${JSON.stringify(target)}`);
  }

  if (platform === "win32") {
    if (url) return { bin: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
    if (/\.lnk$/i.test(trimmed) && fs.existsSync(trimmed)) return { bin: "cmd", args: ["/c", "start", "", trimmed] };
    const apps: Record<string, string> = {
      chrome: "chrome",
      "google-chrome": "chrome",
      chromium: "chrome",
      browser: "chrome",
      terminal: "cmd",
      files: "explorer",
      nautilus: "explorer",
      "text editor": "notepad",
      texteditor: "notepad",
      calculator: "calc",
      settings: "ms-settings:",
    };
    if (apps[lower]) return { bin: "cmd", args: ["/c", "start", "", apps[lower]] };
    if (/^[a-z0-9][a-z0-9 ._()+'-]{0,80}$/i.test(trimmed)) return { bin: "cmd", args: ["/c", "start", "", trimmed] };
    throw new Error(`unsupported launch target ${JSON.stringify(target)}`);
  }

  throw new Error(`native launch is not implemented for ${platform}`);
}

export class NativeExecutor implements Executor {
  private readonly timeoutMs: number;
  private winChild: ChildProcess | null = null;
  private winBuffer = "";
  private winSeq = 0;
  private readonly winPending = new Map<string, (result: ExecResult) => void>();
  constructor(private readonly opts: NativeExecutorOptions) {
    this.timeoutMs = opts.timeoutMs ?? 12_000;
  }

  private killWindowsBridge(): void {
    const child = this.winChild;
    this.winChild = null;
    this.winBuffer = "";
    if (child) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    for (const [id, resolve] of this.winPending) {
      this.winPending.delete(id);
      resolve({ ok: false, error: "native input bridge stopped" });
    }
  }

  private ensureWindowsBridge(): ChildProcess {
    if (this.winChild && this.winChild.exitCode === null) return this.winChild;
    const script = path.join(this.opts.helpersDir, "windows", "opendive-input.ps1");
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-STA", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Stream"],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: minimalChildEnv() },
    );
    this.winChild = child;
    this.winBuffer = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      this.winBuffer += chunk.toString("utf8");
      let nl = this.winBuffer.indexOf("\n");
      while (nl >= 0) {
        const line = this.winBuffer.slice(0, nl).trim();
        this.winBuffer = this.winBuffer.slice(nl + 1);
        nl = this.winBuffer.indexOf("\n");
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          const id = String(parsed.id || "");
          const resolve = this.winPending.get(id);
          if (!resolve) continue;
          this.winPending.delete(id);
          if (parsed.ok === false) resolve({ ok: false, error: String(parsed.error || "native input helper reported an error") });
          else resolve({ ok: true, detail: `native ${String(parsed.cmd || "input")}` });
        } catch {
          /* ignore malformed line */
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-1200);
    });
    child.on("error", (err) => {
      const msg = `native input helper failed: ${err.message}`;
      const pending = Array.from(this.winPending.values());
      this.winPending.clear();
      this.winChild = null;
      for (const resolve of pending) resolve({ ok: false, error: msg });
    });
    child.on("close", (code) => {
      if (this.winChild === child) this.winChild = null;
      const pending = Array.from(this.winPending.values());
      this.winPending.clear();
      const detail = (stderr.trim() || `powershell exited ${code ?? "?"}`).slice(-300);
      for (const resolve of pending) resolve({ ok: false, error: detail });
    });
    return child;
  }

  private runWindowsBridge(cmd: Record<string, unknown>, signal?: AbortSignal): Promise<ExecResult> {
    if (signal?.aborted) return Promise.resolve({ ok: false, error: "aborted" });
    const child = this.ensureWindowsBridge();
    const id = `c${++this.winSeq}`;
    const line = `${id} ${Buffer.from(JSON.stringify(cmd), "utf8").toString("base64")}\n`;
    return new Promise<ExecResult>((resolve) => {
      let settled = false;
      const finish = (result: ExecResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.winPending.delete(id);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.killWindowsBridge();
        finish({ ok: false, error: `native input helper timed out: ${String(cmd.cmd)}` });
      }, this.timeoutMs);
      const onAbort = () => {
        this.killWindowsBridge();
        finish({ ok: false, error: "aborted" });
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.winPending.set(id, finish);
      try {
        child.stdin?.write(line);
      } catch (err) {
        finish({ ok: false, error: `native input helper write failed: ${err instanceof Error ? err.message : String(err)}` });
      }
    });
  }

  private point(nx: number, ny: number): { x: number; y: number } {
    return resolveNativePoint(nx, ny, this.opts.width, this.opts.height);
  }

  private runBridge(cmd: Record<string, unknown>, signal?: AbortSignal): Promise<ExecResult> {
    if (signal?.aborted) return Promise.resolve({ ok: false, error: "aborted" });
    const platform = this.opts.platform;
    if (platform === "win32") return this.runWindowsBridge(cmd, signal);
    let bin: string;
    let args: string[];
    if (platform === "darwin") {
      bin = "osascript";
      args = [
        "-l",
        "JavaScript",
        path.join(this.opts.helpersDir, "macos", "opendive-input.js"),
        JSON.stringify(cmd),
      ];
    } else {
      return Promise.resolve({ ok: false, error: `native input bridge is not implemented for ${platform}` });
    }

    return new Promise<ExecResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const child = spawn(bin, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: minimalChildEnv() });
      const finish = (result: ExecResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish({ ok: false, error: `native input helper timed out: ${String(cmd.cmd)}` });
      }, this.timeoutMs);
      const onAbort = () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish({ ok: false, error: "aborted" });
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (err) => finish({ ok: false, error: `native input helper failed: ${err.message}` }));
      child.on("close", (code) => {
        if (code !== 0) {
          finish({ ok: false, error: (stderr || stdout || `native helper exited ${code}`).trim().slice(-300) });
          return;
        }
        const lastLine = stdout.trim().split(/\r?\n/).pop() || "{}";
        try {
          const parsed = JSON.parse(lastLine);
          if (parsed && parsed.ok === false) {
            finish({ ok: false, error: String(parsed.error || "native input helper reported an error") });
          } else {
            finish({ ok: true, detail: `native ${String(cmd.cmd)}` });
          }
        } catch {
          finish({ ok: true, detail: `native ${String(cmd.cmd)}` });
        }
      });
    });
  }

  async move(nx: number, ny: number, signal?: AbortSignal): Promise<ExecResult> {
    const p = this.point(nx, ny);
    return this.runBridge({ cmd: "move", x: p.x, y: p.y }, signal);
  }

  async click(nx: number, ny: number, button: MouseButton = "left", count = 1, signal?: AbortSignal): Promise<ExecResult> {
    const p = this.point(nx, ny);
    return this.runBridge({ cmd: "click", x: p.x, y: p.y, button, count }, signal);
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number, signal?: AbortSignal): Promise<ExecResult> {
    const a = this.point(fromX, fromY);
    const b = this.point(toX, toY);
    return this.runBridge({ cmd: "drag", from_x: a.x, from_y: a.y, to_x: b.x, to_y: b.y }, signal);
  }

  async scroll(nx: number | undefined, ny: number | undefined, dx: number, dy: number, signal?: AbortSignal): Promise<ExecResult> {
    const p = nx !== undefined && ny !== undefined ? this.point(nx, ny) : undefined;
    return this.runBridge({ cmd: "scroll", x: p?.x, y: p?.y, dx, dy }, signal);
  }

  async type(text: string, signal?: AbortSignal): Promise<ExecResult> {
    return this.runBridge({ cmd: "type", text }, signal);
  }

  async key(keys: string[], signal?: AbortSignal): Promise<ExecResult> {
    return this.runBridge({ cmd: "key", keys }, signal);
  }

  async launch(target: string): Promise<ExecResult> {
    try {
      const { bin, args } = nativeLaunchCommand(this.opts.platform, target);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(bin, args, { stdio: "ignore", detached: true, windowsHide: true, env: minimalChildEnv() });
        child.once("error", (err) => reject(new Error(`could not launch ${bin}: ${err.message}`)));
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
      return { ok: true, detail: `launched ${target}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

export function homeDirectory(): string {
  return os.homedir();
}
