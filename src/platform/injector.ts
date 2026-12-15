/**
 * Executors: real Wayland input through the portal, and a virtual executor for
 * tests/dry-runs that never touches the desktop.
 */
import { spawn } from "node:child_process";
import type { Action, ExecResult, Executor, MouseButton } from "../types";
import { charToKeysym, parseChord } from "./keys";
import type { PortalSession } from "./portal";

const BUTTON_CODE: Record<MouseButton, number> = { left: 272, right: 273, middle: 274 };

const APP_COMMANDS: Record<string, { cmd: string; args: string[] }> = {
  chrome: { cmd: "google-chrome", args: [] },
  "google-chrome": { cmd: "google-chrome", args: [] },
  chromium: { cmd: "google-chrome", args: [] },
  browser: { cmd: "google-chrome", args: [] },
  terminal: { cmd: "gnome-terminal", args: [] },
  files: { cmd: "nautilus", args: [] },
  nautilus: { cmd: "nautilus", args: [] },
  "text editor": { cmd: "gnome-text-editor", args: [] },
  texteditor: { cmd: "gnome-text-editor", args: [] },
  "gnome-text-editor": { cmd: "gnome-text-editor", args: [] },
  calculator: { cmd: "gnome-calculator", args: [] },
  settings: { cmd: "gnome-control-center", args: [] },
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function aborted(signal?: AbortSignal): ExecResult | null {
  return signal?.aborted ? { ok: false, error: "aborted" } : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function launchCommand(target: string): { cmd: string; args: string[] } {
  const trimmed = target.trim();
  if (!trimmed) throw new Error("launch target is empty");
  const key = trimmed.toLowerCase();
  if (APP_COMMANDS[key]) return APP_COMMANDS[key];
  if (/^https?:\/\//i.test(trimmed)) {
    return { cmd: "google-chrome", args: ["--new-window", trimmed] };
  }
  if (/^[\w-]+(\.[\w-]+)+(\/[^\s]*)?$/.test(trimmed)) {
    return { cmd: "google-chrome", args: ["--new-window", `https://${trimmed}`] };
  }
  if (/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(trimmed)) {
    return { cmd: "gtk-launch", args: [trimmed] };
  }
  throw new Error(`unsupported launch target ${JSON.stringify(target)}`);
}

export interface PortalExecutorOptions {
  /** Logical compositor width/height for pointer coordinates. */
  logicalWidth?: number;
  logicalHeight?: number;
  /** Hold time for a click (ms). */
  clickHoldMs?: number;
  /** Delay between double clicks (ms). */
  doubleClickGapMs?: number;
  /** Number of interpolation steps for drags. */
  dragSteps?: number;
}

export class PortalExecutor implements Executor {
  private readonly width: number;
  private readonly height: number;
  private readonly clickHoldMs: number;
  private readonly doubleClickGapMs: number;
  private readonly dragSteps: number;

  constructor(private readonly portal: PortalSession, opts: PortalExecutorOptions = {}) {
    this.width = opts.logicalWidth || portal.stream.width || 1920;
    this.height = opts.logicalHeight || portal.stream.height || 1080;
    this.clickHoldMs = opts.clickHoldMs ?? 30;
    this.doubleClickGapMs = opts.doubleClickGapMs ?? 70;
    this.dragSteps = Math.max(2, opts.dragSteps ?? 8);
  }

  /** Map normalized 0..1000 action coordinates to portal logical coordinates. */
  resolve(nx: number, ny: number): { x: number; y: number } {
    return {
      x: (clamp(nx, 0, 1000) / 1000) * this.width,
      y: (clamp(ny, 0, 1000) / 1000) * this.height,
    };
  }

  async move(nx: number, ny: number, signal?: AbortSignal): Promise<ExecResult> {
    const stop = aborted(signal);
    if (stop) return stop;
    try {
      const p = this.resolve(nx, ny);
      await this.portal.moveAbsolute(p.x, p.y);
      return { ok: true, detail: `move -> ${Math.round(p.x)},${Math.round(p.y)}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async click(
    nx: number,
    ny: number,
    button: MouseButton = "left",
    count = 1,
    signal?: AbortSignal,
  ): Promise<ExecResult> {
    const stop = aborted(signal);
    if (stop) return stop;
    const code = BUTTON_CODE[button] ?? BUTTON_CODE.left;
    const p = this.resolve(nx, ny);
    let pressed = false;
    try {
      await this.portal.moveAbsolute(p.x, p.y);
      await abortableSleep(20, signal);
      if (signal?.aborted) return { ok: false, error: "aborted" };
      for (let i = 0; i < Math.max(1, count); i += 1) {
        await this.portal.pointerButton(code, 1);
        pressed = true;
        await abortableSleep(this.clickHoldMs, signal);
        await this.portal.pointerButton(code, 0);
        pressed = false;
        if (i < count - 1) await abortableSleep(this.doubleClickGapMs, signal);
        if (signal?.aborted) return { ok: false, error: "aborted" };
      }
      return { ok: true, detail: `${button} click x${count} -> ${Math.round(p.x)},${Math.round(p.y)}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (pressed) {
        await this.portal.pointerButton(code, 0).catch(() => {});
      }
    }
  }

  async drag(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    signal?: AbortSignal,
  ): Promise<ExecResult> {
    const stop = aborted(signal);
    if (stop) return stop;
    const a = this.resolve(fromX, fromY);
    const b = this.resolve(toX, toY);
    let pressed = false;
    try {
      await this.portal.moveAbsolute(a.x, a.y);
      await abortableSleep(15, signal);
      await this.portal.pointerButton(BUTTON_CODE.left, 1);
      pressed = true;
      for (let i = 1; i <= this.dragSteps; i += 1) {
        if (signal?.aborted) return { ok: false, error: "aborted" };
        const t = i / this.dragSteps;
        await this.portal.moveAbsolute(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
        await abortableSleep(12, signal);
      }
      await this.portal.pointerButton(BUTTON_CODE.left, 0);
      pressed = false;
      return { ok: true, detail: `drag ${Math.round(a.x)},${Math.round(a.y)} -> ${Math.round(b.x)},${Math.round(b.y)}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (pressed) {
        await this.portal.pointerButton(BUTTON_CODE.left, 0).catch(() => {});
      }
    }
  }

  async scroll(
    nx: number | undefined,
    ny: number | undefined,
    dx: number,
    dy: number,
    signal?: AbortSignal,
  ): Promise<ExecResult> {
    const stop = aborted(signal);
    if (stop) return stop;
    try {
      if (nx !== undefined && ny !== undefined) {
        const p = this.resolve(nx, ny);
        await this.portal.moveAbsolute(p.x, p.y);
        await abortableSleep(15, signal);
      }
      if (signal?.aborted) return { ok: false, error: "aborted" };
      // Schema ticks are roughly wheel clicks; GNOME's discrete axis uses the
      // same sign convention (positive vertical = down, positive horizontal = right).
      const vTicks = Math.round(dy);
      const hTicks = Math.round(dx);
      if (vTicks !== 0) await this.portal.pointerAxisDiscrete(0, vTicks);
      if (hTicks !== 0) await this.portal.pointerAxisDiscrete(1, hTicks);
      return { ok: true, detail: `scroll dx=${hTicks} dy=${vTicks}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async type(text: string, signal?: AbortSignal): Promise<ExecResult> {
    const stop = aborted(signal);
    if (stop) return stop;
    try {
      let typed = 0;
      for (const ch of text) {
        if (signal?.aborted) return { ok: false, error: "aborted" };
        const keysym = charToKeysym(ch);
        await this.portal.keySym(keysym, 1);
        await this.portal.keySym(keysym, 0);
        typed += 1;
        if (typed % 24 === 0) await abortableSleep(1, signal);
      }
      return { ok: true, detail: `typed ${typed} chars` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async key(keys: string[], signal?: AbortSignal): Promise<ExecResult> {
    const stop = aborted(signal);
    if (stop) return stop;
    let pressedMods: number[] = [];
    try {
      const chord = parseChord(keys);
      for (const mod of chord.modifiers) {
        if (signal?.aborted) return { ok: false, error: "aborted" };
        await this.portal.keySym(mod, 1);
        pressedMods.push(mod);
      }
      for (const key of chord.keys) {
        if (signal?.aborted) return { ok: false, error: "aborted" };
        await this.portal.keySym(key, 1);
        await this.portal.keySym(key, 0);
      }
      return { ok: true, detail: `key ${chord.label}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      for (const mod of pressedMods.reverse()) {
        await this.portal.keySym(mod, 0).catch(() => {});
      }
      pressedMods = [];
    }
  }

  async launch(target: string): Promise<ExecResult> {
    try {
      const { cmd, args } = launchCommand(target);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: "ignore", detached: true });
        child.once("error", (err) => reject(new Error(`could not launch ${cmd}: ${err.message}`)));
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

export interface VirtualExecutorOptions {
  onAction?: (action: Action) => void;
  /** Optional delay to simulate a slower desktop (ms). */
  latencyMs?: number;
}

/** Dry-run executor: logs every action, never touches the desktop. */
export class VirtualExecutor implements Executor {
  readonly actions: Action[] = [];
  constructor(private readonly opts: VirtualExecutorOptions = {}) {}

  private async record(action: Action, signal?: AbortSignal): Promise<ExecResult> {
    if (signal?.aborted) return { ok: false, error: "aborted" };
    if (this.opts.latencyMs) await abortableSleep(this.opts.latencyMs, signal);
    if (signal?.aborted) return { ok: false, error: "aborted" };
    this.actions.push(action);
    this.opts.onAction?.(action);
    return { ok: true, detail: `virtual ${action.type}` };
  }

  move(x: number, y: number, signal?: AbortSignal) {
    return this.record({ type: "move", x, y }, signal);
  }
  click(x: number, y: number, button: MouseButton = "left", count = 1, signal?: AbortSignal) {
    return this.record({ type: count > 1 ? "double_click" : button === "right" ? "right_click" : "click", x, y }, signal);
  }
  drag(from_x: number, from_y: number, to_x: number, to_y: number, signal?: AbortSignal) {
    return this.record({ type: "drag", from_x, from_y, to_x, to_y }, signal);
  }
  scroll(x: number | undefined, y: number | undefined, dx: number, dy: number, signal?: AbortSignal) {
    return this.record({ type: "scroll", x, y, dx, dy }, signal);
  }
  type(text: string, signal?: AbortSignal) {
    return this.record({ type: "type", text }, signal);
  }
  key(keys: string[], signal?: AbortSignal) {
    return this.record({ type: "key", keys }, signal);
  }
  launch(target: string) {
    return this.record({ type: "launch", target });
  }
}
