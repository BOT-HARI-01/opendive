/**
 * Configuration + .env loading. API keys are only read from the environment
 * (or the repo's gitignored .env) and are never logged.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseControlModeEnv, type ControlMode } from "./core/controlMode";
import { themeFromEnv, type Theme } from "./core/theme";

export function findRepoRoot(start: string = __dirname): string {
  let dir = path.resolve(start);
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/** Minimal .env loader: KEY=VALUE lines, '#' comments, optional matching quotes. */
export function loadDotEnv(file: string, override = false): void {
  if (!fs.existsSync(file)) return;
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (override || process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

export type ProviderId = "deepseek" | "nim" | "openrouter" | "ollama" | "compatible" | "none";

export const OPENROUTER_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const OLLAMA_DEFAULT_BASE_URL = "http://127.0.0.1:11434/v1";
export const LOCAL_LIVE_DEFAULT_URL = "http://127.0.0.1:8094/v1";
export const LOCAL_LIVE_DEFAULT_MODEL = "qwen3-vl-4b";

/** Local live servers are loopback-only HTTP OpenAI-compatible endpoints. */
export function normalizeLocalLiveUrl(raw: string): string {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:") return "";
    if (url.username || url.password) return "";
    const host = url.hostname.toLowerCase();
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) return "";
    return trimmed;
  } catch {
    return "";
  }
}

export type LiveProviderId = "gemini" | "openai" | "openrouter" | "local" | "none";

export function selectLiveProvider(
  requested: string,
  available: { gemini: boolean; openrouter: boolean; openai: boolean; local: boolean },
): LiveProviderId {
  const pref = String(requested || "auto").trim().toLowerCase();
  if (pref === "gemini") return available.gemini ? "gemini" : "none";
  if (pref === "openai") return available.openai ? "openai" : "none";
  if (pref === "openrouter") return available.openrouter ? "openrouter" : "none";
  // Local is strictly opt-in: auto never selects it.
  if (pref === "local") return available.local ? "local" : "none";
  if (pref === "none") return "none";
  return available.gemini ? "gemini" : available.openrouter ? "openrouter" : available.openai ? "openai" : "none";
}

export interface AppConfig {
  repoRoot: string;
  configDir: string;
  /** Selected actor provider: explicit OPENDIVE_PROVIDER or auto (DeepSeek first, then NIM). */
  provider: ProviderId;
  providerRequested: string;
  /** Selected actor credentials and endpoint. */
  apiKey: string;
  baseURL: string;
  model: string;
  /** Optional verifier model on NVIDIA NIM. */
  verifierModel: string;
  nvidiaApiKey: string;
  nvidiaBaseURL: string;
  /** Raw DeepSeek key and endpoint, also used for DeepSeek speech-to-text. */
  deepseekApiKey: string;
  deepseekBaseURL: string;
  /** Saved custom gateway key (OPENDIVE_API_KEY equivalent from Settings). */
  compatibleApiKey: string;
  /** Offline local-command demo mode (no model provider required). */
  offlineDemo: boolean;
  /** Voice input via ffmpeg + speech-to-text (DeepSeek ASR fast path, NIM fallback). */
  voiceConfigured: boolean;
  voiceAutoSubmit: boolean;
  /** Effective ASR provider: local whisper server, deepseek, or nim. */
  voiceAsrProvider: "gigaam" | "whisper" | "deepseek" | "nim" | "none";
  voiceAsrModel: string;
  /** Local whisper.cpp server binary/model when installed. */
  whisperServerBin: string;
  whisperModel: string;
  whisperPort: number;
  /** Realtime live voice+screen providers. */
  geminiApiKey: string;
  geminiLiveModel: string;
  openaiApiKey: string;
  openaiRealtimeModel: string;
  openrouterApiKey: string;
  openrouterLiveModel: string;
  /** Opt-in local live provider (loopback llama.cpp OpenAI-compatible server). */
  localLiveUrl: string;
  localLiveModel: string;
  liveProvider: LiveProviderId;
  liveConfigured: boolean;
  /** Keep the microphone listening when the app is open and between tasks. */
  alwaysListen: boolean;
  /** Shared app surface: 0 = solid dark, 100 = strongest liquid glass. */
  glassLevel: number;
  theme: Theme;
  voiceInput: string;
  voiceMaxMs: number;
  voiceSilenceMs: number;
  voiceStartTimeoutMs: number;
  captureFps: number;
  captureWidth: number;
  captureHeight: number;
  jpegQuality: number;
  /** Longest edge sent to the model (0 keeps full resolution) and its JPEG quality. */
  modelImageMaxEdge: number;
  modelImageQuality: number;
  modelImageDetail: "low" | "high" | "auto";
  maxSteps: number;
  settleMs: number;
  /** Wait for the screen to settle after an action instead of a fixed delay. */
  adaptiveSettle: boolean;
  confirm: boolean;
  virtual: boolean;
  saveFrames: boolean;
  deepseekConfigured: boolean;
  nvidiaConfigured: boolean;
  actorConfigured: boolean;
  /** Typed decider backend (default local heuristic; never on the audio hot path). */
  deciderBackend: "local" | "structured" | "jev" | "openrouter-jev";
  deciderTimeoutMs: number;
  typesafeApiKey: string;
  typesafeBaseUrl: string;
  /** Whole-computer control mode; dry-run when OPENDIVE_DRY_RUN is set. */
  controlMode: ControlMode;
  /** Stream command lines from the background planner where supported (default on for DeepSeek). */
  streamPlanner: boolean;
}

function numberEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

function imageDetailEnv(name: string, fallback: "low" | "high" | "auto"): "low" | "high" | "auto" {
  const raw = (process.env[name] || "").trim().toLowerCase();
  if (raw === "low" || raw === "high" || raw === "auto") return raw;
  return fallback;
}

export function whisperServerCandidates(whisperDir: string, repoRoot: string, override: string, platform: NodeJS.Platform): string[] {
  const name = platform === "win32" ? "whisper-server.exe" : "whisper-server";
  return [override, path.join(whisperDir, name), path.join(repoRoot, "whisper", name)].filter(Boolean);
}

export function loadConfig(): AppConfig {
  const repoRoot = findRepoRoot();
  loadDotEnv(path.join(repoRoot, ".env"));
  const configDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "opendive");
  const deepseekKey = (process.env.DEEPSEEK_API_KEY || "").trim();
  const nvidiaKey = (process.env.NVIDIA_API_KEY || "").trim();
  const openrouterKey = (process.env.OPENROUTER_API_KEY || "").trim();
  const genericKey = (process.env.OPENDIVE_API_KEY || "").trim();
  const requested = (process.env.OPENDIVE_PROVIDER || "auto").trim().toLowerCase();

  // Auto prefers DeepSeek Flash when a key is present, otherwise NVIDIA NIM
  // (Nemotron 3 Nano Omni actor). Explicit providers always win.
  let provider: ProviderId;
  if (requested === "deepseek") provider = "deepseek";
  else if (requested === "nim" || requested === "nvidia") provider = "nim";
  else if (requested === "openrouter") provider = "openrouter";
  else if (requested === "ollama") provider = "ollama";
  else if (requested === "compatible" || requested === "custom" || requested === "openai" || requested === "openai-compatible") {
    provider = "compatible";
  } else provider = deepseekKey ? "deepseek" : nvidiaKey ? "nim" : "none";

  const deepseekBaseURL = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").trim();
  const deepseekModel = (process.env.OPENDIVE_MODEL || "deepseek-flash").trim();
  const nimBaseURL = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").trim();
  const nimModel = (process.env.OPENDIVE_NIM_MODEL || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning").trim();
  const explicitBaseURL = (process.env.OPENDIVE_BASE_URL || "").trim().replace(/\/+$/, "");
  const explicitModel = (process.env.OPENDIVE_MODEL || "").trim();
  const openrouterBaseURL = explicitBaseURL || OPENROUTER_DEFAULT_BASE_URL;
  const ollamaBaseURL = explicitBaseURL || OLLAMA_DEFAULT_BASE_URL;
  const compatibleBaseURL = explicitBaseURL;

  let apiKey = "";
  let baseURL = deepseekBaseURL;
  let model = deepseekModel;
  if (provider === "deepseek") {
    apiKey = deepseekKey;
    baseURL = explicitBaseURL || deepseekBaseURL;
    model = deepseekModel;
  } else if (provider === "nim") {
    apiKey = nvidiaKey;
    baseURL = nimBaseURL;
    model = nimModel;
  } else if (provider === "openrouter") {
    apiKey = genericKey || openrouterKey;
    baseURL = openrouterBaseURL;
    model = explicitModel || "deepseek/deepseek-chat";
  } else if (provider === "ollama") {
    // Local Ollama ignores the key, but the OpenAI client requires a non-empty one.
    apiKey = genericKey || "ollama";
    baseURL = ollamaBaseURL;
    model = explicitModel || "qwen2.5vl:7b";
  } else if (provider === "compatible") {
    const loopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(compatibleBaseURL);
    apiKey = genericKey || (loopback ? "not-needed" : "");
    baseURL = compatibleBaseURL;
    model = explicitModel || "gpt-4o-mini";
  }

  // Local whisper.cpp (server keeps the model loaded so clips take ~0.3-0.5 s).
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  const whisperDir = path.join(dataHome, "opendive", "whisper");
  const existsFile = (p: string) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const whisperModelCandidates = [
    process.env.OPENDIVE_WHISPER_MODEL || "",
    // tiny.en transcribes short commands in ~0.45 s on CPU vs ~1.0 s for base.en.
    path.join(whisperDir, "ggml-tiny.en.bin"),
    path.join(whisperDir, "ggml-base.en.bin"),
    path.join(repoRoot, "whisper", "ggml-tiny.en.bin"),
    path.join(repoRoot, "whisper", "ggml-base.en.bin"),
  ].filter(Boolean);
  const whisperServerBin =
    whisperServerCandidates(whisperDir, repoRoot, process.env.OPENDIVE_WHISPER_SERVER || "", process.platform).find(existsFile) || "";
  const whisperModel = whisperServerBin ? whisperModelCandidates.find(existsFile) || "" : "";
  const whisperPort = numberEnv("OPENDIVE_WHISPER_PORT", 8178, 1024, 65535);
  const whisperAvailable = Boolean(whisperServerBin && whisperModel);

  // Realtime live providers. Gemini Live is preferred, then OpenRouter, then
  // OpenAI Realtime. Keys are optional; without one we use the local Whisper +
  // planner loop path.
  const geminiApiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  const openaiApiKey = (process.env.OPENAI_API_KEY || "").trim();
  const openrouterApiKey = openrouterKey;
  const localLiveUrl = normalizeLocalLiveUrl(process.env.OPENDIVE_LOCAL_LIVE_URL || LOCAL_LIVE_DEFAULT_URL);
  const localLiveModel = (process.env.OPENDIVE_LOCAL_LIVE_MODEL || LOCAL_LIVE_DEFAULT_MODEL).trim();
  const liveRequested = (process.env.OPENDIVE_LIVE_PROVIDER || "auto").trim().toLowerCase();
  // Local is strictly opt-in: auto never selects it.
  let liveProvider = selectLiveProvider(liveRequested, {
    gemini: Boolean(geminiApiKey),
    openrouter: Boolean(openrouterApiKey),
    openai: Boolean(openaiApiKey),
    local: Boolean(localLiveUrl && localLiveModel),
  });

  // Speech-to-text selection: auto prefers local Whisper when installed, then
  // DeepSeek ASR, then NVIDIA NIM Omni. OPENDIVE_VOICE_ASR_PROVIDER forces one.
  const asrRequested = (process.env.OPENDIVE_VOICE_ASR_PROVIDER || "auto").trim().toLowerCase();
  const deciderRequested = (process.env.OPENDIVE_DECIDER || "local").trim().toLowerCase();
  let voiceAsrProvider: "gigaam" | "whisper" | "deepseek" | "nim" | "none" = "none";
  if (asrRequested === "gigaam") {
    voiceAsrProvider = "gigaam";
    liveProvider = "none"; // Never route a local-only microphone to a realtime service.
  }
  else if (asrRequested === "whisper" || asrRequested === "local") voiceAsrProvider = whisperAvailable ? "whisper" : "none";
  else if (asrRequested === "deepseek") voiceAsrProvider = deepseekKey ? "deepseek" : "none";
  else if (asrRequested === "nim" || asrRequested === "nvidia") voiceAsrProvider = nvidiaKey ? "nim" : "none";
  else voiceAsrProvider = whisperAvailable ? "whisper" : deepseekKey ? "deepseek" : nvidiaKey ? "nim" : "none";

  return {
    repoRoot,
    configDir,
    provider,
    providerRequested: requested,
    apiKey,
    baseURL,
    model,
    verifierModel: (process.env.NVIDIA_VERIFIER_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b").trim(),
    nvidiaApiKey: nvidiaKey,
    nvidiaBaseURL: nimBaseURL,
    deepseekApiKey: deepseekKey,
    deepseekBaseURL: deepseekBaseURL,
    compatibleApiKey: genericKey,
    voiceConfigured: voiceAsrProvider !== "none",
    voiceAutoSubmit: boolEnv("OPENDIVE_VOICE_AUTOSTART", true),
    voiceAsrProvider,
    voiceAsrModel: (process.env.OPENDIVE_VOICE_ASR_MODEL || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning").trim(),
    whisperServerBin,
    whisperModel,
    whisperPort,
    geminiApiKey,
    geminiLiveModel: (process.env.OPENDIVE_GEMINI_LIVE_MODEL || "gemini-4-live").trim(),
    openaiApiKey,
    openaiRealtimeModel: (process.env.OPENDIVE_OPENAI_REALTIME_MODEL || "gpt-realtime-2.1").trim(),
    openrouterApiKey,
    openrouterLiveModel: (process.env.OPENDIVE_OPENROUTER_LIVE_MODEL || "google/gemini-3.8-live").trim(),
    localLiveUrl,
    localLiveModel,
    liveProvider,
    liveConfigured: liveProvider !== "none",
    offlineDemo: boolEnv("OPENDIVE_OFFLINE_DEMO", false),
    alwaysListen: boolEnv("OPENDIVE_ALWAYS_LISTEN", true),
    glassLevel: numberEnv("OPENDIVE_GLASS_LEVEL", 35, 0, 100),
    theme: themeFromEnv(process.env),
    voiceInput: (process.env.OPENDIVE_AUDIO_INPUT || "default").trim(),
    voiceMaxMs: numberEnv("OPENDIVE_VOICE_MAX_MS", 15000, 1000, 60000),
    voiceSilenceMs: numberEnv("OPENDIVE_VOICE_SILENCE_MS", 400, 200, 5000),
    voiceStartTimeoutMs: numberEnv("OPENDIVE_VOICE_START_TIMEOUT_MS", 8000, 1000, 30000),
    captureFps: numberEnv("OPENDIVE_CAPTURE_FPS", 10, 1, 15),
    // Default to native 1080p frames so model coordinates map 1:1 with the screen.
    captureWidth: numberEnv("OPENDIVE_CAPTURE_WIDTH", 1920, 640, 2560),
    captureHeight: numberEnv("OPENDIVE_CAPTURE_HEIGHT", 1080, 480, 1600),
    jpegQuality: numberEnv("OPENDIVE_JPEG_QUALITY", 75, 30, 95),
    modelImageMaxEdge: numberEnv("OPENDIVE_MODEL_IMAGE_MAX_EDGE", 640, 0, 4096),
    modelImageQuality: numberEnv("OPENDIVE_MODEL_IMAGE_QUALITY", 60, 30, 95),
    modelImageDetail: imageDetailEnv("OPENDIVE_MODEL_IMAGE_DETAIL", "low"),
    maxSteps: numberEnv("OPENDIVE_MAX_STEPS", 25, 1, 100),
    settleMs: numberEnv("OPENDIVE_SETTLE_MS", 80, 0, 5000),
    adaptiveSettle: boolEnv("OPENDIVE_ADAPTIVE_SETTLE", true),
    confirm: boolEnv("OPENDIVE_CONFIRM", true),
    virtual: boolEnv("OPENDIVE_VIRTUAL", false),
    saveFrames: boolEnv("OPENDIVE_SAVE_FRAMES", false),
    deepseekConfigured: deepseekKey.length > 0,
    nvidiaConfigured: nvidiaKey.length > 0,
    actorConfigured:
      provider === "deepseek"
        ? deepseekKey.length > 0
        : provider === "nim"
          ? nvidiaKey.length > 0
          : provider === "ollama"
            ? baseURL.length > 0 && model.length > 0
            : provider === "openrouter" || provider === "compatible"
              ? apiKey.length > 0 && baseURL.length > 0 && model.length > 0
              : false,
    deciderBackend:
      deciderRequested === "structured"
        ? "structured"
        : deciderRequested === "jev"
          ? "jev"
          : deciderRequested === "openrouter-jev"
            ? "openrouter-jev"
            : "local",
    deciderTimeoutMs: numberEnv("OPENDIVE_DECIDER_TIMEOUT_MS", 1500, 50, 10_000),
    typesafeApiKey: (process.env.TYPESAFE_API_KEY || "").trim(),
    typesafeBaseUrl: (process.env.TYPESAFE_BASE_URL || "https://api.typesafe.ai/v1").trim().replace(/\/+$/, ""),
    controlMode: parseControlModeEnv(process.env),
    streamPlanner: boolEnv("OPENDIVE_STREAM_PLANNER", provider === "deepseek"),
  };
}

export interface SavedPortalState {
  restoreToken?: string;
  savedAt?: number;
}

function portalStatePath(configDir: string): string {
  return path.join(configDir, "portal-session.json");
}

export function loadPortalState(configDir: string): SavedPortalState {
  try {
    const raw = fs.readFileSync(portalStatePath(configDir), "utf8");
    const parsed = JSON.parse(raw) as SavedPortalState;
    return { restoreToken: typeof parsed.restoreToken === "string" ? parsed.restoreToken : undefined, savedAt: parsed.savedAt };
  } catch {
    return {};
  }
}

export function savePortalState(configDir: string, state: SavedPortalState): void {
  try {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const file = portalStatePath(configDir);
    fs.writeFileSync(file, JSON.stringify({ ...state, savedAt: Date.now() }, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch {
    // Non-fatal: the next run will simply ask for portal consent again.
  }
}
