/**
 * Local provider discovery helpers.
 *
 * Detects an Ollama daemon on loopback (OLLAMA_HOST or 127.0.0.1:11434) with a
 * short timeout and no exceptions leaking into Settings/Onboarding, and reports
 * which local DeepSeek / Hugging Face compatible environment keys exist without
 * ever exposing their values. Everything here is injectable so tests never hit
 * the network.
 */

export const DEFAULT_OLLAMA_HOST = "127.0.0.1:11434";
export const OLLAMA_TAGS_PATH = "/api/tags";
export const OLLAMA_DISCOVERY_TIMEOUT_MS = 350;

export interface OllamaDiscovery {
  detected: boolean;
  baseURL: string;
  models: string[];
  error?: string;
  skipped?: boolean;
}

export function ollamaBaseUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = String(env.OLLAMA_HOST || "").trim();
  if (!raw) return `http://${DEFAULT_OLLAMA_HOST}`;
  let text = raw;
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  try {
    const parsed = new URL(text);
    // OLLAMA_HOST is an origin/host:port; drop any path so we can append /api/tags.
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return `http://${DEFAULT_OLLAMA_HOST}`;
  }
}

/** Candidate loopback origins in priority order (OLLAMA_HOST first). */
export function ollamaCandidates(env: Record<string, string | undefined> = process.env): string[] {
  const primary = ollamaBaseUrl(env);
  const defaults = [`http://${DEFAULT_OLLAMA_HOST}`, "http://localhost:11434"];
  return Array.from(new Set([primary, ...defaults]));
}

/** Parse /api/tags JSON into a de-duplicated list of model names. */
export function parseOllamaTags(value: unknown): string[] {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== "object") return [];
  const models = (parsed as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const out: string[] = [];
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : typeof rec.model === "string" ? rec.model.trim() : "";
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Prefer a vision-capable model name when offering a default from detected models. */
export function pickOllamaModel(models: string[]): string | null {
  if (!models.length) return null;
  const vision = models.find((m) => /(?:vl|vision|llava|moondream|gemma3|minicpm-v|qwen2\.?5-vl)/i.test(m));
  return vision || models[0];
}

export interface DetectOllamaOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Explicit off switch for tests/CI (network calls are disabled). */
  enabled?: boolean;
}

/**
 * Probe the local Ollama daemon. Never throws: unreachable daemons yield
 * `{ detected: false, models: [] }` with a short, non-scary error string.
 */
export async function detectOllama(options: DetectOllamaOptions = {}): Promise<OllamaDiscovery> {
  const env = options.env ?? process.env;
  const baseURL = ollamaBaseUrl(env);
  if (options.enabled === false) {
    return { detected: false, baseURL, models: [], skipped: true };
  }
  if (env.OPENDIVE_DISABLE_DISCOVERY === "1" || env.NODE_ENV === "test") {
    return { detected: false, baseURL, models: [], skipped: true };
  }
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return { detected: false, baseURL, models: [], error: "fetch unavailable" };
  }
  const timeoutMs = Math.max(50, Math.min(1500, options.timeoutMs ?? OLLAMA_DISCOVERY_TIMEOUT_MS));
  let lastError = "not running";
  for (const origin of ollamaCandidates(env)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(`${origin}${OLLAMA_TAGS_PATH}`, {
        method: "GET",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const models = parseOllamaTags(await res.json());
      return {
        detected: true,
        baseURL: `${origin}/v1`,
        models,
      };
    } catch (err) {
      lastError = err instanceof Error && err.name === "AbortError" ? "timed out" : "not reachable";
    } finally {
      clearTimeout(timer);
    }
  }
  return { detected: false, baseURL, models: [], error: lastError };
}

export interface EnvProviderHint {
  id: "deepseek" | "huggingface" | "ollama" | "openrouter" | "openai" | "gemini" | "compatible";
  label: string;
  envVars: string[];
  configured: boolean;
  /** Base URL or model hint when the environment provides one. Never a key value. */
  baseURL?: string;
  model?: string;
  note: string;
}

const ENV_HINT_HEADERS = /^[A-Z0-9_]+$/;

function isLoopbackBase(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * Inspect environment variables for local provider configuration hints.
 * Reports only booleans and non-secret endpoint/model defaults, never key values.
 */
export function detectEnvProviderHints(env: Record<string, string | undefined> = process.env): EnvProviderHint[] {
  const present = (name: string): boolean => {
    if (!ENV_HINT_HEADERS.test(name)) return false;
    return String(env[name] || "").trim().length > 0;
  };
  const firstNonEmpty = (names: string[]): string => {
    for (const name of names) {
      const value = String(env[name] || "").trim();
      if (value) return value;
    }
    return "";
  };
  const hints: EnvProviderHint[] = [];
  hints.push({
    id: "gemini",
    label: "Gemini",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    configured: present("GEMINI_API_KEY") || present("GOOGLE_API_KEY"),
    model: firstNonEmpty(["OPENDIVE_GEMINI_LIVE_MODEL"]) || undefined,
    note: "Google AI Studio live key detected in the environment.",
  });
  hints.push({
    id: "openai",
    label: "OpenAI",
    envVars: ["OPENAI_API_KEY"],
    configured: present("OPENAI_API_KEY"),
    model: firstNonEmpty(["OPENDIVE_OPENAI_REALTIME_MODEL"]) || undefined,
    note: "OpenAI Realtime key detected in the environment.",
  });
  hints.push({
    id: "openrouter",
    label: "OpenRouter",
    envVars: ["OPENROUTER_API_KEY"],
    configured: present("OPENROUTER_API_KEY"),
    baseURL: firstNonEmpty(["OPENROUTER_BASE_URL"]) || undefined,
    model: firstNonEmpty(["OPENDIVE_MODEL"]) || undefined,
    note: "OpenRouter key detected in the environment.",
  });
  hints.push({
    id: "deepseek",
    label: "DeepSeek",
    envVars: ["DEEPSEEK_API_KEY"],
    configured: present("DEEPSEEK_API_KEY"),
    baseURL: firstNonEmpty(["DEEPSEEK_BASE_URL"]) || "https://api.deepseek.com",
    model: firstNonEmpty(["DEEPSEEK_MODEL", "OPENDIVE_MODEL"]) || "deepseek-flash",
    note: "DeepSeek key detected in the environment; use it for the planner, ASR, or decider.",
  });
  const hfKey = present("HF_TOKEN") || present("HUGGINGFACE_API_KEY") || present("HUGGINGFACE_HUB_TOKEN");
  const hfBase = firstNonEmpty(["HF_ENDPOINT", "HUGGINGFACE_BASE_URL", "OPENDIVE_BASE_URL"]);
  hints.push({
    id: "huggingface",
    label: "Hugging Face compatible",
    envVars: ["HF_TOKEN", "HUGGINGFACE_API_KEY", "HUGGINGFACE_HUB_TOKEN", "HF_ENDPOINT"],
    configured: hfKey || Boolean(hfBase),
    baseURL: hfBase || undefined,
    model: firstNonEmpty(["HF_MODEL", "OPENDIVE_MODEL"]) || undefined,
    note: hfKey
      ? "Hugging Face token detected; point Custom OpenAI-compatible at your endpoint."
      : "No Hugging Face token detected; local endpoints such as Ollama or a loopback gateway need no key.",
  });
  const compatBase = firstNonEmpty(["OPENDIVE_BASE_URL", "OPENAI_BASE_URL", "OPENAI_API_BASE"]);
  const compatModel = firstNonEmpty(["OPENDIVE_MODEL"]);
  hints.push({
    id: "compatible",
    label: "OpenAI-compatible endpoint",
    envVars: ["OPENDIVE_BASE_URL", "OPENDIVE_API_KEY", "OPENDIVE_MODEL", "OPENAI_BASE_URL"],
    configured: Boolean(compatBase || present("OPENDIVE_API_KEY")),
    baseURL: compatBase || undefined,
    model: compatModel || undefined,
    note: compatBase && isLoopbackBase(compatBase)
      ? "Loopback compatible endpoint detected; no API key is needed for local servers."
      : "Custom OpenAI-compatible endpoint detected in the environment.",
  });
  hints.push({
    id: "ollama",
    label: "Ollama on localhost",
    envVars: ["OLLAMA_HOST"],
    configured: present("OLLAMA_HOST"),
    baseURL: `${ollamaBaseUrl(env)}/v1`,
    model: firstNonEmpty(["OLLAMA_MODEL"]) || undefined,
    note: "Ollama on loopback needs no API key.",
  });
  return hints;
}
