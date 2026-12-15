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
import { app, BrowserWindow, globalShortcut, ipcMain, screen } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig, loadPortalState, savePortalState } from "../config";
import { EventLogger } from "../core/logger";
import { AgentSession } from "../core/session";
import { StaticFrameProvider, syntheticFrame } from "../core/frames";
import { DeepSeekActor, MockActor } from "../model";
import { FrameBus, GstPipeWireCapture } from "../platform/capture";
import { PortalExecutor, VirtualExecutor } from "../platform/injector";
import { PortalSession } from "../platform/portal";
import type { Action, Actor, AgentUiState, Executor, Frame, UiHooks } from "../types";

// XWayland keeps transparent always-on-top overlays, positioning and
// click-through predictable on GNOME Wayland (same strategy as opensky).
app.commandLine.appendSwitch("ozone-platform", "x11");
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
let bar: BrowserWindow | null = null;
let overlay: BrowserWindow | null = null;
let running = false;
let activeAbort: AbortController | null = null;
let activeSession: AgentSession | null = null;
let activePortal: PortalSession | null = null;
let activeCapture: GstPipeWireCapture | null = null;
let quitting = false;
let confirmSeq = 0;
const pendingConfirms = new Map<number, (approved: boolean) => void>();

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
    bar.showInactive();
  } else {
    // Critical on Wayland: keyboard events from the portal go to the focused
    // window. Give focus back to the target app before injecting keys.
    bar.blur();
    bar.setFocusable(false);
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
  overlay.once("ready-to-show", () => overlay?.showInactive());
  overlay.webContents.once("did-finish-load", () => overlay?.showInactive());
  void overlay.loadFile(path.join(rendererDir, "overlay.html"));

  const barWidth = 700;
  const barHeight = 196;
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
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  bar.setAlwaysOnTop(true, "screen-saver");
  bar.setMenuBarVisibility(false);
  bar.once("ready-to-show", () => bar?.showInactive());
  bar.webContents.once("did-finish-load", () => {
    bar?.showInactive();
    bar?.moveTop();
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
    confirm: (question, signal) => requestConfirmation(question, signal),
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
  running = true;
  sendBar({ type: "session", running: true });
  const abort = new AbortController();
  activeAbort = abort;
  setBarFocusable(false);

  // Run asynchronously so the IPC call returns right away.
  void (async () => {
    let portal: PortalSession | null = null;
    let capture: GstPipeWireCapture | null = null;
    try {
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

      setState("waiting_for_user", "In the GNOME dialog: pick a screen, turn ON the Allow Remote Interaction switch (off by default), then click Share");
      const saved = loadPortalState(cfg.configDir);
      portal = await PortalSession.open({
        persist: true,
        restoreToken: saved.restoreToken,
        cursorMode: "embedded",
        onStage: (stage) => sendBar({ type: "stage", stage }),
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
        width: cfg.captureWidth,
        height: cfg.captureHeight,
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
      if (message.includes("cancelled") || abort.signal.aborted) {
        setState("stopped", abort.signal.aborted ? "Stopped by user" : "Permission cancelled");
        sendBar({ type: "done", summary: "Permission cancelled or stopped." });
      } else {
        setState("error", message);
        sendBar({ type: "error", message });
      }
    } finally {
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
      setBarFocusable(true);
      sendOverlay({ type: "clear" });
      sendBar({ type: "session", running: false });
    }
  })();

  return { ok: true };
}

function registerIpc(): void {
  ipcMain.handle("opendive:info", () => ({
    version: "0.1.0",
    provider: cfg.provider,
    model: cfg.model,
    baseURL: cfg.baseURL,
    actorConfigured: cfg.actorConfigured,
    deepseekConfigured: cfg.deepseekConfigured,
    nvidiaConfigured: cfg.nvidiaConfigured,
    verifierModel: cfg.verifierModel,
    virtualDefault: cfg.virtual,
    capture: { width: cfg.captureWidth, height: cfg.captureHeight, fps: cfg.captureFps },
    shortcuts: { focus: "Ctrl+Shift+Space", stop: "Ctrl+Shift+Escape" },
  }));

  ipcMain.handle("opendive:start", (_evt, payload: { task?: string; virtual?: boolean } | string) => {
    if (typeof payload === "string") return startTask(payload, false);
    return startTask(payload?.task || "", payload?.virtual === true);
  });

  ipcMain.handle("opendive:stop", async () => {
    await stopActive("Stopped by user");
    return true;
  });

  ipcMain.handle("opendive:quit", async () => {
    quitting = true;
    await stopActive("Application quitting");
    cleanupPlatform();
    setTimeout(() => app.quit(), 80);
    return true;
  });

  ipcMain.on("opendive:confirm-response", (_evt, id: number, approved: boolean) => {
    resolveConfirm(Number(id), approved === true);
  });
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
    sendBar({ type: "shortcuts", focus: focusOk, stop: stopOk });
  } catch {
    /* shortcuts are best-effort on Wayland */
  }
}

app.whenReady().then(() => {
  registerIpc();
  createWindows();
  writePidFile();
  setState("idle");
  setTimeout(() => {
    if (!cfg.actorConfigured) {
      sendBar({ type: "notice", message: "No actor API key in .env (DEEPSEEK_API_KEY or NVIDIA_API_KEY) - tick Simulate for a dry run." });
    } else if (cfg.provider === "nim") {
      sendBar({ type: "notice", message: `Actor: NVIDIA NIM ${cfg.model} (DeepSeek key not set).` });
    }
    registerShortcuts();
    const auto = (process.env.OPENDIVE_AUTOSTART || "").trim();
    if (auto) {
      const virtual = ["1", "true", "yes"].includes((process.env.OPENDIVE_SIMULATE || "").toLowerCase());
      setTimeout(() => {
        void startTask(auto, virtual);
      }, 900);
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
