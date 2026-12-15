/**
 * Configuration + .env loading. API keys are only read from the environment
 * (or the repo's gitignored .env) and are never logged.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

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

export type ProviderId = "deepseek" | "nim" | "none";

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
  /** Voice input via ffmpeg + NVIDIA NIM speech-to-text. */
  voiceConfigured: boolean;
  voiceAutoSubmit: boolean;
  voiceAsrModel: string;
  voiceInput: string;
  voiceMaxMs: number;
  voiceSilenceMs: number;
  voiceStartTimeoutMs: number;
  captureFps: number;
  captureWidth: number;
  captureHeight: number;
  jpegQuality: number;
  maxSteps: number;
  settleMs: number;
  confirm: boolean;
  virtual: boolean;
  saveFrames: boolean;
  deepseekConfigured: boolean;
  nvidiaConfigured: boolean;
  actorConfigured: boolean;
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

export function loadConfig(): AppConfig {
  const repoRoot = findRepoRoot();
  loadDotEnv(path.join(repoRoot, ".env"));
  const configDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "opendive");
  const deepseekKey = (process.env.DEEPSEEK_API_KEY || "").trim();
  const nvidiaKey = (process.env.NVIDIA_API_KEY || "").trim();
  const requested = (process.env.OPENDIVE_PROVIDER || "auto").trim().toLowerCase();

  // Auto prefers DeepSeek Flash when a key is present, otherwise NVIDIA NIM
  // (Nemotron 3 Nano Omni actor). Explicit "deepseek" or "nim" always wins.
  let provider: ProviderId;
  if (requested === "deepseek") provider = "deepseek";
  else if (requested === "nim" || requested === "nvidia") provider = "nim";
  else provider = deepseekKey ? "deepseek" : nvidiaKey ? "nim" : "none";

  const deepseekBaseURL = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").trim();
  const deepseekModel = (process.env.OPENDIVE_MODEL || "deepseek-flash").trim();
  const nimBaseURL = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").trim();
  const nimModel = (process.env.OPENDIVE_NIM_MODEL || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning").trim();

  let apiKey = "";
  let baseURL = deepseekBaseURL;
  let model = deepseekModel;
  if (provider === "deepseek") {
    apiKey = deepseekKey;
    baseURL = deepseekBaseURL;
    model = deepseekModel;
  } else if (provider === "nim") {
    apiKey = nvidiaKey;
    baseURL = nimBaseURL;
    model = nimModel;
  }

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
    voiceConfigured: nvidiaKey.length > 0,
    voiceAutoSubmit: boolEnv("OPENDIVE_VOICE_AUTOSTART", true),
    voiceAsrModel: (process.env.OPENDIVE_VOICE_ASR_MODEL || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning").trim(),
    voiceInput: (process.env.OPENDIVE_AUDIO_INPUT || "default").trim(),
    voiceMaxMs: numberEnv("OPENDIVE_VOICE_MAX_MS", 15000, 1000, 60000),
    voiceSilenceMs: numberEnv("OPENDIVE_VOICE_SILENCE_MS", 900, 200, 5000),
    voiceStartTimeoutMs: numberEnv("OPENDIVE_VOICE_START_TIMEOUT_MS", 8000, 1000, 30000),
    captureFps: numberEnv("OPENDIVE_CAPTURE_FPS", 4, 1, 15),
    captureWidth: numberEnv("OPENDIVE_CAPTURE_WIDTH", 1280, 640, 2560),
    captureHeight: numberEnv("OPENDIVE_CAPTURE_HEIGHT", 800, 400, 1600),
    jpegQuality: numberEnv("OPENDIVE_JPEG_QUALITY", 75, 30, 95),
    maxSteps: numberEnv("OPENDIVE_MAX_STEPS", 25, 1, 100),
    settleMs: numberEnv("OPENDIVE_SETTLE_MS", 250, 0, 5000),
    confirm: boolEnv("OPENDIVE_CONFIRM", true),
    virtual: boolEnv("OPENDIVE_VIRTUAL", false),
    saveFrames: boolEnv("OPENDIVE_SAVE_FRAMES", false),
    deepseekConfigured: deepseekKey.length > 0,
    nvidiaConfigured: nvidiaKey.length > 0,
    actorConfigured: apiKey.length > 0,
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
