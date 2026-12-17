/**
 * Executors: real Wayland input through the portal, and a virtual executor for
 * tests/dry-runs that never touches the desktop.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { minimalChildEnv } from "../core/scrub";
import type { Action, ExecResult, Executor, MouseButton } from "../types";
import { charToKeysym, parseChord } from "./keys";
import { nativeLaunchCommand } from "./native";
import type { PortalSession } from "./portal";

const BUTTON_CODE: Record<MouseButton, number> = { left: 272, right: 273, middle: 274 };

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

function parseExecLine(line: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) tokens.push(m[1] ?? m[2] ?? m[3]);
  return tokens.filter((t) => !/^%[a-zA-Z]$/.test(t));
}

interface DesktopEntry {
  id: string;
  name: string;
  genericName: string;
  keywords: string[];
  exec: { cmd: string; args: string[] };
  metaTokens: string[];
}

let desktopCache: { at: number; entries: DesktopEntry[] } | null = null;

function appTokens(value: string): string[] {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Index installed desktop applications (including Chromium web-app PWAs) so
 * "open <app>" resolves against the real app list instead of a hardcoded
 * key-value table. User-local entries shadow system ones with the same id.
 */
function loadDesktopEntries(): DesktopEntry[] {
  const now = Date.now();
  if (desktopCache && now - desktopCache.at < 5000) return desktopCache.entries;
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  const dirs = [
    path.join(dataHome, "applications"),
    ...(process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share")
      .split(":")
      .filter(Boolean)
      .map((d) => path.join(d, "applications")),
    "/var/lib/snapd/desktop/applications",
    "/var/lib/flatpak/exports/share/applications",
    path.join(dataHome, "flatpak", "exports", "share", "applications"),
  ];
  const entries: DesktopEntry[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith(".desktop")).sort();
    } catch {
      continue;
    }
    for (const file of names) {
      const id = file.replace(/\.desktop$/, "");
      if (seen.has(id)) continue;
      let text = "";
      try {
        text = fs.readFileSync(path.join(dir, file), "utf8");
      } catch {
        continue;
      }
      if (!/^Type=Application$/m.test(text)) continue;
      if (/^(?:NoDisplay|Hidden)=true$/m.test(text)) continue;
      const name = /^Name=(.+)$/m.exec(text)?.[1]?.trim() || id;
      const genericName = /^GenericName=(.+)$/m.exec(text)?.[1]?.trim() || "";
      const keywordsRaw = /^Keywords=(.+)$/m.exec(text)?.[1]?.trim() || "";
      const keywords = keywordsRaw.split(";").map((k) => k.trim()).filter(Boolean);
      const execRaw = /^Exec=(.+)$/m.exec(text)?.[1]?.trim();
      if (!execRaw) continue;
      const tokens = parseExecLine(execRaw);
      if (tokens.length === 0) continue;
      seen.add(id);
      // Include desktop id and executable metadata so phrases like
      // "<app> in <browser>" can disambiguate multiple web-app entries.
      const meta = appTokens([id, genericName, ...keywords, tokens[0], path.basename(tokens[0]), ...tokens.slice(1)].join(" "));
      entries.push({
        id,
        name,
        genericName,
        keywords,
        exec: { cmd: tokens[0], args: tokens.slice(1) },
        metaTokens: Array.from(new Set(meta)),
      });
    }
  }
  desktopCache = { at: now, entries };
  return entries;
}

function desktopMatches(target: string): { entry: DesktopEntry; score: number }[] {
  const tokens = appTokens(target);
  if (tokens.length === 0) return [];
  const wanted = tokens.join(" ");
  const matches: { entry: DesktopEntry; score: number }[] = [];
  for (const entry of loadDesktopEntries()) {
    let score = -1;
    const names = [entry.name, entry.genericName, ...entry.keywords].map(appTokens).filter((c) => c.length > 0);
    for (const cand of names) {
      const candText = cand.join(" ");
      if (candText === wanted) score = Math.max(score, 100);
      else {
        const set = new Set(cand);
        if (tokens.every((t) => set.has(t))) score = Math.max(score, 60 - Math.max(0, cand.length - tokens.length));
      }
    }
    // Exact desktop id (for example from an ambiguity error or list_apps).
    if (entry.id.toLowerCase() === wanted) score = Math.max(score, 110);
    // Disambiguating metadata match: target tokens all appear in name/id/
    // executable metadata. This lets "app in browser" choose the right entry.
    if (score < 0) {
      const meta = new Set([...appTokens(entry.name), ...entry.metaTokens]);
      if (tokens.every((t) => meta.has(t))) score = 30;
    }
    if (score >= 0) matches.push({ entry, score });
  }
  return matches;
}

function resolveDesktopEntry(target: string): { cmd: string; args: string[] } | null {
  const matches = desktopMatches(target);
  if (matches.length === 0) return null;
  const top = Math.max(...matches.map((m) => m.score));
  const best = matches.filter((m) => m.score === top);
  if (best.length > 1) {
    const names = best.map((m) => `${m.entry.name} (${m.entry.id})`).slice(0, 8).join("; ");
    throw new Error(
      `Ambiguous app ${JSON.stringify(target)} matches multiple installed apps: ${names}. Ask the user which one, or say which app/browser to use.`,
    );
  }
  // Launch through the desktop entry id so GLib expands field codes and sets
  // the startup notification / activation token. Spawning the raw Exec
  // instead makes windows open unfocused in the background on Wayland.
  return { cmd: "gtk-launch", args: [best[0].entry.id] };
}

/** Basenames of executables and argv[0] currently running (Linux /proc). */
let runningCache: { at: number; names: Set<string> } | null = null;
// Wrapper/launcher binaries must not mark every app that uses them as running.
const WRAPPER_BINS = new Set([
  "flatpak",
  "snap",
  "env",
  "sh",
  "bash",
  "dash",
  "zsh",
  "python",
  "python3",
  "java",
  "node",
  "npx",
  "xdg-open",
  "gtk-launch",
  "gio",
  "setsid",
  "nohup",
]);

function runningProcessNames(): Set<string> {
  if (process.platform !== "linux") return new Set();
  if (runningCache && Date.now() - runningCache.at < 3000) return runningCache.names;
  const names = new Set<string>();
  let pids: string[] = [];
  try {
    pids = fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n));
  } catch {
    return names;
  }
  for (const pid of pids) {
    try {
      const exe = path.basename(fs.readlinkSync(`/proc/${pid}/exe`)).toLowerCase();
      if (exe) names.add(exe.replace(/[^a-z0-9]+/g, "-"));
      if (exe) names.add(exe);
    } catch {
      /* permission or kernel thread */
    }
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      const argv0 = path.basename(cmdline.split("\u0000")[0] || "").toLowerCase();
      if (argv0) names.add(argv0);
    } catch {
      /* ignore */
    }
  }
  runningCache = { at: Date.now(), names };
  return names;
}

function desktopEntryRunning(entry: DesktopEntry, running: Set<string>): boolean {
  const exeBase = path.basename(entry.exec.cmd).toLowerCase();
  const isWrapper = WRAPPER_BINS.has(exeBase);
  if (!isWrapper && running.has(exeBase)) return true;
  if (isWrapper) {
    // Flatpak/Snap/wrapper entries name the real app in their arguments.
    const idLower = entry.id.toLowerCase();
    const args = entry.exec.args.map((a) => a.toLowerCase());
    if (args.some((a) => a === idLower || a.endsWith("." + idLower) || a.includes(idLower))) {
      const appId = args.find((a) => a.includes(".")) || idLower;
      if (running.has(path.basename(appId)) || [...running].some((n) => n.includes(idLower))) return true;
    }
    return false;
  }
  const tokens = new Set(appTokens(`${entry.id} ${entry.name}`));
  for (const name of running) {
    if (name.length < 4 || WRAPPER_BINS.has(name)) continue;
    const clean = name.replace(/[^a-z0-9]+/g, "-");
    if (tokens.has(name) || tokens.has(clean)) return true;
  }
  return false;
}

function walkAppFiles(root: string, filter: (file: string) => boolean, maxDepth: number, out: string[], depth = 0): void {
  if (depth > maxDepth || out.length >= 400) return;
  let items: fs.Dirent[] = [];
  try {
    items = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const item of items) {
    if (out.length >= 400) break;
    const full = path.join(root, item.name);
    if (item.isDirectory()) walkAppFiles(full, filter, maxDepth, out, depth + 1);
    else if (filter(full)) out.push(full);
  }
}

/** List installed applications (for the live model to disambiguate by environment). */
export function listInstalledApps(
  query = "",
): { name: string; id: string; genericName: string; exec: string; running?: boolean }[] {
  const qTokens = appTokens(query);
  if (process.platform === "win32") {
    const files: string[] = [];
    const roots = [
      process.env.APPDATA ? path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs") : "",
      process.env.ProgramData ? path.join(process.env.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs") : "",
      path.join(os.homedir(), "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs"),
    ].filter(Boolean);
    for (const root of roots) walkAppFiles(root, (f) => /\.(lnk|url)$/i.test(f), 4, files);
    const results = files
      .map((full) => ({ name: path.basename(full).replace(/\.(lnk|url)$/i, ""), id: full, genericName: "Windows shortcut", exec: full }))
      .filter((e) => {
        if (!qTokens.length) return true;
        const meta = new Set(appTokens(e.name + " " + e.id));
        return qTokens.every((t) => meta.has(t));
      });
    const seen = new Set<string>();
    return results
      .filter((e) => {
        const key = e.name.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 40);
  }
  if (process.platform === "darwin") {
    const files: string[] = [];
    for (const root of ["/Applications", path.join(os.homedir(), "Applications")]) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) if (/\.app$/i.test(e.name)) files.push(path.join(root, e.name));
    }
    return files
      .map((full) => ({ name: path.basename(full, ".app"), id: full, genericName: "macOS application", exec: full }))
      .filter((e) => {
        if (!qTokens.length) return true;
        const meta = new Set(appTokens(e.name + " " + e.id));
        return qTokens.every((t) => meta.has(t));
      })
      .slice(0, 40);
  }
  const entries = loadDesktopEntries();
  const filtered =
    qTokens.length === 0
      ? entries
      : entries.filter((e) => {
          const meta = new Set([...appTokens(e.name), ...appTokens(e.genericName), ...e.metaTokens]);
          return qTokens.every((t) => meta.has(t));
        });
  if (!filtered.length) return [];
  const running = runningProcessNames();
  return filtered.slice(0, 40).map((e) => ({
    name: e.name,
    id: e.id,
    genericName: e.genericName,
    exec: [e.exec.cmd, ...e.exec.args].join(" "),
    running: desktopEntryRunning(e, running),
  }));
}

export function launchCommand(target: string): { cmd: string; args: string[] } {
  const trimmed = target.trim();
  if (!trimmed) throw new Error("launch target is empty");
  const key = trimmed.toLowerCase();
  const isUrl = /^https?:\/\//i.test(trimmed);
  const isDomain = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(trimmed);
  if (isUrl || isDomain) {
    const url = isUrl ? trimmed : `https://${trimmed}`;
    // Use the desktop's default browser instead of assuming a specific one.
    return { cmd: "xdg-open", args: [url] };
  }
  const installed = resolveDesktopEntry(key);
  if (installed) return installed;
  if (/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(trimmed)) {
    return { cmd: "gtk-launch", args: [trimmed] };
  }
  throw new Error(`unsupported launch target ${JSON.stringify(target)}`);
}

export interface PortalPointerInfo {
  /** True for the press that initiates a click (used for click feedback). */
  click?: boolean;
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
  /** Delay between drag motion steps in ms. */
  dragStepMs?: number;
  /** Delay after pressing before the first drag motion (ms). */
  dragHoldMs?: number;
  /** Delay after the final drag motion before releasing (ms). */
  releaseDelayMs?: number;
  /** Delay after arriving at a target before pressing a button (ms). */
  clickSettleMs?: number;
  /** Visible cursor travel steps for move/click (set 1 to teleport). */
  moveSteps?: number;
  /** Delay between cursor travel steps in ms. */
  moveStepMs?: number;
  /** Called with the real logical screen coordinates after each pointer move. */
  onPointer?: (x: number, y: number, info?: PortalPointerInfo) => void;
}

export class PortalExecutor implements Executor {
  readonly reportsPointer = true;
  private readonly width: number;
  private readonly height: number;
  private readonly clickHoldMs: number;
  private readonly doubleClickGapMs: number;
  private readonly dragSteps: number;
  private readonly dragStepMs: number;
  private readonly dragHoldMs: number;
  private readonly releaseDelayMs: number;
  private readonly clickSettleMs: number;
  private readonly moveSteps: number;
  private readonly moveStepMs: number;
  private readonly onPointer?: (x: number, y: number, info?: PortalPointerInfo) => void;
  private lastPointer: { x: number; y: number };

  constructor(private readonly portal: PortalSession, opts: PortalExecutorOptions = {}) {
    this.width = opts.logicalWidth || portal.stream.width || 1920;
    this.height = opts.logicalHeight || portal.stream.height || 1080;
    this.clickHoldMs = opts.clickHoldMs ?? 35;
    this.doubleClickGapMs = opts.doubleClickGapMs ?? 70;
    this.dragSteps = Math.max(2, opts.dragSteps ?? 12);
    this.dragStepMs = Math.max(0, opts.dragStepMs ?? 14);
    this.dragHoldMs = Math.max(0, opts.dragHoldMs ?? 55);
    this.releaseDelayMs = Math.max(0, opts.releaseDelayMs ?? 45);
    this.clickSettleMs = Math.max(0, opts.clickSettleMs ?? 40);
    this.moveSteps = Math.max(1, opts.moveSteps ?? 9);
    this.moveStepMs = Math.max(1, opts.moveStepMs ?? 14);
    this.onPointer = opts.onPointer;
    // Start from screen center so the first cursor travel is also visible.
    this.lastPointer = { x: Math.round(this.width / 2), y: Math.round(this.height / 2) };
  }

  private emitPointer(x: number, y: number, info?: PortalPointerInfo): void {
    if (!this.onPointer) return;
    // Overlay feedback must never break input injection.
    try {
      this.onPointer(x, y, info);
    } catch {
      /* ignore */
    }
  }

  /** Move the visible cursor along a short interpolated path. */
  private async glideTo(x: number, y: number, signal?: AbortSignal): Promise<boolean> {
    const from = this.lastPointer;
    const dx = x - from.x;
    const dy = y - from.y;
    const dist = Math.hypot(dx, dy);
    const steps = this.moveSteps <= 1 || dist < 3 ? 1 : Math.min(this.moveSteps, Math.max(2, Math.ceil(dist / 55)));
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const isFinal = i === steps;
      // Keep the final target exact; only intermediate steps are rounded.
      const px = isFinal ? Math.round(x) : Math.round(from.x + dx * t);
      const py = isFinal ? Math.round(y) : Math.round(from.y + dy * t);
      await this.portal.moveAbsolute(px, py);
      this.lastPointer = { x: px, y: py };
      this.emitPointer(px, py);
      if (i < steps && this.moveStepMs > 0) await abortableSleep(this.moveStepMs, signal);
      if (signal?.aborted) return false;
    }
    return true;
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
      if (!(await this.glideTo(p.x, p.y, signal))) return { ok: false, error: "aborted" };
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
    const p = { x: Math.round((clamp(nx, 0, 1000) / 1000) * this.width), y: Math.round((clamp(ny, 0, 1000) / 1000) * this.height) };
    let pressed = false;
    try {
      if (!(await this.glideTo(p.x, p.y, signal))) return { ok: false, error: "aborted" };
      await abortableSleep(this.clickSettleMs, signal);
      if (signal?.aborted) return { ok: false, error: "aborted" };
      for (let i = 0; i < Math.max(1, count); i += 1) {
        if (i === 0) this.emitPointer(p.x, p.y, { click: true });
        await this.portal.pointerButton(code, 1);
        pressed = true;
        await abortableSleep(this.clickHoldMs, signal);
        await this.portal.pointerButton(code, 0);
        pressed = false;
        if (i < count - 1) await abortableSleep(this.doubleClickGapMs, signal);
        if (signal?.aborted) return { ok: false, error: "aborted" };
      }
      return { ok: true, detail: `${button} click x${count} -> ${p.x},${p.y}` };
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
    const start = { x: Math.round(a.x), y: Math.round(a.y) };
    const end = { x: Math.round(b.x), y: Math.round(b.y) };
    let pressed = false;
    try {
      if (!(await this.glideTo(start.x, start.y, signal))) return { ok: false, error: "aborted" };
      await abortableSleep(this.clickSettleMs, signal);
      if (signal?.aborted) return { ok: false, error: "aborted" };
      await this.portal.pointerButton(BUTTON_CODE.left, 1);
      pressed = true;
      // Let the app register the press before the pointer starts moving, then
      // move slowly enough for sliders/timelines to receive every step.
      if (this.dragHoldMs > 0) await abortableSleep(this.dragHoldMs, signal);
      for (let i = 1; i <= this.dragSteps; i += 1) {
        if (signal?.aborted) return { ok: false, error: "aborted" };
        const t = i / this.dragSteps;
        const isFinal = i === this.dragSteps;
        const px = isFinal ? end.x : Math.round(start.x + (end.x - start.x) * t);
        const py = isFinal ? end.y : Math.round(start.y + (end.y - start.y) * t);
        await this.portal.moveAbsolute(px, py);
        this.lastPointer = { x: px, y: py };
        this.emitPointer(px, py);
        if (i < this.dragSteps && this.dragStepMs > 0) await abortableSleep(this.dragStepMs, signal);
      }
      // Hold at the drop point so the final move is committed before release.
      if (this.releaseDelayMs > 0) await abortableSleep(this.releaseDelayMs, signal);
      await this.portal.pointerButton(BUTTON_CODE.left, 0);
      pressed = false;
      return { ok: true, detail: `drag ${start.x},${start.y} -> ${end.x},${end.y}` };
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
        if (!(await this.glideTo(p.x, p.y, signal))) return { ok: false, error: "aborted" };
        await abortableSleep(20, signal);
      }
      if (signal?.aborted) return { ok: false, error: "aborted" };
      // Schema ticks are roughly wheel clicks; GNOME's discrete axis uses the
      // same sign convention (positive vertical = down, positive horizontal = right).
      // Models sometimes send pixel-like values (e.g. 400). Treat small
      // numbers as wheel ticks and scale big ones down so a "scroll a bit"
      // never becomes hundreds of wheel notches.
      const toTicks = (value: number): number => {
        const n = Math.round(value);
        if (!n) return 0;
        if (Math.abs(n) <= 25) return n;
        return Math.sign(n) * Math.min(30, Math.max(1, Math.round(Math.abs(n) / 40)));
      };
      const vTicks = toTicks(dy);
      const hTicks = toTicks(dx);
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
    return spawnLaunch(target);
  }
}

/** Spawn an app/URL without involving the model or desktop portal. */
export async function spawnLaunch(target: string): Promise<ExecResult> {
  try {
    // Linux resolves installed desktop entries; macOS and Windows use their
    // native open/start commands instead of Linux gtk-launch or xdg-open.
    const command =
      process.platform === "darwin" || process.platform === "win32"
        ? (() => {
            const native = nativeLaunchCommand(process.platform, target);
            return { cmd: native.bin, args: native.args };
          })()
        : launchCommand(target);
    const { cmd, args } = command;
    const isLauncher = process.platform === "linux" && (cmd === "gtk-launch" || cmd === "xdg-open");
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], detached: true, env: minimalChildEnv() });
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-300);
      });
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        fn();
      };
      let timer: NodeJS.Timeout | null = null;
      child.once("error", (err) => finish(() => reject(new Error(`could not launch ${cmd}: ${err.message}`))));
      child.once("spawn", () => {
        if (!isLauncher) {
          child.unref();
          finish(resolve);
          return;
        }
        // Launchers (gtk-launch/xdg-open) exit quickly and report failure by
        // exit code; wait briefly so a bad desktop entry is not reported ok.
        timer = setTimeout(() => {
          child.unref();
          finish(resolve);
        }, 600);
        timer.unref?.();
      });
      child.once("exit", (code) => {
        if (!isLauncher) return;
        if (code === 0) finish(resolve);
        else finish(() => reject(new Error(`${cmd} exited ${code ?? "?"}${stderr.trim() ? `: ${stderr.trim().slice(0, 160)}` : ""}`)));
      });
    });
    return { ok: true, detail: `launched ${target}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Minimal executor for instant local commands that do not need the desktop
 * portal. It launches apps/URLs directly and rejects everything else.
 */
export class LocalLaunchExecutor implements Executor {
  async launch(_target: string): Promise<ExecResult> {
    // Cursor-only policy: do not spawn apps or URLs in the background.
    return {
      ok: false,
      error:
        "background launch is disabled. Open things visibly with the cursor: click the address bar, dock icon, or app launcher, type, and press Return.",
    };
  }
  private unsupported(action: string): Promise<ExecResult> {
    return Promise.resolve({ ok: false, error: `${action} needs desktop control` });
  }
  move() {
    return this.unsupported("move");
  }
  click() {
    return this.unsupported("click");
  }
  drag() {
    return this.unsupported("drag");
  }
  scroll() {
    return this.unsupported("scroll");
  }
  type() {
    return this.unsupported("type");
  }
  key() {
    return this.unsupported("key");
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
