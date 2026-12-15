/**
 * Opendive Electron shell (TypeScript compiled to CommonJS).
 *
 * Windows:
 *   - bar: small always-on-top control bar (prompt, Start/Stop, status, confirm)
 *   - overlay: full-screen transparent click-through layer for annotations/halos
 *
 * The heavy lifting lives in Node core modules: portal.ts (Wayland eyes+hands),
 * capture.ts (GStreamer/PipeWire frames), model/ (DeepSeek Flash actor) and
 * core/session.ts (observe -> decide -> gate -> execute).
 */
import { app, BrowserWindow, Menu, Tray, desktopCapturer, globalShortcut, ipcMain, nativeImage, screen } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig, loadPortalState, savePortalState } from "../config";
import { EventLogger } from "../core/logger";
import { AgentSession } from "../core/session";
import { StaticFrameProvider, syntheticFrame } from "../core/frames";
import { confirmationQuestion, parseLocalCommand, requiresConfirmation } from "../core/policy";
import { parseLiveLines, type LiveLine } from "../core/liveCommands";
import { createLiveBackend, resamplePcm16, type LiveBackend, type LiveEvent, type LiveTool } from "../live";
import { DeepSeekActor, MockActor } from "../model";
import { FrameBus, GstPipeWireCapture } from "../platform/capture";
import { LocalLaunchExecutor, PortalExecutor, VirtualExecutor, listInstalledApps } from "../platform/injector";
import { NativeExecutor } from "../platform/native";
import { PortalSession } from "../platform/portal";
import { createTranscriber, ContinuousVoiceListener, RawMicStream, VoiceError } from "../voice";
import type { Action, ActionRecord, Actor, AgentUiState, ExecResult, Executor, Frame, UiHooks } from "../types";

// XWayland keeps transparent always-on-top overlays, positioning and
// click-through predictable on GNOME Wayland.
app.commandLine.appendSwitch("ozone-platform", "x11");
app.commandLine.appendSwitch("class", "Opendive");
// Software compositing avoids GPU process crashes under XWayland on this laptop.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on("second-instance", () => {
  if (bar) {
    if (bar.isMinimized()) bar.restore();
    bar.show();
    bar.focus();
  }
});

const cfg = loadConfig();
app.setName("Opendive");
app.setDesktopName("opendive.desktop");
app.setAppUserModelId("io.github.bot-hari-01.opendive");

function appVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cfg.repoRoot, "package.json"), "utf8"));
    if (pkg && typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch {
    /* fall through */
  }
  return app.getVersion();
}

const APP_ICON_PATH = app.isPackaged ? path.join(process.resourcesPath, "icon.png") : path.join(cfg.repoRoot, "build", "icon.png");
const APP_ICON = fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined;
let bar: BrowserWindow | null = null;
let overlay: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let liveProviderPreference = "auto";
let running = false;
let activeAbort: AbortController | null = null;
let activeSession: AgentSession | null = null;
let activePortal: PortalSession | null = null;
let activeCapture: GstPipeWireCapture | null = null;
let taskHidesUi = false;
let voiceListener: ContinuousVoiceListener | null = null;
let voiceAbort: AbortController | null = null;
let voiceTranscribing = false;
let voicePaused = !cfg.alwaysListen;
let voiceRestartTimer: NodeJS.Timeout | null = null;
let liveBackend: LiveBackend | null = null;
let livePortal: PortalSession | null = null;
let liveCapture: GstPipeWireCapture | null = null;
interface LiveFrameSource {
  latest(): Frame | null;
  waitForNext(afterId: number | null, timeoutMs?: number): Promise<Frame | null>;
}
let liveBus: LiveFrameSource | null = null;
let liveNativeFrames: DesktopCapturerFrames | null = null;
let liveExecutor: Executor | null = null;
let liveMic: RawMicStream | null = null;
let liveAbort: AbortController | null = null;
let liveRestartTimer: NodeJS.Timeout | null = null;
let liveStarting = false;
let liveReady = false;
let liveUserSpeaking = false;
let liveActionAbort: AbortController | null = null;
let liveAgentText = "";
let liveResumeAfterTask = false;
let liveLastActKey = "";
let liveActRepeats = 0;
let livePendingUser = "";
type LiveHistoryEntry = { role: "user" | "agent" | "action"; text: string; ts: number };
let liveHistory: LiveHistoryEntry[] = [];

function liveHistoryPath(): string {
  return path.join(cfg.configDir, "live-history.json");
}

function loadLiveHistory(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(liveHistoryPath(), "utf8"));
    if (Array.isArray(raw)) {
      const now = Date.now();
      // Keep a rolling day session; old entries expire automatically.
      liveHistory = raw
        .filter(
          (x) =>
            x &&
            typeof x.text === "string" &&
            ["user", "agent", "action"].includes(x.role) &&
            (!x.ts || now - Number(x.ts) < 24 * 60 * 60 * 1000),
        )
        .map((x) => ({
          role: x.role,
          text: x.text,
          ts: typeof x.ts === "number" ? x.ts : now,
        }))
        .slice(-40);
    }
  } catch {
    liveHistory = [];
  }
}

function saveLiveHistory(): void {
  try {
    fs.mkdirSync(cfg.configDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(liveHistoryPath(), JSON.stringify(liveHistory, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch {
    /* non-fatal */
  }
}

function rememberLive(role: LiveHistoryEntry["role"], text: string): void {
  const clean = String(text || "").trim().slice(0, 600);
  if (!clean) return;
  const last = liveHistory[liveHistory.length - 1];
  if (last && last.role === role && last.text === clean) return;
  liveHistory.push({ role, text: clean, ts: Date.now() });
  if (liveHistory.length > 40) liveHistory.splice(0, liveHistory.length - 40);
  saveLiveHistory();
}

function liveHistoryPrompt(): string {
  if (liveHistory.length === 0) return "";
  const lines = liveHistory
    .slice(-18)
    .map((h) => `${h.role === "user" ? "User" : h.role === "agent" ? "Assistant" : "Action"}: ${h.text}`);
  return "\n\nRecent conversation and actions, persisted across reconnects and app restarts. Use this to understand follow-up requests:\n" + lines.join("\n");
}

let quitting = false;
let confirmSeq = 0;
type UpdateState = {
  status: "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error" | "unsupported";
  version?: string;
  percent?: number;
  message?: string;
};
let updateState: UpdateState = { status: "idle", message: "Not checked yet." };
let autoUpdaterInstance: any = null;

function getAutoUpdater(): any {
  if (!app.isPackaged) return null;
  if (!autoUpdaterInstance) {
    // Lazy require: accessing electron-updater before packaging rejects the
    // placeholder development version "0.0" as invalid semver.
    const mod = require("electron-updater");
    autoUpdaterInstance = mod.autoUpdater;
  }
  return autoUpdaterInstance;
}

const SETTINGS_FILE = path.join(cfg.configDir, "settings.json");
const KEYS_FILE = path.join(cfg.configDir, "keys.json");
const ALLOWED_LIVE_MODELS: Record<"geminiLiveModel" | "openaiRealtimeModel" | "openrouterLiveModel", string[]> = {
  geminiLiveModel: ["gemini-4-live", "gemini-3.8-live"],
  openaiRealtimeModel: ["gpt-realtime-2.1", "gpt-realtime-2.1-mini"],
  openrouterLiveModel: ["google/gemini-3.8-live"],
};

function readJsonFile(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeJsonFile(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* non-fatal */
  }
}

function resolveLiveProvider(preference: string): "gemini" | "openai" | "openrouter" | "none" {
  const pref = preference.toLowerCase();
  const has = {
    gemini: cfg.geminiApiKey.trim().length > 0,
    openai: cfg.openaiApiKey.trim().length > 0,
    openrouter: cfg.openrouterApiKey.trim().length > 0,
  };
  if (pref === "gemini" || pref === "openai" || pref === "openrouter") return has[pref] ? pref : "none";
  if (pref === "none") return "none";
  return has.gemini ? "gemini" : has.openrouter ? "openrouter" : has.openai ? "openai" : "none";
}

function applyStoredSettings(): void {
  const keys = readJsonFile(KEYS_FILE);
  if (typeof keys.geminiApiKey === "string" && keys.geminiApiKey.trim()) cfg.geminiApiKey = keys.geminiApiKey.trim();
  if (typeof keys.openaiApiKey === "string" && keys.openaiApiKey.trim()) cfg.openaiApiKey = keys.openaiApiKey.trim();
  if (typeof keys.openrouterApiKey === "string" && keys.openrouterApiKey.trim()) cfg.openrouterApiKey = keys.openrouterApiKey.trim();
  if (typeof keys.deepseekApiKey === "string" && keys.deepseekApiKey.trim()) cfg.deepseekApiKey = keys.deepseekApiKey.trim();
  if (typeof keys.nvidiaApiKey === "string" && keys.nvidiaApiKey.trim()) cfg.nvidiaApiKey = keys.nvidiaApiKey.trim();
  const settings = readJsonFile(SETTINGS_FILE);
  if (typeof settings.liveProvider === "string" && ["auto", "gemini", "openai", "openrouter", "none"].includes(settings.liveProvider)) {
    liveProviderPreference = settings.liveProvider;
  } else {
    liveProviderPreference = (process.env.OPENDIVE_LIVE_PROVIDER || "auto").trim().toLowerCase();
  }
  if (typeof settings.geminiLiveModel === "string" && ALLOWED_LIVE_MODELS.geminiLiveModel.includes(settings.geminiLiveModel)) {
    cfg.geminiLiveModel = settings.geminiLiveModel;
  }
  if (typeof settings.openaiRealtimeModel === "string" && ALLOWED_LIVE_MODELS.openaiRealtimeModel.includes(settings.openaiRealtimeModel)) {
    cfg.openaiRealtimeModel = settings.openaiRealtimeModel;
  }
  if (typeof settings.openrouterLiveModel === "string" && ALLOWED_LIVE_MODELS.openrouterLiveModel.includes(settings.openrouterLiveModel)) {
    cfg.openrouterLiveModel = settings.openrouterLiveModel;
  }
  if (typeof settings.alwaysListen === "boolean") cfg.alwaysListen = settings.alwaysListen;
  if (typeof settings.voiceInput === "string" && settings.voiceInput.trim()) cfg.voiceInput = settings.voiceInput.trim();
  if (typeof settings.glassLevel === "number" && Number.isFinite(settings.glassLevel)) {
    cfg.glassLevel = Math.max(0, Math.min(100, Math.round(settings.glassLevel)));
  }
  cfg.liveProvider = resolveLiveProvider(liveProviderPreference);
  cfg.liveConfigured = cfg.liveProvider !== "none";
  refreshDerivedConfig();
  voicePaused = !cfg.alwaysListen;
}

function refreshVoiceAsrProvider(): void {
  const requested = (process.env.OPENDIVE_VOICE_ASR_PROVIDER || "auto").trim().toLowerCase();
  const whisperAvailable = Boolean(cfg.whisperServerBin && cfg.whisperModel);
  if (requested === "whisper" || requested === "local") {
    cfg.voiceAsrProvider = whisperAvailable ? "whisper" : "none";
  } else if (requested === "deepseek") {
    cfg.voiceAsrProvider = cfg.deepseekApiKey ? "deepseek" : "none";
  } else if (requested === "nim" || requested === "nvidia") {
    cfg.voiceAsrProvider = cfg.nvidiaApiKey ? "nim" : "none";
  } else {
    cfg.voiceAsrProvider = whisperAvailable
      ? "whisper"
      : cfg.deepseekApiKey
        ? "deepseek"
        : cfg.nvidiaApiKey
          ? "nim"
          : "none";
  }
  cfg.voiceConfigured = cfg.voiceAsrProvider !== "none";
}

function refreshDerivedConfig(): void {
  refreshVoiceAsrProvider();
  cfg.deepseekConfigured = cfg.deepseekApiKey.trim().length > 0;
  cfg.nvidiaConfigured = cfg.nvidiaApiKey.trim().length > 0;
  if (cfg.provider === "deepseek" && cfg.deepseekApiKey.trim()) {
    cfg.apiKey = cfg.deepseekApiKey.trim();
    cfg.actorConfigured = true;
  } else if (cfg.provider === "nim" && cfg.nvidiaApiKey.trim()) {
    cfg.apiKey = cfg.nvidiaApiKey.trim();
    cfg.actorConfigured = true;
  }
}
applyStoredSettings();
const pendingConfirms = new Map<number, (approved: boolean) => void>();

/**
 * Experimental macOS and Windows screen capture via Electron desktopCapturer.
 * Polls full-screen thumbnails into a FrameBus at the configured rate. Linux
 * uses the portal and GStreamer pipeline instead.
 */
class DesktopCapturerFrames {
  private readonly bus = new FrameBus(3);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private busy = false;

  constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly fps: number,
    private readonly onError?: (message: string) => void,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    const tick = async () => {
      if (!this.running) return;
      if (!this.busy) {
        this.busy = true;
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: this.width, height: this.height },
            fetchWindowIcons: false,
          });
          const primary = screen.getPrimaryDisplay();
          const primaryId = String(primary.id);
          const source = sources.find((s) => String(s.display_id) === primaryId) || sources[0];
          if (source && !source.thumbnail.isEmpty()) {
            const jpeg = source.thumbnail.toJPEG(cfg.jpegQuality);
            this.bus.push(jpeg, this.width, this.height, { width: primary.size.width, height: primary.size.height });
          }
        } catch (err) {
          this.onError?.(err instanceof Error ? err.message : String(err));
        }
        this.busy = false;
      }
      if (this.running) this.timer = setTimeout(() => void tick(), Math.max(50, Math.round(1000 / this.fps)));
    };
    void tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  latest(): Frame | null {
    return this.bus.latest();
  }

  waitForNext(afterId: number | null, timeoutMs?: number): Promise<Frame | null> {
    return this.bus.waitForNext(afterId, timeoutMs);
  }
}

function sendBar(event: Record<string, unknown>): void {
  if (process.env.OPENDIVE_DEBUG === "1") console.error("[ui]", JSON.stringify(event));
  if (bar && !bar.isDestroyed()) bar.webContents.send("opendive:event", event);
}

function sendOverlay(event: Record<string, unknown>): void {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send("opendive:overlay", event);
}

function setState(state: AgentUiState, detail?: string): void {
  sendBar({ type: "state", state, detail });
  sendOverlay({ type: "status", state, detail });
}

function setBarFocusable(focusable: boolean): void {
  if (!bar || bar.isDestroyed()) return;
  if (focusable) {
    bar.setFocusable(true);
    if (!taskHidesUi) bar.showInactive();
  } else {
    // Critical on Wayland: keyboard events from the portal go to the focused
    // window. Give focus back to the target app before injecting keys.
    bar.blur();
    bar.setFocusable(false);
  }
}

/** Hide the bar and overlay so screen capture and portal dialogs see only the desktop. */
function hideAgentWindows(): void {
  if (bar && !bar.isDestroyed()) bar.hide();
  if (overlay && !overlay.isDestroyed()) overlay.hide();
}

function showAgentWindows(opts: { focusable?: boolean; showOverlay?: boolean } = {}): void {
  if (opts.showOverlay !== false && overlay && !overlay.isDestroyed()) overlay.showInactive();
  if (bar && !bar.isDestroyed()) {
    if (opts.focusable) {
      bar.setAlwaysOnTop(true, "screen-saver");
      bar.setFocusable(true);
      bar.show();
      bar.focus();
    } else {
      bar.setAlwaysOnTop(true, "screen-saver");
      bar.showInactive();
      bar.moveTop();
    }
  }
}

function resolveConfirm(id: number, approved: boolean): void {
  const fn = pendingConfirms.get(id);
  if (!fn) return;
  pendingConfirms.delete(id);
  sendBar({ type: "confirm-clear", id });
  fn(approved);
}

function requestConfirmation(question: string, signal?: AbortSignal): Promise<boolean> {
  const id = ++confirmSeq;
  sendBar({ type: "confirm", id, question });
  return new Promise<boolean>((resolve) => {
    const finish = (approved: boolean) => {
      if (!pendingConfirms.has(id)) return;
      pendingConfirms.delete(id);
      signal?.removeEventListener("abort", onAbort);
      resolve(approved);
    };
    const onAbort = () => {
      sendBar({ type: "confirm-clear", id });
      finish(false);
    };
    pendingConfirms.set(id, finish);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function createWindows(): void {
  const display = screen.getPrimaryDisplay();
  const b = display.bounds;
  const rendererDir = path.join(__dirname, "renderer");
  const preload = path.join(__dirname, "preload.js");

  overlay = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    icon: APP_ICON,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.setIgnoreMouseEvents(true);
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const fitOverlayToScreen = () => {
    if (!overlay || overlay.isDestroyed()) return;
    // Some XWayland window managers clamp non-fullscreen windows to the
    // work area (excluding panel and dock). The cursor overlay must cover the
    // full logical desktop so 0-1000 coordinates match portal input 1:1.
    const full = screen.getPrimaryDisplay().bounds;
    overlay.setBounds({ x: full.x, y: full.y, width: full.width, height: full.height });
    overlay.setFullScreen(true);
  };
  overlay.once("ready-to-show", () => {
    fitOverlayToScreen();
    if (!taskHidesUi) overlay?.showInactive();
  });
  overlay.webContents.once("did-finish-load", () => {
    fitOverlayToScreen();
    if (!taskHidesUi) overlay?.showInactive();
  });
  void overlay.loadFile(path.join(rendererDir, "overlay.html"));

  const barWidth = 240;
  const barHeight = 64;
  bar = new BrowserWindow({
    width: barWidth,
    height: barHeight,
    x: b.x + Math.round((b.width - barWidth) / 2),
    y: b.y + 14,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    title: "Opendive",
    icon: APP_ICON,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  bar.setAlwaysOnTop(true, "screen-saver");
  bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  bar.setMenuBarVisibility(false);
  const keepBarOnTop = () => {
    if (taskHidesUi) return;
    if (overlay && !overlay.isDestroyed() && overlay.isVisible()) {
      overlay.setAlwaysOnTop(true, "screen-saver");
      overlay.moveTop();
    }
    if (!bar || bar.isDestroyed() || !bar.isVisible()) return;
    bar.setAlwaysOnTop(true, "screen-saver");
    bar.moveTop();
  };
  bar.on("blur", () => setImmediate(keepBarOnTop));
  bar.on("show", () => setImmediate(keepBarOnTop));
  const topTimer = setInterval(keepBarOnTop, 800);
  topTimer.unref?.();
  bar.on("closed", () => clearInterval(topTimer));
  bar.once("ready-to-show", () => {
    if (!taskHidesUi) bar?.showInactive();
  });
  bar.webContents.once("did-finish-load", () => {
    if (!taskHidesUi) {
      bar?.showInactive();
      bar?.moveTop();
    }
  });
  bar.on("closed", () => {
    bar = null;
    if (!quitting) app.quit();
  });
  void bar.loadFile(path.join(rendererDir, "bar.html"));
}

async function stopActive(reason: string): Promise<void> {
  activeAbort?.abort();
  activeSession?.stop();
  for (const [id, fn] of pendingConfirms) {
    pendingConfirms.delete(id);
    sendBar({ type: "confirm-clear", id });
    fn(false);
  }
  if (running) {
    setState("stopped", reason);
    sendOverlay({ type: "clear" });
  }
}

function cleanupPlatform(): void {
  const cap = activeCapture;
  activeCapture = null;
  if (cap) void cap.stop();
  const portal = activePortal;
  activePortal = null;
  if (portal) void portal.close();
}

function writePidFile(): void {
  try {
    fs.mkdirSync(cfg.configDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(cfg.configDir, "opendive.pid"), String(process.pid), "utf8");
  } catch {
    /* non-fatal */
  }
}

function removePidFile(): void {
  try {
    fs.rmSync(path.join(cfg.configDir, "opendive.pid"), { force: true });
  } catch {
    /* ignore */
  }
}

async function runSession(opts: {
  actor: Actor;
  executor: Executor;
  frames: { latest(): Frame | null; waitForNext(afterId: number | null, timeoutMs?: number): Promise<Frame | null> };
  task: string;
  abort: AbortController;
  label: string;
}): Promise<void> {
  const logger = new EventLogger(opts.label);
  const ui: UiHooks = {
    status: (state) => setState(state),
    annotate: (action: Action) => sendOverlay({ type: "annotate", action }),
    confirm: async (question, signal) => {
      const restoreHidden = taskHidesUi;
      if (restoreHidden) showAgentWindows({ focusable: true, showOverlay: false });
      const approved = await requestConfirmation(question, signal);
      if (restoreHidden && taskHidesUi) {
        setBarFocusable(false);
        hideAgentWindows();
      }
      return approved;
    },
    done: (summary) => {
      sendBar({ type: "done", summary });
      logger.write("ui.done", { summary });
    },
  };
  const session = new AgentSession({
    actor: opts.actor,
    executor: opts.executor,
    frames: opts.frames,
    logger,
    ui,
    maxSteps: cfg.maxSteps,
    settleMs: cfg.settleMs,
    confirm: cfg.confirm,
    localCommands: true,
    onEvent: (type, data) => {
      if (type === "model.decision") {
        sendBar({
          type: "step",
          step: data.step,
          action: data.action,
          ttftMs: data.ttftMs,
          totalMs: data.totalMs,
        });
      } else if (type === "action.executed") {
        const action = data.action as Action;
        if (["click", "double_click", "right_click"].includes(action.type)) {
          sendOverlay({ type: "halo", x: action.x, y: action.y, kind: action.type, ok: data.ok });
        }
        sendBar({
          type: "exec",
          step: data.step,
          action,
          ok: data.ok,
          error: data.error,
          execMs: data.execMs,
          ttftMs: data.ttftMs,
          totalMs: data.totalMs,
        });
      } else if (type === "local.matched") {
        sendBar({ type: "local", action: data.action });
      } else if (type === "action.done") {
        sendBar({ type: "done", summary: String(data.summary || "Task complete.") });
      }
    },
  });
  activeSession = session;
  try {
    const result = await session.run(opts.task, opts.abort.signal);
    logger.write("ui.result", { ok: result.ok, reason: result.reason, decision: result.decision, steps: result.steps });
    sendBar({ type: "result", ok: result.ok, reason: result.reason, decision: result.decision, steps: result.steps });
    if (!result.ok && result.decision === "error") {
      setState("error", result.reason);
    } else if (result.decision === "stopped") {
      setState("stopped", opts.abort.signal.aborted ? "Stopped by user" : undefined);
    } else {
      setState("idle");
    }
    sendOverlay({ type: "clear" });
  } finally {
    activeSession = null;
  }
}

async function startTask(taskRaw: string, virtual: boolean): Promise<{ ok: boolean; error?: string }> {
  const task = String(taskRaw || "").trim();
  if (!task) return { ok: false, error: "Type a task first." };
  if (running) return { ok: false, error: "A task is already running." };
  if (liveBackend || liveStarting) {
    liveResumeAfterTask = !voicePaused;
    cleanupLive();
    if (liveRestartTimer) {
      clearTimeout(liveRestartTimer);
      liveRestartTimer = null;
    }
  }
  running = true;
  sendBar({ type: "session", running: true });
  const abort = new AbortController();
  activeAbort = abort;
  if (voiceTranscribing) voiceAbort?.abort();
  setBarFocusable(false);

  // Run asynchronously so the IPC call returns right away.
  void (async () => {
    let portal: PortalSession | null = null;
    let capture: GstPipeWireCapture | null = null;
    let nativeFrames: DesktopCapturerFrames | null = null;
    try {
      // Instant local launches (open <app>, URLs) skip the model and the
      // desktop portal entirely.
      if (!virtual) {
        const local = parseLocalCommand(task);
        if (local && local.action.type === "launch") {
          setState("working", `Opening ${local.action.target}...`);
          const frames = new StaticFrameProvider(syntheticFrame(cfg.captureWidth, cfg.captureHeight));
          await runSession({
            actor: new MockActor(),
            executor: new LocalLaunchExecutor(),
            frames,
            task,
            abort,
            label: "local",
          });
          return;
        }
      }

      if (virtual) {
        setState("working", "Simulated run - no desktop input");
        const frame = syntheticFrame(cfg.captureWidth, cfg.captureHeight);
        const frames = new StaticFrameProvider(frame);
        const executor = new VirtualExecutor({
          onAction: (a) => {
            if (a.type === "click" || a.type === "double_click" || a.type === "right_click") {
              sendOverlay({ type: "halo", x: a.x, y: a.y, kind: a.type, ok: true });
            }
          },
        });
        await runSession({ actor: new MockActor(), executor, frames, task, abort, label: "simulate" });
        return;
      }

      if (!cfg.actorConfigured) {
        throw new Error("No actor API key is configured. Add DEEPSEEK_API_KEY or NVIDIA_API_KEY to .env (gitignored), then restart Opendive - or tick Simulate for a dry run.");
      }

      // Live tasks: hide our own bar and overlay before the portal dialog,
      // capture, or native screenshot so the model only sees the desktop.
      taskHidesUi = true;
      hideAgentWindows();

      if (process.platform !== "linux") {
        // Experimental macOS and Windows path: Electron desktopCapturer for
        // frames and the OS-native input bridge for clicks and keys.
        sendBar({ type: "actor", provider: cfg.provider, model: cfg.model });
        setState("working", "Capturing the screen with Electron. Grant Screen Recording and Accessibility permissions if prompted.");
        nativeFrames = new DesktopCapturerFrames(cfg.captureWidth, cfg.captureHeight, cfg.captureFps, (line) =>
          sendBar({ type: "log", line }),
        );
        nativeFrames.start();
        const first = await nativeFrames.waitForNext(null, 12_000);
        if (!first) {
          throw new Error(
            "No screen frame captured. On macOS grant Screen Recording to Opendive and restart it. On Windows make sure the desktop session is active and unlocked.",
          );
        }
        const display = screen.getPrimaryDisplay();
        const scale = process.platform === "win32" ? display.scaleFactor || 1 : 1;
        const helpersDir = app.isPackaged ? path.join(process.resourcesPath, "native") : path.join(app.getAppPath(), "native");
        const nativeActor = new DeepSeekActor({
          apiKey: cfg.apiKey,
          baseURL: cfg.baseURL,
          model: cfg.model,
          maxTokens: 512,
          temperature: 0.1,
          timeoutMs: 60_000,
          maxRetries: 2,
          extraBody: cfg.provider === "nim" ? { chat_template_kwargs: { enable_thinking: false } } : undefined,
        });
        const nativeExecutor = new NativeExecutor({
          platform: process.platform,
          width: Math.round(display.size.width * scale),
          height: Math.round(display.size.height * scale),
          helpersDir,
        });
        sendBar({ type: "notice", message: `Experimental ${process.platform} backend active.` });
        await runSession({ actor: nativeActor, executor: nativeExecutor, frames: nativeFrames, task, abort, label: `${process.platform}-live` });
        return;
      }

      setState("waiting_for_user", "In the GNOME dialog: pick a screen, turn ON the Allow Remote Interaction switch (off by default), then click Share");
      const saved = loadPortalState(cfg.configDir);
      portal = await PortalSession.open({
        persist: true,
        restoreToken: saved.restoreToken,
        cursorMode: "embedded",
        onStage: (stage) => {
          console.error("[portal]", stage);
          sendBar({ type: "stage", stage });
        },
      });
      activePortal = portal;
      if (portal.restoreToken && (portal.devices & 3) === 3) {
        savePortalState(cfg.configDir, { restoreToken: portal.restoreToken });
      }
      if (abort.signal.aborted) return;

      const bus = new FrameBus(3);
      const logicalWidth = portal.stream.width || cfg.captureWidth;
      const logicalHeight = portal.stream.height || cfg.captureHeight;
      capture = new GstPipeWireCapture({
        nodeId: portal.stream.nodeId,
        bus,
        width: logicalWidth,
        height: logicalHeight,
        fps: cfg.captureFps,
        jpegQuality: cfg.jpegQuality,
        logicalWidth,
        logicalHeight,
        onLog: (line) => sendBar({ type: "log", line }),
      });
      activeCapture = capture;
      capture.start();
      const first = await bus.waitForNext(null, 12_000);
      if (!first) {
        throw new Error(`No screen frame captured. GStreamer: ${capture.stats().stderrTail.slice(-240) || "no output"}`);
      }
      setState("working", `actor: ${cfg.provider}:${cfg.model}`);
      sendBar({ type: "actor", provider: cfg.provider, model: cfg.model });
      const actor = new DeepSeekActor({
        apiKey: cfg.apiKey,
        baseURL: cfg.baseURL,
        model: cfg.model,
        maxTokens: 512,
        temperature: 0.1,
        timeoutMs: 60_000,
        maxRetries: 2,
        extraBody: cfg.provider === "nim" ? { chat_template_kwargs: { enable_thinking: false } } : undefined,
      });
      const executor = new PortalExecutor(portal, { logicalWidth, logicalHeight });
      await runSession({ actor, executor, frames: bus, task, abort, label: "live" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[task] error:", message);
      if (message.includes("cancelled") || abort.signal.aborted) {
        setState("stopped", abort.signal.aborted ? "Stopped by user" : "Permission cancelled");
        sendBar({ type: "done", summary: "Permission cancelled or stopped." });
      } else {
        setState("error", message);
        sendBar({ type: "error", message });
      }
    } finally {
      if (nativeFrames) nativeFrames.stop();
      const cap = capture;
      if (cap) await cap.stop().catch(() => {});
      if (capture === cap) activeCapture = null;
      const p = portal;
      if (p) await p.close().catch(() => {});
      if (portal === p) activePortal = null;
      if (activeCapture === null) cleanupPlatform();
      running = false;
      activeAbort = null;
      activeSession = null;
      taskHidesUi = false;
      setBarFocusable(true);
      showAgentWindows();
      sendOverlay({ type: "clear" });
      sendBar({ type: "session", running: false });
      if (liveResumeAfterTask && cfg.liveConfigured && !voicePaused) {
        liveResumeAfterTask = false;
        setTimeout(() => {
          if (!voicePaused && !liveBackend && !liveStarting) void startLiveSession();
        }, 300);
      } else if (voiceListener && !voicePaused) announceListening();
    }
  })();

  return { ok: true };
}

/**
 * Always-on voice input: one continuous ffmpeg stream with VAD.
 * When an utterance ends, transcribe it (DeepSeek ASR by default, NIM fallback)
 * and start the task. Listening resumes automatically after each command.
 */
function sendVoiceEvent(state: string, extra: Record<string, unknown> = {}): void {
  console.error("[voice]", state, extra.text ? `"${String(extra.text)}"` : extra.message ? String(extra.message) : "");
  sendBar({ type: "voice", state, ...extra });
}

function announceListening(): void {
  if (voicePaused || !cfg.voiceConfigured || running || voiceTranscribing) return;
  setState("listening");
  sendOverlay({ type: "status", state: "listening" });
  sendVoiceEvent("listening");
}

async function handleUtterance(wav: Buffer): Promise<void> {
  if (voiceTranscribing || voicePaused) return;
  voiceTranscribing = true;
  let announceAfter = false;
  const abort = new AbortController();
  voiceAbort = abort;
  try {
    console.error("[voice] utterance", Math.round(Math.max(0, wav.length - 44) / 32), "ms");
    if (process.env.OPENDIVE_VOICE_DEBUG === "1") {
      try {
        fs.mkdirSync("/tmp/opencode", { recursive: true });
        fs.writeFileSync("/tmp/opencode/opendive-last-voice.wav", wav, { mode: 0o600 });
      } catch {
        /* debug only */
      }
    }
    sendVoiceEvent("transcribing");
    const asr = createTranscriber({
      provider: cfg.voiceAsrProvider,
      deepseekApiKey: cfg.deepseekApiKey,
      deepseekBaseURL: cfg.deepseekBaseURL,
      nvidiaApiKey: cfg.nvidiaApiKey,
      nvidiaBaseURL: cfg.nvidiaBaseURL,
      nvidiaModel: cfg.voiceAsrModel,
      whisperServerBin: cfg.whisperServerBin,
      whisperModel: cfg.whisperModel,
      whisperPort: cfg.whisperPort,
    });
    const result = await asr.transcribe(wav, { signal: abort.signal });
    if (abort.signal.aborted || voicePaused) return;
    sendOverlay({ type: "status", state: "idle" });
    console.error("[voice] result", result.model, `${result.latencyMs}ms`, JSON.stringify(result.text));

    if (!result.text) {
      sendVoiceEvent("empty", { message: "Did not catch a command." });
      announceAfter = true;
      return;
    }

    sendBar({
      type: "voice",
      state: "transcript",
      text: result.text,
      latencyMs: result.latencyMs,
      model: result.model,
    });
    if (cfg.voiceAutoSubmit) {
      voiceTranscribing = false;
      voiceAbort = null;
      // Barge-in: a new command can arrive while the previous task is still
      // unwinding. Stop it and wait briefly so the new task starts cleanly.
      if (running) await stopActive("Interrupted by voice");
      for (let i = 0; i < 60 && running; i += 1) await new Promise((r) => setTimeout(r, 60));
      await startTask(result.text, false);
      return;
    }
    sendVoiceEvent("idle");
    setState("idle", `Heard: "${result.text}"`);
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    sendOverlay({ type: "status", state: "idle" });
    if (aborted || abort.signal.aborted) {
      if (voicePaused) setState("idle");
      else if (voiceListener && !running) announceListening();
    } else {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[voice] error:", message);
      sendVoiceEvent("error", { message });
      setState("error", message);
      setTimeout(() => {
        if (voiceListener && !voicePaused && !running && !voiceTranscribing) announceListening();
      }, 2500).unref?.();
    }
  } finally {
    if (voiceAbort === abort) {
      voiceAbort = null;
      voiceTranscribing = false;
    }
    if (announceAfter && voiceListener && !voicePaused && !running) announceListening();
  }
}

function startListening(): void {
  if (!cfg.voiceConfigured || voicePaused || voiceListener) return;
  if (voiceRestartTimer) {
    clearTimeout(voiceRestartTimer);
    voiceRestartTimer = null;
  }
  const listener = new ContinuousVoiceListener({
    input: cfg.voiceInput,
    maxMs: cfg.voiceMaxMs,
    silenceMs: cfg.voiceSilenceMs,
    startTimeoutMs: cfg.voiceStartTimeoutMs,
    onSpeech: () => {
      if (voicePaused) return;
      if (running) {
        // Voice barge-in: user speech takes priority over the running task.
        console.error("[voice] barge-in during task");
        sendVoiceEvent("interrupting");
        void stopActive("Interrupted by voice");
      } else {
        sendVoiceEvent("speech");
      }
    },
    onUtterance: (wav) => {
      void handleUtterance(wav);
    },
    onClipping: (ratio) => {
      // Never change the user's microphone volume automatically. Just report.
      console.error("[voice] input clipping", ratio.toFixed(2));
    },
    onFatal: (err: VoiceError) => {
      console.error("[voice] listener fatal:", err.message);
      if (voiceListener === listener) voiceListener = null;
      if (voicePaused || quitting) return;
      sendVoiceEvent("error", { message: err.message });
      setState("error", err.message);
      voiceRestartTimer = setTimeout(() => {
        voiceRestartTimer = null;
        if (!voicePaused && !voiceListener) startListening();
      }, 2500);
      voiceRestartTimer.unref?.();
    },
  });
  voiceListener = listener;
  listener.start();
  if (voiceListener === listener) announceListening();
}

function pauseListening(): void {
  voicePaused = true;
  if (voiceRestartTimer) {
    clearTimeout(voiceRestartTimer);
    voiceRestartTimer = null;
  }
  voiceAbort?.abort();
  const listener = voiceListener;
  voiceListener = null;
  listener?.stop();
  sendOverlay({ type: "status", state: "idle" });
  sendVoiceEvent("idle");
  setState("idle", "Voice paused");
}

function resumeListening(): void {
  if (!cfg.voiceConfigured) {
    const message = "Voice input needs local Whisper, DEEPSEEK_API_KEY, or NVIDIA_API_KEY for speech-to-text.";
    setState("error", message);
    sendBar({ type: "voice", state: "error", message });
    return;
  }
  voicePaused = false;
  startListening();
}

async function toggleVoice(): Promise<void> {
  if (liveBackend || liveStarting) {
    liveResumeAfterTask = false;
    if (liveRestartTimer) {
      clearTimeout(liveRestartTimer);
      liveRestartTimer = null;
    }
    voicePaused = true;
    cleanupLive();
    sendOverlay({ type: "status", state: "idle" });
    sendVoiceEvent("idle");
    setState("idle", "Voice paused");
    return;
  }
  if (cfg.liveConfigured && voicePaused) {
    const listener = voiceListener;
    voiceListener = null;
    listener?.stop();
    voicePaused = false;
    void startLiveSession();
    return;
  }
  if (!cfg.voiceConfigured) {
    resumeListening();
    return;
  }
  if (running) {
    sendVoiceEvent("interrupting");
    await stopActive("Interrupted by voice");
    for (let i = 0; i < 60 && running; i += 1) await new Promise((r) => setTimeout(r, 100));
    if (voicePaused) resumeListening();
    else if (!voiceListener) startListening();
    else announceListening();
    return;
  }
  if (!voicePaused && (voiceListener || voiceTranscribing)) {
    pauseListening();
    return;
  }
  resumeListening();
}

// ---------------------------------------------------------------------------
// Realtime live session (continuous audio + changed screen frames)
// ---------------------------------------------------------------------------
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const LIVE_TOOLS: LiveTool[] = [
  {
    name: "act",
    description:
      "Run desktop command lines in order. Lines: click x y, double x y, rightclick x y, drag x1 y1 x2 y2, scroll x y dx dy, type \"text\", press key+key, open app-or-url, wait ms. Coordinates are 0-1000 over the full screen.",
    parameters: {
      type: "object",
      properties: {
        lines: { type: "array", items: { type: "string" }, description: "One command per item, in order." },
      },
      required: ["lines"],
    },
  },
  {
    name: "say",
    description: "Show a short message to the user on the control bar.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  {
    name: "apps",
    description:
      "List installed applications matching an optional query, with exact names and desktop ids. Use this when an app name is ambiguous or several apps/windows could match.",
    parameters: { type: "object", properties: { query: { type: "string" } } },
  },
];

const LIVE_PROMPT = `You are Opendive, a fast voice-and-screen desktop agent on Linux. You hear the user live and see the screen as a changing video feed, about one frame per second. The newest frame is the current screen.

Act immediately with the act tool as soon as the request is clear, even mid-sentence. Do not narrate before acting. Keep spoken replies to a few words.

act(lines) runs ordered command lines. Coordinates are 0-1000 on the full screen, origin top left:
  click x y | double x y | rightclick x y | move x y
  drag x1 y1 x2 y2 | scroll x y dx dy | type "text" | press KEY+KEY
  open "app name or https://..." | wait 500

General behavior:
- Ignore the Opendive control bar at the top center and never target it.
- A lime Opendive cursor shows where you act. Click the center of the visible control you want to operate.
- Inspect the current frame before acting. If the target view, page, window, or dialog is already open and visible, continue in it instead of reopening, reloading, or searching again.
- A click only affects the foreground window. Confirm the target window is visible and in front in the current frame. If it is covered, switch to the right window first, wait for a fresh frame, and verify before continuing.
- Every application has its own layout and controls. Do not assume where a search field, toolbar, or shortcut is. Use what is visibly on screen, and use keyboard shortcuts only when they apply to the current app.
- Reuse existing open windows and state when appropriate instead of creating duplicates.
- The apps(query) tool lists installed applications on this machine with exact names and ids. Use it to find the right app when unsure.
- If an app request could match more than one installed app, or you are unsure which app or browser is meant, inspect the installed entries and ask the user which one they mean. Do not guess.
- If an application is not registered as an installed desktop app, you can still use the operating system's own launcher or search UI through the visible screen and keyboard.
- When opening a URL without naming a browser, use the system default handler.
- After commands that may change the screen, wait briefly and end the turn so the next frame shows the result. Verify the change before continuing.
- Never repeat the same action on an unchanged screen. If a click or type had no effect, inspect the new frame and choose a different approach.
- If the user speaks or corrects you while acting, stop and follow the new request.
- Never invent success. Use say for a short result when done.`;

function liveModelName(): string {
  return cfg.liveProvider === "gemini"
    ? cfg.geminiLiveModel
    : cfg.liveProvider === "openai"
      ? cfg.openaiRealtimeModel
      : cfg.liveProvider === "openrouter"
        ? cfg.openrouterLiveModel
        : "";
}

function liveApiKey(): string {
  return cfg.liveProvider === "gemini"
    ? cfg.geminiApiKey
    : cfg.liveProvider === "openai"
      ? cfg.openaiApiKey
      : cfg.liveProvider === "openrouter"
        ? cfg.openrouterApiKey
        : "";
}

function pointOnBar(nx: number, ny: number): boolean {
  if (!bar || bar.isDestroyed()) return false;
  let x: number;
  let y: number;
  if (livePortal) {
    const sw = livePortal.stream.width || cfg.captureWidth;
    const sh = livePortal.stream.height || cfg.captureHeight;
    x = (nx / 1000) * sw;
    y = (ny / 1000) * sh;
  } else {
    const display = screen.getPrimaryDisplay();
    const b = display.bounds;
    x = b.x + (nx / 1000) * b.width;
    y = b.y + (ny / 1000) * b.height;
  }
  const b = bar.getBounds();
  return x >= b.x - 8 && x <= b.x + b.width + 8 && y >= b.y - 8 && y <= b.y + b.height + 8;
}

async function waitForFreshFrame(
  before: Buffer | undefined,
  backend: LiveBackend,
  timeoutMs = 1200,
): Promise<Buffer | undefined> {
  const deadline = Date.now() + timeoutMs;
  let latest = liveBus?.latest()?.jpeg;
  if (!before && latest) return latest;
  while (Date.now() < deadline && liveBackend === backend) {
    latest = liveBus?.latest()?.jpeg;
    if (latest && (!before || !latest.equals(before))) return latest;
    await sleep(60);
  }
  return latest;
}

async function abortableLiveWait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

async function executeLiveLines(lines: unknown, signal: AbortSignal, taskContext = ""): Promise<string> {
  const executor = liveExecutor;
  if (!executor) return "No screen-control session is open.";
  const { commands, rejected } = parseLiveLines(lines);
  const notes: string[] = [];
  const liveRecords: ActionRecord[] = [];
  let expectedPointer: { x: number; y: number } | null = null;
  if (rejected.length) notes.push(`Rejected lines: ${rejected.join(" | ")}`);
  for (const cmd of commands) {
    if (signal.aborted || liveBackend === null) {
      notes.push("Stopped by user or session ended.");
      break;
    }
    if (cmd.kind === "say") {
      if (cmd.text) sendBar({ type: "done", summary: cmd.text });
      notes.push(`say: ${cmd.text}`);
      continue;
    }
    if (cmd.kind === "note") {
      notes.push(cmd.text);
      continue;
    }
    if (cmd.kind === "done") {
      sendBar({ type: "done", summary: cmd.summary });
      notes.push(`done: ${cmd.summary}`);
      break;
    }
    if (cmd.kind === "wait") {
      await abortableLiveWait(cmd.ms, signal);
      continue;
    }
    const action = cmd.action;
    // On Windows and macOS, restore focus to the previous app before input and
    // pause if the user moves the pointer away while a batch is running.
    if ((process.platform === "win32" || process.platform === "darwin") && bar && !bar.isDestroyed() && bar.isFocused()) {
      bar.blur();
      await abortableLiveWait(40, signal);
    }
    if ((process.platform === "win32" || process.platform === "darwin") && expectedPointer) {
      const cur = screen.getCursorScreenPoint();
      if (Math.hypot(cur.x - expectedPointer.x, cur.y - expectedPointer.y) > 36) {
        notes.push("Paused: the user moved the pointer. Check the fresh screen before continuing.");
        break;
      }
    }
    if (cfg.confirm && requiresConfirmation(action, taskContext, liveRecords)) {
      setState("waiting_for_user", "Approve this action in the island");
      const approved = await requestConfirmation(confirmationQuestion(action, taskContext), signal);
      setState(liveReady ? "listening" : "working");
      if (!approved) {
        notes.push(`Denied by user: ${cmd.raw}`);
        liveRecords.push({ action, ok: false, error: "denied by user", startedAt: Date.now(), finishedAt: Date.now() });
        continue;
      }
    }
    const pointerX = action.x ?? action.from_x;
    const pointerY = action.y ?? action.from_y;
    if (
      pointerX != null &&
      pointerY != null &&
      (action.type === "move" ||
        action.type === "click" ||
        action.type === "double_click" ||
        action.type === "right_click" ||
        action.type === "drag" ||
        action.type === "scroll")
    ) {
      sendOverlay({
        type: "agent-pointer",
        x: pointerX,
        y: pointerY,
        click: action.type !== "move" && action.type !== "drag",
      });
    }
    if (
      (action.type === "click" || action.type === "double_click" || action.type === "right_click") &&
      action.x != null &&
      action.y != null &&
      pointOnBar(action.x, action.y)
    ) {
      notes.push(`Skipped ${cmd.raw}: that point is on the Opendive control bar. Choose another target.`);
      continue;
    }
    const started = Date.now();
    let res: ExecResult;
    try {
      switch (action.type) {
        case "move":
          res = await executor.move(action.x ?? 0, action.y ?? 0, signal);
          break;
        case "click":
          res = await executor.click(action.x ?? 0, action.y ?? 0, action.button ?? "left", 1, signal);
          break;
        case "double_click":
          res = await executor.click(action.x ?? 0, action.y ?? 0, "left", 2, signal);
          break;
        case "right_click":
          res = await executor.click(action.x ?? 0, action.y ?? 0, "right", 1, signal);
          break;
        case "drag":
          res = await executor.drag(action.from_x ?? 0, action.from_y ?? 0, action.to_x ?? 0, action.to_y ?? 0, signal);
          break;
        case "scroll":
          res = await executor.scroll(action.x, action.y, action.dx ?? 0, action.dy ?? 0, signal);
          break;
        case "type":
          res = await executor.type(action.text ?? "", signal);
          break;
        case "key":
          res = await executor.key(action.keys ?? [], signal);
          break;
        case "launch":
          res = await executor.launch(action.target ?? "");
          break;
        default:
          res = { ok: false, error: `unsupported action ${(action as Action).type}` };
      }
    } catch (err) {
      res = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (action.type === "drag" && action.to_x != null && action.to_y != null) {
      sendOverlay({ type: "agent-pointer", x: action.to_x, y: action.to_y, click: false });
    }
    sendBar({ type: "exec", step: 0, action, ok: res.ok, error: res.error, execMs: Date.now() - started });
    liveRecords.push({ action, ok: res.ok, error: res.error, startedAt: started, finishedAt: Date.now() });
    if (pointerX != null && pointerY != null) {
      const display = screen.getPrimaryDisplay();
      const b = display.bounds;
      expectedPointer = { x: b.x + (pointerX / 1000) * b.width, y: b.y + (pointerY / 1000) * b.height };
    }
    notes.push(res.ok ? `${cmd.raw}: ok` : `${cmd.raw}: failed ${res.error || "error"}`);
    await abortableLiveWait(140, signal);
  }
  return notes.join("; ") || "Executed";
}

async function handleLiveCalls(backend: LiveBackend, calls: { id: string; name: string; args: Record<string, unknown> }[]): Promise<void> {
  console.error("[live] tool calls:", JSON.stringify(calls));
  for (const call of calls) {
    if (liveBackend !== backend) return;
    let output = "";
    let freshFrame: Buffer | undefined;
    if (call.name === "act") {
      const lines = call.args.lines;
      const key = JSON.stringify(lines);
      if (key === liveLastActKey) liveActRepeats += 1;
      else {
        liveLastActKey = key;
        liveActRepeats = 1;
      }
      if (liveActRepeats >= 2) {
        // Do not loop the same sequence on an unchanged screen; ask for a new view.
        output = "Duplicate batch skipped: this exact sequence already ran. Inspect the current screen and use a different approach, or ask the user.";
        freshFrame = await waitForFreshFrame(undefined, backend, 500);
        console.error("[live] duplicate act skipped:", key);
      } else {
        console.error("[live] act lines:", JSON.stringify(lines));
        if (livePendingUser) {
          rememberLive("user", livePendingUser);
          livePendingUser = "";
        }
        const frameBefore = liveBus?.latest()?.jpeg;
        const ac = new AbortController();
        liveActionAbort = ac;
        const taskContext = livePendingUser || "";
        output = await executeLiveLines(lines, ac.signal, taskContext);
        if (liveActionAbort === ac) liveActionAbort = null;
        const frameAfter = await waitForFreshFrame(frameBefore, backend, 1200);
        freshFrame = frameAfter;
        const lineText = (Array.isArray(lines) ? lines : []).join(" ; ");
        const looksLikePointerAction = /\b(click|double|rightclick|drag|move|type|press)\b/i.test(lineText);
        if (looksLikePointerAction && frameBefore && frameAfter && frameBefore.equals(frameAfter)) {
          output += " Note: the screen looks unchanged after this batch. A click may have missed or a field may not have focus. Check the fresh frame before retrying.";
        }
        rememberLive("action", `${lineText} -> ${output}`.slice(0, 600));
        console.error("[live] act result:", output);
        // Carry a short recent-context reminder in every tool result so the
        // model does not forget an already-open chat across many turns.
        output += "\n\nRecent context:\n" + liveHistory.slice(-8).map((h) => `${h.role === "user" ? "User" : h.role === "agent" ? "Assistant" : "Action"}: ${h.text}`).join("\n");
      }
    } else if (call.name === "say") {
      const text = String(call.args.text || "");
      if (text) {
        sendBar({ type: "done", summary: text });
        liveAgentText = "";
      }
      output = "Shown";
    } else if (call.name === "apps") {
      const list = listInstalledApps(String(call.args.query || ""));
      output = list.length ? JSON.stringify(list.slice(0, 20)) : "No installed application matched that query.";
    } else {
      output = `Unknown tool ${call.name}`;
    }
    if (liveBackend !== backend) return;
    if (!freshFrame) {
      await sleep(80);
      freshFrame = liveBus?.latest()?.jpeg;
    }
    const frameAge = liveBus?.latest() ? Date.now() - liveBus.latest()!.capturedAt : -1;
    console.error(`[live] tool result ${call.name} + frame age ${frameAge}ms`);
    backend.sendToolResult(call.id, call.name, output, freshFrame);
    await sleep(120);
  }
  if (liveBackend === backend && liveBus) {
    const f = liveBus.latest();
    if (f) backend.sendFrame(f.jpeg);
  }
}

function handleLiveEvent(ev: LiveEvent, backend: LiveBackend): void {
  if (liveBackend !== backend) return;
  switch (ev.kind) {
    case "ready":
      liveReady = true;
      console.error("[live] ready", backend.provider, backend.model);
      setState("listening");
      sendOverlay({ type: "status", state: "listening" });
      sendOverlay({ type: "agent-pointer", x: 500, y: 500, click: false });
      sendVoiceEvent("listening", { model: `${backend.provider}:${backend.model}` });
      if (liveBus?.latest()) backend.sendFrame(liveBus.latest()!.jpeg);
      break;
    case "speech_start":
      liveUserSpeaking = true;
      liveAgentText = "";
      livePendingUser = "";
      liveLastActKey = "";
      liveActRepeats = 0;
      liveActionAbort?.abort();
      console.error("[live] user speech");
      sendVoiceEvent("speech");
      if (liveBus?.latest()) backend.sendFrame(liveBus.latest()!.jpeg);
      break;
    case "speech_end":
      liveUserSpeaking = false;
      if (liveBus?.latest()) backend.sendFrame(liveBus.latest()!.jpeg);
      break;
    case "user_transcript":
      console.error("[live] heard:", JSON.stringify(ev.text));
      livePendingUser = ev.text;
      sendBar({ type: "voice", state: "transcript", text: ev.text, latencyMs: 0, model: `${backend.provider}-live` });
      setTimeout(() => {
        if (liveBackend === backend && !liveUserSpeaking && !running) {
          sendVoiceEvent("listening");
          setState("listening");
        }
      }, 900).unref?.();
      break;
    case "agent_text":
      if (ev.text) liveAgentText += ev.text;
      if (ev.final) {
        const text = liveAgentText.trim();
        liveAgentText = "";
        console.error("[live] agent reply:", JSON.stringify(text));
        if (text) {
          rememberLive("agent", text);
          sendBar({ type: "done", summary: text });
        }
      }
      break;
    case "tool_call":
      void handleLiveCalls(backend, ev.calls);
      break;
    case "turn_complete":
      if (livePendingUser) {
        rememberLive("user", livePendingUser);
        livePendingUser = "";
      }
      if (!liveUserSpeaking) {
        sendVoiceEvent("listening");
        setState("listening");
      }
      break;
    case "error": {
      console.error("[live] error:", ev.message);
      sendBar({ type: "error", message: `Live error: ${ev.message}` });
      break;
    }
    case "closed": {
      if (liveBackend !== backend) return;
      console.error("[live] closed:", ev.reason || "");
      const wasPaused = voicePaused;
      cleanupLive();
      if (!wasPaused && !quitting) {
        if (liveRestartTimer) clearTimeout(liveRestartTimer);
        liveRestartTimer = setTimeout(() => {
          liveRestartTimer = null;
          if (voicePaused || quitting) return;
          if (cfg.liveConfigured) void startLiveSession();
          else if (cfg.voiceConfigured) startListening();
        }, 2500);
        liveRestartTimer.unref?.();
        if (cfg.voiceConfigured && !voiceListener) startListening();
      }
      break;
    }
  }
}

async function liveFrameLoop(bus: LiveFrameSource, backend: LiveBackend, signal: AbortSignal): Promise<void> {
  let lastId = bus.latest()?.id ?? 0;
  let lastJpeg: Buffer | null = null;
  let lastSent = 0;
  while (!signal.aborted && liveBackend === backend) {
    const wait = liveUserSpeaking ? 850 : 980;
    const remain = wait - (Date.now() - lastSent);
    if (remain > 0) await abortableLiveWait(Math.min(remain, 300), signal);
    if (signal.aborted || liveBackend !== backend) break;
    const f = await bus.waitForNext(lastId, 500);
    if (!f) continue;
    lastId = f.id;
    if (!liveReady || Date.now() - lastSent < wait) continue;
    if (lastJpeg && lastJpeg.equals(f.jpeg)) continue;
    lastJpeg = f.jpeg;
    lastSent = Date.now();
    backend.sendFrame(f.jpeg);
  }
}

function cleanupLive(): void {
  liveReady = false;
  liveUserSpeaking = false;
  liveActionAbort?.abort();
  liveActionAbort = null;
  const backend = liveBackend;
  liveBackend = null;
  try {
    backend?.close();
  } catch {
    /* ignore */
  }
  const mic = liveMic;
  liveMic = null;
  mic?.stop();
  const native = liveNativeFrames;
  liveNativeFrames = null;
  native?.stop();
  const cap = liveCapture;
  liveCapture = null;
  if (cap) void cap.stop().catch(() => {});
  const portal = livePortal;
  livePortal = null;
  if (portal) void portal.close().catch(() => {});
  liveExecutor = null;
  liveBus = null;
  liveAbort = null;
  liveAgentText = "";
  if (process.platform !== "linux") sendBar({ type: "live-mic", active: false });
  sendOverlay({ type: "agent-pointer-hide" });
}

async function startLiveSession(): Promise<void> {
  if (!cfg.liveConfigured || voicePaused || quitting) return;
  if (liveBackend || liveStarting) return;
  liveStarting = true;
  const abort = new AbortController();
  liveAbort = abort;
  liveReady = false;
  console.error("[live] starting", cfg.liveProvider, liveModelName());
  try {
    let bus: LiveFrameSource;
    if (process.platform === "linux") {
      const saved = loadPortalState(cfg.configDir);
      const portal = await PortalSession.open({
        persist: true,
        restoreToken: saved.restoreToken,
        cursorMode: "embedded",
        requireInput: true,
        onStage: (stage) => console.error("[live portal]", stage),
      });
      if (abort.signal.aborted || voicePaused) {
        await portal.close().catch(() => {});
        return;
      }
      livePortal = portal;
      if (portal.restoreToken && (portal.devices & 3) === 3) {
        savePortalState(cfg.configDir, { restoreToken: portal.restoreToken });
      }
      const logicalWidth = portal.stream.width || cfg.captureWidth;
      const logicalHeight = portal.stream.height || cfg.captureHeight;
      const frameBus = new FrameBus(3);
      liveBus = frameBus;
      bus = frameBus;
      const capture = new GstPipeWireCapture({
        nodeId: portal.stream.nodeId,
        bus: frameBus,
        // Capture at the compositor's exact logical resolution: no aspect
        // distortion, and model coordinates map 1:1 with the desktop.
        width: logicalWidth,
        height: logicalHeight,
        fps: cfg.captureFps,
        jpegQuality: cfg.jpegQuality,
        logicalWidth,
        logicalHeight,
        onLog: (line) => console.error("[live gst]", line),
      });
      liveCapture = capture;
      capture.start();
      const first = await frameBus.waitForNext(null, 12_000);
      if (!first) throw new Error(`No screen frame captured. GStreamer: ${capture.stats().stderrTail.slice(-200) || "no output"}`);
      console.error(`[live] frame ${first.width}x${first.height} (desktop ${logicalWidth}x${logicalHeight}, jpeg ${first.jpeg.length} bytes)`);
      if (abort.signal.aborted || voicePaused) return;
      liveExecutor = new PortalExecutor(portal, { logicalWidth, logicalHeight });
    } else {
      // Windows and macOS: Electron desktopCapturer frames at physical pixel
      // resolution plus the native input bridge, matching NativeExecutor space.
      const display = screen.getPrimaryDisplay();
      const scale = display.scaleFactor || 1;
      const pixelWidth = Math.round(display.bounds.width * scale);
      const pixelHeight = Math.round(display.bounds.height * scale);
      const frames = new DesktopCapturerFrames(pixelWidth, pixelHeight, Math.max(2, Math.min(cfg.captureFps, 6)), (line) =>
        console.error("[live capture]", line),
      );
      liveNativeFrames = frames;
      liveBus = frames;
      bus = frames;
      frames.start();
      const first = await frames.waitForNext(null, 12_000);
      if (!first) throw new Error("No screen frame captured. Check Screen Recording permission on macOS or the desktop session on Windows.");
      console.error(`[live] frame ${first.width}x${first.height} (desktop ${pixelWidth}x${pixelHeight}, jpeg ${first.jpeg.length} bytes)`);
      if (abort.signal.aborted || voicePaused) return;
      const helpersDir = app.isPackaged ? path.join(process.resourcesPath, "native") : path.join(app.getAppPath(), "native");
      liveExecutor = new NativeExecutor({ platform: process.platform, width: pixelWidth, height: pixelHeight, helpersDir, timeoutMs: 12_000 });
    }

    if (cfg.liveProvider === "none") throw new Error("No live provider configured");
    const backend = createLiveBackend(cfg.liveProvider, {
      apiKey: liveApiKey(),
      model: liveModelName(),
      prompt: LIVE_PROMPT + liveHistoryPrompt(),
      tools: LIVE_TOOLS,
    });
    liveBackend = backend;
    backend.onEvent((ev) => handleLiveEvent(ev, backend));
    if (process.platform === "linux") {
      const mic = new RawMicStream({
        input: cfg.voiceInput,
        onPcm: (pcm) => {
          if (liveBackend !== backend || !liveReady) return;
          const data = backend.audioRate === 16000 ? pcm : resamplePcm16(pcm, 16000, backend.audioRate);
          backend.sendAudio(data);
        },
        onFatal: (err) => {
          console.error("[live] mic failed:", err.message);
          if (liveBackend !== backend) return;
          sendBar({ type: "error", message: `Live microphone: ${err.message}` });
          const wasPaused = voicePaused;
          cleanupLive();
          if (!wasPaused && !quitting) {
            if (liveRestartTimer) clearTimeout(liveRestartTimer);
            liveRestartTimer = setTimeout(() => {
              liveRestartTimer = null;
              if (voicePaused || quitting) return;
              if (cfg.liveConfigured) void startLiveSession();
              else if (cfg.voiceConfigured) startListening();
            }, 2500);
            liveRestartTimer.unref?.();
          }
        },
      });
      liveMic = mic;
      mic.start();
    }
    void liveFrameLoop(bus, backend, abort.signal);
    await Promise.race([
      backend.ready,
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error("Live connection timed out")), 15_000)),
    ]);
    if (abort.signal.aborted || voicePaused || liveBackend !== backend) return;
    liveReady = true;
    setState("listening");
    if (process.platform !== "linux") sendBar({ type: "live-mic", active: true });
    sendVoiceEvent("listening", { model: `${cfg.liveProvider}:${liveModelName()}` });
    if (liveBus?.latest()) backend.sendFrame(liveBus.latest()!.jpeg);
    const testText = (process.env.OPENDIVE_LIVE_TEST_TEXT || "").trim();
    if (testText) {
      setTimeout(() => {
        if (liveBackend === backend) backend.sendText(testText);
      }, 1200);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[live] failed to start:", message);
    cleanupLive();
    if (!voicePaused && !quitting) {
      sendBar({ type: "error", message: `Live unavailable: ${message}` });
      // Linux can fall back to ffmpeg VAD + local Whisper; Windows/macOS keep
      // the island usable for typed and local commands without a bad mic path.
      if (process.platform === "linux" && cfg.voiceConfigured && !voiceListener) startListening();
    }
  } finally {
    liveStarting = false;
  }
}

function broadcastUpdateState(): void {
  const data = { ...updateState, currentVersion: appVersion() };
  sendBar({ type: "update", ...data });
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send("opendive:event", { type: "update", ...data });
}

function setUpdateState(next: Partial<UpdateState>): void {
  updateState = { ...updateState, ...next };
  broadcastUpdateState();
}

function setupUpdater(): void {
  const updater = getAutoUpdater();
  if (!updater) {
    setUpdateState({ status: "unsupported", message: "Running from source. Packaged builds check GitHub Releases automatically." });
    return;
  }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.on("checking-for-update", () => setUpdateState({ status: "checking", message: "Checking for updates..." }));
  updater.on("update-available", (info: any) =>
    setUpdateState({ status: "available", version: info.version, message: `Version ${info.version} is available.` }),
  );
  updater.on("update-not-available", () =>
    setUpdateState({ status: "not-available", message: "You are on the latest version." }),
  );
  updater.on("download-progress", (p: any) =>
    setUpdateState({ status: "downloading", percent: Math.round(p.percent), message: `Downloading update ${Math.round(p.percent)}%` }),
  );
  updater.on("update-downloaded", (info: any) =>
    setUpdateState({ status: "downloaded", version: info.version, percent: 100, message: "Update downloaded. Install and restart to apply." }),
  );
  updater.on("error", (err: any) =>
    setUpdateState({ status: "error", message: `Update check failed: ${String(err?.message || err).slice(0, 200)}` }),
  );
}

async function checkForUpdates(silent = false): Promise<void> {
  if (!app.isPackaged) {
    setUpdateState({ status: "unsupported", message: "Running from source. Packaged builds check GitHub Releases automatically." });
    return;
  }
  if (updateState.status === "checking" || updateState.status === "downloading") return;
  if (silent && updateState.status === "not-available") return;
  try {
    const updater = getAutoUpdater();
    if (!updater) return;
    setUpdateState({ status: "checking", message: "Checking for updates..." });
    await updater.checkForUpdates();
  } catch (err) {
    setUpdateState({ status: "error", message: `Update check failed: ${String((err as Error)?.message || err).slice(0, 200)}` });
  }
}

function settingsPayload(): Record<string, unknown> {
  return {
    version: appVersion(),
    update: { ...updateState, currentVersion: appVersion() },
    liveProvider: cfg.liveProvider,
    liveProviderPreference,
    liveConfigured: cfg.liveConfigured,
    liveModel: liveModelName(),
    geminiLiveModel: cfg.geminiLiveModel,
    openaiRealtimeModel: cfg.openaiRealtimeModel,
    openrouterLiveModel: cfg.openrouterLiveModel,
    geminiKeySet: cfg.geminiApiKey.trim().length > 0,
    openaiKeySet: cfg.openaiApiKey.trim().length > 0,
    openrouterKeySet: cfg.openrouterApiKey.trim().length > 0,
    deepseekKeySet: cfg.deepseekApiKey.trim().length > 0,
    voiceAsrProvider: cfg.voiceAsrProvider,
    whisperModel: cfg.whisperModel ? path.basename(cfg.whisperModel) : "",
    voiceConfigured: cfg.voiceConfigured,
    voiceInput: cfg.voiceInput,
    alwaysListen: cfg.alwaysListen,
    glassLevel: cfg.glassLevel,
    voicePaused,
    capture: { width: cfg.captureWidth, height: cfg.captureHeight, fps: cfg.captureFps },
    historyCount: liveHistory.length,
    historySince: liveHistory.length ? liveHistory[0].ts : null,
    shortcuts: { focus: "Ctrl+Shift+Space", stop: "Ctrl+Shift+Escape", voice: "Ctrl+Shift+M" },
    configDir: cfg.configDir,
  };
}

function createSettingsWindow(): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    broadcastUpdateState();
    return;
  }
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = 540;
  const height = Math.min(780, Math.max(640, area.height - 70));
  settingsWin = new BrowserWindow({
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.max(20, Math.round((area.height - height) / 2)),
    width,
    height,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    title: "Opendive Settings",
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  settingsWin.setAlwaysOnTop(true, "floating");
  settingsWin.once("ready-to-show", () => {
    settingsWin?.show();
    settingsWin?.focus();
    broadcastUpdateState();
    if (app.isPackaged && updateState.status === "idle") void checkForUpdates(true);
  });
  settingsWin.on("closed", () => {
    settingsWin = null;
  });
  void settingsWin.loadFile(path.join(__dirname, "renderer", "settings.html"));
}

function registerIpc(): void {
  loadLiveHistory();
  ipcMain.handle("opendive:info", () => ({
    version: appVersion(),
    provider: cfg.provider,
    model: cfg.model,
    baseURL: cfg.baseURL,
    actorConfigured: cfg.actorConfigured,
    deepseekConfigured: cfg.deepseekConfigured,
    nvidiaConfigured: cfg.nvidiaConfigured,
    verifierModel: cfg.verifierModel,
    voiceConfigured: cfg.voiceConfigured,
    voiceAutoSubmit: cfg.voiceAutoSubmit,
    voiceAsrProvider: cfg.voiceAsrProvider,
    voiceAsrLabel:
      cfg.voiceAsrProvider === "whisper"
        ? "Whisper local"
        : cfg.voiceAsrProvider === "deepseek"
          ? "DeepSeek ASR"
          : cfg.voiceAsrProvider === "nim"
            ? "NIM Omni"
            : "off",
    voiceAsrModel: cfg.voiceAsrModel,
    glassLevel: cfg.glassLevel,
    liveConfigured: cfg.liveConfigured,
    liveActive: Boolean(liveBackend && liveReady),
    liveRendererMic: process.platform !== "linux",
    liveProvider: cfg.liveProvider,
    liveModel: liveModelName(),
    liveLabel:
      cfg.liveProvider === "gemini"
        ? `Gemini Live (${cfg.geminiLiveModel})`
        : cfg.liveProvider === "openai"
          ? `OpenAI Realtime (${cfg.openaiRealtimeModel})`
          : cfg.liveProvider === "openrouter"
            ? `OpenRouter realtime (${cfg.openrouterLiveModel})`
            : "off",
    alwaysListen: cfg.alwaysListen,
    virtualDefault: cfg.virtual,
    capture: { width: cfg.captureWidth, height: cfg.captureHeight, fps: cfg.captureFps },
    shortcuts: { focus: "Ctrl+Shift+Space", stop: "Ctrl+Shift+Escape", voice: "Ctrl+Shift+M" },
  }));

  ipcMain.handle("opendive:start", (_evt, payload: { task?: string; virtual?: boolean } | string) => {
    if (typeof payload === "string") return startTask(payload, false);
    return startTask(payload?.task || "", payload?.virtual === true);
  });

  ipcMain.handle("opendive:history", () => liveHistory.slice(-20));

  ipcMain.on("opendive:audio-chunk", (_evt, chunk: ArrayBuffer | Uint8Array) => {
    const backend = liveBackend;
    if (!backend || !liveReady || voicePaused || !chunk) return;
    const raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBuffer);
    if (!raw.length) return;
    const data = backend.audioRate === 16000 ? raw : resamplePcm16(raw, 16000, backend.audioRate);
    backend.sendAudio(data);
  });

  ipcMain.on("opendive:audio-error", (_evt, message: string) => {
    console.error("[live] renderer mic:", message);
    sendBar({ type: "error", message: `Microphone: ${message}` });
  });

  ipcMain.handle("opendive:settings-open", () => {
    createSettingsWindow();
    return true;
  });

  ipcMain.handle("opendive:settings", () => settingsPayload());

  ipcMain.handle("opendive:update-state", () => ({ ...updateState, currentVersion: appVersion() }));

  ipcMain.handle("opendive:update-check", async () => {
    await checkForUpdates(false);
    return { ...updateState, currentVersion: appVersion() };
  });

  ipcMain.handle("opendive:update-download", async () => {
    if (updateState.status !== "available") return { ...updateState, currentVersion: appVersion() };
    try {
      const updater = getAutoUpdater();
      if (!updater) return { ...updateState, currentVersion: appVersion() };
      setUpdateState({ status: "downloading", percent: 0, message: "Starting download..." });
      await updater.downloadUpdate();
    } catch (err) {
      setUpdateState({ status: "error", message: `Download failed: ${String((err as Error)?.message || err).slice(0, 200)}` });
    }
    return { ...updateState, currentVersion: appVersion() };
  });

  ipcMain.handle("opendive:update-install", () => {
    if (updateState.status !== "downloaded") return false;
    if (running || liveBackend || liveStarting) return false;
    setImmediate(() => {
      quitting = true;
      cleanupLive();
      getAutoUpdater()?.quitAndInstall(false, true);
    });
    return true;
  });

  ipcMain.handle("opendive:save-settings", async (_evt, patch: Record<string, unknown>) => {
    if (!patch || typeof patch !== "object") return { ok: false, error: "invalid settings" };
    const settings = readJsonFile(SETTINGS_FILE);
    const keys = readJsonFile(KEYS_FILE);
    const modelKeys = ["geminiLiveModel", "openaiRealtimeModel", "openrouterLiveModel"] as const;
    for (const key of modelKeys) {
      const value = patch[key];
      if (typeof value === "string") {
        const clean = value.trim();
        if (!ALLOWED_LIVE_MODELS[key].includes(clean)) return { ok: false, error: `Unsupported model for ${key}` };
        cfg[key] = clean;
        settings[key] = clean;
      }
    }
    if (typeof patch.voiceInput === "string" && patch.voiceInput.trim()) {
      const clean = patch.voiceInput.trim().slice(0, 120);
      cfg.voiceInput = clean;
      settings.voiceInput = clean;
    }
    const keyFields: [string, keyof typeof cfg][] = [
      ["geminiApiKey", "geminiApiKey"],
      ["openaiApiKey", "openaiApiKey"],
      ["openrouterApiKey", "openrouterApiKey"],
      ["deepseekApiKey", "deepseekApiKey"],
    ];
    for (const [field, cfgField] of keyFields) {
      const value = patch[field];
      if (typeof value === "string" && value.trim()) {
        const clean = value.trim();
        if (clean.includes("\n") || clean.length > 500) return { ok: false, error: `Invalid key for ${field}` };
        keys[field] = clean;
        (cfg as any)[cfgField] = clean;
      }
    }
    let providerChanged = false;
    if (typeof patch.liveProvider === "string" && ["auto", "gemini", "openai", "openrouter", "none"].includes(patch.liveProvider)) {
      liveProviderPreference = patch.liveProvider;
      settings.liveProvider = patch.liveProvider;
    }
    const nextLive = resolveLiveProvider(liveProviderPreference);
    providerChanged = nextLive !== cfg.liveProvider;
    cfg.liveProvider = nextLive;
    cfg.liveConfigured = nextLive !== "none";
    refreshDerivedConfig();
    if (typeof patch.glassLevel === "number" && Number.isFinite(patch.glassLevel)) {
      cfg.glassLevel = Math.max(0, Math.min(100, Math.round(patch.glassLevel)));
      settings.glassLevel = cfg.glassLevel;
      sendBar({ type: "appearance", glassLevel: cfg.glassLevel });
      if (settingsWin && !settingsWin.isDestroyed()) {
        settingsWin.webContents.send("opendive:event", { type: "appearance", glassLevel: cfg.glassLevel });
      }
    }
    if (typeof patch.alwaysListen === "boolean") {
      cfg.alwaysListen = patch.alwaysListen;
      settings.alwaysListen = patch.alwaysListen;
      if (!patch.alwaysListen && !voicePaused) {
        voicePaused = true;
        if (liveRestartTimer) {
          clearTimeout(liveRestartTimer);
          liveRestartTimer = null;
        }
        cleanupLive();
        const listener = voiceListener;
        voiceListener = null;
        listener?.stop();
        sendVoiceEvent("idle");
        setState("idle", "Voice paused");
      } else if (patch.alwaysListen && voicePaused) {
        voicePaused = false;
        if (cfg.liveConfigured) void startLiveSession();
        else if (cfg.voiceConfigured) startListening();
      }
    }
    writeJsonFile(SETTINGS_FILE, settings);
    writeJsonFile(KEYS_FILE, keys);
    if (providerChanged && !voicePaused) {
      cleanupLive();
      const listener = voiceListener;
      voiceListener = null;
      listener?.stop();
      if (cfg.liveConfigured) void startLiveSession();
      else if (cfg.voiceConfigured) startListening();
    }
    // Keep the island and settings panel in sync with any changed fields.
    sendBar({ type: "appearance", glassLevel: cfg.glassLevel });
    return { ok: true, settings: settingsPayload() };
  });

  ipcMain.handle("opendive:clear-history", () => {
    liveHistory = [];
    saveLiveHistory();
    return { ok: true, settings: settingsPayload() };
  });

  ipcMain.on("opendive:settings-close", () => {
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close();
  });

  ipcMain.on("opendive:resize", (_evt, size: { width?: number; height?: number } | undefined) => {
    if (!bar || bar.isDestroyed()) return;
    const display = screen.getPrimaryDisplay();
    const b = display.bounds;
    const width = Math.max(200, Math.min(700, Math.round(Number(size?.width) || 240)));
    const height = Math.max(48, Math.min(480, Math.round(Number(size?.height) || 64)));
    bar.setBounds(
      {
        x: b.x + Math.round((b.width - width) / 2),
        y: b.y + 14,
        width,
        height,
      },
      false,
    );
  });

  ipcMain.handle("opendive:stop", async () => {
    await stopActive("Stopped by user");
    return true;
  });

  ipcMain.handle("opendive:voice-toggle", () => {
    void toggleVoice();
    return { ok: true };
  });

  ipcMain.handle("opendive:quit", async () => {
    quitting = true;
    await stopActive("Application quitting");
    cleanupLive();
    cleanupPlatform();
    setTimeout(() => app.quit(), 80);
    return true;
  });

  ipcMain.on("opendive:confirm-response", (_evt, id: number, approved: boolean) => {
    resolveConfirm(Number(id), approved === true);
  });
}

function setupTray(): void {
  if (tray || !APP_ICON) return;
  try {
    const image = nativeImage.createFromPath(APP_ICON);
    if (image.isEmpty()) return;
    tray = new Tray(image.resize({ width: 18, height: 18 }));
    tray.setToolTip("Opendive");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: "Show Opendive",
          click: () => {
            if (!bar || bar.isDestroyed()) return;
            bar.show();
            bar.setFocusable(true);
            bar.focus();
          },
        },
        { label: "Stop session", click: () => void stopActive("Stopped from tray") },
        { label: "Check for updates", click: () => void checkForUpdates(false) },
        { type: "separator" },
        {
          label: "Quit Opendive",
          click: () => {
            quitting = true;
            void stopActive("Application quitting").finally(() => app.quit());
          },
        },
      ]),
    );
    tray.on("click", () => {
      if (!bar || bar.isDestroyed()) return;
      bar.show();
      bar.setFocusable(true);
      bar.focus();
    });
  } catch {
    /* tray is best effort on Linux desktop environments */
  }
}

function registerShortcuts(): void {
  try {
    const focusOk = globalShortcut.register("CommandOrControl+Shift+Space", () => {
      if (!bar || bar.isDestroyed()) return;
      bar.show();
      bar.setFocusable(true);
      bar.focus();
    });
    const stopOk = globalShortcut.register("CommandOrControl+Shift+Escape", () => {
      void stopActive("Stopped by hotkey");
    });
    const voiceOk = globalShortcut.register("CommandOrControl+Shift+M", () => {
      void toggleVoice();
    });
    sendBar({ type: "shortcuts", focus: focusOk, stop: stopOk, voice: voiceOk });
  } catch {
    /* shortcuts are best-effort on Wayland */
  }
}

app.whenReady().then(() => {
  setupUpdater();
  registerIpc();
  createWindows();
  setupTray();
  if (app.isPackaged) setTimeout(() => void checkForUpdates(true), 4500);
  writePidFile();
  setState("idle");
  setTimeout(() => {
    if (cfg.liveConfigured) {
      sendBar({ type: "notice", message: `Live voice + screen: ${cfg.liveProvider}:${liveModelName()}` });
    } else if (!cfg.actorConfigured) {
      sendBar({ type: "notice", message: "No live or actor API key in .env - add GEMINI_API_KEY or OPENAI_API_KEY for live voice + screen, or tick Simulate for a dry run." });
    } else if (cfg.provider === "nim") {
      sendBar({ type: "notice", message: `Actor: NVIDIA NIM ${cfg.model}. Add GEMINI_API_KEY for continuous live voice + screen.` });
    }
    registerShortcuts();
    const auto = (process.env.OPENDIVE_AUTOSTART || "").trim();
    if (auto) {
      const virtual = ["1", "true", "yes"].includes((process.env.OPENDIVE_SIMULATE || "").toLowerCase());
      setTimeout(() => {
        void startTask(auto, virtual);
      }, 900);
    }
    // Continuous live voice + screen when a realtime key exists; otherwise
    // fall back to local Whisper VAD listening as soon as the app opens.
    if (!voicePaused && cfg.liveConfigured) {
      setTimeout(() => {
        if (!voicePaused && !liveBackend && !liveStarting) void startLiveSession();
      }, auto ? 1800 : 350);
    } else if (!voicePaused && cfg.voiceConfigured && process.platform === "linux") {
      setTimeout(() => {
        if (!voicePaused && !voiceListener) startListening();
      }, auto ? 1400 : 250);
    }
  }, 700);
});

process.on("SIGUSR1", () => {
  void stopActive("Stopped from CLI");
});
process.on("SIGTERM", () => {
  quitting = true;
  void stopActive("Application terminating").finally(() => app.quit());
});

app.on("before-quit", () => {
  quitting = true;
  voicePaused = true;
  if (liveRestartTimer) {
    clearTimeout(liveRestartTimer);
    liveRestartTimer = null;
  }
  cleanupLive();
  if (tray) {
    try {
      tray.destroy();
    } catch {
      /* ignore */
    }
    tray = null;
  }
  if (voiceRestartTimer) {
    clearTimeout(voiceRestartTimer);
    voiceRestartTimer = null;
  }
  voiceAbort?.abort();
  const listener = voiceListener;
  voiceListener = null;
  listener?.stop();
  activeAbort?.abort();
  cleanupPlatform();
  removePidFile();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  removePidFile();
});

app.on("window-all-closed", () => {
  app.quit();
});
