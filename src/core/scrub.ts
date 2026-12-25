/**
 * Secret scrubbing helpers shared by logs, error paths and child processes.
 *
 * Everything here is pure and dependency free so it can be unit tested without
 * Electron or network access. Scrubbing only removes or masks secret-looking
 * values; it never logs or returns the original secret.
 */

const SECRET_ENV_NAME = /(?:^|_)(?:API_?KEY|ACCESS_?TOKEN|AUTH_?TOKEN|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|PRIVATE_?KEY)(?:$|_)/i;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // Common provider key formats.
  [/\bsk-or-v1-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]"],
  [/\bsk-proj-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED]"],
  [/\bnvapi-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED]"],
  // Authorization headers and bearer tokens.
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED]"],
  [/\b(Basic\s+)[A-Za-z0-9+/=]{12,}/gi, "$1[REDACTED]"],
  // Query string credentials.
  [/([?&](?:api[_-]?key|key|token|access_token|auth)[=:])[^&\s"']+/gi, "$1[REDACTED]"],
  // Header or assignment style credentials.
  [/(\b(?:x-api-key|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b\s*[:=]\s*["']?)[^\s"',;]+/gi, "$1[REDACTED]"],
  // Environment style assignments with a secret-looking name.
  [/(\b[A-Z0-9_]*(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*\s*[:=]\s*["']?)(?!\[REDACTED\])[^\s"',;]+/g, "$1[REDACTED]"],
];

/** True when an environment variable name holds a credential. */
export function isSecretEnvName(name: string): boolean {
  return SECRET_ENV_NAME.test(name) || name === "OPENDIVE_API_KEY" || name === "TYPESAFE_API_KEY";
}

/** Strings from an environment object whose names look like credentials. */
export function secretValuesFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  const values: string[] = [];
  for (const [name, value] of Object.entries(env || {})) {
    if (!isSecretEnvName(name)) continue;
    const clean = String(value || "").trim();
    if (clean.length >= 6) values.push(clean);
  }
  return values;
}

/**
 * Mask API keys, bearer tokens, query credentials and any explicit secret
 * values. `secrets` are matched literally (longest first) in addition to the
 * generic patterns.
 */
export function scrubSecrets(input: unknown, secrets: Array<string | undefined | null> = []): string {
  let text = String(input ?? "");
  if (!text) return text;
  const literal = Array.from(
    new Set(
      secrets
        .map((s) => String(s ?? "").trim())
        .filter((s) => s.length >= 6 && !["not-needed", "ollama"].includes(s.toLowerCase())),
    ),
  ).sort((a, b) => b.length - a.length);
  for (const secret of literal) {
    text = text.split(secret).join("[REDACTED]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) text = text.split(encoded).join("[REDACTED]");
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/** Recursively scrub strings inside JSON-like values before logging. */
export function scrubValue<T>(value: T, secrets: Array<string | undefined | null> = []): T {
  if (typeof value === "string") return scrubSecrets(value, secrets) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, secrets)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretEnvName(key) && typeof item === "string" && item) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = scrubValue(item, secrets);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Environment for child processes (python helpers, gstreamer, ffmpeg, whisper,
 * tesseract, desktop launchers): inherits PATH/home and locale, strips API
 * keys, tokens, passwords and secrets so helper children never receive them.
 */
export function sanitizedChildEnv(
  source: Record<string, string | undefined> = process.env,
  extra: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source || {})) {
    if (value === undefined) continue;
    if (isSecretEnvName(name)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(extra || {})) {
    if (value === undefined || isSecretEnvName(name)) continue;
    env[name] = value;
  }
  return env;
}

/**
 * Allowlist for child processes: session display/audio/locale variables only.
 * Anything else (including custom API key names the generic secret regex does
 * not know) is dropped.
 */
const CHILD_ENV_ALLOW = [
  /^PATH$/,
  /^HOME$/,
  /^USER$/,
  /^LOGNAME$/,
  /^SHELL$/,
  /^LANG$/,
  /^LANGUAGE$/,
  /^TZ$/,
  /^TERM$/,
  /^COLORTERM$/,
  /^LC_[A-Z0-9_]+$/,
  /^DISPLAY$/,
  /^WAYLAND_DISPLAY$/,
  /^XAUTHORITY$/,
  /^XDG_[A-Z0-9_]+$/,
  /^DBUS_SESSION_BUS_ADDRESS$/,
  /^AT_SPI_BUS_ADDRESS$/,
  /^GTK_[A-Z0-9_]+$/,
  /^PULSE_[A-Z0-9_]+$/,
  /^PIPEWIRE_[A-Z0-9_]+$/,
  /^TMPDIR$/,
  /^TMP$/,
  /^TEMP$/,
  /^LD_LIBRARY_PATH$/,
  /^DYLD_[A-Z0-9_]+$/,
  /^SYSTEMROOT$/,
  /^WINDIR$/,
  /^COMSPEC$/,
  /^PATHEXT$/,
  /^USERPROFILE$/,
  /^APPDATA$/,
  /^LOCALAPPDATA$/,
  /^OPENDIVE_[A-Z0-9_]+$/,
];

/** True when an environment variable is safe to pass to a desktop helper. */
export function isAllowedChildEnvName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!name || isSecretEnvName(name)) return false;
  // Windows env names are case-insensitive and arrive as "Path", "SystemRoot", "ComSpec".
  const key = platform === "win32" ? name.toUpperCase() : name;
  return CHILD_ENV_ALLOW.some((pattern) => pattern.test(key));
}

/**
 * Minimal environment for child processes (AT-SPI helper, install commands,
 * Chrome relaunch, tesseract, ffmpeg, Whisper, launchers): only session
 * display/audio/locale/path variables survive, plus explicit non-secret extras.
 */
export function minimalChildEnv(
  source: Record<string, string | undefined> = process.env,
  extra: Record<string, string | undefined> = {},
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source || {})) {
    if (value === undefined) continue;
    if (!isAllowedChildEnvName(name, platform)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(extra || {})) {
    if (value === undefined || isSecretEnvName(name)) continue;
    env[name] = value;
  }
  return env;
}
