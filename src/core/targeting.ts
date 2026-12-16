/**
 * Pure helpers for Linux accessibility targeting, stale-target guards and
 * unlabelled coordinate-click review. Kept free of Electron imports so tests
 * can exercise the decisions directly.
 */
import type { Action, ActionRecord } from "../types";
import { roiDiff, type FrameDiff } from "./frameDiff";
import { assessRisk, confirmationQuestion, describeAction, isRiskyContext, requiresConfirmation } from "./policy";

export interface AtspiHit {
  name: string;
  role: string;
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Stable token for the active window (X11 pid+xid or AT-SPI path). */
  window?: string;
  /** Stable token for the control (AT-SPI object path or deterministic hash). */
  control?: string;
}

export interface AtspiGridHit {
  n: number;
  name: string;
  role: string;
  click_x: number;
  click_y: number;
  box: number[];
  window: string;
  control: string;
}

export interface ScreenGeometry {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

export interface AtspiMatchResult {
  ok: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  error?: string;
  window?: string;
  control?: string;
  name?: string;
}

export interface AtspiAppInfo {
  name: string;
  pid: number;
  windows: number;
  children: number;
  active: boolean;
  token?: string;
}

export interface GrayLike {
  data: Uint8Array;
  width: number;
  height: number;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Parse stdout from atspi_find.py into normalized hits, tolerating old output. */
export function parseAtspiHits(raw: string): AtspiHit[] {
  try {
    const parsed = JSON.parse(String(raw || ""));
    if (!Array.isArray(parsed)) return [];
    const out: AtspiHit[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const h = item as Record<string, unknown>;
      if (!finiteNumber(h.x) || !finiteNumber(h.y) || !finiteNumber(h.width) || !finiteNumber(h.height)) continue;
      out.push({
        name: typeof h.name === "string" ? h.name : "",
        role: typeof h.role === "string" ? h.role : "",
        score: finiteNumber(h.score) ? h.score : 0,
        x: h.x,
        y: h.y,
        width: h.width,
        height: h.height,
        window: typeof h.window === "string" ? h.window : "",
        control: typeof h.control === "string" ? h.control : "",
      });
      // Keep the raw window token visible to callers through atspiHitsToGrid.
      // Sibling-window fallback hits carry their own owning window token.
    }
    return out;
  } catch {
    return [];
  }
}

/** Parse --matches JSON {ok, x, y, width, height}. */
export function parseAtspiMatch(raw: string): AtspiMatchResult {
  try {
    const parsed = JSON.parse(String(raw || ""));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "invalid match response" };
    }
    const m = parsed as Record<string, unknown>;
    if (m.ok === true) {
      if (
        !finiteNumber(m.x) ||
        !finiteNumber(m.y) ||
        !finiteNumber(m.width) ||
        !finiteNumber(m.height) ||
        m.width < 1 ||
        m.height < 1
      ) {
        return { ok: false, error: "invalid control bounds" };
      }
      const result: AtspiMatchResult = { ok: true, x: m.x, y: m.y, width: m.width, height: m.height };
      if (typeof m.window === "string") result.window = m.window;
      if (typeof m.control === "string") result.control = m.control;
      if (typeof m.name === "string") result.name = m.name;
      return result;
    }
    return { ok: false, error: typeof m.error === "string" && m.error ? m.error : "control not found" };
  } catch {
    return { ok: false, error: "unreadable match response" };
  }
}

/** Parse --apps JSON into application descriptors. */
export function parseAtspiApps(raw: string): AtspiAppInfo[] {
  try {
    const parsed = JSON.parse(String(raw || ""));
    if (!Array.isArray(parsed)) return [];
    const out: AtspiAppInfo[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const a = item as Record<string, unknown>;
      out.push({
        name: typeof a.name === "string" ? a.name : "",
        pid: finiteNumber(a.pid) ? a.pid : 0,
        windows: finiteNumber(a.windows) ? a.windows : 0,
        children: finiteNumber(a.children) ? a.children : 0,
        active: a.active === true,
        token: typeof a.token === "string" ? a.token : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

const clampGrid = (v: number) => Math.max(0, Math.min(1000, Math.round(v * 1000)));

/** Keep zero/negative portal stream offsets instead of falling back to the display origin. */
export function resolveScreenGeometry(
  display: { x: number; y: number; width: number; height: number },
  stream?: { positionX?: number; positionY?: number; width?: number; height?: number } | null,
): ScreenGeometry {
  const pick = (value: number | undefined, fallback: number): number =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return {
    width: pick(stream?.width, display.width),
    height: pick(stream?.height, display.height),
    offsetX: pick(stream?.positionX, display.x),
    offsetY: pick(stream?.positionY, display.y),
  };
}

/**
 * Decide whether X11 _NET_ACTIVE_WINDOW should be consulted. On Wayland or
 * XWayland sessions it can be stale or point at Opendive's own XWayland window,
 * so the helper prefers the AT-SPI ACTIVE window role there instead.
 */
export function shouldUseX11ActiveWindow(env: Record<string, string | undefined> = process.env): boolean {
  if (env.OPENDIVE_ATSPI_NO_X11 === "1") return false;
  if (env.WAYLAND_DISPLAY) return false;
  const session = String(env.XDG_SESSION_TYPE || "").trim().toLowerCase();
  if (session === "wayland") return false;
  if (session === "x11") return Boolean(env.DISPLAY);
  if (session) return false;
  return Boolean(env.DISPLAY);
}

export function clampAtspiHit(hit: AtspiHit, geom: ScreenGeometry): AtspiGridHit | null {
  if (geom.width <= 0 || geom.height <= 0) return null;
  const x1 = (hit.x - geom.offsetX) / geom.width;
  const y1 = (hit.y - geom.offsetY) / geom.height;
  const x2 = (hit.x - geom.offsetX + hit.width) / geom.width;
  const y2 = (hit.y - geom.offsetY + hit.height) / geom.height;
  const box = [clampGrid(x1), clampGrid(y1), clampGrid(x2), clampGrid(y2)];
  if (box[2] <= box[0] || box[3] <= box[1]) return null;
  return {
    n: 0,
    name: hit.name,
    role: hit.role,
    click_x: clampGrid((hit.x - geom.offsetX + hit.width / 2) / geom.width),
    click_y: clampGrid((hit.y - geom.offsetY + hit.height / 2) / geom.height),
    box,
    window: hit.window || "",
    control: hit.control || "",
  };
}

/** Convert screen-pixel AT-SPI hits to 0..1000 grid cells with tokens. */
export function atspiHitsToGrid(hits: AtspiHit[], geom: ScreenGeometry): AtspiGridHit[] {
  const out: AtspiGridHit[] = [];
  for (const h of hits) {
    const cell = clampAtspiHit(h, geom);
    if (!cell) continue;
    cell.n = out.length + 1;
    out.push(cell);
  }
  return out;
}

/** Convert an AT-SPI screen rectangle (e.g. --matches) into grid coordinates. */
export function atspiRectToGrid(
  rect: { x: number; y: number; width: number; height: number },
  geom: ScreenGeometry,
): { click_x: number; click_y: number; box: number[] } | null {
  return clampAtspiHit(
    { name: "", role: "", score: 0, x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    geom,
  );
}

export function isRawCoordinateClick(action: Action): boolean {
  if (action.type !== "click" && action.type !== "double_click" && action.type !== "right_click") return false;
  if (action.x == null || action.y == null) return false;
  if (action.target) return false;
  if (action.window || action.control) return false;
  return true;
}

export function pointNearBox(x: number, y: number, x1: number, y1: number, x2: number, y2: number, margin = 18): boolean {
  return x >= Math.min(x1, x2) - margin && x <= Math.max(x1, x2) + margin && y >= Math.min(y1, y2) - margin && y <= Math.max(y1, y2) + margin;
}

export interface CoordinateClickReview {
  review: boolean;
  reason: "" | "risky" | "no-accessible-control";
  /** Concise approval question for the existing bar confirmation flow. */
  question: string;
}

/**
 * Decide whether an unlabelled coordinate click needs a quick human review.
 * Benign clicks near an accessible control (or when AT-SPI exposes no controls
 * at all, e.g. a canvas-only app) stay frictionless. Risky context always asks.
 */
export function decideCoordinateClickReview(
  action: Action,
  task: string,
  history: ActionRecord[],
  gridBoxes: Array<{ box: number[] }>,
  margin = 18,
): CoordinateClickReview {
  if (!isRawCoordinateClick(action)) return { review: false, reason: "", question: "" };
  const summary = describeAction(action);
  const risky = assessRisk(action, task, history).risky || isRiskyContext(task, history);
  if (risky) {
    return {
      review: true,
      reason: "risky",
      question: `Review ${summary}: consequential context. Approve?`,
    };
  }
  if (!gridBoxes.length) return { review: false, reason: "", question: "" };
  const x = action.x ?? 0;
  const y = action.y ?? 0;
  const near = gridBoxes.some((g) => {
    const b = g.box || [];
    return b.length === 4 && pointNearBox(x, y, b[0], b[1], b[2], b[3], margin);
  });
  if (near) return { review: false, reason: "", question: "" };
  return {
    review: true,
    reason: "no-accessible-control",
    question: `Review ${summary}: no accessible control near the target. Approve?`,
  };
}

export interface StaleCheckResult {
  stale: boolean;
  nx?: number;
  ny?: number;
  diff?: FrameDiff;
}

/**
 * Compare the patch around each coordinate pointer action between the frame
 * the model actually saw and the current frame right before dispatch.
 */
export function checkPointerTargetsStale(
  reference: GrayLike | null,
  current: GrayLike | null,
  targets: Array<{ x: number; y: number }>,
  radius = 40,
): StaleCheckResult {
  if (!reference || !current || reference.width !== current.width || reference.height !== current.height) {
    return { stale: false };
  }
  for (const t of targets) {
    const diff = roiDiff(reference.data, current.data, current.width, current.height, t.x, t.y, radius);
    if (diff.changed) return { stale: true, nx: t.x, ny: t.y, diff };
  }
  return { stale: false };
}

export interface ChromeAccessibilityStatus {
  running: boolean;
  exposed: boolean;
  /** True when a running Chrome main process has --force-renderer-accessibility. */
  forceRendererAccessibility: boolean;
  /** False when the AT-SPI helper itself could not be queried. */
  helperAvailable: boolean;
  warning: string;
  checkedAt: number;
}

export interface ChromeAppLike {
  name: string;
  windows: number;
  children?: number;
}

export const CHROME_ACCESSIBILITY_WARNING =
  "Chrome is running but does not expose Linux accessibility (AT-SPI). Start Chrome with --force-renderer-accessibility or enable accessibility at chrome://accessibility; Opendive will not restart Chrome automatically.";

export const CHROME_HELPER_UNAVAILABLE_WARNING =
  "Chrome is running, but the Linux AT-SPI helper could not run, so accessibility could not be verified. Install python3-gi and gir1.2-atspi-2.0, then check Settings again; Opendive will not restart Chrome automatically.";

export const CHROME_FLAG_WARNING =
  "Chrome is running with --force-renderer-accessibility, but it has not exposed Linux accessibility (AT-SPI) yet. If controls stay missing, use Enable Chrome accessibility in Settings to restart it, or check chrome://accessibility.";

/** True for Chrome/Chromium executable basenames (including truncated comm fallbacks). */
export function isChromeProcessName(name: string): boolean {
  const raw = String(name || "").trim().toLowerCase();
  const base = raw.split(/[\\/]/).pop() || "";
  if (!base) return false;
  if (/crashpad/.test(base)) return false;
  return (
    base === "chrome" ||
    base === "chromium" ||
    base === "google-chrome" ||
    base === "google-chrome-stable" ||
    base === "chromium-browser" ||
    /^(?:google-)?chrome(?:-[a-z0-9._-]+)?$/.test(base) ||
    /^chromium(?:-[a-z0-9._-]+)?$/.test(base)
  );
}

/**
 * Decide whether running Chrome is accessible through AT-SPI. A window node is
 * not enough: Chrome must expose at least one accessible child/control. When
 * the helper itself is unavailable, report that instead of blaming Chrome.
 */
export function evaluateChromeAccessibility(
  chromeRunning: boolean,
  apps: ChromeAppLike[],
  now = Date.now(),
  helperAvailable = true,
  forceRendererAccessibility = false,
): ChromeAccessibilityStatus {
  if (!chromeRunning) {
    return {
      running: false,
      exposed: true,
      forceRendererAccessibility: false,
      helperAvailable: true,
      warning: "",
      checkedAt: now,
    };
  }
  if (!helperAvailable) {
    return {
      running: true,
      exposed: false,
      forceRendererAccessibility,
      helperAvailable: false,
      warning: CHROME_HELPER_UNAVAILABLE_WARNING,
      checkedAt: now,
    };
  }
  const exposed = apps.some(
    (a) => /chrom(e|ium)/i.test(a.name || "") && a.windows > 0 && (a.children ?? 0) > 0,
  );
  return {
    running: true,
    exposed,
    forceRendererAccessibility,
    helperAvailable: true,
    warning: exposed ? "" : forceRendererAccessibility ? CHROME_FLAG_WARNING : CHROME_ACCESSIBILITY_WARNING,
    checkedAt: now,
  };
}

export interface ChromeProcRecord {
  pid: number;
  /** /proc/<pid>/exe basename or path when readable. */
  exe?: string;
  /** /proc/<pid>/cmdline argv (or a NUL/space separated command string). */
  argv?: string[] | string;
}

export interface ChromeProcessInfo {
  pid: number;
  binary: string;
  args: string[];
  forceRendererAccessibility: boolean;
  userDataDirArgs: string[];
  profileArgs: string[];
}

function chromeBaseName(value: string): string {
  const raw = String(value || "").trim();
  return raw.split(/[\\/]/).pop() || "";
}

function optionArgs(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === name) {
      if (i + 1 < args.length) {
        out.push(arg, args[i + 1]);
        i += 1;
      }
    } else if (arg.startsWith(name + "=")) {
      out.push(arg);
    }
  }
  return out;
}

/**
 * Extract Chrome/Chromium browser process records from /proc-like entries.
 * Renderer, GPU, crashpad and other helper processes are ignored.
 */
export function detectChromeProcesses(records: ChromeProcRecord[]): ChromeProcessInfo[] {
  const out: ChromeProcessInfo[] = [];
  for (const record of records) {
    if (!record || !Number.isFinite(record.pid)) continue;
    const argv = Array.isArray(record.argv)
      ? record.argv.map((x) => String(x || ""))
      : String(record.argv || "")
          .split(/\0|\s+/)
          .filter(Boolean);
    const exeName = chromeBaseName(record.exe || "");
    const arg0 = argv[0] || "";
    const arg0Name = chromeBaseName(arg0);
    const exeIsChrome = Boolean(exeName && isChromeProcessName(exeName));
    const arg0IsChrome = Boolean(arg0Name && isChromeProcessName(arg0Name));
    if (!exeIsChrome && !arg0IsChrome) continue;
    const args = argv.slice(1);
    const typeArg = args.find((arg) => arg.startsWith("--type="));
    if (typeArg && typeArg.slice("--type=".length).toLowerCase() !== "browser") continue;
    const binary = exeIsChrome ? String(record.exe) : arg0;
    if (!binary) continue;
    const forceRendererAccessibility = args.some(
      (arg) => arg === "--force-renderer-accessibility" || arg.startsWith("--force-renderer-accessibility="),
    );
    out.push({
      pid: Math.round(record.pid),
      binary,
      args,
      forceRendererAccessibility,
      userDataDirArgs: optionArgs(args, "--user-data-dir"),
      profileArgs: optionArgs(args, "--profile-directory"),
    });
  }
  return out;
}

/** Preserve user-data-dir/profile arguments and add accessibility + restore flags. */
export function buildChromeRelaunchArgs(args: string[]): string[] {
  const source = Array.isArray(args) ? args.map(String) : [];
  // Only profile-related options are preserved; other runtime flags (remote
  // debugging ports, temporary modes) are intentionally not carried over.
  const out = [...optionArgs(source, "--user-data-dir"), ...optionArgs(source, "--profile-directory")];
  out.push("--force-renderer-accessibility", "--restore-last-session");
  return out;
}

export type ChromeRelaunchDecision =
  | { needed: true; pid: number; binary: string; args: string[] }
  | { needed: false; reason: "not-running" | "already-exposed"; message: string };

/** Decide whether the explicit Settings button should restart Chrome. */
export function planChromeAccessibilityRelaunch(
  processes: ChromeProcessInfo[],
  currentlyExposed: boolean,
): ChromeRelaunchDecision {
  if (!processes.length) {
    return { needed: false, reason: "not-running", message: "Chrome is not running." };
  }
  if (currentlyExposed) {
    return { needed: false, reason: "already-exposed", message: "Chrome already exposes accessibility." };
  }
  const main = processes[0];
  return { needed: true, pid: main.pid, binary: main.binary, args: buildChromeRelaunchArgs(main.args) };
}

export interface ActionReviewDecision {
  review: boolean;
  risky: boolean;
  reason: "" | "risky" | "no-accessible-control";
  question: string;
}

/**
 * Shared confirmation/review decision used by live, delegate, and legacy
 * session paths. Risky actions always use the deterministic policy question;
 * otherwise unlabelled coordinate clicks get the accessible-control review.
 */
export function decideActionReview(
  action: Action,
  task: string,
  history: ActionRecord[],
  gridBoxes: Array<{ box: number[] }>,
  margin = 18,
): ActionReviewDecision {
  if (requiresConfirmation(action, task, history)) {
    return {
      review: true,
      risky: true,
      reason: "risky",
      question: confirmationQuestion(action, task, history),
    };
  }
  if (!isRawCoordinateClick(action)) {
    return { review: false, risky: false, reason: "", question: "" };
  }
  const decision = decideCoordinateClickReview(action, task, history, gridBoxes, margin);
  return { review: decision.review, risky: false, reason: decision.reason, question: decision.question };
}
