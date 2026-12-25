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
import { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, safeStorage, screen } from "electron";
import { execFile, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig, loadPortalState, savePortalState } from "../config";
import { EventLogger } from "../core/logger";
import { isOfflineDemoSupported, isOfflineShowNumbersCommand, parseOfflineCommand, OFFLINE_DEMO_SAMPLES, PROVIDER_PRESETS, codexAvailability, collectOnboardingChecks, shouldShowOnboarding, summarizeOnboardingChecks, validateApiKey, validateBaseUrl, validateModelName, validatePresetInput, OLLAMA_BASE_URL, OLLAMA_MODEL, isLoopbackUrl, type CodexAvailability, type EnvironmentCheck, type EnvironmentFacts } from "../core/onboarding";
import { createInstallContext, installHintFor, type PackageManager } from "../core/installHints";
import { readKeysFile, selectedSafeStorageBackend, isWeakSafeStorageBackend, keyStorageInfo, writeKeysFile, type SafeStorageLike, type StoredKeys } from "../core/keyVault";
import { minimalChildEnv, scrubSecrets, scrubValue, secretValuesFromEnv } from "../core/scrub";
import { isTrustedSender } from "../core/ipcTrust";
import {
  blackoutBitmap,
  parseFocusedSnapshot,
  planFrameRedaction,
  returnNeedsConfirmation,
  type FocusedSnapshot,
  type FrameGeometry,
} from "../core/frameGuard";
import { detectEnvProviderHints, detectOllama, pickOllamaModel, type OllamaDiscovery } from "../core/discovery";
import {
  defaultWorkflowsFile,
  deleteWorkflow,
  loadWorkflows,
  upsertWorkflow,
  type Workflow,
} from "../core/workflows";
import { AgentSession } from "../core/session";
import { createCoordinateReviewCache } from "../core/atspiReviewCache";
import { StaticFrameProvider, syntheticFrame } from "../core/frames";
import { diffGray, type FrameDiff } from "../core/frameDiff";
import {
  describeAction,
  parseLocalCommand,
  type ActionSemanticContext,
} from "../core/policy";
import {
  atspiHitsToGrid,
  atspiRectToGrid,
  checkPointerTargetsStale,
  decideActionReview,
  detectChromeProcesses,
  evaluateChromeAccessibility,
  isRawCoordinateClick,
  parseAtspiApps,
  parseAtspiHits,
  parseAtspiMatch,
  planChromeAccessibilityRelaunch,
  pointNearBox,
  resolveScreenGeometry,
  type AtspiAppInfo,
  type AtspiGridHit,
  type AtspiHit,
  type AtspiMatchResult,
  type ChromeAccessibilityStatus,
  type ChromeProcRecord,
  type ChromeProcessInfo,
  type ScreenGeometry,
} from "../core/targeting";
import { AtspiBridge, AtspiBridgeError, type AtspiBridgeRequestInput, type AtspiBridgeResponse, type AtspiOp } from "../core/atspiBridge";
import {
  NUMBERED_SELECTION_TTL_MS,
  findDuplicateLocalExecution,
  localActionSignature,
  localCommandNote,
  parseLiveLocalCommand,
  recordLocalExecution,
  resolveLiveLocalTranscript,
  type LiveLocalCommand,
  type LocalExecutionRecord,
  type NumberedControl,
} from "../core/localLane";
import { LIVE_ACTIVE_WINDOW_MS, LIVE_IDLE_FRAME_GAP_MS, liveLineWaitMs, liveSettleOptions } from "../core/latency";
import {
  matchOcrWords,
  ocrLabelAt,
  ocrWordsToGrid,
  parseTesseractTsv,
  type OcrGridHit,
  type OcrWord,
} from "../core/ocr";
import { parseLiveLines, type LiveLine } from "../core/liveCommands";
import {
  checkControlMode,
  controlModeInfo,
  parseControlModeEnv,
  normalizeControlMode,
  DEFAULT_CONTROL_MODE,
  CONTROL_MODE_INFO,
  type ControlMode,
} from "../core/controlMode";
import { resolveTheme } from "../core/theme";
import { registerThemeIpc, trayIcon } from "./themeIpc";
import {
  decideFrameGate,
  gridToScreen,
  gridToStreamPixels,
  mapActionToScreen,
  verifyTargetPatches,
  type GrayImage,
} from "../core/frameMapping";
import { extractElementRef, freshRefFromMatch, verifyElementRef } from "../core/elementRef";
import {
  InputArbiter,
  pointerMovedByUser,
  stepKillSwitch,
  type KillSwitchState,
} from "../core/killSwitch";
import { chooseExecutionLane, isLocalDeciderBackend } from "../core/plannerSplit";
import {
  assessSystemRisk,
  executeSystemCall,
  parseSystemCall,
  systemResultNotice,
  SYSTEM_OPS,
  type SystemBackend,
} from "../core/systemTools";
import { createPlatformSystemBackend } from "../platform/systemTools";
import {
  buildApprovalPreview,
  previewTargetForAction,
  type ApprovalPreview,
  type PreviewImageOps,
} from "../core/preview";
import { reviewAction, type ActionReviewResult, type GridControl } from "../core/review";
import {
  classifyClaim,
  evaluateCompletion,
  isMutatingAction,
  questionIsSimpleDiff,
  verifyDoneClaim,
  type ControlFact,
  type DoneClaimInput,
} from "../core/verifier";
import {
  createDecider,
  type Decider,
  type DeciderAnswer,
} from "../core/decider";
import {
  dispatchStreamingPlan,
  type StreamingPlanResult,
  type StreamingPlannerLineResult,
} from "../core/streamPlanner";
import { streamPlannerLines } from "../model/streamPlanner";
import { createLiveBackend, resamplePcm16, type LiveBackend, type LiveEvent, type LiveTool } from "../live";
import { DeepSeekActor, MockActor } from "../model";
import { FrameBus, GstPipeWireCapture } from "../platform/capture";
import { LocalLaunchExecutor, PortalExecutor, VirtualExecutor, listInstalledApps } from "../platform/injector";
import { NativeExecutor } from "../platform/native";
import { watchStopRequests } from "../core/stopRequest";
import { shortcutLabels, stopAccelerator } from "../core/shortcuts";
import { PortalSession, portalCapabilities } from "../platform/portal";
import {
  createEchoCancelSource,
  createTranscriber,
  ContinuousVoiceListener,
  LiveAudioGate,
  RawMicStream,
  VoiceError,
  type EarlyTranscriptResult,
  type EarlyTranscriber,
  type EchoCancelSource,
} from "../voice";
import type {
  Action,
  ActionRecord,
  Actor,
  AgentUiState,
  ApprovalPreviewPayload,
  ExecResult,
  Executor,
  Frame,
  GatewayConfig,
  UiHooks,
} from "../types";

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
let onboardingWin: BrowserWindow | null = null;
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
let liveResumeHandle: string | null = null;
let liveAec: EchoCancelSource | null = null;
let liveAudioGate: LiveAudioGate | null = null;
let liveLastToolResultAt = 0;
let liveSpeechEndedAt = 0;
// Tool answers by call id, so a call re-delivered after a reconnect is never
// executed twice (Freefall's answered-call cache).
const liveAnsweredCalls = new Map<string, { output: string; frame?: Buffer }>();
// Background planner delegation (Freefall's live `task` tool).
let liveDelegateAbort: AbortController | null = null;
let liveDelegateSession: AgentSession | null = null;
let liveDelegateRunning = false;
let liveDelegateTask = "";
let liveDelegateCallId: string | null = null;
let liveActiveCallId: string | null = null;
const liveInFlightCalls = new Set<string>();
let liveActLockOwner: symbol | null = null;
let liveMicToken: object | null = null;
let liveInputAccum = "";
const livePendingNotes: string[] = [];
let liveReconnectAttempts = 0;
let liveStableTimer: NodeJS.Timeout | null = null;
let liveAecCleanup: Promise<void> = Promise.resolve();
let liveLastFrameSentAt = 0;
let liveLastActionAt = 0;
let liveLastActThumb: GrayThumb | null = null;
let liveLastActionBeforeThumb: GrayThumb | null = null;
let liveLastActionBeforeJpeg: Buffer | null = null;
let liveModelFrameThumb: GrayThumb | null = null;
interface LastMutatingAction {
  at: number;
  action: Action;
  ok: boolean;
  changed: boolean;
  checked: boolean;
  controlsBefore: ControlFact[] | null;
  checkEvidence?: { changed: boolean; added: number; removed: number };
}
let liveLastMutating: LastMutatingAction | null = null;
let deciderInstance: Decider | null = null;
let ocrWordsCache: { frameId: number; at: number; words: OcrWord[] } | null = null;
let chromeAccessibility: ChromeAccessibilityStatus = {
  running: false,
  exposed: true,
  forceRendererAccessibility: false,
  helperAvailable: true,
  warning: "",
  checkedAt: 0,
};
let chromeAccessibilityWarned = false;
let chromeAccessibilityTimer: NodeJS.Timeout | null = null;
let chromeRestartInProgress = false;
let atspiBridge: AtspiBridge | null = null;
let liveNumberedControls: { at: number; controls: NumberedControl[] } | null = null;
let ollamaDiscovery: OllamaDiscovery = {
  detected: false,
  baseURL: "http://127.0.0.1:11434",
  models: [],
};
let ollamaDiscoveryRefresh: Promise<OllamaDiscovery> | null = null;
let ollamaDiscoveryCheckedAt = 0;
let liveLocalListener: ContinuousVoiceListener | null = null;
let liveLocalToken: object | null = null;
let liveLocalRestartTimer: NodeJS.Timeout | null = null;
let liveLocalRecent: LocalExecutionRecord[] = [];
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

const envControlMode = parseControlModeEnv(process.env);
const envForcesControlMode =
  Boolean((process.env.OPENDIVE_CONTROL_MODE || "").trim()) ||
  ["1", "true", "yes", "on"].includes(String(process.env.OPENDIVE_DRY_RUN ?? "").trim().toLowerCase());
let configuredControlMode: ControlMode = DEFAULT_CONTROL_MODE;

/** Effective whole-computer mode: OPENDIVE_DRY_RUN / OPENDIVE_CONTROL_MODE win over saved settings. */
function effectiveControlMode(): ControlMode {
  return envForcesControlMode ? envControlMode : configuredControlMode;
}

let killSwitchState: KillSwitchState = { armedAt: null };
let killSwitchShortcutRegistered = false;
let lastUserKey = "";
let lastUserKeyAt = 0;
const liveInputArbiter = new InputArbiter();
let liveInputInterrupt: (() => void) | null = null;
let killSwitchNoticeAt = 0;
let systemBackend: SystemBackend | null = null;

function getSystemBackend(): SystemBackend {
  if (!systemBackend) systemBackend = createPlatformSystemBackend();
  return systemBackend;
}

/** Register Escape globally only while an agent action batch is running. */
function setKillSwitchShortcut(active: boolean): void {
  if (active === killSwitchShortcutRegistered) return;
  if (active) {
    try {
      if (globalShortcut.register("Escape", () => handleUserKey("Escape", "global"))) {
        killSwitchShortcutRegistered = true;
      }
    } catch {
      /* ignore */
    }
  } else {
    try {
      if (killSwitchShortcutRegistered) globalShortcut.unregister("Escape");
    } catch {
      /* ignore */
    }
    killSwitchShortcutRegistered = false;
    killSwitchState = { armedAt: null };
  }
}

/** Feed an observed user key into the double-Esc kill switch and input arbiter. */
function handleUserKey(key: string, source = "ipc"): void {
  const now = Date.now();
  // The renderer IPC and dynamic global shortcut can both observe one Esc
  // press; coalesce duplicates so a single press only arms the kill switch.
  if (key === lastUserKey && now - lastUserKeyAt < 80) return;
  lastUserKey = key;
  lastUserKeyAt = now;
  const step = stepKillSwitch(killSwitchState, key, now);
  killSwitchState = step.state;
  if (step.outcome === "armed") {
    if (now - killSwitchNoticeAt > 400) {
      killSwitchNoticeAt = now;
      sendBar({ type: "notice", message: "Esc pressed once. Press Esc again within 1 s to stop everything." });
    }
  } else if (step.outcome === "killed") {
    sendBar({ type: "notice", message: "Kill switch: stopping everything." });
    void stopActive("Stopped by kill switch");
    return;
  }
  if (step.outcome === "cleared" || step.outcome === "ignored") {
    const decision = liveInputArbiter.noteUserInput("key", now);
    if (decision.interrupt) {
      console.error(`[live] user ${source} key interrupted the active action`);
      liveInputInterrupt?.();
    }
  }
}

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

function resolveLiveProvider(preference: string): "gemini" | "openai" | "openrouter" | "local" | "none" {
  if (process.env.OPENDIVE_VOICE_ASR_PROVIDER?.trim().toLowerCase() === "gigaam") return "none";
  const pref = preference.toLowerCase();
  if (pref === "local") return cfg.localLiveUrl && cfg.localLiveModel ? "local" : "none";
  const has = {
    gemini: cfg.geminiApiKey.trim().length > 0,
    openai: cfg.openaiApiKey.trim().length > 0,
    openrouter: cfg.openrouterApiKey.trim().length > 0,
  };
  if (pref === "gemini" || pref === "openai" || pref === "openrouter") return has[pref] ? pref : "none";
  if (pref === "none") return "none";
  return has.gemini ? "gemini" : has.openrouter ? "openrouter" : has.openai ? "openai" : "none";
}

const activeSafeStorage: SafeStorageLike = {
  isEncryptionAvailable() {
    try {
      if (!app.isReady()) return false;
      if (!safeStorage.isEncryptionAvailable()) return false;
      // Refuse Linux's weak basic_text backend: it is hardcoded obfuscation,
      // not real encryption, so keys must stay in a warned mode-0600 file.
      if (isWeakSafeStorageBackend(selectedSafeStorageBackend(activeSafeStorage))) return false;
      return true;
    } catch {
      return false;
    }
  },
  getSelectedStorageBackend() {
    try {
      if (process.platform !== "linux") return "";
      if (typeof safeStorage.getSelectedStorageBackend !== "function") return "";
      return safeStorage.getSelectedStorageBackend();
    } catch {
      return "";
    }
  },
  encryptString(plainText: string) {
    return safeStorage.encryptString(plainText);
  },
  decryptString(encrypted: Buffer) {
    return safeStorage.decryptString(encrypted);
  },
};
let keysEncryptedAtRest = false;

/** Secrets currently held in config/env, used only to redact output. */
function currentSecrets(): string[] {
  return [
    ...secretValuesFromEnv(),
    cfg.geminiApiKey,
    cfg.openaiApiKey,
    cfg.openrouterApiKey,
    cfg.deepseekApiKey,
    cfg.nvidiaApiKey,
    cfg.compatibleApiKey,
    cfg.apiKey,
    cfg.typesafeApiKey,
  ];
}

function scrubForLog(input: unknown): string {
  return scrubSecrets(input, currentSecrets());
}

// Catch-all: scrub every stderr log line in the Electron main process.
const originalConsoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  const safe = args.map((arg) => (typeof arg === "string" ? scrubForLog(arg) : arg instanceof Error ? scrubForLog(arg.message) : arg));
  originalConsoleError(...safe);
};

function readStoredKeys(): StoredKeys {
  try {
    const result = readKeysFile(KEYS_FILE, activeSafeStorage);
    keysEncryptedAtRest = result.encrypted;
    if (result.error) console.error("[keys] " + result.error);
    if (result.warning) console.error("[keys] " + result.warning);
    if (result.migrated) console.error("[keys] migrated plaintext keys file to safeStorage encryption");
    return result.keys;
  } catch {
    console.error("[keys] could not read keys file");
    return {};
  }
}

function saveStoredKeys(keys: StoredKeys): void {
  try {
    const result = writeKeysFile(KEYS_FILE, keys, activeSafeStorage);
    keysEncryptedAtRest = result.encrypted;
    if (result.plaintextFallback) {
      console.error("[keys] safeStorage unavailable; keys saved in a mode 0600 plaintext file");
    }
  } catch {
    console.error("[keys] could not write keys file");
  }
}

function applyStoredSettings(): void {
  const keys = readStoredKeys();
  if (typeof keys.geminiApiKey === "string" && keys.geminiApiKey.trim()) cfg.geminiApiKey = keys.geminiApiKey.trim();
  if (typeof keys.openaiApiKey === "string" && keys.openaiApiKey.trim()) cfg.openaiApiKey = keys.openaiApiKey.trim();
  if (typeof keys.openrouterApiKey === "string" && keys.openrouterApiKey.trim()) cfg.openrouterApiKey = keys.openrouterApiKey.trim();
  if (typeof keys.deepseekApiKey === "string" && keys.deepseekApiKey.trim()) cfg.deepseekApiKey = keys.deepseekApiKey.trim();
  if (typeof keys.compatibleApiKey === "string" && keys.compatibleApiKey.trim()) cfg.compatibleApiKey = keys.compatibleApiKey.trim();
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
  if (typeof settings.offlineDemo === "boolean") cfg.offlineDemo = settings.offlineDemo;
  cfg.theme = resolveTheme(settings, cfg.theme);
  const savedMode = normalizeControlMode(settings.controlMode);
  configuredControlMode = savedMode ?? DEFAULT_CONTROL_MODE;
  cfg.controlMode = effectiveControlMode();
  if (typeof settings.actorProvider === "string" && ["deepseek", "nim", "openrouter", "ollama", "compatible", "none"].includes(settings.actorProvider)) {
    cfg.provider = settings.actorProvider as typeof cfg.provider;
  }
  if (typeof settings.actorBaseURL === "string" && settings.actorBaseURL.trim()) {
    const checked = validateBaseUrl(settings.actorBaseURL, { required: false });
    if (checked.ok && checked.value) cfg.baseURL = checked.value;
  }
  if (typeof settings.actorModel === "string" && settings.actorModel.trim()) {
    const checked = validateModelName(settings.actorModel);
    if (checked.ok) cfg.model = checked.value;
  }
  cfg.liveProvider = resolveLiveProvider(liveProviderPreference);
  cfg.liveConfigured = cfg.liveProvider !== "none";
  refreshDerivedConfig();
  voicePaused = !cfg.alwaysListen;
}

function refreshVoiceAsrProvider(): void {
  const requested = (process.env.OPENDIVE_VOICE_ASR_PROVIDER || "auto").trim().toLowerCase();
  const whisperAvailable = Boolean(cfg.whisperServerBin && cfg.whisperModel);
  if (requested === "gigaam") {
    cfg.voiceAsrProvider = "gigaam";
  } else if (requested === "whisper" || requested === "local") {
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
  if (cfg.provider === "deepseek") {
    cfg.apiKey = cfg.deepseekApiKey.trim();
    cfg.actorConfigured = cfg.apiKey.length > 0;
  } else if (cfg.provider === "nim") {
    cfg.apiKey = cfg.nvidiaApiKey.trim();
    cfg.actorConfigured = cfg.apiKey.length > 0;
  } else if (cfg.provider === "openrouter") {
    cfg.apiKey = cfg.compatibleApiKey.trim() || cfg.openrouterApiKey.trim();
    cfg.actorConfigured = Boolean(cfg.apiKey && cfg.baseURL && cfg.model);
  } else if (cfg.provider === "ollama") {
    // Local Ollama ignores the key, but the OpenAI client requires a non-empty one.
    cfg.apiKey = cfg.compatibleApiKey.trim() || "ollama";
    cfg.actorConfigured = Boolean(cfg.baseURL && cfg.model);
  } else if (cfg.provider === "compatible") {
    const loopback = isLoopbackUrl(cfg.baseURL);
    cfg.apiKey = cfg.compatibleApiKey.trim() || (loopback ? "not-needed" : "");
    cfg.actorConfigured = Boolean(cfg.apiKey && cfg.baseURL && cfg.model);
  } else {
    cfg.apiKey = "";
    cfg.actorConfigured = false;
  }
}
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
  if (process.env.OPENDIVE_DEBUG === "1") console.error("[ui]", scrubForLog(JSON.stringify(event)));
  if (bar && !bar.isDestroyed()) bar.webContents.send("opendive:event", event);
}

function sendOverlay(event: Record<string, unknown>): void {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send("opendive:overlay", event);
}

/**
 * Mirror a real portal pointer coordinate (stream-local logical pixels) on
 * the overlay. The stream offset is applied so the arrow tip lands on the same
 * desktop pixel the portal just moved the real pointer to.
 */
function sendPortalPointer(
  portal: PortalSession,
  logicalWidth: number,
  logicalHeight: number,
  x: number,
  y: number,
  info?: { click?: boolean },
): void {
  const stream = portal.stream;
  const sw = Math.max(1, stream.width || logicalWidth);
  const sh = Math.max(1, stream.height || logicalHeight);
  const b = screen.getPrimaryDisplay().bounds;
  const px = (stream.positionX || 0) + x - b.x;
  const py = (stream.positionY || 0) + y - b.y;
  liveInputArbiter.noteAgentPointer(x, y);
  sendOverlay({
    type: "agent-pointer",
    x: (x / sw) * 1000,
    y: (y / sh) * 1000,
    px,
    py,
    screenWidth: b.width,
    screenHeight: b.height,
    click: Boolean(info?.click),
  });
}

function setState(state: AgentUiState, detail?: string): void {
  const safeDetail = detail === undefined ? undefined : scrubForLog(detail);
  sendBar({ type: "state", state, detail: safeDetail });
  sendOverlay({ type: "status", state, detail: safeDetail });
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

const nativePreviewOps: PreviewImageOps = {
  size(jpeg) {
    try {
      const img = nativeImage.createFromBuffer(jpeg);
      if (img.isEmpty()) return null;
      const size = img.getSize();
      return size.width > 0 && size.height > 0 ? size : null;
    } catch {
      return null;
    }
  },
  crop(jpeg, rect) {
    try {
      const img = nativeImage.createFromBuffer(jpeg);
      if (img.isEmpty()) return null;
      const cropped = img.crop({
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.max(1, Math.round(rect.w)),
        height: Math.max(1, Math.round(rect.h)),
      });
      return cropped.isEmpty() ? null : cropped.toJPEG(85);
    } catch {
      return null;
    }
  },
  resize(jpeg, width, height) {
    try {
      const img = nativeImage.createFromBuffer(jpeg);
      if (img.isEmpty()) return null;
      return img.resize({ width, height, quality: "good" }).toJPEG(80);
    } catch {
      return null;
    }
  },
  encodeJpeg(jpeg, quality) {
    try {
      const img = nativeImage.createFromBuffer(jpeg);
      if (img.isEmpty()) return null;
      return img.toDataURL({ scaleFactor: 1 });
    } catch {
      return null;
    }
  },
};

const protectedFrameCache = new WeakMap<Buffer, Promise<Buffer | null>>();

/** Ask the persistent AT-SPI helper for the focused control and secure fields. */
async function atspiFocusedSnapshot(signal?: AbortSignal): Promise<FocusedSnapshot> {
  if (process.platform !== "linux") return { available: false, focused: null, sensitiveFields: [] };
  const response = await atspiRequest({ op: "focused" }, ["--focused"], signal);
  if (!response || !response.ok || !response.match) {
    return { available: false, focused: null, sensitiveFields: [] };
  }
  return parseFocusedSnapshot(response.match);
}

function modelFrameGeometry(frame?: { width?: number; height?: number } | null): FrameGeometry {
  const geom = currentScreenGeometry();
  const latest = liveBus?.latest();
  const frameWidth = Number(frame?.width || latest?.width || geom.width) || geom.width;
  const frameHeight = Number(frame?.height || latest?.height || geom.height) || geom.height;
  return {
    frameWidth,
    frameHeight,
    screenWidth: geom.width,
    screenHeight: geom.height,
    offsetX: geom.offsetX,
    offsetY: geom.offsetY,
  };
}

function redactJpegRegions(jpeg: Buffer, rects: Array<{ x: number; y: number; width: number; height: number }>): Buffer | null {
  try {
    const img = nativeImage.createFromBuffer(jpeg);
    if (img.isEmpty()) return null;
    const size = img.getSize();
    if (!size.width || !size.height) return null;
    const bmp = Buffer.from(img.toBitmap());
    const changed = blackoutBitmap(bmp, size.width, size.height, rects);
    if (!changed) return null;
    const out = nativeImage.createFromBitmap(bmp, { width: size.width, height: size.height });
    if (out.isEmpty()) return null;
    return out.toJPEG(cfg.jpegQuality);
  } catch {
    return null;
  }
}

/**
 * Redact password/secure-field regions before a frame leaves for the model.
 * Returns null when the frame must be withheld (focused password field with
 * unknown or unmappable extents). Cached per source frame buffer so the frame
 * loop, tool results and approval previews decode/encode a frame only once.
 */
function protectFrameForModel(
  jpeg: Buffer,
  dims?: { width?: number; height?: number } | null,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  if (!Buffer.isBuffer(jpeg) || !jpeg.length) return Promise.resolve(jpeg);
  const cached = protectedFrameCache.get(jpeg);
  if (cached) return cached;
  const task = (async (): Promise<Buffer | null> => {
    const snapshot = await atspiFocusedSnapshot(signal);
    const plan = planFrameRedaction(snapshot, modelFrameGeometry(dims));
    if (plan.action === "send") return jpeg;
    if (plan.action === "withhold") {
      console.error(`[frames] withholding frame from model: ${plan.reason}`);
      return null;
    }
    const redacted = redactJpegRegions(jpeg, plan.rects);
    if (!redacted) {
      console.error(`[frames] withholding frame from model: redaction-failed (${plan.reason})`);
      return null;
    }
    console.error(`[frames] redacted ${plan.rects.length} password field region(s) (${plan.reason})`);
    return redacted;
  })().catch(() => null);
  protectedFrameCache.set(jpeg, task);
  return task;
}

/** Build a compact approval preview from the newest live frame, if available. */
async function approvalPreviewForAction(action: Action, label?: string): Promise<ApprovalPreview | null> {
  const frame = liveBus?.latest();
  if (!frame) return null;
  const target = previewTargetForAction(action, label);
  if (!target) return null;
  const safeFrame = await protectFrameForModel(frame.jpeg, { width: frame.width, height: frame.height });
  if (!safeFrame) return null;
  return buildApprovalPreview(nativePreviewOps, safeFrame, target, { patchWidth: 320, quality: 60 });
}

function getDecider(): Decider {
  if (deciderInstance) return deciderInstance;
  const llm =
    cfg.actorConfigured && cfg.apiKey && cfg.baseURL && cfg.model
      ? { apiKey: cfg.apiKey, baseURL: cfg.baseURL, model: cfg.model }
      : null;
  deciderInstance = createDecider({
    backend: cfg.deciderBackend,
    timeoutMs: cfg.deciderTimeoutMs,
    typesafeApiKey: cfg.typesafeApiKey,
    typesafeBaseUrl: cfg.typesafeBaseUrl,
    openrouterApiKey: cfg.openrouterApiKey,
    llm,
  });
  return deciderInstance;
}

/** Resolve controls/OCR metadata for semantic risk on a live click. */
async function semanticContextForLive(
  action: Action,
  gridBoxes: GridControl[],
  signal?: AbortSignal,
): Promise<{ meta: ActionSemanticContext; boxes: GridControl[] }> {
  const boxes = gridBoxes;
  const meta: ActionSemanticContext = {};
  if (action.target) meta.label = action.target;
  if (isRawCoordinateClick(action) && typeof action.x === "number" && typeof action.y === "number") {
    const nearAccessible = boxes.some(
      (g) =>
        Array.isArray(g.box) &&
        g.box.length >= 4 &&
        pointNearBox(action.x as number, action.y as number, g.box[0], g.box[1], g.box[2], g.box[3], 18),
    );
    if (!nearAccessible) {
      try {
        const ocr = await ocrWordCache(signal);
        if (ocr.length) {
          const hit = ocrLabelAt(ocr, action.x as number, action.y as number, currentScreenGeometry(), 30);
          if (hit?.text) meta.ocrLabel = hit.text;
        }
      } catch {
        /* OCR is optional for review */
      }
    }
  }
  return { meta, boxes };
}

/** Verification facts for the newest live mutating action. */
function liveDoneClaimInput(claim: string): DoneClaimInput {
  const m = liveLastMutating;
  const evidence = m
    ? m.changed ||
      Boolean(m.checkEvidence && (m.checkEvidence.added > 0 || m.checkEvidence.removed > 0))
    : false;
  return {
    claim,
    lastAction: m ? { type: m.action.type, ok: m.ok } : null,
    hasEvidence: evidence,
    checkedSinceAction: m?.checked === true,
  };
}

function requestConfirmation(
  question: string,
  signal?: AbortSignal,
  preview?: ApprovalPreview | ApprovalPreviewPayload | null,
): Promise<boolean> {
  const id = ++confirmSeq;
  sendBar({ type: "confirm", id, question, ...(preview ? { preview } : {}) });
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
    bar?.setFocusable(false);
  });
  bar.webContents.once("did-finish-load", () => {
    if (!taskHidesUi) {
      bar?.showInactive();
      bar?.moveTop();
    }
    // Never take keyboard focus on hover: the focused window must stay the
    // app the agent is driving. The prompt enables focus on an explicit click.
    bar?.setFocusable(false);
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
  // Live actions, delegates, confirmations and local commands share the stop.
  liveActionAbort?.abort();
  liveActionAbort = null;
  liveDelegateAbort?.abort();
  liveDelegateAbort = null;
  try {
    liveDelegateSession?.stop();
  } catch {
    /* ignore */
  }
  liveDelegateSession = null;
  liveDelegateRunning = false;
  liveDelegateTask = "";
  liveDelegateCallId = null;
  liveActiveCallId = null;
  liveActLockOwner = null;
  liveInputInterrupt = null;
  liveInputArbiter.endAgentInput();
  liveActingDepth = 0;
  liveInputArbiterDepth = 0;
  setKillSwitchShortcut(false);
  lastUserKey = "";
  lastUserKeyAt = 0;
  liveLastActKey = "";
  liveActRepeats = 0;
  liveLastActThumb = null;
  liveModelFrameThumb = null;
  killSwitchState = { armedAt: null };
  for (const [id, fn] of pendingConfirms) {
    pendingConfirms.delete(id);
    sendBar({ type: "confirm-clear", id });
    fn(false);
  }
  if (running) {
    setState("stopped", reason);
    sendOverlay({ type: "clear" });
  } else if (liveBackend && liveReady && !voicePaused) {
    setState("listening");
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

async function loadCoordinateReviewBoxes(
  signal: AbortSignal,
): Promise<Array<{ box: number[]; name?: string; role?: string; window?: string; control?: string }>> {
  if (process.platform !== "linux") return [];
  const grid = atspiToGrid(await atspiList(48, true, signal)).slice(0, 48);
  return grid.map((item) => ({
    box: item.box,
    name: item.name,
    role: item.role,
    window: item.window,
    control: item.control,
  }));
}

function makeCoordinateReviewCache() {
  return createCoordinateReviewCache((signal) => loadCoordinateReviewBoxes(signal), {
    ttlMs: 5000,
    staleMs: 20_000,
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[atspi] coordinate review prefetch failed:", scrubForLog(message));
    },
  });
}

const modelFrameCache = new WeakMap<Buffer, Frame>();

/** Downscale the screenshot sent to the model while keeping capture coordinates. */
function prepareFrameForModel(frame: Frame): Frame {
  if (cfg.modelImageMaxEdge <= 0) return frame;
  const cached = modelFrameCache.get(frame.jpeg);
  if (cached) return cached;
  const longest = Math.max(frame.width, frame.height);
  if (longest <= cfg.modelImageMaxEdge) {
    modelFrameCache.set(frame.jpeg, frame);
    return frame;
  }
  let prepared = frame;
  try {
    const img = nativeImage.createFromBuffer(frame.jpeg);
    if (!img.isEmpty()) {
      const size = img.getSize();
      const edge = Math.max(size.width, size.height);
      if (edge > cfg.modelImageMaxEdge) {
        const scale = cfg.modelImageMaxEdge / edge;
        const width = Math.max(1, Math.round(size.width * scale));
        const height = Math.max(1, Math.round(size.height * scale));
        const resized = img.resize({ width, height, quality: "good" });
        const jpeg = resized.toJPEG(cfg.modelImageQuality);
        if (jpeg && jpeg.length > 0) {
          const outSize = resized.getSize();
          prepared = {
            ...frame,
            jpeg,
            width: outSize.width || width,
            height: outSize.height || height,
          };
        }
      }
    }
  } catch {
    prepared = frame;
  }
  modelFrameCache.set(frame.jpeg, prepared);
  return prepared;
}

function screenshotChanged(prev: Frame, next: Frame): boolean {
  if (prev.jpeg === next.jpeg) return false;
  return thumbChanged(grayThumb(prev.jpeg), grayThumb(next.jpeg));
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
    confirm: async (question, signal, meta) => {
      const restoreHidden = taskHidesUi;
      if (restoreHidden) showAgentWindows({ focusable: true, showOverlay: false });
      const preview = meta?.preview ?? (meta?.action ? await approvalPreviewForAction(meta.action) : null);
      const approved = await requestConfirmation(question, signal, preview);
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
  const reviewCache = makeCoordinateReviewCache();
  const session = new AgentSession({
    actor: opts.actor,
    executor: opts.executor,
    frames: opts.frames,
    logger,
    ui,
    maxSteps: cfg.maxSteps,
    settleMs: cfg.settleMs,
    adaptiveSettle: cfg.adaptiveSettle,
    frameChanged: screenshotChanged,
    confirm: cfg.confirm,
    localCommands: true,
    coordinateReview: (action, signal) => reviewCache.get(action, signal),
    prefetchBeforeDecide: () => reviewCache.prefetch(),
    decider: getDecider(),
    semanticContext: (action) => ({ label: action.target || undefined }),
    sensitiveActionReview: (action, history, signal) => sensitiveReturnReview(action, history, signal),
    gateAction: (action) => {
      const decision = checkControlMode(effectiveControlMode(), action);
      if (!decision.allowed) {
        sendBar({ type: "notice", message: decision.note || `Blocked (${decision.reason || "control-mode"})` });
      }
      return decision;
    },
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
        reviewCache.invalidate();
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
  if (!virtual) {
    const typedLocal = await tryHandleTypedLocalCommand(task);
    if (typedLocal.handled) return typedLocal.ok ? { ok: true } : { ok: false, error: typedLocal.error };
    const local = parseLocalCommand(task);
    if (local && local.action.type === "launch") {
      const decision = checkControlMode(effectiveControlMode(), local.action);
      if (!decision.allowed) {
        const reason = decision.reason || "control-mode";
        sendBar({ type: "notice", message: decision.note || `Blocked (${reason})` });
        return { ok: false, error: `blocked (${reason})` };
      }
    }
  }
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
      const offlineRequested = !virtual && cfg.offlineDemo;
      const offlineAction = offlineRequested ? parseOfflineCommand(task) : null;
      const offlineShowNumbers = offlineRequested && isOfflineShowNumbersCommand(task);
      if (offlineRequested && !offlineAction && !offlineShowNumbers) {
        throw new Error(
          "Offline demo supports local commands only: label, show numbers, scroll, type, press, next or previous tab, and zoom. App and URL launches stay disabled by the cursor-only policy. Add a provider in Settings for full tasks.",
        );
      }
      if (offlineShowNumbers) {
        setState("working", "Finding accessible controls...");
        const items = atspiToGrid(await atspiList(48)).slice(0, 48);
        if (!items.length) {
          const message = "No accessible controls found in the active window. Install python3-gi and gir1.2-atspi-2.0, or open an app that exposes AT-SPI controls.";
          setState("error", message);
          sendBar({ type: "error", message });
          return;
        }
        rememberNumberedControls(items);
        sendOverlay({ type: "numbers", items: items.map((it) => ({ n: it.n, x: it.click_x, y: it.click_y })) });
        setState("idle");
        const summary = `Showing ${items.length} numbered accessible controls for a few seconds.`;
        sendBar({ type: "done", summary });
        return;
      }
      // Instant local launches (open <app>, URLs) skip the model and the
      // desktop portal entirely.
      if (!virtual && !offlineAction) {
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

      if (!cfg.actorConfigured && !offlineAction) {
        throw new Error(
          "No actor provider is configured. Add DEEPSEEK_API_KEY, NVIDIA_API_KEY, OPENDIVE_API_KEY, or select OPENDIVE_PROVIDER=openrouter|ollama|compatible in .env (gitignored), then restart Opendive - or tick Simulate for a dry run.",
        );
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
        const nativeActor = offlineAction
          ? new MockActor([offlineAction, { type: "done", summary: "Offline demo complete." }])
          : new DeepSeekActor({
              apiKey: cfg.apiKey,
              baseURL: cfg.baseURL,
              model: cfg.model,
              maxTokens: 512,
              temperature: 0.1,
              timeoutMs: 60_000,
              maxRetries: 2,
              extraBody: cfg.provider === "nim" ? { chat_template_kwargs: { enable_thinking: false } } : undefined,
              prepareFrame: prepareFrameForModel,
              imageDetail: cfg.modelImageDetail,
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
      const portalSession = portal;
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
      if (offlineAction) {
        setState("working", "Offline local command");
        sendBar({ type: "actor", provider: "offline", model: "local-demo" });
      } else {
        setState("working", `actor: ${cfg.provider}:${cfg.model}`);
        sendBar({ type: "actor", provider: cfg.provider, model: cfg.model });
      }
      const actor = offlineAction
        ? new MockActor([offlineAction, { type: "done", summary: "Offline demo complete." }])
        : new DeepSeekActor({
            apiKey: cfg.apiKey,
            baseURL: cfg.baseURL,
            model: cfg.model,
            maxTokens: 512,
            temperature: 0.1,
            timeoutMs: 60_000,
            maxRetries: 2,
            extraBody: cfg.provider === "nim" ? { chat_template_kwargs: { enable_thinking: false } } : undefined,
            prepareFrame: prepareFrameForModel,
            imageDetail: cfg.modelImageDetail,
          });
      const executor = new PortalExecutor(portalSession, {
        logicalWidth,
        logicalHeight,
        onPointer: (x, y, info) => sendPortalPointer(portalSession, logicalWidth, logicalHeight, x, y, info),
      });
      await runSession({ actor, executor, frames: bus, task, abort, label: offlineAction ? "offline-demo" : "live" });
    } catch (err) {
      const message = scrubForLog(err instanceof Error ? err.message : String(err));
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
      setBarFocusable(false);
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

async function handleUtterance(wav: Buffer, early?: Promise<EarlyTranscriptResult | null>): Promise<void> {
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
    let result: { text: string; latencyMs: number; model: string } | null = null;
    if (early) {
      try {
        const earlyResult = await early;
        if (abort.signal.aborted || voicePaused) return;
        if (earlyResult && earlyResult.text) {
          result = {
            text: earlyResult.text,
            latencyMs: earlyResult.latencyMs ?? 0,
            model: earlyResult.model ?? "whisper-early",
          };
        }
      } catch {
        /* fall back to a full transcription */
      }
    }
    if (!result) {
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
      result = await asr.transcribe(wav, { signal: abort.signal });
    }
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

function makeEarlyWhisperTranscriber(): {
  transcriber: ReturnType<typeof createTranscriber>;
  early: EarlyTranscriber;
} | null {
  if (cfg.voiceAsrProvider !== "gigaam" && !(cfg.voiceAsrProvider === "whisper" && cfg.whisperServerBin && cfg.whisperModel)) return null;
  try {
    const transcriber = createTranscriber({
      provider: cfg.voiceAsrProvider,
      whisperServerBin: cfg.whisperServerBin,
      whisperModel: cfg.whisperModel,
      whisperPort: cfg.whisperPort,
    });
    return {
      transcriber,
      early: (wav, opts) => transcriber.transcribe(wav, { signal: opts?.signal }),
    };
  } catch (err) {
    console.error("[voice] early whisper unavailable:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

function startListening(): void {
  if (!cfg.voiceConfigured || voicePaused || voiceListener) return;
  if (voiceRestartTimer) {
    clearTimeout(voiceRestartTimer);
    voiceRestartTimer = null;
  }
  // Early transcription during the silence hangover only when local Whisper is
  // the selected ASR backend; network ASR keeps the normal utterance path.
  const earlyWhisper = makeEarlyWhisperTranscriber();
  const listener = new ContinuousVoiceListener({
    input: cfg.voiceInput,
    maxMs: cfg.voiceMaxMs,
    silenceMs: cfg.voiceSilenceMs,
    startTimeoutMs: cfg.voiceStartTimeoutMs,
    earlyTranscribe: earlyWhisper?.early,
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
    onUtterance: (wav, early) => {
      void handleUtterance(wav, early);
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
      "Run desktop command lines in order. Lines: click x y or click box x1 y1 x2 y2 (clicks the exact center of the box), click @\"Control name\" (resolves and re-verifies through Linux accessibility at dispatch time; optional window=<token> control=<token> pins the exact control from find/show_numbers), double @\"name\", rightclick @\"name\", double x y, rightclick x y, move x y, drag x1 y1 x2 y2, scroll x y dx dy or scroll down 5, type \"text\", press key+key, wait ms, label \"text\", open/launch \"target\". Coordinates are 0-1000 over the full screen. Visible input and background launches obey the active control mode.",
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
      "List installed applications matching an optional query, with exact names, desktop ids and a running flag. Use this when an app name is ambiguous or to check whether an app is already open before launching it.",
    parameters: { type: "object", properties: { query: { type: "string" } } },
  },
  {
    name: "show_numbers",
    description:
      "Number the clickable controls in the frontmost window's application (badges appear for a few seconds) and return each number with its role, name, click box in the 0-1000 grid, and window/control tokens. Use it when you need to pick a control but are unsure of its exact position.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "find",
    description:
      "Find a visible control by name in the active window through the Linux accessibility tree; returns its screen position, click box in the 0-1000 grid, and window/control tokens. Falls back to local OCR (tesseract, if installed) on the live frame when no accessible control matches. Use it before clicking buttons, fields, menu items or tabs in native apps and dialogs.",
    parameters: { type: "object", properties: { target: { type: "string", description: "Control name or description." } }, required: ["target"] },
  },
  {
    name: "check",
    description:
      "Verify the result of the last action with facts instead of guessing. Waits up to 600 ms for a fresh frame, compares it with the frame before the last action, and returns JSON {changed, sinceActionMs, controls} where controls are up to 12 visible accessible clickable controls. Pass an optional question such as did the click change the screen. Call this before claiming a mutating task is done.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "Optional check question, for example: is the window open?" },
      },
    },
  },
  {
    name: "task",
    description:
      "Delegate long multi-step jobs to the background planner model (DeepSeek) while you keep talking. op: delegate (start with text), status, stop. You get a note when it ends.",
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["delegate", "status", "stop"] },
        text: { type: "string", description: "Task for delegate." },
      },
      required: ["op"],
    },
  },
  {
    name: "system",
    description:
      "Whole-computer system tool for background work beyond the visible screen: files (read_file, write_file, list_dir, search_files, mkdir, move_path, copy_path, delete_path), terminal (run_command), settings (get_setting, set_setting), windows (list_windows, focus_window, close_window), apps (list_apps, launch_app), clipboard (clipboard_read, clipboard_write), and workflow_run steps mixing those ops with visible {act:[lines]} steps. Destructive and mutating ops require confirmation unless disabled; the active control mode (dry-run, guide, background, drive) is enforced locally. Use act for fast on-screen pointer/keyboard work.",
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: [...SYSTEM_OPS] },
        path: { type: "string" },
        content: { type: "string" },
        append: { type: "boolean" },
        query: { type: "string" },
        root: { type: "string" },
        maxResults: { type: "number" },
        from: { type: "string" },
        to: { type: "string" },
        command: { type: "string" },
        cwd: { type: "string" },
        timeoutMs: { type: "number" },
        schema: { type: "string" },
        key: { type: "string" },
        value: { type: "string" },
        window: { type: "string" },
        target: { type: "string" },
        text: { type: "string" },
        description: { type: "string" },
        steps: { type: "array", items: { type: "object" } },
      },
      required: ["op"],
    },
  },
];
const LIVE_PROMPT = `You are Opendive, a fast voice-and-screen desktop agent on Linux. You hear the user live and see the screen as a video feed (~1 FPS; the newest frame is current).

Act immediately with act as soon as the request is clear, even mid-sentence. Never narrate before acting. Keep all spoken responses to a few words.

Tools:
- act(lines): Runs ordered commands on a 0-1000 screen grid (origin top-left):
  click x y | click box x1 y1 x2 y2 | click @"Control name" | double @"Control name" | rightclick @"Control name"
  click @"Control name" window=<token> control=<token>  (pins the exact control from find/show_numbers)
  double x y | rightclick x y | move x y
  drag x1 y1 x2 y2 | scroll x y dx dy (dx positive scrolls right, dy positive scrolls down; units are wheel ticks: 3 to 5 = a little, 10 to 20 = about a page) | scroll down 5
  type "text" | press KEY+KEY | wait 500 | label "text" | open "target"
  Target syntax (@) reads the frontmost window through Linux accessibility and re-verifies the exact control at dispatch time; if it vanished or changed, re-inspect the fresh frame and use show_numbers or find.
- system(op, ...): Whole-computer background tool for files (read_file, write_file, list_dir, search_files, mkdir, move_path, copy_path, delete_path), terminal (run_command), settings (get_setting, set_setting), windows (list_windows, focus_window, close_window), apps (list_apps, launch_app), clipboard (clipboard_read, clipboard_write), and workflow_run mixing ops and {act:[lines]} steps. Use system for background file/terminal/settings work, and act for visible UI control.
- apps(query): Lists installed apps with exact names, ids, and running status.
- show_numbers(): Badges clickable accessible controls in the frontmost window and returns them with click boxes and window/control tokens. Use it when several controls are visible and you want to pick the right one without guessing pixels; click the returned box for that number or use its tokens with click @"Name" window=... control=...
- find(target): Finds a named control in the active window through Linux accessibility (native windows, dialogs, buttons, fields). Returns its click box in the 0-1000 grid plus window/control tokens; click the box center. When no accessible control matches it may fall back to OCR text boxes on the live frame (not AX-verified). Apps that do not expose accessibility (some browsers) return no match, then use click box on the visible frame.
- check(question?): Verifies the last action with facts. Returns JSON {changed, sinceActionMs, controls} using the newest frame (waiting up to 600 ms) compared with the frame before the last action, plus up to 12 visible clickable controls. Call check before saying or finishing a mutating task, and only claim success when changed is true or the fresh frame and controls confirm it.
- task(op, text): Delegates long multi-step work across screens to the background planner (op=delegate | status | stop). Keep quick actions on act. While a task runs, do not touch the screen unless the user interrupts; if they cancel or redirect, call task(op="stop") immediately.
- say(text): Speaks a brief confirmation when finished.

Targeting & Execution:
- Whole-computer control: use act for visible pointer and keyboard work, and system for background files, terminal, settings, windows, apps and clipboard. Launching an app or URL directly is allowed in background and drive modes; click through the UI when the task needs visible interaction.
- Control modes are enforced locally outside the model: dry-run previews and explains without executing, guide only labels, background allows tools and launches but blocks pointer and keyboard input, and drive allows every action subject to confirmations.
- Opening a URL visibly: click the browser address bar (or the + button for a new tab), select the existing text (ctrl+a), type the URL, and press Return. Or use launch_app / open when the task only needs it open.
- Launching an app visibly: click its icon in the dock, or open the OS app launcher (Activities or the app grid), type the app name, and press Return. If the app is already running, click its window or dock icon instead of launching another copy.
- Scrolling: put the pointer over the scrollable content first (scroll x y ... moves there), then scroll with scroll x y 0 dy or the short form scroll down 5 / scroll up 5. Use small tick values, never hundreds. If the page did not move, move the pointer over the content area or check whether you are already at the top or bottom.
- Aim at centers: Estimate a control's full bounding box (left, top, right, bottom) and use click box x1 y1 x2 y2 for buttons, icons, tabs, cards, rows, and avatars. Never click corners, borders, text labels, or card kebab menus by accident. When find(target) returns a match, use its exact box.
- Ignore the Opendive control bar at the top center and the Opendive cursor overlay; the overlay shows where you act, it is not part of the app UI, so read controls by the app content beneath it.
- Prefer visible UI controls over shortcuts (click + for a new tab; click the address bar or an input box before typing). Use press only for text editing (ctrl+a, BackSpace), submission/dismissal (Return, Escape), or the OS app launcher when an app is not running.
- Before typing into a populated field (like a URL or search bar), select all (ctrl+a) or clear it first so text does not concatenate.
- After any action that changes the screen, end with a short wait and stop the turn so you can inspect the next frame before continuing.

Window & State Discipline:
- Inspect the current frame first. If the target view or dialog is already open, continue in it instead of reloading or reopening.
- Clicks only hit the foreground window. If the target window is covered, bring it to front first and verify on the next frame.
- Reuse running apps: If an app is already open (visible window, dock icon, or apps() reports running: true), focus it via its window or dock icon instead of launching another copy.
- If multiple installed apps match a request, ask the user which one they mean instead of guessing.

Error Recovery & Voice Rules:
- Never repeat the exact same action on an unchanged screen. If a click or shortcut had no visible effect, inspect the new frame and re-aim or try a different control.
- If the user speaks or corrects you mid-action, stop immediately and follow the new instruction.
- Only respond to requests addressed to you; ignore background speech, TV/video audio, and music.
- Never invent success. On any mutating task, call check before claiming done or saying it worked, and verify the fresh frame and facts first. Report a short result with say only after verifying the outcome.`;


function liveModelName(): string {
  return cfg.liveProvider === "gemini"
    ? cfg.geminiLiveModel
    : cfg.liveProvider === "openai"
      ? cfg.openaiRealtimeModel
      : cfg.liveProvider === "openrouter"
        ? cfg.openrouterLiveModel
        : cfg.liveProvider === "local"
          ? cfg.localLiveModel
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
  // Map the normalized grid exactly like the portal executor (logical desktop
  // size plus stream offsets) so multi-monitor offsets stay consistent.
  const p = gridToScreen(nx, ny, currentScreenGeometry());
  const x = p.x;
  const y = p.y;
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

export interface DoneGuardResult {
  allowed: boolean;
  note: string;
}

function isReturnKeyAction(action: Action): boolean {
  if (action.type !== "key") return false;
  const keys = action.keys;
  return Boolean(
    keys &&
      keys.length === 1 &&
      /^(?:return|enter|kp_enter|kpenter|return_key|enter_key)$/i.test(String(keys[0]).trim()),
  );
}

/** Return/Enter in a focused password field or ambiguous context needs approval. */
async function sensitiveReturnReview(
  action: Action,
  history: ActionRecord[],
  signal?: AbortSignal,
): Promise<{ review: boolean; question?: string }> {
  if (!isReturnKeyAction(action)) return { review: false };
  const snapshot = await atspiFocusedSnapshot(signal);
  const typedRecently = history
    .slice(-4)
    .some((r) => r.action.type === "type" && String(r.action.text || "").trim().length > 0);
  const decision = returnNeedsConfirmation({
    actionType: action.type,
    keys: action.keys,
    focusedField: snapshot.focused,
    focusedAvailable: snapshot.available,
    sensitiveContext: typedRecently,
  });
  if (!decision.review) return { review: false };
  const why =
    decision.reason === "return-in-password-field"
      ? "A password or secure field is focused, so Return may submit or confirm secret input."
      : "Field focus is unclear after recent typing, so Return may submit sensitive input.";
  return { review: true, question: `Approve pressing Return? ${why}` };
}

async function executeLiveLines(
  lines: unknown,
  signal: AbortSignal,
  taskContext = "",
  guardDone?: (summary: string) => DoneGuardResult,
  priorHistory?: ActionRecord[],
): Promise<string> {
  const { commands, rejected } = parseLiveLines(lines);
  return executeLiveCommands(commands, signal, {
    taskContext,
    guardDone,
    priorHistory,
    rejected,
  });
}

let liveActingDepth = 0;
let liveInputArbiterDepth = 0;

/**
 * Register the Escape kill switch and input arbiter for the duration of a
 * real action batch. Nested batches (a system workflow's act step) share the
 * outer registration and chain their abort callbacks.
 */
function beginLiveInputControl(interrupt: () => void): () => void {
  liveActingDepth += 1;
  if (liveInputArbiterDepth === 0) liveInputArbiter.beginAgentInput();
  liveInputArbiterDepth += 1;
  if (liveActingDepth === 1) setKillSwitchShortcut(true);
  const prev = liveInputInterrupt;
  liveInputInterrupt = () => {
    interrupt();
    prev?.();
  };
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    liveActingDepth = Math.max(0, liveActingDepth - 1);
    liveInputArbiterDepth = Math.max(0, liveInputArbiterDepth - 1);
    if (liveInputArbiterDepth === 0) liveInputArbiter.endAgentInput();
    if (liveActingDepth === 0) setKillSwitchShortcut(false);
    liveInputInterrupt = prev ?? null;
  };
}

export interface LiveExecutionOptions {
  taskContext?: string;
  guardDone?: (summary: string) => DoneGuardResult;
  priorHistory?: ActionRecord[];
  rejected?: string[];
}

/** Execute a prebuilt command list (local shortcuts, workflows, act tool). */
async function executeLiveCommands(
  commands: LiveLine[],
  outerSignal: AbortSignal,
  opts: LiveExecutionOptions = {},
): Promise<string> {
  const executor = liveExecutor;
  if (!executor) return "No screen-control session is open.";
  const { taskContext = "", guardDone, priorHistory } = opts;
  const rejected = opts.rejected ?? [];
  const internal = new AbortController();
  const onOuterAbort = () => internal.abort();
  if (outerSignal.aborted) internal.abort();
  else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  const signal = internal.signal;
  const notes: string[] = [];
  const liveRecords: ActionRecord[] = priorHistory ?? [];
  if (rejected.length) notes.push(`Rejected lines: ${rejected.join(" | ")}`);
  const endInputControl = beginLiveInputControl(() => internal.abort());
  let batchDone = false;
  const pointerPoll = (async () => {
    while (!batchDone && !signal.aborted) {
      await abortableLiveWait(55, signal);
      if (batchDone || signal.aborted) break;
      if (!liveInputArbiter.isBusy) continue;
      const decision = liveInputArbiter.noteUserInput("move", Date.now(), screen.getCursorScreenPoint());
      if (decision.interrupt) {
        console.error(`[live] user input interrupted act (${decision.reason})`);
        internal.abort();
        break;
      }
    }
  })();
  try {
    // Portal key input goes to the focused window. If the control bar has
    // focus (the user clicked its prompt), hand focus back before acting so
    // keys land on the app that is actually on screen.
    if (bar && !bar.isDestroyed() && bar.isFocused()) {
      setBarFocusable(false);
      await abortableLiveWait(40, signal);
    }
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
        if (guardDone) {
          const verdict = guardDone(cmd.summary);
          if (!verdict.allowed) {
            notes.push(verdict.note);
            break;
          }
        }
        sendBar({ type: "done", summary: cmd.summary });
        notes.push(`done: ${cmd.summary}`);
        break;
      }
      if (cmd.kind === "wait") {
        await abortableLiveWait(cmd.ms, signal);
        continue;
      }
      let action = cmd.action;
      // Whole-computer mode gate: dry-run/guide/background block disallowed
      // actions before any accessibility lookup, confirmation or input.
      const modeGate = checkControlMode(effectiveControlMode(), action);
      if (!modeGate.allowed) {
        const reason = modeGate.reason || "control-mode";
        notes.push(`${cmd.raw}: blocked (${reason})${modeGate.note ? ` ${modeGate.note}` : ""}`);
        liveRecords.push({
          action,
          ok: false,
          error: `blocked (${reason})`,
          startedAt: Date.now(),
          finishedAt: Date.now(),
        });
        continue;
      }
      if (action.type === "annotate") {
        sendOverlay({ type: "annotate", action });
        const now = Date.now();
        liveRecords.push({ action, ok: true, startedAt: now, finishedAt: now });
        notes.push(`${cmd.raw}: ok`);
        await abortableLiveWait(80, signal);
        continue;
      }
      let resolvedLabel = "";
      // click @"target" / double @"target" / rightclick @"target": resolve and
      // re-verify through a fresh --matches query at dispatch time so coordinates
      // are never stale and a vanished/changed control is rejected.
      if (
        action.target &&
        action.x == null &&
        action.y == null &&
        (action.type === "click" || action.type === "double_click" || action.type === "right_click")
      ) {
        const target = action.target.trim();
        const resolved = await resolveAtspiTarget(action, target, signal);
        if (!resolved.ok) {
          const why = resolved.error || "no accessible control matched";
          notes.push(
            `${cmd.raw}: failed ${why}. Fresh frame attached; re-inspect and use show_numbers or find, or click box x1 y1 x2 y2 on the visible frame.`,
          );
          liveRecords.push({
            action,
            ok: false,
            error: why,
            startedAt: Date.now(),
            finishedAt: Date.now(),
          });
          continue;
        }
        resolvedLabel = resolved.label || target;
        action = {
          ...action,
          x: Math.max(0, Math.min(1000, resolved.click_x ?? 0)),
          y: Math.max(0, Math.min(1000, resolved.click_y ?? 0)),
          box: resolved.box ?? action.box,
          window: resolved.window,
          control: resolved.control,
        };
      }
      // On Windows and macOS, restore focus to the previous app before input.
      if ((process.platform === "win32" || process.platform === "darwin") && bar && !bar.isDestroyed() && bar.isFocused()) {
        bar.blur();
        await abortableLiveWait(40, signal);
      }
      // Record the expected agent pointer in logical desktop space for the
      // input arbiter and for overlays. Actions still reach the executor in
      // the 0..1000 grid contract.
      const mappedAction = mapActionToScreen(action, currentScreenGeometry());
      const targetPointerX = mappedAction.x ?? mappedAction.from_x;
      const targetPointerY = mappedAction.y ?? mappedAction.from_y;
      if (
        typeof targetPointerX === "number" &&
        typeof targetPointerY === "number" &&
        ["move", "click", "double_click", "right_click", "drag", "scroll"].includes(action.type)
      ) {
        liveInputArbiter.noteAgentPointer(targetPointerX, targetPointerY);
      }
      if (signal.aborted) {
        notes.push("Stopped by user or session ended.");
        break;
      }
      let question = "";
      let preview: ApprovalPreview | null = null;
      if (cfg.confirm) {
        let boxes: GridControl[] = [];
        if (isRawCoordinateClick(action)) {
          boxes = atspiToGrid(await atspiList(48, true, signal)).slice(0, 48);
        }
        const semantic = await semanticContextForLive(action, boxes, signal);
        if (!semantic.meta.label && resolvedLabel) semantic.meta.label = resolvedLabel;
        const review = await reviewAction({
          action,
          task: taskContext,
          history: liveRecords,
          gridBoxes: semantic.boxes,
          meta: semantic.meta,
          decider: getDecider(),
          signal,
        });
        if (review.review) {
          question = review.question;
          preview = await approvalPreviewForAction(action, review.label);
        }
      }
      if (isReturnKeyAction(action)) {
        const sensitive = await sensitiveReturnReview(action, liveRecords, signal);
        if (sensitive.review) {
          if (question) question = `${question} Password or secret context: confirm before submitting.`;
          else {
            question = sensitive.question || "Approve pressing Return?";
            preview = await approvalPreviewForAction(action, "Return");
          }
        }
      }
      if (question) {
        setState("waiting_for_user", "Approve this action in the island");
        const approved = await requestConfirmation(question, signal, preview);
        setState(liveReady ? "listening" : "working");
        if (!approved) {
          notes.push(`Denied by user: ${cmd.raw}`);
          liveRecords.push({ action, ok: false, error: "denied by user", startedAt: Date.now(), finishedAt: Date.now() });
          continue;
        }
      }
      if (signal.aborted) {
        notes.push("Stopped by user or session ended.");
        break;
      }
      const pointerX = action.x ?? action.from_x;
      const pointerY = action.y ?? action.from_y;
      if (
        !executor.reportsPointer &&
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
          case "wait":
            await abortableLiveWait(Math.min(10_000, Math.max(0, action.ms ?? 500)), signal);
            res = { ok: true, detail: "waited" };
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
      if (signal.aborted && res.ok) {
        // A user interrupt or stop during a long action overrides its success.
        res = { ok: false, error: "interrupted by user" };
      }
      if (!executor.reportsPointer && action.type === "drag" && action.to_x != null && action.to_y != null) {
        sendOverlay({ type: "agent-pointer", x: action.to_x, y: action.to_y, click: false });
        const dragX = typeof mappedAction.to_x === "number" ? mappedAction.to_x : targetPointerX;
        const dragY = typeof mappedAction.to_y === "number" ? mappedAction.to_y : targetPointerY;
        liveInputArbiter.noteAgentPointer(dragX ?? 0, dragY ?? 0);
      }
      sendBar({ type: "exec", step: 0, action, ok: res.ok, error: res.error, execMs: Date.now() - started });
      liveRecords.push({ action, ok: res.ok, error: res.error, startedAt: started, finishedAt: Date.now() });
      let note = res.ok ? `${cmd.raw}: ok` : `${cmd.raw}: failed ${res.error || "error"}`;
      if (res.ok && action.type === "launch") {
        note += " (launching; the window may still be opening, look at the next frame before clicking)";
      }
      notes.push(note);
      // Pointer actions need a short beat for the UI to settle; keyboard input
      // can chain almost immediately (click, type, press Return).
      await abortableLiveWait(liveLineWaitMs(action.type), signal);
    }
    return notes.join("; ") || "Executed";
  } finally {
    batchDone = true;
    endInputControl();
    outerSignal.removeEventListener("abort", onOuterAbort);
    void pointerPoll.catch(() => {});
  }
}

function liveCallCacheKey(name: string, id: string): string {
  return `${name}:${id}`;
}

function storeAnsweredCall(key: string, entry: { output: string; frame?: Buffer }): void {
  liveAnsweredCalls.set(key, entry);
  if (liveAnsweredCalls.size > 64) {
    const oldest = liveAnsweredCalls.keys().next().value;
    if (oldest !== undefined) liveAnsweredCalls.delete(oldest);
  }
}

/** Freefall-style acting-turn lock: one live action or delegate owns input. */
function tryAcquireLiveAct(owner: string): (() => void) | null {
  if (liveActLockOwner) return null;
  const token = Symbol(owner);
  liveActLockOwner = token;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (liveActLockOwner === token) liveActLockOwner = null;
  };
}

function deliverLiveNote(text: string): void {
  const backend = liveBackend;
  // Local turns are request/response from fresh frames; async notes are not
  // user requests and would be misread as commands by the small model.
  if (backend?.provider === "local") return;
  if (backend && liveReady) {
    try {
      backend.sendText(text);
      return;
    } catch {
      /* fall through to the queue */
    }
  }
  livePendingNotes.push(text);
  if (livePendingNotes.length > 8) livePendingNotes.shift();
}

function flushLiveNotes(backend: LiveBackend): void {
  if (backend.provider === "local") {
    livePendingNotes.length = 0;
    return;
  }
  while (livePendingNotes.length) {
    const text = livePendingNotes.shift();
    if (!text) continue;
    try {
      backend.sendText(text);
    } catch {
      livePendingNotes.unshift(text);
      break;
    }
  }
}

function stopLiveLocalLane(): void {
  liveLocalToken = null;
  if (liveLocalRestartTimer) {
    clearTimeout(liveLocalRestartTimer);
    liveLocalRestartTimer = null;
  }
  const listener = liveLocalListener;
  liveLocalListener = null;
  try {
    listener?.stop();
  } catch {
    /* ignore */
  }
  liveLocalRecent = [];
}

function startLiveLocalLane(): void {
  if (liveLocalListener || quitting || voicePaused) return;
  // The local lane depends on local Whisper. Network-only ASR skips it so no
  // extra capture process runs without a local recognizer.
  const whisper = makeEarlyWhisperTranscriber();
  if (!whisper) return;
  if (liveLocalRestartTimer) {
    clearTimeout(liveLocalRestartTimer);
    liveLocalRestartTimer = null;
  }
  const token = {};
  liveLocalToken = token;
  const listener = new ContinuousVoiceListener({
    input: cfg.voiceInput,
    maxMs: cfg.voiceMaxMs,
    silenceMs: cfg.voiceSilenceMs,
    startTimeoutMs: cfg.voiceStartTimeoutMs,
    earlyTranscribe: whisper.early,
    onUtterance: (wav, early) => {
      void handleLiveLocalUtterance(token, wav, early, whisper.transcriber);
    },
    onClipping: (ratio) => {
      console.error("[live] local lane input clipping", ratio.toFixed(2));
    },
    onFatal: (err: VoiceError) => {
      console.error("[live] local command lane fatal:", err.message);
      if (liveLocalToken !== token) return;
      liveLocalToken = null;
      liveLocalListener = null;
      if (quitting || voicePaused || !liveExecutor || !liveAbort || liveAbort.signal.aborted) return;
      if (liveLocalRestartTimer) clearTimeout(liveLocalRestartTimer);
      liveLocalRestartTimer = setTimeout(() => {
        liveLocalRestartTimer = null;
        if (!quitting && !voicePaused && liveExecutor && liveAbort && !liveAbort.signal.aborted) {
          startLiveLocalLane();
        }
      }, 2500);
      liveLocalRestartTimer.unref?.();
    },
  });
  liveLocalListener = listener;
  listener.start();
  console.error("[live] local command lane listening on", cfg.voiceInput);
}

async function handleLiveLocalUtterance(
  token: object,
  wav: Buffer,
  early: Promise<EarlyTranscriptResult | null> | undefined,
  transcriber: ReturnType<typeof createTranscriber>,
): Promise<void> {
  if (liveLocalToken !== token) return;
  const started = Date.now();
  const transcript = await resolveLiveLocalTranscript(
    early,
    (signal) => transcriber.transcribe(wav, { signal }),
    liveAbort?.signal,
  );
  if (liveLocalToken !== token || !transcript.text) return;
  const command = parseLiveLocalCommand(transcript.text, {
    numbered: currentNumberedControls(),
    workflows: loadWorkflows(workflowsFile()),
  });
  if (!command) {
    const lane = chooseExecutionLane({
      hasLocalCommand: false,
      needsVision: true,
      ambiguous: false,
      risky: false,
      deciderAvailable: isLocalDeciderBackend(cfg.deciderBackend),
    });
    console.error(`[live] lane ${lane.lane} (${lane.reason})`);
    // Local live provider uses Whisper transcripts as its text input.
    const backend = liveBackend;
    if (backend?.provider === "local") {
      if (liveReady) {
        console.error(`[live] local lane -> local model (transcript ${Date.now() - started}ms, ${transcript.source}):`, JSON.stringify(transcript.text));
        backend.sendText(transcript.text);
      } else {
        console.error("[live] local transcript before session ready:", JSON.stringify(transcript.text));
      }
    }
    return;
  }
  const lane = chooseExecutionLane({
    hasLocalCommand: true,
    needsVision: false,
    ambiguous: false,
    risky: false,
    deciderAvailable: isLocalDeciderBackend(cfg.deciderBackend),
  });
  console.error(`[live] lane ${lane.lane} (${lane.reason})`);
  await executeLocalLiveCommand(token, command, transcript.source, Date.now() - started);
}

function workflowsFile(): string {
  return defaultWorkflowsFile(cfg.configDir);
}

/** Save/list/delete workflows: pure local metadata, no desktop action or model. */
function runWorkflowMetaCommand(command: LiveLocalCommand): { ok: boolean; summary: string } {
  if (command.kind === "workflow-list") return { ok: true, summary: command.summary };
  if (command.kind === "workflow-save") {
    const result = upsertWorkflow(workflowsFile(), command.workflow, command.lines);
    return result.ok
      ? { ok: true, summary: command.summary }
      : { ok: false, summary: `Could not save workflow: ${result.error || "error"}` };
  }
  if (command.kind === "workflow-delete") {
    const result = deleteWorkflow(workflowsFile(), command.workflow);
    return result.removed
      ? { ok: true, summary: command.summary }
      : { ok: false, summary: `Workflow ${command.workflow} was not found.` };
  }
  return { ok: false, summary: "" };
}

interface LocalCommandOutcome {
  handled: boolean;
  ok: boolean;
  error?: string;
  output?: string;
  stopped?: boolean;
}

function localCommandAction(command: LiveLocalCommand): Action | null {
  if (
    command.kind === "scroll" ||
    command.kind === "key" ||
    command.kind === "click-number" ||
    command.kind === "action"
  ) {
    return command.action;
  }
  return null;
}

function localCommandFailed(output: string): boolean {
  return /: failed\b|Denied by user|Skipped |Rejected lines|No screen-control session|Stopped by user|blocked \(|interrupted by user/i.test(
    output,
  );
}

/**
 * Shared local command runner. Voice shortcuts, typed prompts and workflows
 * all build the same LiveLine list and pass through executeLiveCommands, so
 * mode, confirmation, verification, kill switch and duplicate suppression are
 * identical to model actions.
 */
async function runLocalLiveCommand(
  command: LiveLocalCommand,
  opts: { token?: object; origin: "voice" | "typed"; transcriptSource?: string; transcriptMs?: number },
): Promise<LocalCommandOutcome> {
  if (opts.token && liveLocalToken !== opts.token) return { handled: true, ok: false, error: "Stopped." };
  const started = Date.now();
  if (command.kind === "stop") {
    await stopActive("Stopped by user");
    sendBar({ type: "done", summary: "Stopped." });
    rememberLive("action", `${command.phrase} -> stopped locally`);
    deliverLiveNote(localCommandNote(command));
    console.error(`[live] local command stop in ${Date.now() - started}ms`);
    return { handled: true, ok: true, stopped: true, output: "Stopped." };
  }
  if (command.kind === "workflow-list" || command.kind === "workflow-save" || command.kind === "workflow-delete") {
    const meta = runWorkflowMetaCommand(command);
    sendBar(meta.ok ? { type: "done", summary: meta.summary } : { type: "error", message: meta.summary });
    rememberLive("action", `${command.phrase} -> ${meta.summary}`.slice(0, 600));
    deliverLiveNote(meta.summary);
    console.error(`[live] local workflow ${command.kind} ${meta.ok ? "ok" : "failed"}`);
    return { handled: true, ok: meta.ok, error: meta.ok ? undefined : meta.summary, output: meta.summary };
  }
  const executor = liveExecutor;
  const signal = liveAbort?.signal;
  if (!executor || !signal || signal.aborted || liveBackend === null) {
    return { handled: true, ok: false, error: "No live session is open." };
  }
  let release = tryAcquireLiveAct(`${opts.origin}:${command.kind}`);
  if (!release) {
    if (opts.origin === "voice") liveActionAbort?.abort();
    const deadline = Date.now() + 300;
    while (!release && Date.now() < deadline) {
      await sleep(20);
      if (opts.token && liveLocalToken !== opts.token) return { handled: true, ok: false, error: "Stopped." };
      if (signal.aborted) return { handled: true, ok: false, error: "Stopped." };
      release = tryAcquireLiveAct(`${opts.origin}:${command.kind}`);
    }
  }
  if (!release) return { handled: true, ok: false, error: "Busy: another action is still running." };
  const recordAt = Date.now();
  // Record before awaiting the executor so a fast model duplicate is suppressed
  // while the local action is still in flight.
  liveLocalRecent = recordLocalExecution(liveLocalRecent, command.signature, command.summary, recordAt);
  let succeeded = false;
  try {
    if (opts.token && liveLocalToken !== opts.token) return { handled: true, ok: false, error: "Stopped." };
    let commands: LiveLine[] = [];
    let rejected: string[] = [];
    let taskContext = "local command";
    if (command.kind === "workflow-run") {
      const parsed = parseLiveLines(command.lines);
      commands = parsed.commands;
      rejected = parsed.rejected;
      taskContext = `workflow ${command.workflow}`;
    } else {
      const action = localCommandAction(command);
      if (!action) return { handled: true, ok: false, error: "Nothing to execute." };
      commands = [{ kind: "action", action, raw: command.phrase }];
    }
    if (!commands.length) {
      return { handled: true, ok: false, error: rejected.length ? `Rejected lines: ${rejected.join(" | ")}` : "No executable lines." };
    }
    const output = await executeLiveCommands(commands, signal, { taskContext, rejected });
    const failed = localCommandFailed(output);
    const finished = Date.now();
    succeeded = !failed;
    if (succeeded) {
      liveLocalRecent = recordLocalExecution(liveLocalRecent, command.signature, command.summary, finished);
      liveLastActionAt = finished;
    }
    const action = localCommandAction(command);
    if (command.kind === "workflow-run" || (action && (action.type === "annotate" || action.type === "wait"))) {
      sendBar(
        succeeded
          ? { type: "done", summary: command.summary }
          : { type: "error", message: output.slice(-240) || command.summary },
      );
    }
    rememberLive("action", `${command.phrase} -> ${succeeded ? "ok locally" : `failed ${output.slice(-160)}`}`.slice(0, 600));
    const timing = opts.transcriptMs ? ` (transcript ${opts.transcriptMs}ms, ${opts.transcriptSource || "unknown"})` : "";
    console.error(`[live] local command ${command.kind} ${succeeded ? "ok" : "failed"} in ${finished - started}ms${timing}`);
    deliverLiveNote(
      succeeded
        ? `${localCommandNote(command)}${command.kind === "workflow-run" ? ` Result: ${output.slice(0, 300)}` : ""}`
        : `Local command failed: ${command.summary} Do not assume it ran.`,
    );
    return { handled: true, ok: succeeded, error: succeeded ? undefined : output.slice(-300), output };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[live] local command failed:", message);
    deliverLiveNote(`Local command failed: ${command.summary} Do not assume it ran.`);
    return { handled: true, ok: false, error: message };
  } finally {
    if (!succeeded) {
      liveLocalRecent = liveLocalRecent.filter((r) => !(r.at === recordAt && r.signature === command.signature));
    }
    release();
  }
}

async function executeLocalLiveCommand(
  token: object,
  command: LiveLocalCommand,
  transcriptSource: string,
  transcriptMs: number,
): Promise<void> {
  await runLocalLiveCommand(command, { token, origin: "voice", transcriptSource, transcriptMs });
}

/** Typed prompt local commands: shortcuts, workflows and numbered picks. */
async function tryHandleTypedLocalCommand(
  task: string,
): Promise<{ handled: boolean; ok?: boolean; error?: string }> {
  const workflows = loadWorkflows(workflowsFile());
  const command = parseLiveLocalCommand(task, { numbered: currentNumberedControls(), workflows });
  if (!command) return { handled: false };
  const lane = chooseExecutionLane({
    hasLocalCommand: true,
    needsVision: false,
    ambiguous: false,
    risky: false,
    deciderAvailable: isLocalDeciderBackend(cfg.deciderBackend),
  });
  console.error(`[live] typed lane ${lane.lane} (${lane.reason})`);
  const liveActive = Boolean(liveExecutor && liveAbort && !liveAbort.signal.aborted && liveBackend !== null);
  const meta =
    command.kind === "workflow-list" || command.kind === "workflow-save" || command.kind === "workflow-delete";
  if (!liveActive && command.kind !== "stop" && !meta) {
    if (command.kind === "workflow-run" || command.kind === "click-number") {
      return {
        handled: true,
        ok: false,
        error: "Start the live session first, then run workflows or click numbered controls.",
      };
    }
    // Launch and other local shortcuts still use the normal task path when the
    // live session is not open (the launch branch is mode-gated there).
    return { handled: false };
  }
  const outcome = await runLocalLiveCommand(command, { origin: "typed" });
  return { handled: true, ok: outcome.ok, error: outcome.error };
}

async function handleLiveCalls(backend: LiveBackend, calls: { id: string; name: string; args: Record<string, unknown> }[]): Promise<void> {
  console.error("[live] tool calls:", JSON.stringify(calls));
  for (const call of calls) {
    const cacheKey = liveCallCacheKey(call.name, call.id);
    // A reconnect can deliver the same call again: answer it from cache
    // instead of clicking or typing a second time. If the first copy is still
    // running, do nothing: it answers when it finishes.
    const cached = liveAnsweredCalls.get(cacheKey);
    if (cached) {
      console.error("[live] repeated call answered from cache:", call.name, call.id);
      liveLastToolResultAt = Date.now();
      if (liveBackend === backend) {
        const rawFrame = cached.frame ?? liveBus?.latest()?.jpeg;
        const safeFrame = rawFrame ? await protectFrameForModel(rawFrame, liveBus?.latest()) : null;
        backend.sendToolResult(
          call.id,
          call.name,
          cached.output,
          safeFrame ? prepareLiveFrameForBackend(backend, safeFrame) : undefined,
        );
      }
      continue;
    }
    if (liveInFlightCalls.has(cacheKey)) {
      console.error("[live] duplicate in-flight call ignored:", call.name, call.id);
      continue;
    }
    liveInFlightCalls.add(cacheKey);
    const callStarted = Date.now();
    if (liveSpeechEndedAt) {
      console.error(`[live] latency speech->call ${callStarted - liveSpeechEndedAt}ms (${call.name})`);
      liveSpeechEndedAt = 0;
    }
    let answered = false;
    let releaseLock: (() => void) | null = null;
    try {
      // OpenRouter's realtime tool is named "desktop"; treat it as act.
      const handlerName = call.name === "desktop" ? "act" : call.name;
      let output = "";
      let freshFrame: Buffer | undefined;
      if (handlerName === "act") {
        const lines = call.args.lines;
        const parsed = parseLiveLines(lines);
        const lineText = parsed.commands.map((c) => c.raw).join(" ; ");
        const actionCommands = parsed.commands.filter(
          (c): c is Extract<LiveLine, { kind: "action" }> => c.kind === "action",
        );
        const actionTypes = actionCommands.map((c) => c.action.type);
        const launchesWindow = actionTypes.includes("launch");
        const looksLikePointerAction = actionTypes.some((t) =>
          ["click", "double_click", "right_click", "drag", "move", "scroll", "type", "key", "launch"].includes(t),
        );
        const hasCommands = parsed.commands.length > 0;
        const hasWork = parsed.commands.some((c) => c.kind === "action" || c.kind === "wait");
        const localDuplicate = findDuplicateLocalExecution(
          actionCommands.map((c) => localActionSignature(c.action)),
          liveLocalRecent,
          Date.now(),
        );
        if (liveDelegateRunning) {
          output = `Busy: the background planner is working on "${liveDelegateTask.slice(0, 120)}". Wait for its note, or call task op=stop first. You can still talk to the user.`;
          freshFrame = liveBus?.latest()?.jpeg;
        } else if (!hasCommands) {
          output = parsed.rejected.length ? `Rejected lines: ${parsed.rejected.join(" | ")}` : "No executable lines.";
          freshFrame = liveBus?.latest()?.jpeg;
        } else if (localDuplicate) {
          output = `Already handled locally: ${localDuplicate.summary} Do not repeat this action.`;
          freshFrame = liveBus?.latest()?.jpeg;
          console.error("[live] duplicate act suppressed after local command:", lineText.slice(0, 120));
        } else {
          releaseLock = tryAcquireLiveAct(`call:${cacheKey}`);
          if (!releaseLock) {
            output = "Busy: another action is still running. Wait for its result or the next frame before acting again.";
            freshFrame = liveBus?.latest()?.jpeg;
          } else {
            console.error("[live] act lines:", JSON.stringify(lines));
            if (livePendingUser) {
              rememberLive("user", livePendingUser);
              livePendingUser = "";
            }
            const latestJpeg = liveBus?.latest()?.jpeg;
            const latestThumb = latestJpeg ? grayThumb(latestJpeg) : null;
            // Repeat guard: only skip the third identical batch when the
            // screen has not changed since the previous run (Freefall rule).
            const batchKey = JSON.stringify(parsed.commands.map((c) => c.raw));
            if (hasWork && batchKey === liveLastActKey && !thumbChanged(liveLastActThumb, latestThumb)) liveActRepeats += 1;
            else {
              liveLastActKey = hasWork ? batchKey : "";
              liveActRepeats = 1;
              liveLastActThumb = latestThumb;
            }
            // Stale-target check: reject a pointer action if the target patch
            // of any raw coordinate action in the batch changed between the
            // frame the model actually saw and the current frame right before
            // dispatch. AX-token clicks are verified separately at dispatch.
            const pointers = actionCommands
              .filter((c) => c.action.type !== "launch" && c.action.type !== "scroll" && (c.action.x != null || c.action.from_x != null))
              .map((c) => ({
                x: c.action.x ?? c.action.from_x ?? 500,
                y: c.action.y ?? c.action.from_y ?? 500,
              }));
            const pointerPixels = latestThumb
              ? pointers.map((p) => gridToStreamPixels(p.x, p.y, latestThumb.width, latestThumb.height))
              : [];
            const staleCheck = verifyTargetPatches(liveModelFrameThumb, latestThumb, pointerPixels);
            const stale = staleCheck.stale;
            if (stale) {
              freshFrame = latestJpeg;
              if (latestThumb) liveModelFrameThumb = latestThumb;
              output =
                "Stale frame: the screen changed at the target since the last frame you saw (the control may have moved or disappeared). Look at the fresh frame and re-plan before acting.";
              console.error("[live] stale target rejected:", lineText.slice(0, 120));
            } else if (liveActRepeats >= 3) {
              // Do not loop the same sequence on an unchanged screen; ask for a new view.
              output =
                "Duplicate batch skipped: this exact sequence already ran and the screen has not changed. Inspect the current screen and use a different approach, or ask the user.";
              freshFrame = await waitForFreshFrame(undefined, backend, 500);
              console.error("[live] duplicate act skipped:", batchKey);
            } else {
              const frameBefore = liveBus?.latest()?.jpeg;
              const ac = new AbortController();
              liveActionAbort = ac;
              liveActiveCallId = call.id;
              const taskContext = livePendingUser || "";
              const mutatingCommand = [...actionCommands].reverse().find((c) => isMutatingAction(c.action.type));
              const mutatingStart = Date.now();
              if (hasWork && mutatingCommand) {
                liveLastMutating = {
                  at: mutatingStart,
                  action: mutatingCommand.action,
                  ok: true,
                  changed: false,
                  checked: false,
                  controlsBefore: cachedControlFacts(12),
                };
              }
              const doneGuard = (summary: string): DoneGuardResult => {
                const verdict = verifyDoneClaim({
                  claim: summary,
                  lastAction: liveLastMutating ? { type: liveLastMutating.action.type, ok: liveLastMutating.ok } : null,
                  hasEvidence: liveLastMutating?.changed === true,
                  checkedSinceAction: liveLastMutating?.checked === true,
                });
                return { allowed: verdict.allowed, note: verdict.result };
              };
              try {
                if (hasWork) {
                  liveLastActionBeforeJpeg = frameBefore ?? null;
                  liveLastActionBeforeThumb = frameBefore ? grayThumb(frameBefore) : null;
                }
                output = await executeLiveLines(lines, ac.signal, taskContext, doneGuard);
                if (liveLastMutating && liveLastMutating.at >= mutatingStart) {
                  liveLastMutating.at = Date.now();
                  liveLastMutating.ok =
                    !/: failed\b/.test(output) && !/Denied by user|Skipped .*bar|not verified|^Rejected/i.test(output);
                }
                if (!ac.signal.aborted && hasWork) {
                  // A window launch needs longer to paint than a click or a
                  // key. Wait for a real pixel change and let it settle, then
                  // attach the newest frame so the model never aims at
                  // coordinates from the previous layout.
                  const { frame: frameAfter, changed: screenChanged } = await waitForSettledFrame(
                    frameBefore,
                    backend,
                    launchesWindow ? liveSettleOptions(true) : liveSettleOptions(false),
                    ac.signal,
                  );
                  freshFrame = frameAfter;
                  liveLastActionAt = Date.now();
                  if (liveLastMutating && mutatingCommand) {
                    liveLastMutating.at = liveLastActionAt;
                    liveLastMutating.changed = screenChanged;
                    liveLastMutating.checked = false;
                    liveLastMutating.checkEvidence = undefined;
                    if (ac.signal.aborted) liveLastMutating.ok = false;
                  }
                  const afterJpeg = liveBus?.latest()?.jpeg;
                  liveLastActThumb = afterJpeg ? grayThumb(afterJpeg) : null;
                  if (ac.signal.aborted) output += " (interrupted)";
                  else if (looksLikePointerAction && !screenChanged) {
                    const scrollOnly = actionTypes.every((t) => t === "scroll");
                    output += scrollOnly
                      ? " Note: the page did not visibly move. Move the pointer over the scrollable content with scroll x y 0 dy, or check whether the page is already at the top or bottom."
                      : " Note: no visible change yet. If the screen is still loading, wait for the next frame. Otherwise the click likely hit an edge or missed: locate the target on the fresh frame and retry at its center with click box x1 y1 x2 y2.";
                  }
                } else {
                  freshFrame = liveBus?.latest()?.jpeg;
                  if (ac.signal.aborted) output += " (interrupted)";
                }
              } finally {
                if (liveActionAbort === ac) liveActionAbort = null;
                if (liveActiveCallId === call.id) liveActiveCallId = null;
              }
              rememberLive("action", `${lineText} -> ${output}`.slice(0, 600));
              console.error("[live] act result:", output);
              // Carry a short recent-context reminder in every tool result so
              // the model does not forget an already-open chat across many turns.
              output +=
                "\n\nRecent context:\n" +
                liveHistory
                  .slice(-8)
                  .map((h) => `${h.role === "user" ? "User" : h.role === "agent" ? "Assistant" : "Action"}: ${h.text}`)
                  .join("\n");
            }
          }
        }
      } else if (handlerName === "show_numbers") {
        const items = atspiToGrid(await atspiList(48)).slice(0, 48);
        if (!items.length) {
          output = "No accessible controls found in the active window. Use click box on the visible frame instead.";
        } else {
          rememberNumberedControls(items);
          sendOverlay({ type: "numbers", items: items.map((it) => ({ n: it.n, x: it.click_x, y: it.click_y })) });
          output =
            JSON.stringify(items) +
            "\nNumbered badges are shown on screen for a few seconds. Click the box for the number you want with click box x1 y1 x2 y2, or use click @\"Name\" window=<window> control=<control>.";
        }
      } else if (handlerName === "find") {
        const target = String(call.args.target || call.args.query || "").trim();
        if (!target) {
          output = "find needs a target description.";
        } else {
          const matches = atspiToGrid(await atspiFind(target, false, liveAbort?.signal)).slice(0, 6);
          if (matches.length) {
            output =
              JSON.stringify(matches) +
              "\nClick the box with click box x1 y1 x2 y2 (or click_x click_y), or re-verify with click @\"Name\" window=<window> control=<control> after confirming on the current frame.";
          } else {
            const ocr = await ocrFindOnLiveFrame(target, liveAbort?.signal);
            if (!ocr.available) {
              output = `No accessible control matched in the active window. OCR fallback unavailable (tesseract not installed): ${ocr.error || "tesseract not found on PATH"}. Use click box on the visible frame instead.`;
            } else if (ocr.hits.length) {
              output =
                JSON.stringify(ocr.hits) +
                "\nOCR match from the current live frame (not AX-verified). Click the box with click box x1 y1 x2 y2 after confirming on the current frame.";
            } else {
              output = "No accessible control matched in the active window and OCR found no matching text. Use click box on the visible frame instead.";
            }
          }
        }
      } else if (handlerName === "check") {
        const question = String(call.args.question || "").trim();
        const bus = liveBus;
        const current = bus?.latest() ?? null;
        let frame = current;
        if (bus) {
          const next = await bus.waitForNext(current?.id ?? null, 600).catch(() => null);
          frame = bus.latest() ?? next ?? current;
        }
        const frameThumb = frame ? grayThumb(frame.jpeg) : null;
        const reference =
          liveLastActionBeforeThumb ?? (liveLastActionBeforeJpeg ? grayThumb(liveLastActionBeforeJpeg) : null);
        const controls = atspiToGrid(await atspiList(12, true))
          .slice(0, 12)
          .map((c) => ({
            name: c.name,
            role: c.role,
            click_x: c.click_x,
            click_y: c.click_y,
            box: c.box,
            window: c.window,
            control: c.control,
          }));
        const afterControls: ControlFact[] = controls.map((c) => ({
          name: c.name,
          role: c.role,
          window: c.window,
          control: c.control,
        }));
        const sinceActionMs = liveLastActionAt
          ? Date.now() - liveLastActionAt
          : liveLastMutating
            ? Date.now() - liveLastMutating.at
            : null;
        if (liveLastMutating) {
          liveLastMutating.checked = true;
        }
        const evaluation = evaluateCompletion({
          before: reference,
          after: frameThumb,
          beforeControls: liveLastMutating?.controlsBefore ?? undefined,
          afterControls,
          sinceActionMs,
          checkedSinceAction: true,
          lastAction: liveLastMutating
            ? { type: liveLastMutating.action.type, ok: liveLastMutating.ok, summary: describeAction(liveLastMutating.action) }
            : null,
        });
        if (liveLastMutating) {
          liveLastMutating.checkEvidence = {
            changed: evaluation.changed,
            added: evaluation.controls.added.length,
            removed: evaluation.controls.removed.length,
          };
        }
        const changed = evaluation.changed;
        const payload: Record<string, unknown> = {
          changed,
          sinceActionMs,
          controls,
          verdict: evaluation.verdict,
          facts: evaluation.facts,
          controlsChanged: { added: evaluation.controls.added, removed: evaluation.controls.removed },
        };
        if (evaluation.diff) payload.diff = evaluation.diff;
        if (question) {
          payload.question = question;
          if (questionIsSimpleDiff(question)) {
            payload.answer = changed ? "yes" : "no";
          } else {
            try {
              const answered = await getDecider().answer(
                {
                  name: "completion",
                  kind: "predicate",
                  instructions: question,
                  facts: {
                    changed,
                    verdict: evaluation.verdict,
                    controls: controls.map((c) => c.name).slice(0, 12),
                    controlsAdded: evaluation.controls.added.length,
                    controlsRemoved: evaluation.controls.removed.length,
                    action: liveLastMutating ? describeAction(liveLastMutating.action) : "",
                    actionFailed: liveLastMutating ? !liveLastMutating.ok : false,
                    checkedSinceAction: true,
                  },
                },
                liveAbort?.signal,
              );
              payload.answer = answered.answer;
              payload.decider = {
                backend: answered.backend,
                confidence: answered.confidence,
                latencyMs: answered.latencyMs,
                ...(answered.error ? { error: answered.error } : {}),
              };
            } catch {
              payload.answer = evaluation.changed ? "yes" : "no";
            }
          }
        }
        output =
          JSON.stringify(payload) +
          "\nFacts: " +
          evaluation.facts.join(" ") +
          "\nVerify the claim from these facts and the fresh frame attached. Do not claim success unless changed is true or the visible controls and frame confirm it.";
        freshFrame = frame?.jpeg ?? liveBus?.latest()?.jpeg;
      } else if (handlerName === "system") {
        const ac = new AbortController();
        const outer = liveAbort?.signal;
        const onOuter = () => ac.abort();
        if (outer?.aborted) ac.abort();
        else outer?.addEventListener("abort", onOuter, { once: true });
        const prevInterrupt = liveInputInterrupt;
        liveInputInterrupt = () => {
          ac.abort();
          prevInterrupt?.();
        };
        releaseLock = tryAcquireLiveAct(`system:${cacheKey}`);
        if (!releaseLock) {
          output = "Busy: another action is still running. Wait for its result or the next frame before acting again.";
          freshFrame = liveBus?.latest()?.jpeg;
          outer?.removeEventListener("abort", onOuter);
          liveInputInterrupt = prevInterrupt;
        } else {
          liveActionAbort = ac;
          liveActiveCallId = call.id;
          try {
            console.error("[live] system call:", JSON.stringify(call.args));
            const result = await executeSystemCall(call.args, {
              mode: effectiveControlMode(),
              backend: getSystemBackend(),
              confirmActions: cfg.confirm,
              requestConfirmation: async (question, signal) => {
                setState("waiting_for_user", "Approve this system action in the island");
                const approved = await requestConfirmation(question, signal ?? ac.signal, null);
                setState(liveReady ? "listening" : "working");
                return approved;
              },
              act: async (lines, signal) => {
                const actSignal = signal ?? ac.signal;
                return executeLiveLines(lines, actSignal, `system workflow: ${call.name}`);
              },
              signal: ac.signal,
            });
            output = result.output || systemResultNotice(result);
            sendBar({ type: "notice", message: systemResultNotice(result) });
            rememberLive(
              "action",
              `system ${String(call.args?.op || "")} -> ${result.ok ? "ok" : "failed"}: ${result.summary}`.slice(0, 600),
            );
            console.error(
              `[live] system result ok=${result.ok} gated=${Boolean(result.gated)} denied=${Boolean(result.denied)} error=${result.error || ""}`,
            );
          } finally {
            if (liveActionAbort === ac) liveActionAbort = null;
            if (liveActiveCallId === call.id) liveActiveCallId = null;
            liveInputInterrupt = prevInterrupt;
            outer?.removeEventListener("abort", onOuter);
          }
        }
      } else if (handlerName === "task") {
        output = await handleLiveTaskCall(backend, call.id, String(call.args.op || "status"), String(call.args.text || ""));
      } else if (handlerName === "say") {
        const text = String(call.args.text || "");
        if (text) {
          const verdict = verifyDoneClaim(liveDoneClaimInput(text));
          if (verdict.allowed) {
            sendBar({ type: "done", summary: text });
            liveAgentText = "";
            output = verdict.warning ? `Shown with warning: ${verdict.warning}` : "Shown";
          } else {
            // Never show an unverified success claim as done; ask the model to
            // call check first and report the real outcome.
            output = verdict.result;
            console.error("[live] say refused (unverified):", JSON.stringify(text.slice(0, 120)));
          }
        } else {
          output = "Shown";
        }
      } else if (handlerName === "apps") {
        const list = listInstalledApps(String(call.args.query || ""));
        if (!list.length) {
          output = "No installed application matched that query.";
        } else {
          const open = list.filter((a) => a.running).map((a) => a.name);
          output = JSON.stringify(list.slice(0, 20));
          if (open.length) {
            output += `\nAlready running: ${open.join(", ")}. Bring an existing window to the front by clicking it or its icon in the dock instead of launching another copy.`;
          }
        }
      } else {
        output = `Unknown tool ${call.name}`;
      }
      if (liveBackend !== backend) return; // finally caches a cancelled answer
      if (!freshFrame) freshFrame = liveBus?.latest()?.jpeg;
      let safeFreshFrame: Buffer | undefined;
      if (freshFrame) {
        liveModelFrameThumb = grayThumb(freshFrame) ?? liveModelFrameThumb;
        const protectedFrame = await protectFrameForModel(freshFrame, liveBus?.latest());
        if (protectedFrame) {
          safeFreshFrame = protectedFrame;
        } else {
          output += "\n\nFrame withheld: a focused password field could not be safely redacted. Ask the user to move focus away before relying on vision.";
        }
      }
      const frameAge = liveBus?.latest() ? Date.now() - liveBus.latest()!.capturedAt : -1;
      console.error(`[live] tool result ${call.name} + frame age ${frameAge}ms`);
      liveLastToolResultAt = Date.now();
      backend.sendToolResult(
        call.id,
        call.name,
        output,
        safeFreshFrame ? prepareLiveFrameForBackend(backend, safeFreshFrame) : undefined,
      );
      answered = true;
      storeAnsweredCall(cacheKey, { output, frame: safeFreshFrame });
      console.error(`[live] latency call->result ${Date.now() - callStarted}ms (${call.name})`);
    } finally {
      liveInFlightCalls.delete(cacheKey);
      releaseLock?.();
      if (!answered) {
        // A disconnect or cancellation mid-call: record a terminal answer so
        // a reconnect replay never runs the same side effect twice.
        storeAnsweredCall(cacheKey, {
          output:
            "cancelled: the live session changed or the call was interrupted; the action may not have completed. Check the fresh screen before retrying.",
        });
      }
    }
  }
  if (liveBackend === backend && liveBus) {
    const f = liveBus.latest();
    if (f) await sendLiveFrame(backend, f);
  }
}

function currentScreenGeometry(): ScreenGeometry {
  const disp = screen.getPrimaryDisplay().bounds;
  return resolveScreenGeometry(disp, livePortal?.stream);
}

const atspiCache = new Map<string, { at: number; hits: AtspiHit[] }>();
const ATSPI_CACHE_TTL_MS = 2000;
const ATSPI_TIMEOUT_MS = 2500;
const ATSPI_BRIDGE_TIMEOUT_MS = (() => {
  const raw = Number(process.env.OPENDIVE_ATSPI_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.min(10_000, Math.max(100, Math.round(raw))) : 1500;
})();

function atspiScriptPath(): string | null {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, "native", "linux", "atspi_find.py")]
    : [
        path.join(cfg.repoRoot, "native", "linux", "atspi_find.py"),
        path.join(app.getAppPath(), "native", "linux", "atspi_find.py"),
        path.join(process.cwd(), "native", "linux", "atspi_find.py"),
      ];
  return candidates.find((file) => fs.existsSync(file)) || null;
}

function isWaylandEnv(): boolean {
  return Boolean(process.env.WAYLAND_DISPLAY) || (process.env.XDG_SESSION_TYPE || "").trim().toLowerCase() === "wayland";
}

function getAtspiBridge(): AtspiBridge | null {
  const script = atspiScriptPath();
  if (!script) return null;
  if (!atspiBridge) {
    atspiBridge = new AtspiBridge({
      scriptPath: script,
      timeoutMs: ATSPI_BRIDGE_TIMEOUT_MS,
      env: { OPENDIVE_PID: String(process.pid) },
      onLog: (line) => console.error(line),
    });
  }
  return atspiBridge;
}

function shutdownAtspiBridge(): void {
  const bridge = atspiBridge;
  atspiBridge = null;
  try {
    bridge?.shutdown();
  } catch {
    /* non-fatal during quit */
  }
}

/** One-shot helper fallback used only when the persistent bridge cannot start. */
function execAtspi(args: string[], timeoutMs = ATSPI_TIMEOUT_MS, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    if (process.platform !== "linux") return resolve(null);
    const script = atspiScriptPath();
    if (!script) return resolve(null);
    if (signal?.aborted) return resolve(null);
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => done(null);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const child = execFile(
        "python3",
        [script, ...args],
        {
          timeout: timeoutMs,
          maxBuffer: 512 * 1024,
          signal,
          env: minimalChildEnv(process.env, { OPENDIVE_PID: String(process.pid) }),
        },
        (err, stdout) => {
          if (err) return done(null);
          done(String(stdout || ""));
        },
      );
      child.on("error", () => done(null));
    } catch {
      done(null);
    }
  });
}

function legacyAtspiResponse(op: AtspiOp, out: string): AtspiBridgeResponse | null {
  try {
    const parsed = JSON.parse(out);
    if (op === "find" || op === "list") {
      if (!Array.isArray(parsed)) return null;
      return { id: null, ok: true, hits: parsed };
    }
    if (op === "apps") {
      if (!Array.isArray(parsed)) return null;
      return { id: null, ok: true, apps: parsed };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const match = parsed as Record<string, unknown>;
    const response: AtspiBridgeResponse = { id: null, ok: match.ok === true, match };
    if (typeof match.error === "string") response.error = match.error;
    return response;
  } catch {
    return null;
  }
}

/**
 * Try the persistent bridge first; fall back to one-shot execFile only when
 * the bridge cannot start or transport fails. Aborts and per-request timeouts
 * return null instead of spawning a second helper.
 */
async function atspiRequest(
  req: AtspiBridgeRequestInput,
  fallbackArgs: string[],
  signal?: AbortSignal,
): Promise<AtspiBridgeResponse | null> {
  if (process.platform !== "linux") return null;
  if (!atspiScriptPath()) return null;
  if (signal?.aborted) return null;
  const bridge = getAtspiBridge();
  if (bridge) {
    try {
      return await bridge.request(
        { ...req, pid: process.pid, wayland: req.wayland ?? isWaylandEnv() },
        { signal, timeoutMs: ATSPI_BRIDGE_TIMEOUT_MS },
      );
    } catch (err) {
      if (signal?.aborted) return null;
      if (err instanceof AtspiBridgeError) {
        if (err.code === "aborted" || err.code === "timeout" || err.code === "shutdown") return null;
      }
      console.error("[atspi] bridge unavailable, using one-shot helper:", err instanceof Error ? err.message : String(err));
    }
  }
  const out = await execAtspi(fallbackArgs, ATSPI_TIMEOUT_MS, signal);
  if (out == null) return null;
  return legacyAtspiResponse(req.op, out);
}

/** Cached query for find/show_numbers only; fresh requests never read or write the cache. */
async function atspiQuery(
  req: AtspiBridgeRequestInput,
  fallbackArgs: string[],
  opts: { cacheKey?: string; fresh?: boolean; signal?: AbortSignal } = {},
): Promise<AtspiHit[]> {
  if (process.platform !== "linux") return [];
  const key = opts.fresh ? undefined : opts.cacheKey;
  if (key) {
    const cached = atspiCache.get(key);
    if (cached && Date.now() - cached.at < ATSPI_CACHE_TTL_MS) return cached.hits;
  }
  const response = await atspiRequest(req, fallbackArgs, opts.signal);
  if (!response || !response.ok) return [];
  const hits = parseAtspiHits(JSON.stringify(response.hits ?? []));
  if (key) {
    atspiCache.set(key, { at: Date.now(), hits });
    if (atspiCache.size > 16) {
      const oldest = atspiCache.keys().next().value;
      if (oldest !== undefined) atspiCache.delete(oldest);
    }
  }
  return hits;
}

function atspiFind(target: string, fresh = false, signal?: AbortSignal): Promise<AtspiHit[]> {
  return atspiQuery(
    { op: "find", target },
    [target],
    { cacheKey: `find:${target.trim().toLowerCase()}`, fresh, signal },
  );
}

function atspiList(limit = 48, fresh = false, signal?: AbortSignal): Promise<AtspiHit[]> {
  return atspiQuery(
    { op: "list", limit },
    ["--list", String(limit)],
    { cacheKey: `--list:${limit}`, fresh, signal },
  );
}

/** Recent cached control snapshot for before/after diffing; null when unknown. */
function cachedControlFacts(limit = 12): ControlFact[] | null {
  const cached = atspiCache.get(`--list:${limit}`);
  if (!cached || Date.now() - cached.at > ATSPI_CACHE_TTL_MS) return null;
  return cached.hits.slice(0, limit).map((h) => ({
    name: h.name,
    role: h.role,
    window: h.window,
    control: h.control,
  }));
}

/** Always fresh (never cached): confirms a pinned control in its owning window. */
async function atspiMatches(
  windowToken: string,
  controlToken: string,
  name = "",
  signal?: AbortSignal,
): Promise<AtspiMatchResult> {
  if (process.platform !== "linux") return { ok: false, error: "AT-SPI is Linux-only" };
  if (!windowToken || !controlToken) return { ok: false, error: "missing window or control token" };
  const args = ["--matches", windowToken, controlToken];
  const canonicalName = name.trim();
  if (canonicalName) args.push(canonicalName);
  const response = await atspiRequest(
    { op: "matches", window: windowToken, control: controlToken, name: canonicalName },
    args,
    signal,
  );
  if (response == null) {
    return { ok: false, error: signal?.aborted ? "AT-SPI verification aborted" : "AT-SPI helper unavailable" };
  }
  const match = response.match ?? { ok: false, error: response.error || "control not found" };
  return parseAtspiMatch(JSON.stringify(match));
}

/** Fresh find + verify in a single helper invocation (never cached). */
async function atspiResolve(query: string, windowToken = "", signal?: AbortSignal): Promise<AtspiMatchResult> {
  if (process.platform !== "linux") return { ok: false, error: "AT-SPI is Linux-only" };
  const args = ["--resolve", query];
  if (windowToken) args.push("--window", windowToken);
  const response = await atspiRequest(
    { op: "resolve", target: query, window: windowToken || undefined },
    args,
    signal,
  );
  if (response == null) {
    return { ok: false, error: signal?.aborted ? "AT-SPI lookup aborted" : "AT-SPI helper unavailable" };
  }
  const match = response.match ?? { ok: false, error: response.error || "control not found" };
  return parseAtspiMatch(JSON.stringify(match));
}

interface AtspiAppsStatus {
  available: boolean;
  apps: AtspiAppInfo[];
}

async function atspiAppsStatus(signal?: AbortSignal): Promise<AtspiAppsStatus> {
  if (process.platform !== "linux") return { available: false, apps: [] };
  const response = await atspiRequest({ op: "apps" }, ["--apps"], signal);
  if (!response || !response.ok) return { available: false, apps: [] };
  const apps = parseAtspiApps(JSON.stringify(response.apps ?? []));
  return { available: true, apps };
}

interface AtspiResolution {
  ok: boolean;
  click_x?: number;
  click_y?: number;
  box?: number[];
  label?: string;
  window?: string;
  control?: string;
  error?: string;
}

async function resolveAtspiTarget(action: Action, target: string, signal?: AbortSignal): Promise<AtspiResolution> {
  const pinnedBase = extractElementRef(action);
  // Verification compares tokens and, when present, screen geometry. Action
  // coordinates are 0..1000 grid cells, not desktop pixels, so they are left
  // out of the pinned ref; the fresh match supplies the real rectangle.
  const pinned = { window: pinnedBase.window, control: pinnedBase.control, name: pinnedBase.name };
  const pinnedWindow = pinned.window || "";
  const pinnedControl = pinned.control || "";
  let match: AtspiMatchResult;
  if (pinnedWindow && pinnedControl) {
    // Tokens are the control identity: one fresh verification call, no
    // separate find spawn and no raw model-name exact comparison.
    match = await atspiMatches(pinnedWindow, pinnedControl, "", signal);
  } else {
    // Text-only (or partial-token) target: fresh find + verify in one helper
    // invocation, returning canonical tokens from the re-query.
    match = await atspiResolve(target, pinnedWindow, signal);
  }
  if (!match.ok) {
    const why = match.error || `no accessible control matched "${target}" in the active window`;
    return {
      ok: false,
      error: pinnedWindow && pinnedControl ? `control "${target}" vanished or changed since it was located (${why})` : why,
    };
  }
  const fresh = freshRefFromMatch({
    window: match.window,
    control: match.control,
    name: match.name,
    x: match.x,
    y: match.y,
    width: match.width,
    height: match.height,
  });
  const verdict = verifyElementRef(pinned, fresh, {
    requireFreshTokens: true,
    // Text-only targets use the helper's canonical name; the model's spoken
    // label need not match it character for character.
    matchName: false,
  });
  if (!verdict.ok) {
    return { ok: false, error: `control "${target}" ${verdict.error || "changed since it was located"}` };
  }
  const windowToken = verdict.window || match.window || pinnedWindow;
  const controlToken = verdict.control || match.control || pinnedControl;
  if (!windowToken || !controlToken) {
    return { ok: false, error: `accessible control "${target}" has no verification token` };
  }
  const cell = atspiRectToGrid(
    { x: match.x ?? 0, y: match.y ?? 0, width: match.width ?? 0, height: match.height ?? 0 },
    currentScreenGeometry(),
  );
  if (!cell) return { ok: false, error: `control "${target}" moved outside the captured frame` };
  return {
    ok: true,
    click_x: cell.click_x,
    click_y: cell.click_y,
    box: cell.box,
    label: match.name || target,
    window: windowToken,
    control: controlToken,
  };
}

function atspiToGrid(hits: AtspiHit[]): AtspiGridHit[] {
  return atspiHitsToGrid(hits, currentScreenGeometry());
}

function rememberNumberedControls(items: AtspiGridHit[]): void {
  liveNumberedControls = {
    at: Date.now(),
    controls: items.map((it) => ({
      n: it.n,
      click_x: it.click_x,
      click_y: it.click_y,
      name: it.name || undefined,
      box: it.box,
    })),
  };
}

function currentNumberedControls(): NumberedControl[] {
  const state = liveNumberedControls;
  if (!state) return [];
  if (Date.now() - state.at > NUMBERED_SELECTION_TTL_MS) {
    liveNumberedControls = null;
    return [];
  }
  return state.controls;
}

let tesseractChecked = false;
let tesseractPath: string | null = null;

function resetTesseractCache(): void {
  tesseractChecked = false;
  tesseractPath = null;
}

function findTesseract(): string | null {
  if (tesseractChecked) return tesseractPath;
  tesseractChecked = true;
  tesseractPath = null;
  for (const dir of (process.env.PATH || "").split(":")) {
    if (!dir) continue;
    const candidate = path.join(dir, "tesseract");
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      tesseractPath = candidate;
      break;
    } catch {
      /* keep looking */
    }
  }
  return tesseractPath;
}

interface OcrFindResult {
  available: boolean;
  hits: OcrGridHit[];
  error?: string;
}

interface OcrWordsResult {
  available: boolean;
  words: OcrWord[];
  error?: string;
}

/** Run tesseract TSV on one JPEG frame (optional local fallback only). */
function ocrWordsOnFrame(frame: Frame, signal?: AbortSignal, timeoutMs = 1500): Promise<OcrWordsResult> {
  const bin = findTesseract();
  if (!bin) return Promise.resolve({ available: false, words: [], error: "tesseract not found on PATH" });
  if (signal?.aborted) return Promise.resolve({ available: true, words: [], error: "OCR aborted" });
  return new Promise((resolve) => {
    let done = false;
    let stdout = "";
    let timer: NodeJS.Timeout | null = null;
    let child: ReturnType<typeof spawn> | null = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (result: OcrWordsResult) => {
      if (done) return;
      done = true;
      cleanup();
      resolve(result);
    };
    const killChild = () => {
      try {
        child?.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    };
    const onAbort = () => {
      killChild();
      finish({ available: true, words: [], error: "OCR aborted" });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const proc = spawn(bin, ["stdin", "stdout", "--psm", "11", "tsv"], { stdio: ["pipe", "pipe", "ignore"], env: minimalChildEnv() });
    child = proc;
    timer = setTimeout(() => {
      killChild();
      finish({ available: true, words: [], error: "OCR timed out" });
    }, Math.max(100, timeoutMs));
    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 2_000_000) {
        killChild();
        finish({ available: true, words: [], error: "OCR output too large" });
      }
    });
    proc.on("error", () => finish({ available: true, words: [], error: "OCR failed to start" }));
    proc.on("close", () => {
      if (done) return;
      finish({ available: true, words: parseTesseractTsv(stdout) });
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(frame.jpeg);
  });
}

/** Cached OCR words for the newest live frame (short TTL for semantic review). */
async function ocrWordCache(signal?: AbortSignal, timeoutMs = 900): Promise<OcrWord[]> {
  const frame = liveBus?.latest();
  if (!frame) return [];
  const now = Date.now();
  if (ocrWordsCache && ocrWordsCache.frameId === frame.id && now - ocrWordsCache.at < 2000) {
    return ocrWordsCache.words;
  }
  const res = await ocrWordsOnFrame(frame, signal, timeoutMs);
  const words = res.available && !res.error ? res.words : [];
  if (!res.error) ocrWordsCache = { frameId: frame.id, at: Date.now(), words };
  return words;
}

/** Optional local OCR fallback on the newest live frame; skipped if tesseract is absent. */
async function ocrFindOnLiveFrame(query: string, signal?: AbortSignal): Promise<OcrFindResult> {
  const bin = findTesseract();
  if (!bin) return { available: false, hits: [], error: "tesseract not found on PATH" };
  if (signal?.aborted) return { available: true, hits: [], error: "OCR aborted" };
  const frame = liveBus?.latest();
  if (!frame) return { available: true, hits: [], error: "no live frame" };
  const res = await ocrWordsOnFrame(frame, signal, 1500);
  if (!res.available) return { available: false, hits: [], error: res.error };
  if (res.error) return { available: true, hits: [], error: res.error };
  const matched = matchOcrWords(res.words, query, 6);
  return { available: true, hits: ocrWordsToGrid(matched, currentScreenGeometry()) };
}

/** Read /proc entries and detect Chrome/Chromium main browser processes. */
function readChromeProcesses(): ChromeProcessInfo[] {
  if (process.platform !== "linux") return [];
  const records: ChromeProcRecord[] = [];
  try {
    for (const entry of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      let exe = "";
      try {
        exe = fs.readlinkSync(`/proc/${entry}/exe`);
      } catch {
        /* process exited or permission denied */
      }
      let argv: string[] = [];
      try {
        argv = fs.readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean);
      } catch {
        /* process exited or unreadable */
      }
      if (!exe && !argv.length) continue;
      records.push({ pid: Number(entry), exe, argv });
    }
  } catch {
    return [];
  }
  return detectChromeProcesses(records);
}

function broadcastChromeAccessibility(): void {
  const payload = { ...chromeAccessibility };
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send("opendive:event", {
      type: "chrome-accessibility",
      chromeAccessibility: payload,
    });
  }
  if (onboardingWin && !onboardingWin.isDestroyed()) {
    onboardingWin.webContents.send("opendive:event", {
      type: "chrome-accessibility",
      chromeAccessibility: payload,
    });
  }
  sendBar({ type: "chrome-accessibility", chromeAccessibility: payload });
}

/**
 * Startup/runtime check: warn once when Chrome is running but does not expose
 * AT-SPI accessibility, and remember the status for Settings. Never restarts
 * or reconfigures Chrome without the explicit Settings button.
 */
async function checkChromeAccessibility(): Promise<ChromeAccessibilityStatus> {
  if (process.platform !== "linux") {
    chromeAccessibility = {
      running: false,
      exposed: true,
      forceRendererAccessibility: false,
      helperAvailable: true,
      warning: "",
      checkedAt: Date.now(),
    };
    return chromeAccessibility;
  }
  const processes = readChromeProcesses();
  if (!processes.length) {
    const wasWarning = Boolean(chromeAccessibility.warning);
    chromeAccessibility = {
      running: false,
      exposed: true,
      forceRendererAccessibility: false,
      helperAvailable: true,
      warning: "",
      checkedAt: Date.now(),
    };
    if (chromeAccessibilityWarned || wasWarning) chromeAccessibilityWarned = false;
    broadcastChromeAccessibility();
    return chromeAccessibility;
  }
  const forceRendererAccessibility = processes.some((p) => p.forceRendererAccessibility);
  let appsStatus = await atspiAppsStatus();
  if (!appsStatus.available) {
    // The first AT-SPI call after startup can be slow while the registry
    // wakes up. Retry once before warning that the helper is unavailable.
    await sleep(900);
    appsStatus = await atspiAppsStatus();
  }
  const next = evaluateChromeAccessibility(
    true,
    appsStatus.apps,
    Date.now(),
    appsStatus.available,
    forceRendererAccessibility,
  );
  const changed =
    next.warning !== chromeAccessibility.warning ||
    next.exposed !== chromeAccessibility.exposed ||
    next.forceRendererAccessibility !== chromeAccessibility.forceRendererAccessibility;
  chromeAccessibility = next;
  if (next.warning) {
    if (!chromeAccessibilityWarned) {
      chromeAccessibilityWarned = true;
      console.error("[chrome]", next.warning);
    }
    if (changed) sendBar({ type: "notice", message: next.warning });
  } else {
    chromeAccessibilityWarned = false;
    if (changed) console.error("[chrome] AT-SPI accessibility exposed");
  }
  if (changed) broadcastChromeAccessibility();
  return chromeAccessibility;
}

function chromePidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

/**
 * Explicit user action from Settings. Gracefully stops the running Chrome
 * main process, relaunches the same binary with its user-data-dir/profile
 * arguments plus accessibility and restore flags, then re-checks AT-SPI.
 */
async function enableChromeAccessibility(): Promise<{
  ok: boolean;
  restarted: boolean;
  message: string;
  chromeAccessibility: ChromeAccessibilityStatus;
}> {
  if (process.platform !== "linux") {
    return {
      ok: false,
      restarted: false,
      message: "Chrome accessibility setup is Linux-only.",
      chromeAccessibility: { ...chromeAccessibility },
    };
  }
  if (chromeRestartInProgress) {
    return {
      ok: false,
      restarted: false,
      message: "Chrome restart is already in progress.",
      chromeAccessibility: { ...chromeAccessibility },
    };
  }
  chromeRestartInProgress = true;
  try {
    await checkChromeAccessibility();
    if (!chromeAccessibility.helperAvailable) {
      return {
        ok: false,
        restarted: false,
        message: chromeAccessibility.warning || "The Linux AT-SPI helper is unavailable.",
        chromeAccessibility: { ...chromeAccessibility },
      };
    }
    const processes = readChromeProcesses();
    const plan = planChromeAccessibilityRelaunch(processes, chromeAccessibility.exposed);
    if (!plan.needed) {
      return {
        ok: plan.reason === "already-exposed",
        restarted: false,
        message: plan.message,
        chromeAccessibility: { ...chromeAccessibility },
      };
    }
    try {
      process.kill(plan.pid, "SIGTERM");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await checkChromeAccessibility();
      return {
        ok: false,
        restarted: false,
        message: `Could not close Chrome gracefully: ${message}`,
        chromeAccessibility: { ...chromeAccessibility },
      };
    }
    const deadline = Date.now() + 4000;
    while (chromePidAlive(plan.pid) && Date.now() < deadline) {
      await sleep(120);
    }
    if (chromePidAlive(plan.pid)) {
      await checkChromeAccessibility();
      return {
        ok: false,
        restarted: false,
        message: "Chrome did not exit after SIGTERM. Close Chrome manually and try again.",
        chromeAccessibility: { ...chromeAccessibility },
      };
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(plan.binary, plan.args, { detached: true, stdio: "ignore", env: minimalChildEnv() });
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
        child.once("error", reject);
      });
      console.error("[chrome] relaunched with accessibility:", plan.binary, plan.args.join(" "));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await checkChromeAccessibility();
      return {
        ok: false,
        restarted: false,
        message: `Could not start Chrome again: ${message}`,
        chromeAccessibility: { ...chromeAccessibility },
      };
    }
    await sleep(3000);
    let status = await checkChromeAccessibility();
    if (status.running && !status.exposed) {
      await sleep(1500);
      status = await checkChromeAccessibility();
    }
    return {
      ok: status.exposed,
      restarted: true,
      message: status.exposed ? "Chrome restarted with accessibility enabled." : status.warning || "Chrome restarted, accessibility is still not detected.",
      chromeAccessibility: { ...status },
    };
  } finally {
    chromeRestartInProgress = false;
  }
}

function plannerGatewayConfig(): GatewayConfig {
  return {
    apiKey: cfg.apiKey,
    baseURL: cfg.baseURL,
    model: cfg.model,
    maxTokens: 512,
    temperature: 0.1,
    timeoutMs: 60_000,
    maxRetries: 0,
    extraBody: cfg.provider === "nim" ? { chat_template_kwargs: { enable_thinking: false } } : undefined,
    prepareFrame: prepareFrameForModel,
    imageDetail: cfg.modelImageDetail,
  };
}

/** Execute one streamed planner line through the shared live safety path. */
async function executeStreamingDelegateLine(
  line: LiveLine,
  raw: string,
  signal: AbortSignal,
  taskText: string,
  history: ActionRecord[],
): Promise<StreamingPlannerLineResult> {
  if (line.kind === "say") {
    if (!line.text.trim()) return { ok: true, note: "say: (empty)" };
    const verdict = verifyDoneClaim(liveDoneClaimInput(line.text));
    if (!verdict.allowed) return { ok: false, note: verdict.result };
    sendBar({ type: "done", summary: line.text });
    return { ok: true, note: `say: ${line.text}${verdict.warning ? ` (${verdict.warning})` : ""}` };
  }
  if (line.kind === "note") return { ok: true, note: line.text };
  if (line.kind === "wait") {
    await abortableLiveWait(line.ms, signal);
    return { ok: true, note: `wait ${line.ms}ms` };
  }
  if (line.kind === "done") return { ok: true, note: `done: ${line.summary}` };
  const action = line.action;
  const mutating = isMutatingAction(action.type);
  const beforeJpeg = liveBus?.latest()?.jpeg ?? null;
  const started = Date.now();
  if (mutating) {
    liveLastActionBeforeJpeg = beforeJpeg;
    liveLastActionBeforeThumb = beforeJpeg ? grayThumb(beforeJpeg) : null;
    liveLastMutating = {
      at: started,
      action,
      ok: true,
      changed: false,
      checked: false,
      controlsBefore: cachedControlFacts(12),
    };
  }
  const output = await executeLiveLines([raw], signal, taskText, undefined, history);
  const failed = /: failed\b/.test(output);
  const deniedOrRejected = /Denied by user|Skipped .*bar|not verified|^Rejected\b|No screen-control session is open/i.test(
    output,
  );
  const ok = !failed && !deniedOrRejected;
  let changed = false;
  if (mutating && ok && !signal.aborted) {
    const backend = liveBackend;
    if (backend) {
      const launchesWindow = action.type === "launch";
      const settled = await waitForSettledFrame(
        beforeJpeg ?? undefined,
        backend,
        launchesWindow ? liveSettleOptions(true) : liveSettleOptions(false),
        signal,
      );
      changed = settled.changed;
    } else {
      await abortableLiveWait(150, signal);
      const afterJpeg = liveBus?.latest()?.jpeg ?? null;
      changed = Boolean(
        beforeJpeg &&
          afterJpeg &&
          thumbChanged(beforeJpeg ? grayThumb(beforeJpeg) : null, grayThumb(afterJpeg)),
      );
    }
  }
  if (mutating && liveLastMutating) {
    const lastRecord = history[history.length - 1];
    if (lastRecord) liveLastMutating.action = lastRecord.action;
    liveLastMutating.at = Date.now();
    liveLastMutating.ok = ok && !signal.aborted;
    liveLastMutating.changed = changed;
    liveLastMutating.checked = false;
    liveLastMutating.checkEvidence = undefined;
  }
  if (ok) liveLastActionAt = Date.now();
  const latestJpeg = liveBus?.latest()?.jpeg;
  if (latestJpeg) liveLastActThumb = grayThumb(latestJpeg);
  const status = ok ? (changed ? "ok, screen changed" : "ok, no visible change") : "failed or denied";
  console.error(`[live] delegate line ${raw.slice(0, 120)} -> ${status}`);
  return { ok, changed, note: `${raw} -> ${output}` };
}

interface StreamingDelegateResult {
  state: "done" | "stopped" | "failed";
  summary: string;
  executed: number;
  /** True when the planner failed before any executable action, so the legacy loop may run. */
  fallback: boolean;
}

/** Streaming background planner: dispatch lines as they arrive, re-plan on stale or verified-done refusal. */
async function runStreamingDelegate(taskText: string, abort: AbortController): Promise<StreamingDelegateResult> {
  const modelCfg = plannerGatewayConfig();
  const history: string[] = [];
  const records: ActionRecord[] = [];
  const maxRounds = 8;
  const maxLinesPerRound = 6;
  let executedTotal = 0;
  let noProgressRounds = 0;
  let lastStatus = "none";
  for (let round = 1; round <= maxRounds; round += 1) {
    if (abort.signal.aborted) {
      return { state: "stopped", summary: "Stopped by user.", executed: executedTotal, fallback: false };
    }
    const frame = liveBus?.latest() ?? null;
    const stream = streamPlannerLines(modelCfg, {
      task: taskText,
      frame,
      history: history.slice(),
      step: round,
      signal: abort.signal,
    });
    const plan: StreamingPlanResult = await dispatchStreamingPlan(stream, {
      frameThumb: () => {
        const f = liveBus?.latest();
        return f ? grayThumb(f.jpeg) : null;
      },
      signal: abort.signal,
      maxLines: maxLinesPerRound,
      execute: (line, raw) => executeStreamingDelegateLine(line, raw, abort.signal, taskText, records),
      onStale: (line, diff) => {
        const detail = diff ? ` (mean ${diff.mean.toFixed(2)}, changed ${(diff.fraction * 100).toFixed(1)}%)` : "";
        history.push(
          `Stale plan: the screen changed significantly before "${line.slice(0, 100)}"${detail}; re-plan from the fresh screenshot.`,
        );
        console.error(
          "[live] delegate stale plan:",
          line.slice(0, 120),
          diff ? `mean=${diff.mean.toFixed(2)} fraction=${diff.fraction.toFixed(3)}` : "",
        );
      },
    });
    lastStatus = plan.status;
    executedTotal += plan.executed;
    for (const note of plan.notes) history.push(note.slice(0, 300));
    if (plan.executed > 0) noProgressRounds = 0;
    else noProgressRounds += 1;
    if (plan.status === "aborted" || abort.signal.aborted) {
      return { state: "stopped", summary: "Stopped by user.", executed: executedTotal, fallback: false };
    }
    if (plan.status === "done") {
      const summary = (plan.doneSummary || "Task complete.").trim().slice(0, 500);
      const verdict = verifyDoneClaim(liveDoneClaimInput(summary));
      if (verdict.allowed) {
        sendBar({ type: "done", summary });
        return { state: "done", summary, executed: executedTotal, fallback: false };
      }
      history.push(`Done refused: ${verdict.result}`);
      console.error("[live] delegate done refused:", summary.slice(0, 120));
      continue;
    }
    if (plan.status === "error") {
      const message = plan.error || "stream planner error";
      if (executedTotal === 0) {
        return {
          state: "failed",
          summary: `stream planner failed before any action: ${message}`,
          executed: 0,
          fallback: true,
        };
      }
      return {
        state: "failed",
        summary: `stream planner failed after ${executedTotal} action(s): ${message}`,
        executed: executedTotal,
        fallback: false,
      };
    }
    if (plan.status === "stale") {
      if (noProgressRounds >= 3) {
        return {
          state: "failed",
          summary: `Stopped after ${noProgressRounds} rounds with the screen changing or no commands.`,
          executed: executedTotal,
          fallback: false,
        };
      }
      continue;
    }
    if (plan.status === "max_lines") {
      history.push(`Round limit reached after ${plan.executed} action(s); inspect the fresh screenshot and continue.`);
      continue;
    }
    if (plan.status === "ended") {
      if (plan.executed === 0) {
        if (noProgressRounds >= 3) {
          return {
            state: "failed",
            summary: "The planner stream ended without commands or a done line.",
            executed: executedTotal,
            fallback: false,
          };
        }
        history.push(
          "The stream ended without a command or done line. Re-inspect the screenshot; output executable command lines, or done with a short factual summary.",
        );
      } else {
        history.push(
          "The stream ended before a done line. Inspect the fresh screenshot and continue, or call done once the outcome is verified.",
        );
      }
      continue;
    }
  }
  return {
    state: "failed",
    summary: `Planner used all ${maxRounds} rounds without a verified done (last status: ${lastStatus}).`,
    executed: executedTotal,
    fallback: false,
  };
}

/**
 * Freefall-style background delegation: the realtime model keeps the
 * conversation while the DeepSeek Flash planner runs a longer multi-step job
 * on the shared live frames and executor and posts a note when it finishes.
 */
async function handleLiveTaskCall(backend: LiveBackend, callId: string, op: string, text: string): Promise<string> {
  if (op === "status") {
    return liveDelegateRunning
      ? `The background planner is working on: ${liveDelegateTask}`
      : "No delegated task is running.";
  }
  if (op === "stop") {
    if (!liveDelegateRunning) return "No delegated task is running.";
    liveDelegateAbort?.abort();
    liveDelegateSession?.stop();
    return "Stopping the delegated planner task.";
  }
  if (op !== "delegate") return `Unknown task op ${op}`;
  if (liveDelegateRunning) return `A delegated task is already running: ${liveDelegateTask}`;
  const taskText = text.trim();
  if (!taskText) return "task op=delegate needs text.";
  if (!cfg.actorConfigured) return "No planner model is configured. Add a provider key or select OPENDIVE_PROVIDER openrouter, ollama, or compatible to use delegate.";
  const bus = liveBus;
  const executor = liveExecutor;
  if (!bus || !executor) return "Screen control is not ready yet.";
  // The delegate owns the acting turn for its whole run, so live act calls
  // cannot interleave clicks with the planner.
  const release = tryAcquireLiveAct(`delegate:${callId}`);
  if (!release) return "Busy: another action is still running. Wait for it to finish before delegating.";
  const abort = new AbortController();
  liveDelegateAbort = abort;
  liveDelegateCallId = callId;
  liveDelegateRunning = true;
  liveDelegateTask = taskText.slice(0, 300);
  console.error("[live] delegate start:", JSON.stringify(taskText.slice(0, 200)));
  void (async () => {
    let state = "done";
    let summary = "";
    try {
      let handledByStream = false;
      if (cfg.streamPlanner) {
        const streamed = await runStreamingDelegate(taskText, abort);
        if (!streamed.fallback) {
          state = streamed.state;
          summary = streamed.summary;
          handledByStream = true;
        } else {
          console.error("[live] delegate stream planner fallback:", streamed.summary.slice(0, 200));
        }
      }
      if (!handledByStream) {
        const actor = new DeepSeekActor({
          apiKey: cfg.apiKey,
          baseURL: cfg.baseURL,
          model: cfg.model,
          maxTokens: 512,
          temperature: 0.1,
          timeoutMs: 60_000,
          maxRetries: 2,
          extraBody: cfg.provider === "nim" ? { chat_template_kwargs: { enable_thinking: false } } : undefined,
          prepareFrame: prepareFrameForModel,
          imageDetail: cfg.modelImageDetail,
        });
        const blockedLaunch = async (): Promise<ExecResult> => ({
          ok: false,
          error:
            "background launch is disabled. Open things visibly with the cursor: click the address bar or dock/launcher icon, type, and press Return.",
        });
        const cursorExecutor = new Proxy(executor, {
          get(target, prop, receiver) {
            if (prop === "launch") return blockedLaunch;
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
          },
        });
        const reviewCache = makeCoordinateReviewCache();
        const session = new AgentSession({
          actor,
          executor: cursorExecutor,
          frames: bus,
          settleMs: cfg.settleMs,
          adaptiveSettle: cfg.adaptiveSettle,
          frameChanged: screenshotChanged,
          confirm: cfg.confirm,
          localCommands: true,
          coordinateReview: (action, signal) => reviewCache.get(action, signal),
          prefetchBeforeDecide: () => reviewCache.prefetch(),
          decider: getDecider(),
          semanticContext: (action) => ({ label: action.target || undefined }),
          sensitiveActionReview: (action, history, signal) => sensitiveReturnReview(action, history, signal),
    gateAction: (action) => {
      const decision = checkControlMode(effectiveControlMode(), action);
      if (!decision.allowed) {
        sendBar({ type: "notice", message: decision.note || `Blocked (${decision.reason || "control-mode"})` });
      }
      return decision;
    },
          ui: {
            status: () => {},
            confirm: async (question, signal, meta) => {
              const preview = meta?.preview ?? (meta?.action ? await approvalPreviewForAction(meta.action) : null);
              return requestConfirmation(question, signal, preview);
            },
          },
          onEvent: (type, data) => {
            if (type === "action.executed") {
              reviewCache.invalidate();
              liveLastActionAt = Date.now();
            }
            if (type === "action.executed" || type === "model.decision") {
              console.error("[live] delegate", type, JSON.stringify(data).slice(0, 160));
            }
          },
        });
        liveDelegateSession = session;
        const res = await session.run(taskText, abort.signal);
        summary = res.reason || res.decision;
        state = res.ok ? "done" : res.decision === "stopped" ? "stopped" : "failed";
      }
    } catch (err) {
      summary = err instanceof Error ? err.message : String(err);
      state = "failed";
    } finally {
      release();
      if (liveDelegateAbort === abort) {
        liveDelegateAbort = null;
        liveDelegateSession = null;
        liveDelegateRunning = false;
        liveDelegateTask = "";
        liveDelegateCallId = null;
      }
      console.error("[live] delegate end:", state, summary.slice(0, 200));
      // Queue the note if the socket is reconnecting; it flushes on ready.
      deliverLiveNote(`[Opendive note] Delegated task ended (${state}): ${summary}`.slice(0, 500));
    }
  })();
  return `Delegated to the background planner: "${taskText.slice(0, 200)}". It is working now; you will get a note when it ends. Keep talking to the user and do not act on the screen yourself until the note arrives.`;
}

function handleLiveEvent(ev: LiveEvent, backend: LiveBackend): void {
  if (liveBackend !== backend) return;
  switch (ev.kind) {
    case "ready":
      liveReady = true;
      console.error("[live] ready", backend.provider, backend.model);
      setState("listening");
      sendOverlay({ type: "status", state: "listening" });
      sendVoiceEvent("listening", { model: `${backend.provider}:${backend.model}` });
      flushLiveNotes(backend);
      if (liveBus?.latest()) void sendLiveFrame(backend, liveBus.latest()!);
      // Only a connection that stays up resets the reconnect backoff, so a
      // provider that accepts then immediately drops cannot cause a storm.
      if (liveStableTimer) clearTimeout(liveStableTimer);
      liveStableTimer = setTimeout(() => {
        liveStableTimer = null;
        liveReconnectAttempts = 0;
      }, 10_000);
      liveStableTimer.unref?.();
      break;
    case "speech_start":
      liveUserSpeaking = true;
      liveAgentText = "";
      livePendingUser = "";
      liveInputAccum = "";
      liveLastActKey = "";
      liveActRepeats = 0;
      liveLastActThumb = null;
      liveActionAbort?.abort();
      console.error("[live] user speech");
      sendVoiceEvent("speech");
      if (liveBus?.latest()) void sendLiveFrame(backend, liveBus.latest()!);
      break;
    case "speech_end":
      liveUserSpeaking = false;
      liveSpeechEndedAt = Date.now();
      if (liveBus?.latest()) void sendLiveFrame(backend, liveBus.latest()!);
      break;
    case "user_transcript": {
      // Gemini streams input transcription chunks; accumulate non-final ones.
      if (ev.final) liveInputAccum = ev.text;
      else liveInputAccum += ev.text;
      const transcript = liveInputAccum || ev.text;
      console.error("[live] heard:", JSON.stringify(transcript));
      livePendingUser = transcript;
      sendBar({ type: "voice", state: "transcript", text: transcript, latencyMs: 0, model: `${backend.provider}-live` });
      setTimeout(() => {
        if (liveBackend === backend && !liveUserSpeaking && !running) {
          sendVoiceEvent("listening");
          setState("listening");
        }
      }, 900).unref?.();
      break;
    }
    case "interrupted":
      // The server discarded the model's in-progress turn; do not finalize it.
      liveAgentText = "";
      console.error("[live] interrupted");
      break;
    case "agent_text":
      if (ev.text) liveAgentText += ev.text;
      if (ev.final) {
        const text = liveAgentText.trim();
        liveAgentText = "";
        console.error("[live] agent reply:", JSON.stringify(text));
        if (text) {
          const verdict = verifyDoneClaim(liveDoneClaimInput(text));
          if (verdict.allowed) {
            rememberLive("agent", text);
            sendBar({ type: "done", summary: text });
            if (verdict.warning) {
              sendBar({ type: "notice", message: verdict.warning });
              deliverLiveNote(verdict.warning);
            }
          } else {
            console.error("[live] agent reply refused (unverified):", JSON.stringify(text.slice(0, 120)));
            sendBar({ type: "notice", message: verdict.result });
            deliverLiveNote(verdict.result);
          }
        }
      }
      break;
    case "tool_call":
      void handleLiveCalls(backend, ev.calls);
      break;
    case "tool_cancel":
      console.error("[live] tool cancel:", JSON.stringify(ev.ids));
      if (liveActiveCallId && ev.ids.includes(liveActiveCallId)) liveActionAbort?.abort();
      if (liveDelegateCallId && ev.ids.includes(liveDelegateCallId)) {
        liveDelegateAbort?.abort();
        liveDelegateSession?.stop();
      }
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
      liveReady = false;
      if (liveStableTimer) {
        clearTimeout(liveStableTimer);
        liveStableTimer = null;
      }
      liveActionAbort?.abort();
      liveActionAbort = null;
      liveBackend = null;
      try {
        backend.close();
      } catch {
        /* ignore */
      }
      if (!wasPaused && !quitting) {
        if (liveRestartTimer) clearTimeout(liveRestartTimer);
        // Keep the portal session, capture, executor and microphone alive and
        // replace only the live socket: reconnecting costs one handshake
        // instead of a full screen-share and capture restart.
        const canReuseScreen = Boolean(
          cfg.liveConfigured && liveBus && liveExecutor && liveAbort && !liveAbort.signal.aborted,
        );
        if (canReuseScreen) {
          const attempt = liveReconnectAttempts;
          const delay = Math.min(8000, Math.round(350 * Math.pow(2, Math.min(attempt, 5))));
          liveRestartTimer = setTimeout(() => {
            liveRestartTimer = null;
            if (voicePaused || quitting || liveBackend) return;
            void reconnectLiveBackend(attempt);
          }, delay);
        } else {
          cleanupLive();
          liveRestartTimer = setTimeout(() => {
            liveRestartTimer = null;
            if (voicePaused || quitting) return;
            if (cfg.liveConfigured) void startLiveSession();
            else if (cfg.voiceConfigured) startListening();
          }, 800);
          if (cfg.voiceConfigured && !voiceListener) startListening();
        }
        liveRestartTimer.unref?.();
      }
      break;
    }
  }
}

interface GrayThumb {
  data: Uint8Array;
  width: number;
  height: number;
}

const thumbCache = new WeakMap<Buffer, GrayThumb | null>();

/** Downscaled grayscale thumbnail of a JPEG frame for pixel-level change checks. */
function grayThumb(jpeg: Buffer, width = 160): GrayThumb | null {
  if (width === 160) {
    const hit = thumbCache.get(jpeg);
    if (hit !== undefined) return hit;
  }
  const result = computeGrayThumb(jpeg, width);
  if (width === 160) thumbCache.set(jpeg, result);
  return result;
}

function computeGrayThumb(jpeg: Buffer, width: number): GrayThumb | null {
  try {
    const img = nativeImage.createFromBuffer(jpeg);
    if (img.isEmpty()) return null;
    const size = img.getSize();
    if (!size.width || !size.height) return null;
    const height = Math.max(1, Math.round((size.height * width) / size.width));
    const bmp = img.resize({ width, height, quality: "good" }).toBitmap();
    const pixels = width * height;
    if (bmp.length < pixels * 4) return null;
    const gray = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i += 1) {
      const o = i * 4;
      gray[i] = Math.round(0.114 * bmp[o] + 0.587 * bmp[o + 1] + 0.299 * bmp[o + 2]);
    }
    return { data: gray, width, height };
  } catch {
    return null;
  }
}

function thumbChanged(prev: GrayThumb | null, next: GrayThumb | null): boolean {
  if (!prev || !next) return true;
  if (prev.width !== next.width || prev.height !== next.height) return true;
  return diffGray(prev.data, next.data, prev.width, prev.height).changed;
}

/** Downscale a protected frame for the local live backend; cloud providers keep full frames. */
function prepareLiveFrameForBackend(backend: LiveBackend, jpeg: Buffer, dims?: { width: number; height: number }): Buffer {
  if (backend.provider !== "local" || cfg.modelImageMaxEdge <= 0) return jpeg;
  const latest = liveBus?.latest();
  const frame: Frame = {
    id: latest?.id ?? 0,
    jpeg,
    width: dims?.width ?? latest?.width ?? cfg.captureWidth,
    height: dims?.height ?? latest?.height ?? cfg.captureHeight,
    capturedAt: latest?.capturedAt ?? Date.now(),
  };
  return prepareFrameForModel(frame).jpeg;
}

/** Redact, send a frame, and remember it as the newest view the model has seen. */
async function sendLiveFrame(backend: LiveBackend, frame: Frame): Promise<void> {
  if (liveBackend !== backend) return;
  const safe = await protectFrameForModel(frame.jpeg, { width: frame.width, height: frame.height });
  if (!safe || liveBackend !== backend) return;
  liveLastFrameSentAt = Date.now();
  // Keep thumbnails on the raw source frame: stale checks compare this with
  // raw frames from the bus, never with a downscaled copy.
  const thumb = grayThumb(frame.jpeg);
  if (thumb) liveModelFrameThumb = thumb;
  backend.sendFrame(prepareLiveFrameForBackend(backend, safe, { width: frame.width, height: frame.height }));
}

async function liveFrameLoop(bus: LiveFrameSource, backend: LiveBackend, signal: AbortSignal): Promise<void> {
  let lastId = bus.latest()?.id ?? 0;
  const maxFps = Math.max(0.1, backend.maxFps || 1);
  const idleGap = Math.max(1000 / maxFps, LIVE_IDLE_FRAME_GAP_MS);
  while (!signal.aborted && liveBackend === backend) {
    const f = await bus.waitForNext(lastId, 500);
    if (signal.aborted || liveBackend !== backend) break;
    if (f) lastId = Math.max(lastId, f.id);
    // Re-evaluate after every wait: the activity window, keepalive timer and
    // newest pixels can all change while the loop is sleeping.
    for (;;) {
      if (signal.aborted || liveBackend !== backend) break;
      const latest = bus.latest();
      if (!latest) break;
      const thumb = grayThumb(latest.jpeg);
      const changed = liveReady ? thumbChanged(liveModelFrameThumb, thumb) : false;
      const now = Date.now();
      const active =
        liveUserSpeaking ||
        now - liveLastActionAt < LIVE_ACTIVE_WINDOW_MS ||
        liveDelegateRunning ||
        Boolean(liveDelegateSession);
      const decision = decideFrameGate({
        changed,
        ready: liveReady,
        now,
        lastSentAt: liveLastFrameSentAt,
        active,
        maxFps,
        idleGapMs: idleGap,
        keepaliveMs: 60_000,
      });
      if (decision.action === "send" || decision.action === "keepalive") {
        lastId = Math.max(lastId, latest.id);
        await sendLiveFrame(backend, latest);
        break;
      }
      if (decision.action === "wait") {
        // Sleep in short slices so speech/action activity shortens the wait.
        await abortableLiveWait(Math.min(Math.max(1, decision.waitMs), 200), signal);
        continue;
      }
      break;
    }
  }
}

/**
 * Wait for a real pixel change after an action, let the screen settle, then
 * return the newest frame. Comparing JPEG bytes counted the moved cursor
 * overlay as a change and returned the pre-action screen; comparing pixels
 * ignores that and waits for the app to actually react (Freefall's settle).
 */
async function waitForSettledFrame(
  before: Buffer | undefined,
  backend: LiveBackend,
  opts: { minMs: number; settleMs: number; timeoutMs: number },
  signal?: AbortSignal,
): Promise<{ frame: Buffer | undefined; changed: boolean }> {
  const started = Date.now();
  const deadline = started + opts.timeoutMs;
  const beforeThumb = before ? grayThumb(before) : null;
  const stopped = () => Boolean(signal?.aborted) || liveBackend !== backend;
  while (Date.now() < started + opts.minMs && !stopped()) {
    await abortableLiveWait(40, signal ?? new AbortController().signal);
  }
  let latest = liveBus?.latest()?.jpeg;
  if (stopped()) return { frame: latest, changed: false };
  if (!before || !beforeThumb) {
    return { frame: latest, changed: Boolean(latest && before && !latest.equals(before)) };
  }
  let seen = latest;
  let seenThumb = latest ? grayThumb(latest) : null;
  const isChanged = () => Boolean(seenThumb && thumbChanged(beforeThumb, seenThumb));
  // Wait until the screen has been visually quiet for settleMs, not just
  // changed once: a window that is still loading or animating would otherwise
  // hand the model a mid-transition frame to click on.
  let prevThumb = beforeThumb;
  let lastChangeAt = Date.now();
  while (Date.now() < deadline && !stopped()) {
    latest = liveBus?.latest()?.jpeg;
    if (latest !== seen) {
      seen = latest;
      const nextThumb = latest ? grayThumb(latest) : null;
      if (nextThumb && prevThumb && thumbChanged(prevThumb, nextThumb)) lastChangeAt = Date.now();
      seenThumb = nextThumb;
      if (nextThumb) prevThumb = nextThumb;
    }
    if (isChanged() && Date.now() - lastChangeAt >= opts.settleMs) break;
    await abortableLiveWait(40, signal ?? new AbortController().signal);
  }
  return { frame: latest, changed: isChanged() };
}

function cleanupLive(): void {
  stopLiveLocalLane();
  liveReady = false;
  liveUserSpeaking = false;
  liveActionAbort?.abort();
  liveActionAbort = null;
  liveActiveCallId = null;
  if (liveStableTimer) {
    clearTimeout(liveStableTimer);
    liveStableTimer = null;
  }
  const backend = liveBackend;
  liveBackend = null;
  try {
    backend?.close();
  } catch {
    /* ignore */
  }
  const mic = liveMic;
  liveMic = null;
  liveMicToken = null;
  mic?.stop();
  liveAudioGate = null;
  if (liveRestartTimer) {
    clearTimeout(liveRestartTimer);
    liveRestartTimer = null;
  }
  const aec = liveAec;
  liveAec = null;
  if (aec) liveAecCleanup = aec.cleanup().catch(() => {});
  const native = liveNativeFrames;
  liveNativeFrames = null;
  native?.stop();
  const cap = liveCapture;
  liveCapture = null;
  if (cap) void cap.stop().catch(() => {});
  const portal = livePortal;
  livePortal = null;
  if (portal) void portal.close().catch(() => {});
  const abort = liveAbort;
  liveAbort = null;
  try {
    abort?.abort();
  } catch {
    /* ignore */
  }
  liveExecutor = null;
  liveBus = null;
  liveResumeHandle = null;
  liveAgentText = "";
  liveDelegateAbort?.abort();
  liveDelegateAbort = null;
  try {
    liveDelegateSession?.stop();
  } catch {
    /* ignore */
  }
  liveDelegateSession = null;
  liveDelegateRunning = false;
  liveDelegateTask = "";
  liveDelegateCallId = null;
  liveActLockOwner = null;
  liveAnsweredCalls.clear();
  liveInFlightCalls.clear();
  livePendingNotes.length = 0;
  liveInputAccum = "";
  livePendingUser = "";
  liveLastActKey = "";
  liveActRepeats = 0;
  liveLastActThumb = null;
  liveLastActionBeforeThumb = null;
  liveLastActionBeforeJpeg = null;
  liveModelFrameThumb = null;
  liveLastMutating = null;
  ocrWordsCache = null;
  liveLastFrameSentAt = 0;
  liveLastActionAt = 0;
  liveLastToolResultAt = 0;
  liveSpeechEndedAt = 0;
  liveReconnectAttempts = 0;
  liveResumeHandle = null;
  setKillSwitchShortcut(false);
  liveInputInterrupt = null;
  liveInputArbiter.endAgentInput();
  liveActingDepth = 0;
  liveInputArbiterDepth = 0;
  lastUserKey = "";
  lastUserKeyAt = 0;
  killSwitchState = { armedAt: null };
  if (process.platform !== "linux") sendBar({ type: "live-mic", active: false });
  sendOverlay({ type: "agent-pointer-hide" });
}

function scheduleLiveRestart(delay: number): void {
  if (liveRestartTimer) clearTimeout(liveRestartTimer);
  liveRestartTimer = setTimeout(() => {
    liveRestartTimer = null;
    if (voicePaused || quitting) return;
    if (liveStarting) {
      scheduleLiveRestart(400);
      return;
    }
    if (liveBackend) return;
    if (cfg.liveConfigured) void startLiveSession();
    else if (cfg.voiceConfigured) startListening();
  }, delay);
  liveRestartTimer.unref?.();
}

function liveBackendOptions() {
  return {
    apiKey: liveApiKey(),
    model: liveModelName(),
    prompt: LIVE_PROMPT + liveHistoryPrompt(),
    tools: LIVE_TOOLS,
    baseURL: cfg.localLiveUrl,
    resumeHandle: liveResumeHandle || undefined,
    onResumeHandle: (handle: string) => {
      liveResumeHandle = handle;
    },
  };
}

/**
 * Replace only the realtime socket while the portal session, capture,
 * executor and microphone stay open. Falls back to a full restart if the
 * provider keeps refusing the connection.
 */
async function reconnectLiveBackend(attempt: number): Promise<void> {
  if (voicePaused || quitting || liveStarting || liveBackend) return;
  const bus = liveBus;
  const abort = liveAbort;
  if (!bus || !abort || abort.signal.aborted || cfg.liveProvider === "none") return;
  liveStarting = true;
  liveReconnectAttempts = attempt + 1;
  let backend: LiveBackend | null = null;
  try {
    console.error("[live] reconnecting", cfg.liveProvider, liveModelName(), liveResumeHandle ? "(resume)" : "(fresh)");
    const active = createLiveBackend(cfg.liveProvider, liveBackendOptions());
    backend = active;
    liveBackend = active;
    active.onEvent((ev) => handleLiveEvent(ev, active));
    void liveFrameLoop(bus, active, abort.signal);
    await Promise.race([
      active.ready,
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error("Live reconnect timed out")), 12_000)),
    ]);
    if (abort.signal.aborted || voicePaused || liveBackend !== active) return;
    liveReady = true;
    setState("listening");
    sendOverlay({ type: "status", state: "listening" });
    sendVoiceEvent("listening", { model: `${active.provider}:${active.model}` });
    flushLiveNotes(active);
    if (bus.latest()) void sendLiveFrame(active, bus.latest()!);
    console.error("[live] reconnected", active.provider, active.model);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[live] reconnect failed:", message);
    if (liveBackend === backend) liveBackend = null;
    try {
      backend?.close();
    } catch {
      /* ignore */
    }
    // A stale resumption handle must never block the next attempt.
    if (liveResumeHandle) liveResumeHandle = null;
    liveReady = false;
    if (!voicePaused && !quitting) {
      if (liveRestartTimer) clearTimeout(liveRestartTimer);
      if (attempt < 3 && liveBus && liveExecutor && liveAbort && !liveAbort.signal.aborted) {
        liveRestartTimer = setTimeout(() => {
          liveRestartTimer = null;
          if (voicePaused || quitting || liveBackend) return;
          void reconnectLiveBackend(attempt + 1);
        }, Math.min(8000, 500 * Math.pow(2, attempt)));
      } else {
        cleanupLive();
        liveRestartTimer = setTimeout(() => {
          liveRestartTimer = null;
          if (voicePaused || quitting) return;
          if (cfg.liveConfigured) void startLiveSession();
          else if (cfg.voiceConfigured) startListening();
        }, 1200);
        if (cfg.voiceConfigured && !voiceListener) startListening();
      }
      liveRestartTimer.unref?.();
    }
  } finally {
    liveStarting = false;
  }
}

async function startLiveSession(): Promise<void> {
  if (!cfg.liveConfigured || voicePaused || quitting) return;
  if (liveBackend || liveStarting) return;
  liveStarting = true;
  void checkChromeAccessibility();
  const abort = new AbortController();
  liveAbort = abort;
  liveReady = false;
  console.error("[live] starting", cfg.liveProvider, liveModelName());
  // Kick off echo-cancel setup in parallel with portal/capture startup so the
  // microphone is not delayed behind serial pactl calls.
  await liveAecCleanup;
  if (voicePaused || quitting || !cfg.liveConfigured) {
    liveStarting = false;
    return;
  }
  const aecPromise: Promise<EchoCancelSource | null> =
    process.platform === "linux" && cfg.voiceInput === "default" && cfg.liveProvider !== "local"
      ? createEchoCancelSource().catch(() => null)
      : Promise.resolve(null);
  let captureExited = false;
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
        onFrame: (() => {
          const dir = (process.env.OPENDIVE_RECORD_DIR || "").trim();
          if (!dir) return undefined;
          try {
            fs.mkdirSync(dir, { recursive: true });
          } catch {
            return undefined;
          }
          const t0 = Date.now();
          let n = 0;
          return (jpeg: Buffer) => {
            const ts = Date.now() - t0;
            n += 1;
            void fs.promises
              .writeFile(path.join(dir, `${String(n).padStart(5, "0")}_${ts}.jpg`), jpeg)
              .catch(() => {});
          };
        })(),
        onExit: (code, tail) => {
          // The capture process died: the agent would otherwise reason from a
          // frozen screen forever. Surface it and restart the live session.
          if (liveCapture !== capture || voicePaused || quitting) return;
          console.error(`[live] capture exited (${code ?? "?"}): ${tail.slice(-160)}`);
          sendBar({ type: "error", message: "Screen capture stopped; restarting live session." });
          captureExited = true;
          if (liveStarting) {
            // Startup is still waiting for the first frame: abort that wait so
            // catch can restart instead of blocking until the 12 s timeout.
            abort.abort();
            return;
          }
          cleanupLive();
          scheduleLiveRestart(800);
        },
      });
      liveCapture = capture;
      capture.start();
      const first = await Promise.race([
        frameBus.waitForNext(null, 12_000),
        new Promise<never>((_, reject) => {
          const onAbort = () => reject(new Error("live start aborted"));
          if (abort.signal.aborted) onAbort();
          else abort.signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
      if (!first) throw new Error(`No screen frame captured. GStreamer: ${capture.stats().stderrTail.slice(-200) || "no output"}`);
      console.error(`[live] frame ${first.width}x${first.height} (desktop ${logicalWidth}x${logicalHeight}, jpeg ${first.jpeg.length} bytes)`);
      if (abort.signal.aborted || voicePaused) return;
      // Shorter cursor glide and hold for live: the visible cursor still
      // travels, but a click lands sooner. Every real step is mirrored on the
      // overlay by onPointer.
      liveExecutor = new PortalExecutor(portal, {
        logicalWidth,
        logicalHeight,
        moveSteps: 3,
        moveStepMs: 5,
        clickHoldMs: 20,
        onPointer: (x, y, info) => sendPortalPointer(portal, logicalWidth, logicalHeight, x, y, info),
      });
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
    const backend = createLiveBackend(cfg.liveProvider, liveBackendOptions());
    liveBackend = backend;
    backend.onEvent((ev) => handleLiveEvent(ev, backend));
    if (process.platform === "linux" && cfg.liveProvider !== "local") {
      // Pair the default mic with the speaker using echo cancellation so video
      // or music playing on the laptop is subtracted before it reaches the
      // model. Explicit inputs (for example tts_sink.monitor) are left alone.
      // The local live provider gets its text from the local Whisper lane and
      // does not open a second continuous cloud-audio mic stream.
      let micInput = cfg.voiceInput;
      if (micInput === "default" && !liveAec) {
        const aec = await aecPromise;
        if (aec && !voicePaused && !abort.signal.aborted) {
          liveAec = aec;
          micInput = aec.name;
          console.error("[live] echo cancel source", aec.name);
        } else if (aec) {
          void aec.cleanup();
        }
      } else if (liveAec) {
        micInput = liveAec.name;
      }
      if (!liveAudioGate) liveAudioGate = new LiveAudioGate();
      const micToken = {};
      liveMicToken = micToken;
      const mic = new RawMicStream({
        input: micInput,
        onPcm: (pcm) => {
          // Always route to the current backend so a socket-only reconnect
          // keeps using the same microphone stream.
          const active = liveBackend;
          if (!active || !liveReady) return;
          // Local speech gate: stream audio around speech only, dropping
          // silence and steady background audio instead of sending it all.
          const gated = liveAudioGate ? liveAudioGate.push(pcm) : pcm;
          if (!gated.length) return;
          const data = active.audioRate === 16000 ? gated : resamplePcm16(gated, 16000, active.audioRate);
          active.sendAudio(data);
        },
        onFatal: (err) => {
          // Identity check, not liveBackend: the mic can die during the socket
          // reconnect gap and after reconnect the stream would be dead.
          if (liveMicToken !== micToken) return;
          console.error("[live] mic failed:", err.message);
          sendBar({ type: "error", message: `Live microphone: ${err.message}` });
          const wasPaused = voicePaused;
          cleanupLive();
          if (!wasPaused && !quitting) scheduleLiveRestart(800);
        },
      });
      liveMic = mic;
      mic.start();
    }
    // Separate capture stream for local commands so the live model audio,
    // echo cancellation and speech gate stay unchanged.
    startLiveLocalLane();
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
    if (liveBus?.latest()) void sendLiveFrame(backend, liveBus.latest()!);
    const testText = (process.env.OPENDIVE_LIVE_TEST_TEXT || "").trim();
    if (testText) {
      setTimeout(() => {
        if (liveBackend === backend) backend.sendText(testText);
      }, 1200);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[live] failed to start:", message);
    const wasCaptureExit = captureExited;
    cleanupLive();
    if (!voicePaused && !quitting) {
      if (wasCaptureExit) {
        // Capture death during the first-frame wait: retry, do not fall back.
        scheduleLiveRestart(800);
      } else {
        sendBar({ type: "error", message: `Live unavailable: ${message}` });
        // Linux can fall back to ffmpeg VAD + local Whisper; Windows/macOS keep
        // the island usable for typed and local commands without a bad mic path.
        if (process.platform === "linux" && cfg.voiceConfigured && !voiceListener) startListening();
      }
    }
  } finally {
    // Early returns (paused/aborted) must not leak a portal, capture or AEC
    // module that was created before the check.
    if (!liveAec) void aecPromise.then((a) => a?.cleanup()).catch(() => {});
    // When capture death aborted startup, catch already cleaned up and
    // scheduled a restart; a second cleanup here would clear that timer.
    if (!captureExited && (voicePaused || abort.signal.aborted)) cleanupLive();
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

function whichBinary(bin: string): string | null {
  if (bin.includes("/")) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return bin;
    } catch {
      return null;
    }
  }
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, bin);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

let codexCache: { at: number; path: string | null; version: string | null } | null = null;

function detectCodex(): CodexAvailability {
  if (!codexCache || Date.now() - codexCache.at > 30_000) {
    const found = whichBinary("codex");
    let version: string | null = null;
    if (found) {
      try {
        const res = spawnSync(found, ["--version"], {
          timeout: 1500,
          encoding: "utf8",
          env: minimalChildEnv(),
        });
        const out = `${res.stdout || ""}${res.stderr || ""}`.trim().split(/\r?\n/)[0] || "";
        version = out ? out.slice(0, 80) : null;
      } catch {
        version = null;
      }
    }
    codexCache = { at: Date.now(), path: found, version };
  }
  return codexAvailability(codexCache.path, codexCache.version);
}

function probeCommand(bin: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: 4000, encoding: "utf8", env: minimalChildEnv() }, (err, stdout, stderr) => {
        resolve({ ok: !err, out: `${stdout || ""}${stderr || ""}`.trim() });
      });
    } catch {
      resolve({ ok: false, out: "" });
    }
  });
}

async function collectOnboardingChecksLive(): Promise<EnvironmentCheck[]> {
  const py = await probeCommand("python3", [
    "-c",
    "import gi; gi.require_version('Atspi', '2.0'); from gi.repository import Atspi",
  ]);
  const gstInspect = whichBinary("gst-inspect-1.0");
  const gstLaunch = whichBinary("gst-launch-1.0");
  let gstreamer = false;
  if (gstInspect && gstLaunch) {
    const probe = await probeCommand(gstInspect, ["pipewiresrc"]);
    gstreamer = probe.ok && /PipeWire|pipewiresrc/i.test(probe.out);
  }
  let portalFact: EnvironmentFacts["portal"] = { available: false };
  if (process.platform === "linux") {
    try {
      const caps = await portalCapabilities();
      portalFact = {
        available: caps.screenCastVersion >= 4 && caps.remoteDesktopVersion >= 1,
        detail: `ScreenCast v${caps.screenCastVersion}, RemoteDesktop v${caps.remoteDesktopVersion}, sources=${caps.availableSourceTypes}, cursors=${caps.availableCursorModes}`,
      };
    } catch (err) {
      portalFact = { available: false, detail: scrubForLog(err instanceof Error ? err.message : String(err)) };
    }
  } else {
    portalFact = { available: false, detail: `Linux GNOME portal not used on ${process.platform}; macOS and Windows use the experimental Electron path.` };
  }
  const chrome = await checkChromeAccessibility();
  const facts: EnvironmentFacts = {
    platform: process.platform,
    pythonAtspi: py.ok,
    gstreamer,
    ffmpeg: Boolean(whichBinary("ffmpeg")),
    whisper: Boolean(cfg.whisperServerBin && cfg.whisperModel),
    tesseract: Boolean(whichBinary("tesseract")),
    portal: portalFact,
    chrome: {
      running: chrome.running,
      exposed: chrome.exposed,
      helperAvailable: chrome.helperAvailable,
      warning: chrome.warning,
    },
  };
  const checks = collectOnboardingChecks(facts);
  const managers: PackageManager[] = [];
  const managerBins: Array<[PackageManager, string]> = [
    ["apt", "apt-get"],
    ["dnf", "dnf"],
    ["pacman", "pacman"],
    ["zypper", "zypper"],
    ["apk", "apk"],
    ["brew", "brew"],
    ["winget", "winget"],
    ["choco", "choco"],
    ["scoop", "scoop"],
  ];
  for (const [manager, bin] of managerBins) {
    if (whichBinary(bin)) managers.push(manager);
  }
  let osRelease = "";
  try {
    if (process.platform === "linux") osRelease = fs.readFileSync("/etc/os-release", "utf8");
  } catch {
    /* ignore missing os-release */
  }
  const ctx = createInstallContext(
    process.platform,
    osRelease,
    managers,
    Boolean(whichBinary("pkexec")),
    Boolean(process.env.APPIMAGE || process.env.SNAP),
  );
  return checks.map((check) =>
    check.status === "ok" ? check : { ...check, install: installHintFor(check.id, ctx) },
  );
}

async function refreshOllamaDiscovery(force = false): Promise<OllamaDiscovery> {
  if (!force && ollamaDiscoveryCheckedAt && Date.now() - ollamaDiscoveryCheckedAt < 30_000) return ollamaDiscovery;
  if (ollamaDiscoveryRefresh) return ollamaDiscoveryRefresh;
  ollamaDiscoveryRefresh = detectOllama({ timeoutMs: 350 })
    .then((result) => {
      ollamaDiscovery = result;
      ollamaDiscoveryCheckedAt = Date.now();
      return result;
    })
    .catch(() => ollamaDiscovery)
    .finally(() => {
      ollamaDiscoveryRefresh = null;
    });
  return ollamaDiscoveryRefresh;
}

function settingsPayload(): Record<string, unknown> {
  const storedSettings = readJsonFile(SETTINGS_FILE);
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
    compatibleKeySet: cfg.compatibleApiKey.trim().length > 0,
    actorProvider: cfg.provider,
    actorConfigured: cfg.actorConfigured,
    actorBaseURL: cfg.baseURL,
    actorModel: cfg.model,
    presets: PROVIDER_PRESETS,
    codex: detectCodex(),
    keyStorage: keyStorageInfo(activeSafeStorage, keysEncryptedAtRest),
    discovery: {
      ollama: { ...ollamaDiscovery, suggestedModel: pickOllamaModel(ollamaDiscovery.models) },
      envHints: detectEnvProviderHints(process.env),
    },
    firstRunCompleted: storedSettings.firstRunCompleted === true,
    offlineDemo: cfg.offlineDemo,
    controlMode: effectiveControlMode(),
    controlModeInfo: controlModeInfo(effectiveControlMode()),
    controlModes: CONTROL_MODE_INFO,
    controlModeEnvLocked: envForcesControlMode,
    controlModeEnv: envForcesControlMode ? envControlMode : "",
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
    shortcuts: shortcutLabels(),
    chromeAccessibility: { ...chromeAccessibility },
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
    broadcastChromeAccessibility();
    void checkChromeAccessibility();
    if (app.isPackaged && updateState.status === "idle") void checkForUpdates(true);
  });
  settingsWin.on("closed", () => {
    settingsWin = null;
  });
  void settingsWin.loadFile(path.join(__dirname, "renderer", "settings.html"));
}

function createOnboardingWindow(section?: string): void {
  if (onboardingWin && !onboardingWin.isDestroyed()) {
    onboardingWin.show();
    onboardingWin.focus();
    return;
  }
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = 600;
  const height = Math.min(820, Math.max(660, area.height - 70));
  onboardingWin = new BrowserWindow({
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
    title: "Opendive Setup",
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  onboardingWin.setAlwaysOnTop(true, "floating");
  onboardingWin.once("ready-to-show", () => {
    onboardingWin?.show();
    onboardingWin?.focus();
    broadcastChromeAccessibility();
  });
  onboardingWin.on("closed", () => {
    onboardingWin = null;
  });
  const query = section === "checks" ? { section: "checks" } : undefined;
  void onboardingWin.loadFile(path.join(__dirname, "renderer", "onboarding.html"), query ? { query } : undefined);
}

function liveWindowContents(windows: Array<BrowserWindow | null>): Electron.WebContents[] {
  return windows
    .filter((win): win is BrowserWindow => Boolean(win && !win.isDestroyed()))
    .map((win) => win.webContents);
}

function isSettingsSender(evt: unknown): boolean {
  const sender = (evt as { sender?: unknown } | null | undefined)?.sender;
  return isTrustedSender(sender, liveWindowContents([settingsWin]));
}

function isSettingsOrOnboardingSender(evt: unknown): boolean {
  const sender = (evt as { sender?: unknown } | null | undefined)?.sender;
  return isTrustedSender(sender, liveWindowContents([settingsWin, onboardingWin]));
}

function isSettingsOnboardingOrBarSender(evt: unknown): boolean {
  const sender = (evt as { sender?: unknown } | null | undefined)?.sender;
  return isTrustedSender(sender, liveWindowContents([settingsWin, onboardingWin, bar]));
}

function registerIpc(): void {
  loadLiveHistory();
  registerThemeIpc({
    get: () => cfg.theme,
    canSave: isSettingsSender,
    save: (patch) => {
      cfg.theme = { ...cfg.theme, ...patch };
      writeJsonFile(SETTINGS_FILE, { ...readJsonFile(SETTINGS_FILE), ...patch });
      if (tray && APP_ICON) tray.setImage(trayIcon(APP_ICON, cfg.theme));
      return cfg.theme;
    },
  });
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
      cfg.voiceAsrProvider === "gigaam"
        ? "GigaAM v4 local"
        : cfg.voiceAsrProvider === "whisper"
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
            : cfg.liveProvider === "local"
              ? `Local live (${cfg.localLiveModel})`
              : "off",
    controlMode: effectiveControlMode(),
    controlModeInfo: controlModeInfo(effectiveControlMode()),
    controlModeEnvLocked: envForcesControlMode,
    alwaysListen: cfg.alwaysListen,
    virtualDefault: cfg.virtual,
    capture: { width: cfg.captureWidth, height: cfg.captureHeight, fps: cfg.captureFps },
    shortcuts: shortcutLabels(),
    chromeAccessibility: { ...chromeAccessibility },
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
    // Same local speech gate as the Linux mic path (renderer mic parity).
    if (!liveAudioGate) liveAudioGate = new LiveAudioGate();
    const gated = liveAudioGate.push(raw);
    if (!gated.length) return;
    const data = backend.audioRate === 16000 ? gated : resamplePcm16(gated, 16000, backend.audioRate);
    backend.sendAudio(data);
  });

  ipcMain.on("opendive:audio-error", (_evt, message: string) => {
    console.error("[live] renderer mic:", message);
    sendBar({ type: "error", message: `Microphone: ${message}` });
  });

  ipcMain.handle("opendive:settings-open", () => {
    void refreshOllamaDiscovery();
    createSettingsWindow();
    return true;
  });

  ipcMain.handle("opendive:onboarding", async (evt) => {
    if (!isSettingsOrOnboardingSender(evt)) return { error: "Untrusted sender." };
    await refreshOllamaDiscovery();
    const checks = await collectOnboardingChecksLive();
    return {
      version: appVersion(),
      presets: PROVIDER_PRESETS,
      codex: detectCodex(),
      checks,
      summary: summarizeOnboardingChecks(checks),
      offlineSamples: OFFLINE_DEMO_SAMPLES,
      settings: settingsPayload(),
    };
  });

  ipcMain.handle("opendive:onboarding-checks", async (evt) => {
    if (!isSettingsOnboardingOrBarSender(evt)) {
      return { error: "Untrusted sender.", checks: [], summary: null, codex: null, chromeAccessibility: { ...chromeAccessibility } };
    }
    const checks = await collectOnboardingChecksLive();
    return {
      checks,
      summary: summarizeOnboardingChecks(checks),
      codex: detectCodex(),
      chromeAccessibility: { ...chromeAccessibility },
    };
  });

  ipcMain.handle("opendive:onboarding-open", (_evt, section: unknown) => {
    createOnboardingWindow(typeof section === "string" ? section : undefined);
    return true;
  });

  const KEY_FIELD_MAP: Record<string, { cfgField: keyof typeof cfg; label: string }> = {
    geminiApiKey: { cfgField: "geminiApiKey", label: "Gemini" },
    openaiApiKey: { cfgField: "openaiApiKey", label: "OpenAI" },
    openrouterApiKey: { cfgField: "openrouterApiKey", label: "OpenRouter" },
    compatibleApiKey: { cfgField: "compatibleApiKey", label: "Custom gateway" },
    deepseekApiKey: { cfgField: "deepseekApiKey", label: "DeepSeek" },
  };

  ipcMain.handle("opendive:key-reveal", (evt, field: unknown) => {
    if (!isSettingsSender(evt)) return { ok: false, error: "Untrusted sender." };
    if (typeof field !== "string" || !KEY_FIELD_MAP[field]) return { ok: false, error: "Unknown key field." };
    const stored = readStoredKeys();
    const raw = (stored as Record<string, unknown>)[field];
    const value = typeof raw === "string" && raw.trim() ? raw.trim() : String((cfg as unknown as Record<string, unknown>)[field] ?? "").trim();
    if (!value) return { ok: false, error: "No key is saved." };
    return { ok: true, key: value };
  });

  ipcMain.handle("opendive:key-clear", async (evt, field: unknown) => {
    if (!isSettingsSender(evt)) return { ok: false, error: "Untrusted sender." };
    if (typeof field !== "string" || !KEY_FIELD_MAP[field]) return { ok: false, error: "Unknown key field." };
    const meta = KEY_FIELD_MAP[field];
    const answer = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Cancel", "Remove key"],
      defaultId: 0,
      cancelId: 0,
      title: "Remove saved key",
      message: `Remove the saved ${meta.label} API key?`,
      detail: "The key will be deleted from this device. You can add a new key later.",
    });
    if (answer.response !== 1) return { ok: false, cancelled: true };
    const stored = readStoredKeys();
    delete (stored as Record<string, unknown>)[field];
    saveStoredKeys(stored);
    (cfg as unknown as Record<string, unknown>)[meta.cfgField] = "";
    const nextLive = resolveLiveProvider(liveProviderPreference);
    const providerChanged = nextLive !== cfg.liveProvider;
    cfg.liveProvider = nextLive;
    cfg.liveConfigured = nextLive !== "none";
    refreshDerivedConfig();
    deciderInstance = null;
    if (providerChanged && !voicePaused) {
      cleanupLive();
      const listener = voiceListener;
      voiceListener = null;
      listener?.stop();
      if (cfg.liveConfigured) void startLiveSession();
      else if (cfg.voiceConfigured) startListening();
    }
    sendBar({ type: "appearance", glassLevel: cfg.glassLevel });
    return { ok: true, settings: settingsPayload() };
  });

  ipcMain.handle("opendive:clipboard-write", (evt, text: unknown) => {
    if (!isSettingsOnboardingOrBarSender(evt)) return false;
    if (typeof text === "string") clipboard.writeText(text.slice(0, 4000));
    return true;
  });

  ipcMain.handle("opendive:install-dependency", async (evt, id: unknown) => {
    if (!isSettingsOrOnboardingSender(evt)) return { ok: false, error: "Untrusted sender." };
    if (typeof id !== "string") return { ok: false, error: "Unknown dependency." };
    const managers: PackageManager[] = [];
    const managerBins: Array<[PackageManager, string]> = [
      ["apt", "apt-get"],
      ["dnf", "dnf"],
      ["pacman", "pacman"],
      ["zypper", "zypper"],
      ["apk", "apk"],
      ["brew", "brew"],
      ["winget", "winget"],
      ["choco", "choco"],
      ["scoop", "scoop"],
    ];
    for (const [manager, bin] of managerBins) {
      if (whichBinary(bin)) managers.push(manager);
    }
    let osRelease = "";
    try {
      if (process.platform === "linux") osRelease = fs.readFileSync("/etc/os-release", "utf8");
    } catch {
      /* ignore */
    }
    const ctx = createInstallContext(
      process.platform,
      osRelease,
      managers,
      Boolean(whichBinary("pkexec")),
      Boolean(process.env.APPIMAGE || process.env.SNAP),
    );
    const hint = installHintFor(id, ctx);
    if (!hint) return { ok: false, error: "No system package manager was detected for this dependency." };
    if (!hint.canAutoInstall) {
      return { ok: false, error: `Automatic install needs a desktop authorization prompt. Copy and run: ${hint.command}`, command: hint.command };
    }
    const command = hint.elevated ? "pkexec" : "sh";
    const args = hint.elevated ? ["sh", "-c", hint.autoCommand] : ["-c", hint.autoCommand];
    console.error(`[install] ${id} via ${command}`);
    const result = await new Promise<{ ok: boolean; output?: string; error?: string }>((resolve) => {
      execFile(
        command,
        args,
        { timeout: 300_000, maxBuffer: 1024 * 1024, env: minimalChildEnv(process.env) },
        (err, stdout, stderr) => {
          const tail = `${stdout || ""}\n${stderr || ""}`.trim().slice(-600);
          if (err) {
            const code = (err as NodeJS.ErrnoException).code;
            const message =
              Number(code) === 126 || Number(code) === 127
                ? "Installation was cancelled or authorization failed."
                : scrubForLog(err.message);
            resolve({ ok: false, error: `${message}${tail ? `: ${tail}` : ""}` });
            return;
          }
          resolve({ ok: true, output: tail });
        },
      );
    });
    if (result.ok) {
      resetTesseractCache();
      const checks = await collectOnboardingChecksLive();
      return { ...result, checks, summary: summarizeOnboardingChecks(checks) };
    }
    return result;
  });

  ipcMain.on("opendive:onboarding-close", () => {
    if (onboardingWin && !onboardingWin.isDestroyed()) onboardingWin.close();
  });

  ipcMain.handle("opendive:settings", async () => {
    await refreshOllamaDiscovery();
    return settingsPayload();
  });

  ipcMain.handle("opendive:chrome-enable-accessibility", () => enableChromeAccessibility());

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

  ipcMain.handle("opendive:save-settings", async (_evt, patchRaw: Record<string, unknown>) => {
    if (!patchRaw || typeof patchRaw !== "object") return { ok: false, error: "invalid settings" };
    let patch: Record<string, unknown> = { ...patchRaw };
    const settings = readJsonFile(SETTINGS_FILE);
    const keys = readStoredKeys();
    let keysChanged = false;

    if (typeof patch.preset === "string") {
      const presetId = patch.preset.trim();
      const hasExistingKey =
        presetId === "gemini"
          ? cfg.geminiApiKey.trim().length > 0
          : presetId === "openai"
            ? cfg.openaiApiKey.trim().length > 0
            : presetId === "openrouter"
              ? cfg.openrouterApiKey.trim().length > 0
              : cfg.compatibleApiKey.trim().length > 0;
      const validatedPreset = validatePresetInput(
        presetId,
        {
          apiKey: typeof patch.apiKey === "string" ? patch.apiKey : "",
          baseURL: typeof patch.baseURL === "string" ? patch.baseURL : typeof patch.actorBaseURL === "string" ? patch.actorBaseURL : "",
          model: typeof patch.model === "string" ? patch.model : typeof patch.actorModel === "string" ? patch.actorModel : "",
          hasExistingKey,
        },
        detectCodex().path,
      );
      if (!validatedPreset.ok || !validatedPreset.patch) {
        return { ok: false, error: validatedPreset.error || "Invalid provider preset" };
      }
      patch = { ...patch, ...validatedPreset.patch };
    }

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
      ["compatibleApiKey", "compatibleApiKey"],
    ];
    for (const [field, cfgField] of keyFields) {
      const value = patch[field];
      if (typeof value === "string" && value.trim()) {
        const checked = validateApiKey(value);
        if (!checked.ok) return { ok: false, error: `${checked.error} (${field})` };
        keys[field] = checked.value;
        (cfg as any)[cfgField] = checked.value;
        keysChanged = true;
      }
    }

    const actorProviders = ["deepseek", "nim", "openrouter", "ollama", "compatible", "none"];
    if (typeof patch.actorProvider === "string") {
      const clean = patch.actorProvider.trim().toLowerCase();
      if (!actorProviders.includes(clean)) return { ok: false, error: "Unsupported actor provider." };
      cfg.provider = clean as typeof cfg.provider;
      settings.actorProvider = clean;
    }
    const targetActor = cfg.provider;
    if (typeof patch.actorBaseURL === "string") {
      const requireUrl = targetActor === "ollama" || targetActor === "compatible";
      const checked = validateBaseUrl(patch.actorBaseURL, {
        required: requireUrl,
        loopbackOnly: targetActor === "ollama",
      });
      if (!checked.ok) return { ok: false, error: checked.error };
      if (checked.value) {
        cfg.baseURL = checked.value;
        settings.actorBaseURL = checked.value;
      }
    }
    if (typeof patch.actorModel === "string") {
      const requireModel = targetActor === "ollama" || targetActor === "compatible";
      if (requireModel || patch.actorModel.trim()) {
        const checked = validateModelName(patch.actorModel);
        if (!checked.ok) return { ok: false, error: checked.error };
        cfg.model = checked.value;
        settings.actorModel = checked.value;
      }
    }
    if (targetActor === "ollama") {
      if (!isLoopbackUrl(cfg.baseURL)) {
        cfg.baseURL = OLLAMA_BASE_URL;
        settings.actorBaseURL = OLLAMA_BASE_URL;
      }
      if (!cfg.model) {
        cfg.model = OLLAMA_MODEL;
        settings.actorModel = OLLAMA_MODEL;
      }
    }
    if (targetActor === "compatible") {
      if (!cfg.baseURL) return { ok: false, error: "Base URL is required for a custom OpenAI-compatible gateway." };
      if (!cfg.model) return { ok: false, error: "Model name is required for a custom OpenAI-compatible gateway." };
      if (!isLoopbackUrl(cfg.baseURL) && !cfg.compatibleApiKey.trim()) {
        return { ok: false, error: "API key is required for a non-loopback custom gateway." };
      }
    }

    let providerChanged = false;
    let controlModeChanged = false;
    if (patch.controlMode !== undefined) {
      const mode = normalizeControlMode(patch.controlMode);
      if (!mode) return { ok: false, error: "Unsupported control mode." };
      if (envForcesControlMode) {
        if (mode !== envControlMode) {
          return {
            ok: false,
            error: `Control mode is locked to ${envControlMode} by OPENDIVE_CONTROL_MODE/OPENDIVE_DRY_RUN in the environment.`,
          };
        }
      } else if (mode !== configuredControlMode) {
        configuredControlMode = mode;
        cfg.controlMode = mode;
        settings.controlMode = mode;
        controlModeChanged = true;
      }
    }
    if (typeof patch.liveProvider === "string") {
      if (!["auto", "gemini", "openai", "openrouter", "none"].includes(patch.liveProvider)) {
        return { ok: false, error: "Unsupported live provider." };
      }
      liveProviderPreference = patch.liveProvider;
      settings.liveProvider = patch.liveProvider;
    }
    if (typeof patch.offlineDemo === "boolean") {
      cfg.offlineDemo = patch.offlineDemo;
      settings.offlineDemo = patch.offlineDemo;
    }
    if (typeof patch.firstRunCompleted === "boolean") {
      settings.firstRunCompleted = patch.firstRunCompleted;
    }

    const nextLive = resolveLiveProvider(liveProviderPreference);
    providerChanged = nextLive !== cfg.liveProvider;
    cfg.liveProvider = nextLive;
    cfg.liveConfigured = nextLive !== "none";
    refreshDerivedConfig();
    deciderInstance = null;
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
    if (keysChanged) saveStoredKeys(keys);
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
    if (controlModeChanged) {
      const info = controlModeInfo(effectiveControlMode());
      rememberLive("action", `mode -> ${info.label}`);
      sendBar({ type: "control-mode", mode: info.id, label: info.label, description: info.description });
      sendBar({ type: "notice", message: `Control mode: ${info.label}. ${info.description}` });
      sendOverlay({ type: "status", state: info.id === "drive" ? (liveReady ? "listening" : "idle") : "idle" });
      if (settingsWin && !settingsWin.isDestroyed()) {
        settingsWin.webContents.send("opendive:event", { type: "control-mode", mode: info.id, label: info.label });
      }
    }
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

  ipcMain.on("opendive:bar-interactive", (evt, on: boolean) => {
    if (!bar || bar.isDestroyed() || evt.sender !== bar.webContents) return;
    if (on) {
      bar.setFocusable(true);
      bar.show();
      bar.focus();
    } else {
      setBarFocusable(false);
    }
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
    shutdownAtspiBridge();
    setTimeout(() => app.quit(), 80);
    return true;
  });

  ipcMain.on("opendive:confirm-response", (_evt, id: number, approved: boolean) => {
    resolveConfirm(Number(id), approved === true);
  });

  ipcMain.on("opendive:key", (evt, key: unknown) => {
    const sender = evt.sender;
    if (!isTrustedSender(sender, liveWindowContents([bar, overlay]))) return;
    if (typeof key !== "string" || key.length === 0 || key.length > 32) return;
    handleUserKey(key, "renderer");
  });
}

function setupTray(): void {
  if (tray || !APP_ICON) return;
  try {
    const image = trayIcon(APP_ICON, cfg.theme);
    if (image.isEmpty()) return;
    tray = new Tray(image);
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
    const stopOk = globalShortcut.register(stopAccelerator(), () => {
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

function warmAtspiBridge(): void {
  if (process.platform !== "linux" || !atspiScriptPath()) return;
  const bridge = getAtspiBridge();
  if (!bridge) return;
  void bridge
    .request({ op: "apps", pid: process.pid, wayland: isWaylandEnv() }, { timeoutMs: ATSPI_BRIDGE_TIMEOUT_MS })
    .catch(() => {
      /* warm-up is best effort */
    });
}

app.whenReady().then(() => {
  applyStoredSettings();
  setupUpdater();
  registerIpc();
  createWindows();
  warmAtspiBridge();
  void refreshOllamaDiscovery(true);
  setupTray();
  if (app.isPackaged) setTimeout(() => void checkForUpdates(true), 4500);
  writePidFile();
  if (process.platform === "win32") watchStopRequests(cfg.configDir, () => void stopActive("Stopped from CLI"));
  setState("idle");
  if (shouldShowOnboarding(readJsonFile(SETTINGS_FILE), process.env)) {
    setTimeout(() => {
      if (!quitting) createOnboardingWindow();
    }, 300);
  }
  setTimeout(() => {
    if (cfg.liveConfigured) {
      sendBar({ type: "notice", message: `Live voice + screen: ${cfg.liveProvider}:${liveModelName()}` });
    } else if (!cfg.actorConfigured) {
      sendBar({ type: "notice", message: "No live or actor API key in .env - add GEMINI_API_KEY or OPENAI_API_KEY for live voice + screen, or tick Simulate for a dry run." });
    } else {
      sendBar({
        type: "notice",
        message: `Actor: ${cfg.provider} ${cfg.model}. Add a live key (GEMINI_API_KEY or OPENAI_API_KEY) for continuous live voice + screen.`,
      });
    }
    registerShortcuts();
    void checkChromeAccessibility();
    if (!chromeAccessibilityTimer) {
      chromeAccessibilityTimer = setInterval(() => void checkChromeAccessibility(), 60_000);
      chromeAccessibilityTimer.unref?.();
    }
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
  if (chromeAccessibilityTimer) {
    clearInterval(chromeAccessibilityTimer);
    chromeAccessibilityTimer = null;
  }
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
  shutdownAtspiBridge();
  removePidFile();
});

app.on("will-quit", () => {
  shutdownAtspiBridge();
  globalShortcut.unregisterAll();
  removePidFile();
});

process.on("exit", () => {
  shutdownAtspiBridge();
});

app.on("window-all-closed", () => {
  app.quit();
});
