/**
 * Phase 3 onboarding helpers: provider presets, validation, environment
 * checks, offline demo policy and Codex CLI availability. Pure and testable.
 */
import { parseLocalCommand } from "./policy";
import type { Action } from "../types";

export type PresetId = "gemini" | "openai" | "openrouter" | "ollama" | "compatible" | "codex" | "skip";

export interface PresetField {
  name: "apiKey" | "baseURL" | "model";
  label: string;
  placeholder: string;
  required: boolean;
  kind: "password" | "url" | "text";
}

export interface ProviderPreset {
  id: PresetId;
  label: string;
  meta: string;
  description: string;
  kind: "live" | "actor" | "hybrid" | "unavailable" | "offline";
  fields: PresetField[];
  defaults?: { baseURL?: string; model?: string };
  keyField?: "geminiApiKey" | "openaiApiKey" | "openrouterApiKey" | "compatibleApiKey";
}

export const OPENROUTER_ACTOR_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_ACTOR_MODEL = "deepseek/deepseek-chat";
export const OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";
export const OLLAMA_MODEL = "qwen2.5vl:7b";

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "gemini",
    label: "Gemini Live",
    meta: "Realtime voice + screen",
    description: "Gemini Live streams microphone audio and changed screen frames with tool calls. Add a Google AI Studio key.",
    kind: "live",
    keyField: "geminiApiKey",
    fields: [{ name: "apiKey", label: "Gemini API key", placeholder: "AIza...", required: true, kind: "password" }],
  },
  {
    id: "openai",
    label: "OpenAI Realtime",
    meta: "Realtime voice + screen",
    description: "OpenAI Realtime handles live voice and screen on OpenAI models.",
    kind: "live",
    keyField: "openaiApiKey",
    fields: [{ name: "apiKey", label: "OpenAI API key", placeholder: "sk-...", required: true, kind: "password" }],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    meta: "Live realtime + planner",
    description: "Use one OpenRouter key for OpenRouter realtime, the background planner, and OpenRouter Jev decider requests.",
    kind: "hybrid",
    keyField: "openrouterApiKey",
    defaults: { baseURL: OPENROUTER_ACTOR_BASE_URL, model: OPENROUTER_ACTOR_MODEL },
    fields: [{ name: "apiKey", label: "OpenRouter API key", placeholder: "sk-or-v1-...", required: true, kind: "password" }],
  },
  {
    id: "ollama",
    label: "Ollama (localhost)",
    meta: "Local background planner",
    description: "Run a vision-capable Ollama model on loopback. No API key needed; the model must accept images and tool calls.",
    kind: "actor",
    defaults: { baseURL: OLLAMA_BASE_URL, model: OLLAMA_MODEL },
    fields: [
      { name: "baseURL", label: "Ollama base URL", placeholder: OLLAMA_BASE_URL, required: true, kind: "url" },
      { name: "model", label: "Ollama model", placeholder: OLLAMA_MODEL, required: true, kind: "text" },
    ],
  },
  {
    id: "compatible",
    label: "Custom OpenAI-compatible",
    meta: "Planner gateway",
    description: "Point the background planner at any OpenAI-compatible chat completions gateway. Loopback gateways do not need a key.",
    kind: "actor",
    keyField: "compatibleApiKey",
    defaults: { baseURL: "", model: "gpt-4o-mini" },
    fields: [
      { name: "baseURL", label: "Base URL", placeholder: "https://gateway.example.com/v1", required: true, kind: "url" },
      { name: "model", label: "Model", placeholder: "gpt-4o-mini", required: true, kind: "text" },
      { name: "apiKey", label: "Gateway API key (optional on loopback)", placeholder: "Paste key", required: false, kind: "password" },
    ],
  },
  {
    id: "codex",
    label: "ChatGPT via Codex CLI",
    meta: "Not available in-app",
    description: "Codex CLI is detected separately. Routing planner requests through Codex is not implemented in this build; nothing is faked.",
    kind: "unavailable",
    fields: [],
  },
  {
    id: "skip",
    label: "Skip for now",
    meta: "Offline local demo",
    description: "No provider key needed. Local commands such as label, scroll, type, and press run through the desktop portal without a model.",
    kind: "offline",
    fields: [],
  },
];

export function presetById(id: string): ProviderPreset | null {
  return PROVIDER_PRESETS.find((preset) => preset.id === id) || null;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function validateBaseUrl(
  raw: unknown,
  opts: { loopbackOnly?: boolean; required?: boolean } = {},
): { ok: true; value: string } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (!text) {
    if (opts.required === false) return { ok: true, value: "" };
    return { ok: false, error: "Base URL is required." };
  }
  if (text.length > 300) return { ok: false, error: "Base URL is too long." };
  if (/[\s\u0000-\u001f]/.test(text)) return { ok: false, error: "Base URL cannot contain whitespace or control characters." };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: "Base URL must be a valid http or https URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Base URL must use http or https." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Base URL must not include credentials." };
  }
  const clean = text.replace(/\/+$/, "");
  if (opts.loopbackOnly && !isLoopbackUrl(clean)) {
    return { ok: false, error: "Ollama must use a localhost/127.0.0.1 base URL." };
  }
  return { ok: true, value: clean };
}

export function validateApiKey(raw: unknown, opts: { required?: boolean } = {}): { ok: true; value: string } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (!text) {
    if (opts.required === false) return { ok: true, value: "" };
    return { ok: false, error: "API key is required." };
  }
  if (text.length < 4 || text.length > 500) return { ok: false, error: "API key length looks invalid." };
  if (/[\s\u0000-\u001f]/.test(text)) return { ok: false, error: "API key cannot contain whitespace or control characters." };
  return { ok: true, value: text };
}

export function validateModelName(raw: unknown, fallback = ""): { ok: true; value: string } | { ok: false; error: string } {
  const text = String(raw ?? "").trim() || fallback;
  if (!text) return { ok: false, error: "Model name is required." };
  if (text.length > 120) return { ok: false, error: "Model name is too long." };
  if (/[\s\u0000-\u001f]/.test(text)) return { ok: false, error: "Model name cannot contain whitespace or control characters." };
  return { ok: true, value: text };
}

export interface PresetInput {
  apiKey?: string;
  baseURL?: string;
  model?: string;
  /** Existing key state allows finishing a live preset without re-entering a saved key. */
  hasExistingKey?: boolean;
}

export interface PresetValidation {
  ok: boolean;
  patch?: Record<string, unknown>;
  error?: string;
}

/** Validate a provider preset selection and build a save-settings patch. Never echoes keys. */
export function validatePresetInput(id: string, input: PresetInput = {}, codexBin: string | null = null): PresetValidation {
  const preset = presetById(id);
  if (!preset) return { ok: false, error: "Unknown provider preset." };
  const hasExisting = input.hasExistingKey === true;
  const apiKey = String(input.apiKey ?? "").trim();
  const baseURL = String(input.baseURL ?? "").trim();
  const model = String(input.model ?? "").trim();
  const defaults = preset.defaults || {};

  if (preset.id === "codex") {
    return { ok: false, error: codexAvailability(codexBin).hint };
  }
  if (preset.id === "skip") {
    return { ok: true, patch: { offlineDemo: true, firstRunCompleted: true } };
  }
  if (preset.id === "gemini" || preset.id === "openai") {
    if (apiKey || !hasExisting) {
      const key = validateApiKey(apiKey, { required: true });
      if (!key.ok) return key;
      return {
        ok: true,
        patch: {
          [preset.keyField!]: key.value,
          liveProvider: preset.id === "gemini" ? "gemini" : "openai",
          offlineDemo: false,
        },
      };
    }
    return {
      ok: true,
      patch: {
        liveProvider: preset.id === "gemini" ? "gemini" : "openai",
        offlineDemo: false,
      },
    };
  }
  if (preset.id === "openrouter") {
    const patch: Record<string, unknown> = {
      liveProvider: "openrouter",
      actorProvider: "openrouter",
      actorBaseURL: defaults.baseURL,
      actorModel: defaults.model,
      offlineDemo: false,
    };
    if (apiKey || !hasExisting) {
      const key = validateApiKey(apiKey, { required: true });
      if (!key.ok) return key;
      patch.openrouterApiKey = key.value;
    }
    return { ok: true, patch };
  }
  if (preset.id === "ollama") {
    const url = validateBaseUrl(baseURL || defaults.baseURL, { loopbackOnly: true, required: true });
    if (!url.ok) return url;
    const modelResult = validateModelName(model, defaults.model || OLLAMA_MODEL);
    if (!modelResult.ok) return modelResult;
    return {
      ok: true,
      patch: {
        actorProvider: "ollama",
        actorBaseURL: url.value,
        actorModel: modelResult.value,
        offlineDemo: false,
      },
    };
  }
  if (preset.id === "compatible") {
    const url = validateBaseUrl(baseURL || defaults.baseURL, { required: true });
    if (!url.ok) return url;
    const modelResult = validateModelName(model, defaults.model || "gpt-4o-mini");
    if (!modelResult.ok) return modelResult;
    const patch: Record<string, unknown> = {
      actorProvider: "compatible",
      actorBaseURL: url.value,
      actorModel: modelResult.value,
      offlineDemo: false,
    };
    if (apiKey) {
      const key = validateApiKey(apiKey, { required: true });
      if (!key.ok) return key;
      patch.compatibleApiKey = key.value;
    } else if (!isLoopbackUrl(url.value) && !hasExisting) {
      return { ok: false, error: "API key is required for a non-loopback custom gateway." };
    }
    return { ok: true, patch };
  }
  return { ok: false, error: "Unknown provider preset." };
}

// ---------------------------------------------------------------------------
// Environment checks
// ---------------------------------------------------------------------------

export interface EnvironmentFacts {
  platform: string;
  pythonAtspi: boolean;
  gstreamer: boolean;
  ffmpeg: boolean;
  whisper: boolean;
  tesseract: boolean;
  portal: { available: boolean; detail?: string };
  chrome: { running: boolean; exposed: boolean; helperAvailable?: boolean; warning?: string };
}

export interface EnvironmentCheck {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail";
  detail: string;
  required: boolean;
  install?: import("./installHints").InstallHint | null;
}

export function collectOnboardingChecks(facts: EnvironmentFacts): EnvironmentCheck[] {
  const linux = facts.platform === "linux";
  const checks: EnvironmentCheck[] = [];
  checks.push({
    id: "atspi",
    label: "AT-SPI (python3-gi)",
    status: facts.pythonAtspi ? "ok" : "warn",
    required: false,
    detail: facts.pythonAtspi
      ? "Accessibility tree lookup available for find and show_numbers."
      : "Optional. Install python3-gi and gir1.2-atspi-2.0 for accessibility targeting. Screen frames and OCR fallbacks still work.",
  });
  checks.push({
    id: "gstreamer",
    label: "GStreamer pipewiresrc",
    status: facts.gstreamer ? "ok" : linux ? "fail" : "warn",
    required: linux,
    detail: facts.gstreamer
      ? "PipeWire screen capture element is installed."
      : linux
        ? "Install gstreamer1.0-pipewire and gstreamer1.0-tools so screens can be captured on GNOME Wayland."
        : "Not used on this platform; macOS and Windows use the experimental Electron capture path.",
  });
  checks.push({
    id: "ffmpeg",
    label: "ffmpeg",
    status: facts.ffmpeg ? "ok" : linux ? "fail" : "warn",
    required: linux,
    detail: facts.ffmpeg ? "Microphone capture and local speech processing are available." : "Install ffmpeg for microphone capture and speech-to-text.",
  });
  checks.push({
    id: "whisper",
    label: "Local Whisper",
    status: facts.whisper ? "ok" : "warn",
    required: false,
    detail: facts.whisper
      ? "Local whisper-server and model detected for offline speech-to-text."
      : "Optional. Add whisper-server and a ggml model under ~/.local/share/opendive/whisper or use a live provider.",
  });
  checks.push({
    id: "tesseract",
    label: "tesseract OCR",
    status: facts.tesseract ? "ok" : "warn",
    required: false,
    detail: facts.tesseract ? "OCR fallback available for unlabelled screen text." : "Optional. Install tesseract-ocr to improve find and click review on unlabelled controls.",
  });
  checks.push({
    id: "portal",
    label: "GNOME portal (ScreenCast + RemoteDesktop)",
    status: facts.portal.available ? "ok" : linux ? "fail" : "warn",
    required: linux,
    detail: facts.portal.available
      ? facts.portal.detail || "Portal capabilities detected. Grant screen and input access in the GNOME dialog when prompted."
      : facts.portal.detail || "Portal not reachable. Linux GNOME Wayland live control needs xdg-desktop-portal with ScreenCast v5 and RemoteDesktop v2.",
  });
  const chromeOk = !facts.chrome.running || (facts.chrome.exposed && facts.chrome.helperAvailable !== false);
  checks.push({
    id: "chrome",
    label: "Chrome accessibility",
    status: chromeOk ? "ok" : "warn",
    required: false,
    detail: chromeOk
      ? facts.chrome.running
        ? "Chrome is exposing accessibility controls."
        : "Chrome is not running. It will be checked when launched."
      : facts.chrome.warning || "Chrome is running without AT-SPI accessibility. Use Enable Chrome accessibility to restart it with the flag.",
  });
  return checks;
}

export interface CheckSummary {
  ok: number;
  warn: number;
  fail: number;
  ready: boolean;
  label: string;
}

export function summarizeOnboardingChecks(checks: EnvironmentCheck[]): CheckSummary {
  const ok = checks.filter((c) => c.status === "ok").length;
  const warn = checks.filter((c) => c.status === "warn").length;
  const fail = checks.filter((c) => c.status === "fail").length;
  const label = fail === 0 ? (warn > 0 ? `Ready (${ok} ok, ${warn} optional missing)` : "All checks passed") : `${fail} required item${fail === 1 ? "" : "s"} missing`;
  return { ok, warn, fail, ready: fail === 0, label };
}

// ---------------------------------------------------------------------------
// Offline demo and Codex CLI
// ---------------------------------------------------------------------------

const OFFLINE_ACTION_TYPES = new Set<Action["type"]>(["annotate", "scroll", "type", "key"]);

/** Parse a local command allowed in offline demo mode. Launches are always rejected. */
export function parseOfflineCommand(input: string): Action | null {
  const parsed = parseLocalCommand(String(input || ""));
  if (!parsed) return null;
  if (!OFFLINE_ACTION_TYPES.has(parsed.action.type)) return null;
  return parsed.action;
}

/** True when the offline demo should show numbered accessible control badges. */
export function isOfflineShowNumbersCommand(input: string): boolean {
  const raw = String(input || "")
    .trim()
    .replace(/^(?:hey\s+|ok(?:ay)?\s+)?opendive[,!.\s]+/i, "")
    .replace(/^(?:can you |could you |would you |will you )/i, "")
    .replace(/[.!?,;:]+$/g, "")
    .replace(/^please[, ]+/i, "")
    .replace(/[, ]+please$/i, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim();
  return /^(?:show|display|list)(?:\s+(?:me\s+)?(?:the\s+)?)?(?:numbers?|number\s+badges?|numbered\s+(?:controls?|badges?))$/i.test(raw);
}

export const OFFLINE_DEMO_SAMPLES: Array<{ command: string; label: string; note: string }> = [
  { command: "label Hello from Opendive", label: "Label the screen", note: "Shows the lime annotation overlay without a model." },
  { command: "show numbers", label: "Show numbers", note: "Draws numbered badges on accessible controls using AT-SPI." },
  { command: "scroll down", label: "Scroll down", note: "Sends a wheel scroll through the portal." },
  { command: "press ctrl+l", label: "Press Ctrl+L", note: "Sends a key chord to the focused window." },
  { command: "type hello", label: "Type hello", note: "Types into the focused window after confirmation." },
];

export function isOfflineDemoSupported(input: string): boolean {
  return parseOfflineCommand(input) !== null || isOfflineShowNumbersCommand(input);
}

export interface CodexAvailability {
  installed: boolean;
  path: string | null;
  version: string | null;
  routeSupported: false;
  hint: string;
}

/** Honest Codex CLI availability: detection only, no in-app Codex route is faked. */
export function codexAvailability(binPath: string | null, version: string | null = null): CodexAvailability {
  if (binPath) {
    return {
      installed: true,
      path: binPath,
      version,
      routeSupported: false,
      hint: `Codex CLI is installed at ${binPath}${version ? ` (${version})` : ""}, but in-app routing through Codex is not implemented in this build. Use it in your terminal, or choose OpenAI Realtime, OpenRouter, Ollama, or a custom gateway here.`,
    };
  }
  return {
    installed: false,
    path: null,
    version: null,
    routeSupported: false,
    hint: "Codex CLI not found. Install it with npm install -g @openai/codex and use it in your terminal. In-app routing through Codex is not implemented in this build.",
  };
}

/** First-run onboarding shows unless already completed or explicitly skipped. */
export function shouldShowOnboarding(settings: Record<string, unknown>, env: Record<string, string | undefined> = process.env): boolean {
  if (String(env.OPENDIVE_SKIP_ONBOARDING || "").trim() === "1") return false;
  return settings.firstRunCompleted !== true;
}
