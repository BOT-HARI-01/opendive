/**
 * X11 keysym mapping for the RemoteDesktop portal's NotifyKeyboardKeysym.
 * Kept dependency-free so it can be unit-tested on any machine.
 */

export class KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyError";
  }
}

export const MODIFIER_KEYSYMS: Record<string, number> = {
  ctrl: 0xffe3,
  control: 0xffe3,
  control_l: 0xffe3,
  primary: 0xffe3,
  shift: 0xffe1,
  alt: 0xffe9,
  option: 0xffe9,
  alt_l: 0xffe9,
  super: 0xffeb,
  meta: 0xffeb,
  win: 0xffeb,
  cmd: 0xffeb,
  command: 0xffeb,
  super_l: 0xffeb,
};

export const SPECIAL_KEYSYMS: Record<string, number> = {
  enter: 0xff0d,
  return: 0xff0d,
  tab: 0xff09,
  esc: 0xff1b,
  escape: 0xff1b,
  backspace: 0xff08,
  bksp: 0xff08,
  delete: 0xffff,
  del: 0xffff,
  space: 0x20,
  spacebar: 0x20,
  insert: 0xff63,
  ins: 0xff63,
  home: 0xff50,
  end: 0xff57,
  pageup: 0xff55,
  pgup: 0xff55,
  prior: 0xff55,
  pagedown: 0xff56,
  pgdn: 0xff56,
  next: 0xff56,
  up: 0xff52,
  down: 0xff54,
  left: 0xff51,
  right: 0xff53,
  arrowup: 0xff52,
  arrowdown: 0xff54,
  arrowleft: 0xff51,
  arrowright: 0xff53,
  capslock: 0xffe5,
  menu: 0xff67,
  print: 0xff61,
  pause: 0xff13,
  minus: 0x2d,
  equal: 0x3d,
  plus: 0x2b,
  comma: 0x2c,
  period: 0x2e,
  slash: 0x2f,
  backslash: 0x5c,
  semicolon: 0x3b,
  apostrophe: 0x27,
  grave: 0x60,
  bracketleft: 0x5b,
  bracketright: 0x5d,
  f1: 0xffbe,
  f2: 0xffbf,
  f3: 0xffc0,
  f4: 0xffc1,
  f5: 0xffc2,
  f6: 0xffc3,
  f7: 0xffc4,
  f8: 0xffc5,
  f9: 0xffc6,
  f10: 0xffc7,
  f11: 0xffc8,
  f12: 0xffc9,
};

/**
 * Keysym for one typed character. Printable ASCII maps directly to Latin-1
 * keysyms (X11 keysym == Unicode code point for ASCII), newline/tab become
 * Return/Tab. Non-ASCII typing needs an input-method-aware path and is
 * rejected loudly rather than silently mistyped.
 */
export function charToKeysym(ch: string): number {
  if (ch.length !== 1) throw new KeyError(`expected a single character, got ${JSON.stringify(ch)}`);
  const code = ch.codePointAt(0)!;
  if (ch === "\n" || ch === "\r") return SPECIAL_KEYSYMS.enter;
  if (ch === "\t") return SPECIAL_KEYSYMS.tab;
  if (code >= 0x20 && code <= 0x7e) return code;
  throw new KeyError(`character ${JSON.stringify(ch)} (U+${code.toString(16).toUpperCase()}) is not supported by direct keysym typing`);
}

export function textToKeysyms(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) out.push(charToKeysym(ch));
  return out;
}

export function isModifier(token: string): boolean {
  return Object.prototype.hasOwnProperty.call(MODIFIER_KEYSYMS, token.toLowerCase());
}

export function tokenToKeysym(token: string): number {
  const raw = token.trim();
  if (!raw) throw new KeyError("empty key token");
  const lower = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SPECIAL_KEYSYMS, lower)) return SPECIAL_KEYSYMS[lower];
  if (Object.prototype.hasOwnProperty.call(MODIFIER_KEYSYMS, lower)) return MODIFIER_KEYSYMS[lower];
  if (raw.length === 1) return charToKeysym(raw);
  throw new KeyError(`unknown key ${JSON.stringify(token)}`);
}

export interface ParsedChord {
  /** Modifier keysyms in press order (released in reverse). */
  modifiers: number[];
  /** Main keysyms tapped in order while modifiers are held. */
  keys: number[];
  /** Human-readable normalized chord, e.g. "ctrl+l". */
  label: string;
}

/**
 * Parse a key action's keys array. Accepts ["ctrl", "l"], ["ctrl+l"], or
 * ["ctrl", "shift", "t"]. The last non-modifier token(s) are the tapped keys.
 */
export function parseChord(keys: string[]): ParsedChord {
  if (!Array.isArray(keys) || keys.length === 0) throw new KeyError("no keys given");
  const parts = keys
    .flatMap((k) => String(k).split("+"))
    .map((k) => k.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new KeyError("no keys given");
  // Allow "ctrl++" style: a bare "+" token is the plus key.
  const modifiers: number[] = [];
  const mains: string[] = [];
  for (const part of parts) {
    if (isModifier(part)) {
      const sym = MODIFIER_KEYSYMS[part.toLowerCase()];
      if (!modifiers.includes(sym)) modifiers.push(sym);
    } else {
      mains.push(part);
    }
  }
  if (mains.length === 0) throw new KeyError(`chord ${JSON.stringify(keys.join("+"))} has no non-modifier key`);
  const mainKeysyms = mains.map(tokenToKeysym);
  const normMods = modifiers.map((m) => Object.keys(MODIFIER_KEYSYMS).find((k) => MODIFIER_KEYSYMS[k] === m && !k.includes("_")) || "mod");
  const label = [...normMods, ...mains.map((m) => m.toLowerCase())].join("+");
  return { modifiers, keys: mainKeysyms, label };
}
