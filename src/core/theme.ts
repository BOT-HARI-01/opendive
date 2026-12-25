/**
 * UI theme: accent color and agent cursor. Single source of truth for the
 * presets, the validation of untrusted values (settings.json, env, renderer
 * IPC) and the derived CSS custom properties. Defaults are mirrored in
 * src/electron/renderer/theme.css.
 */

export const ACCENT_PRESETS = [
  { id: "lime", label: "Lime", color: "#c8ff4d" },
  { id: "sky", label: "Sky", color: "#5cc8ff" },
  { id: "violet", label: "Violet", color: "#b39dff" },
  { id: "coral", label: "Coral", color: "#ff8f70" },
  { id: "amber", label: "Amber", color: "#ffc04d" },
  { id: "rose", label: "Rose", color: "#ff85bb" },
  { id: "graphite", label: "Graphite", color: "#d4d4d8" },
] as const;

export const CURSOR_STYLES = [
  { id: "beacon", label: "Beacon" },
  { id: "arrow", label: "Arrow" },
  { id: "dot", label: "Dot" },
] as const;

export type CursorStyle = (typeof CURSOR_STYLES)[number]["id"];

export const CURSOR_SIZE_MIN = 50;
export const CURSOR_SIZE_MAX = 200;

export interface Theme {
  /** A preset id or a lowercase #rrggbb color. */
  readonly accent: string;
  readonly cursorStyle: CursorStyle;
  /** Percent of the original cursor size. */
  readonly cursorSize: number;
}

export const DEFAULT_THEME: Theme = { accent: "lime", cursorStyle: "beacon", cursorSize: 100 };

const LIME_HOVER = "#d6ff75";
const DARK_INK = "#0a0a0a";
/** The lightest panel background that accent-colored text sits on. */
const DARK_SURFACE = "#151515";
const MIN_TEXT_CONTRAST = 4.5;

export function normalizeAccent(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().toLowerCase();
  if (ACCENT_PRESETS.some((p) => p.id === clean)) return clean;
  if (/^#[0-9a-f]{6}$/.test(clean)) return clean;
  if (/^#[0-9a-f]{3}$/.test(clean)) return clean.replace(/[0-9a-f]/g, "$&$&");
  return null;
}

export function normalizeCursorStyle(value: unknown): CursorStyle | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().toLowerCase();
  return CURSOR_STYLES.find((s) => s.id === clean)?.id ?? null;
}

export function normalizeCursorSize(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(CURSOR_SIZE_MIN, Math.min(CURSOR_SIZE_MAX, Math.round(n)));
}

function channels(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two #rrggbb colors. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function mix(from: string, to: string, amount: number): string {
  const target = channels(to);
  return `#${channels(from)
    .map((c, i) => Math.round(c + (target[i] - c) * amount).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** Text color for a surface filled with the accent. */
function inkOn(color: string): string {
  if (contrastRatio(color, DARK_INK) >= MIN_TEXT_CONTRAST) return DARK_INK;
  return contrastRatio(color, "#ffffff") >= contrastRatio(color, "#000000") ? "#ffffff" : "#000000";
}

/** The accent, lightened as far as needed to be legible on dark panels. */
function readableOnDark(color: string): string {
  for (let step = 0; step < 20; step++) {
    const candidate = mix(color, "#ffffff", step / 20);
    if (contrastRatio(candidate, DARK_SURFACE) >= MIN_TEXT_CONTRAST) return candidate;
  }
  return "#ffffff";
}

export function accentColor(accent: string): string {
  const preset = ACCENT_PRESETS.find((p) => p.id === accent);
  if (preset) return preset.color;
  return normalizeAccent(accent) ?? ACCENT_PRESETS[0].color;
}

export function themeVars(theme: Theme): Record<string, string> {
  const color = accentColor(theme.accent);
  const ink = inkOn(color);
  const text = readableOnDark(color);
  // Hover moves away from the ink so the label on top stays readable.
  const hover = color === ACCENT_PRESETS[0].color ? LIME_HOVER : mix(color, ink === "#ffffff" ? "#000000" : "#ffffff", 0.22);
  return {
    "--accent": color,
    "--accent-rgb": channels(text).join(", "),
    "--accent-hover": hover,
    "--accent-ink": ink,
    "--accent-text": text,
    "--cursor-scale": String(theme.cursorSize / 100),
  };
}

/** Overlay a settings.json object on a base theme, skipping invalid values. */
export function resolveTheme(stored: Record<string, unknown>, base: Theme): Theme {
  return {
    accent: normalizeAccent(stored.accent) ?? base.accent,
    cursorStyle: normalizeCursorStyle(stored.cursorStyle) ?? base.cursorStyle,
    cursorSize: normalizeCursorSize(stored.cursorSize) ?? base.cursorSize,
  };
}

export function themeFromEnv(env: Record<string, string | undefined>): Theme {
  return resolveTheme(
    { accent: env.OPENDIVE_ACCENT, cursorStyle: env.OPENDIVE_CURSOR_STYLE, cursorSize: env.OPENDIVE_CURSOR_SIZE },
    DEFAULT_THEME,
  );
}

export type ThemePatchResult = { ok: true; patch: Partial<Theme> } | { ok: false; error: string };

/** Validate a renderer request. Unknown keys are dropped; one bad value rejects all. */
export function parseThemePatch(raw: unknown): ThemePatchResult {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Invalid theme." };
  const input = raw as Record<string, unknown>;
  const fields = [
    ["accent", normalizeAccent, "Accent must be a preset or a #rrggbb color."],
    ["cursorStyle", normalizeCursorStyle, "Unsupported cursor style."],
    ["cursorSize", normalizeCursorSize, "Cursor size must be a number."],
  ] as const;
  const patch: Record<string, unknown> = {};
  for (const [key, normalize, error] of fields) {
    if (input[key] === undefined) continue;
    const value = normalize(input[key]);
    if (value === null) return { ok: false, error };
    patch[key] = value;
  }
  return { ok: true, patch: patch as Partial<Theme> };
}

/** What every renderer receives. */
export function themePayload(theme: Theme) {
  return { ...theme, color: accentColor(theme.accent), vars: themeVars(theme), presets: ACCENT_PRESETS, cursorStyles: CURSOR_STYLES };
}

/**
 * Recolor the lime of the app icon (a BGRA bitmap) to another accent. Each
 * pixel's lime coverage is read from its green channel, so antialiased edges
 * stay smooth; neutral pixels are left alone.
 */
export function tintIcon(bitmap: Buffer, color: string): Buffer {
  const out = Buffer.from(bitmap);
  if (color === ACCENT_PRESETS[0].color) return out;
  const dark = 0x0b; // icon background
  const [r, g, b] = channels(color);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 1] - out[i] < 8) continue;
    const coverage = Math.min(1, (out[i + 1] - dark) / (255 - dark));
    [b, g, r].forEach((target, offset) => {
      out[i + offset] = Math.round(dark + (target - dark) * coverage);
    });
  }
  return out;
}
