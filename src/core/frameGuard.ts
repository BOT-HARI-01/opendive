/**
 * Password and secure-field frame protection helpers.
 *
 * Frames sent to a cloud model must never include password or other secret
 * field contents. The AT-SPI helper reports the focused control and any
 * password-like controls in the active window; this module turns that report
 * plus the frame/screen geometry into a redaction plan (black boxes), or
 * withholds the frame when a focused password field cannot be located safely.
 *
 * Pure and dependency-free so the geometry and decision logic can be tested.
 */

export interface SensitiveFieldInfo {
  role?: string;
  name?: string;
  /** Explicit password/secure flag from the accessibility helper. */
  password?: boolean;
  /** State flag from AT-SPI or our helper; true for password-like controls. */
  sensitive?: boolean;
  /** Screen-pixel extents [x, y, width, height], or null/undefined when unknown. */
  box?: number[] | null;
}

export interface FocusedSnapshot {
  /** True when the focused-field query actually ran and returned a result. */
  available: boolean;
  focused: SensitiveFieldInfo | null;
  /** Password-like controls visible in the active window, focused or not. */
  sensitiveFields: SensitiveFieldInfo[];
}

export interface FrameGeometry {
  frameWidth: number;
  frameHeight: number;
  screenWidth: number;
  screenHeight: number;
  offsetX?: number;
  offsetY?: number;
}

export interface RedactionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrameRedactionPlan {
  action: "send" | "redact" | "withhold";
  rects: RedactionRect[];
  reason: string;
  focusedPassword: boolean;
}

const PASSWORD_ROLE_RE = /(?:password|passwd|secure|secret)/i;
const PASSWORD_NAME_RE = /(?:pass(word|code)?|otp|one[- ]time|secret|\bpin\b|token|recovery|private key|cvv|card number|seed phrase|credit card)/i;

/** True when an accessibility record looks like a password/secure field. */
export function isPasswordField(field: SensitiveFieldInfo | null | undefined): boolean {
  if (!field) return false;
  if (field.password === true) return true;
  const role = String(field.role || "");
  if (role && PASSWORD_ROLE_RE.test(role)) return true;
  const name = String(field.name || "");
  if (name && PASSWORD_NAME_RE.test(name)) return true;
  if (field.sensitive === true && !role && !name) return true;
  if (field.sensitive === true && role && PASSWORD_ROLE_RE.test(role)) return true;
  return false;
}

/** Validate extents as [x, y, width, height] with a usable positive size. */
export function validBox(box: unknown): box is number[] {
  if (!Array.isArray(box) || box.length < 4) return false;
  for (let i = 0; i < 4; i += 1) {
    if (typeof box[i] !== "number" || !Number.isFinite(box[i])) return false;
  }
  return box[2] >= 2 && box[3] >= 2;
}

function geometryUsable(geometry: FrameGeometry): boolean {
  return (
    Number.isFinite(geometry.frameWidth) &&
    Number.isFinite(geometry.frameHeight) &&
    Number.isFinite(geometry.screenWidth) &&
    Number.isFinite(geometry.screenHeight) &&
    geometry.frameWidth > 0 &&
    geometry.frameHeight > 0 &&
    geometry.screenWidth > 0 &&
    geometry.screenHeight > 0
  );
}

/**
 * Scale a screen-pixel box into frame pixels and clamp it to the frame.
 * Returns null when the box is invalid or lies completely outside the frame.
 */
export function scaleFieldBox(box: number[] | null | undefined, geometry: FrameGeometry): RedactionRect | null {
  if (box == null || !validBox(box) || !geometryUsable(geometry)) return null;
  const offsetX = geometry.offsetX ?? 0;
  const offsetY = geometry.offsetY ?? 0;
  const sx = geometry.frameWidth / geometry.screenWidth;
  const sy = geometry.frameHeight / geometry.screenHeight;
  const x1 = (box[0] - offsetX) * sx;
  const y1 = (box[1] - offsetY) * sy;
  const x2 = (box[0] + box[2] - offsetX) * sx;
  const y2 = (box[1] + box[3] - offsetY) * sy;
  const left = Math.max(0, Math.ceil(Math.min(x1, x2)));
  const top = Math.max(0, Math.ceil(Math.min(y1, y2)));
  const right = Math.min(geometry.frameWidth, Math.ceil(Math.max(x1, x2)));
  const bottom = Math.min(geometry.frameHeight, Math.ceil(Math.max(y1, y2)));
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return null;
  return { x: left, y: top, width, height };
}

/**
 * Merge overlapping or adjacent rectangles into a minimal covering list.
 * Keeps redaction fast even when several password fields overlap or nest.
 */
export function mergeRects(rects: RedactionRect[], pad = 0): RedactionRect[] {
  const expanded = rects.map((r) => ({
    x: r.x - pad,
    y: r.y - pad,
    width: r.width + pad * 2,
    height: r.height + pad * 2,
  }));
  const merged: RedactionRect[] = [];
  for (const rect of expanded) {
    let current = { ...rect };
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = merged.length - 1; i >= 0; i -= 1) {
        const other = merged[i];
        const overlaps =
          current.x <= other.x + other.width &&
          other.x <= current.x + current.width &&
          current.y <= other.y + other.height &&
          other.y <= current.y + current.height;
        if (!overlaps) continue;
        const x1 = Math.min(current.x, other.x);
        const y1 = Math.min(current.y, other.y);
        const x2 = Math.max(current.x + current.width, other.x + other.width);
        const y2 = Math.max(current.y + current.height, other.y + other.height);
        current = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
        merged.splice(i, 1);
        changed = true;
      }
    }
    merged.push(current);
  }
  return merged;
}

/**
 * Decide whether to send a frame untouched, black out password regions, or
 * withhold the frame entirely. Fail closed when a password field is focused
 * and its extents/geometry cannot be determined safely.
 */
export function planFrameRedaction(snapshot: FocusedSnapshot | null | undefined, geometry: FrameGeometry): FrameRedactionPlan {
  if (!snapshot || !snapshot.available) {
    return { action: "send", rects: [], reason: "focused-field-unavailable", focusedPassword: false };
  }
  const focused = snapshot.focused ?? null;
  const focusedPassword = isPasswordField(focused);
  const candidates: SensitiveFieldInfo[] = [];
  if (focused && focusedPassword) candidates.push(focused);
  for (const field of snapshot.sensitiveFields || []) {
    if (isPasswordField(field)) candidates.push(field);
  }

  if (focusedPassword && !validBox(focused?.box)) {
    return {
      action: "withhold",
      rects: [],
      reason: "focused-password-extents-unknown",
      focusedPassword: true,
    };
  }
  if (!candidates.length) {
    return { action: "send", rects: [], reason: "no-sensitive-fields", focusedPassword: false };
  }
  if (!geometryUsable(geometry)) {
    return { action: "withhold", rects: [], reason: "geometry-unknown", focusedPassword };
  }

  const rects: RedactionRect[] = [];
  for (const field of candidates) {
    if (!validBox(field.box)) continue;
    const scaled = scaleFieldBox(field.box, geometry);
    if (scaled) rects.push(scaled);
  }
  if (!rects.length) {
    // Sensitive fields exist but none could be mapped to the frame.
    return {
      action: "withhold",
      rects: [],
      reason: focusedPassword ? "focused-password-outside-frame" : "sensitive-fields-not-located",
      focusedPassword,
    };
  }
  const merged = mergeRects(rects, 2).map((r) => ({
    x: Math.max(0, r.x),
    y: Math.max(0, r.y),
    width: Math.min(geometry.frameWidth, r.x + r.width) - Math.max(0, r.x),
    height: Math.min(geometry.frameHeight, r.y + r.height) - Math.max(0, r.y),
  })).filter((r) => r.width > 0 && r.height > 0);
  if (!merged.length) {
    return {
      action: "withhold",
      rects: [],
      reason: focusedPassword ? "focused-password-outside-frame" : "sensitive-fields-not-located",
      focusedPassword,
    };
  }
  return {
    action: "redact",
    rects: merged,
    reason: focusedPassword ? "focused-password-redacted" : "sensitive-fields-redacted",
    focusedPassword,
  };
}

export interface FocusedFieldFacts {
  role: string;
  name: string;
  password: boolean;
  sensitive: boolean;
  box: number[] | null;
}

function normalizeField(raw: unknown): SensitiveFieldInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const boxRaw = r.box ?? r.extents ?? null;
  let box: number[] | null = null;
  if (Array.isArray(boxRaw) && boxRaw.length >= 4) {
    const nums = boxRaw.slice(0, 4).map((n) => Number(n));
    if (nums.every((n) => Number.isFinite(n)) && nums[2] >= 2 && nums[3] >= 2) box = nums;
  }
  const field: SensitiveFieldInfo = {
    role: typeof r.role === "string" ? r.role : "",
    name: typeof r.name === "string" ? r.name : "",
    password: r.password === true || r.sensitive === true,
    sensitive: r.sensitive === true || r.password === true,
    box,
  };
  return field;
}

/** Parse the JSON `match` object returned by the AT-SPI helper `focused` op. */
export function parseFocusedSnapshot(match: unknown): FocusedSnapshot {
  if (!match || typeof match !== "object" || Array.isArray(match)) {
    return { available: false, focused: null, sensitiveFields: [] };
  }
  const m = match as Record<string, unknown>;
  if (m.ok === false) return { available: false, focused: null, sensitiveFields: [] };
  const focused = normalizeField(m.focused);
  const rawFields = Array.isArray(m.sensitive_fields) ? m.sensitive_fields : Array.isArray(m.sensitiveFields) ? m.sensitiveFields : [];
  const sensitiveFields = rawFields.map(normalizeField).filter((f): f is SensitiveFieldInfo => Boolean(f));
  return { available: true, focused, sensitiveFields };
}

export interface ReturnDecisionInput {
  actionType: string;
  keys?: string[];
  focusedField?: SensitiveFieldInfo | null;
  focusedAvailable?: boolean;
  /** True when other evidence (secret-named control, password manager) suggests a sensitive context. */
  sensitiveContext?: boolean;
  /** Optional explicit user allow flag for automated workflows. */
  allowSecretReturn?: boolean;
}

export interface ReturnDecision {
  review: boolean;
  reason: string;
}

function isReturnKey(keys: string[] | undefined): boolean {
  return Boolean(
    keys &&
      keys.length === 1 &&
      /^(?:return|enter|kp_enter|kpenter|return_key|enter_key)$/i.test(String(keys[0]).trim()),
  );
}

/**
 * Pressing Return/Enter while a password/secret field is focused (or while
 * focus is unknown/ambiguous in a sensitive context) must be confirmed unless
 * explicitly allowed.
 */
export function returnNeedsConfirmation(input: ReturnDecisionInput): ReturnDecision {
  if (input.actionType !== "key" || !isReturnKey(input.keys)) {
    return { review: false, reason: "not-return" };
  }
  if (input.allowSecretReturn === true) return { review: false, reason: "explicitly-allowed" };
  const focused = input.focusedField ?? null;
  if (focused && isPasswordField(focused)) {
    return { review: true, reason: "return-in-password-field" };
  }
  if (input.sensitiveContext === true && input.focusedAvailable === false && !focused) {
    return { review: true, reason: "return-with-ambiguous-sensitive-context" };
  }
  return { review: false, reason: "not-sensitive" };
}


/**
 * Black out the given rectangles in a raw 4-byte-per-pixel bitmap buffer
 * (Electron nativeImage.toBitmap returns BGRA). Pure so the pixel math can be
 * tested without Electron; returns the number of pixels overwritten.
 */
export function blackoutBitmap(
  bitmap: Uint8Array | Buffer,
  width: number,
  height: number,
  rects: RedactionRect[],
  bytesPerPixel = 4,
): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 0;
  if (bytesPerPixel < 3) return 0;
  if (!bitmap || bitmap.length < width * height * bytesPerPixel) return 0;
  let pixels = 0;
  for (const rect of rects) {
    const x1 = Math.max(0, Math.floor(rect.x));
    const y1 = Math.max(0, Math.floor(rect.y));
    const x2 = Math.min(width, Math.ceil(rect.x + rect.width));
    const y2 = Math.min(height, Math.ceil(rect.y + rect.height));
    for (let y = y1; y < y2; y += 1) {
      for (let x = x1; x < x2; x += 1) {
        const o = (y * width + x) * bytesPerPixel;
        bitmap[o] = 0;
        bitmap[o + 1] = 0;
        bitmap[o + 2] = 0;
        if (bytesPerPixel > 3) bitmap[o + 3] = 255;
        pixels += 1;
      }
    }
  }
  return pixels;
}
