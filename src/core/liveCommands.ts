/**
 * Line command grammar for live/realtime tool calls and the streaming planner.
 * Coordinates use the 0..1000 normalized space of the Action schema.
 */
import type { Action, MouseButton } from "../types";

export type LiveLine =
  | { kind: "action"; action: Action; raw: string }
  | { kind: "wait"; ms: number; raw: string }
  | { kind: "say"; text: string; raw: string }
  | { kind: "done"; summary: string; raw: string }
  | { kind: "note"; text: string; raw: string };

function clean(line: string): string {
  return line
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .trim()
    .replace(/^(?:[-*•>]+\s*|\d+[.)]\s+|`+)/, "")
    .replace(/`+$/, "")
    .trim();
}

function unquote(value: string): string {
  const s = value.trim();
  if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === '"' || s[0] === "'")) {
    return s
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  return s;
}

function nums(tokens: string[], count: number): number[] | null {
  if (tokens.length < count) return null;
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    if (!/^-?\d+(?:\.\d+)?$/.test(tokens[i])) return null;
    const n = Number(tokens[i]);
    if (!Number.isFinite(n)) return null;
    out.push(Math.round(n));
  }
  return out;
}

function inGrid(x: number, y: number): boolean {
  return x >= 0 && x <= 1000 && y >= 0 && y <= 1000;
}

export function parseLiveLine(rawLine: string): LiveLine | null {
  const raw = clean(rawLine);
  if (!raw || raw.startsWith("#") || raw.startsWith("//")) return null;
  const m = /^([A-Za-z_]+)\b([\s\S]*)$/.exec(raw);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  let rest = m[2].trim();
  if (rest.startsWith(":")) rest = rest.slice(1).trim();
  const quoted = (rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"));

  // click @"Control name", double @"...", rightclick @"..." resolve through
  // AT-SPI at dispatch time instead of trusting model coordinates. Optional
  // trailing window=<token>/control=<token> pins the exact accessible control.
  if (rest.startsWith("@") && ["click", "double", "doubleclick", "rightclick", "right_click"].includes(verb)) {
    let body = rest.slice(1).trim();
    let windowToken = "";
    let controlToken = "";
    for (let n = 0; n < 2; n += 1) {
      const mTok = /\s+(window|control)=("[^"]*"|'[^']*'|\S+)\s*$/.exec(body);
      if (!mTok) break;
      const val = unquote(mTok[2]);
      if (mTok[1] === "window" && !windowToken) windowToken = val;
      else if (mTok[1] === "control" && !controlToken) controlToken = val;
      body = body.slice(0, mTok.index).trim();
    }
    const target = unquote(body);
    if (!target) return null;
    const type =
      verb === "click" ? "click" : verb === "double" || verb === "doubleclick" ? "double_click" : "right_click";
    const action: Action = { type, target };
    if (windowToken) action.window = windowToken;
    if (controlToken) action.control = controlToken;
    return { kind: "action", action, raw };
  }

  switch (verb) {
    case "move":
    case "double":
    case "doubleclick": {
      const v = nums(rest.split(/[\s,]+/).filter(Boolean), 2);
      if (!v || !inGrid(v[0], v[1])) return null;
      return { kind: "action", action: { type: verb === "move" ? "move" : "double_click", x: v[0], y: v[1] }, raw };
    }
    case "click":
    case "rightclick":
    case "right_click": {
      const parts = rest.split(/[\s,]+/).filter(Boolean);
      let v: number[] | null;
      let tail: string[];
      if (/^(box|rect|bounds)$/i.test(parts[0] ?? "")) {
        // click box x1 y1 x2 y2 aims at the exact center of the target box,
        // which avoids clicks on card/button edges and rounded corners.
        const b = nums(parts.slice(1), 4);
        if (!b || !inGrid(b[0], b[1]) || !inGrid(b[2], b[3])) return null;
        const x1 = Math.min(b[0], b[2]);
        const x2 = Math.max(b[0], b[2]);
        const y1 = Math.min(b[1], b[3]);
        const y2 = Math.max(b[1], b[3]);
        if (x2 - x1 < 2 || y2 - y1 < 2) return null;
        v = [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)];
        tail = parts.slice(5);
      } else {
        v = nums(parts, 2);
        tail = parts.slice(2);
      }
      if (!v || !inGrid(v[0], v[1])) return null;
      let button: MouseButton = verb === "click" ? "left" : "right";
      let count = 1;
      for (const t of tail) {
        const tl = t.toLowerCase();
        if (tl === "left" || tl === "right" || tl === "middle") button = tl as MouseButton;
        else if (/^x[1-3]$/.test(tl)) count = Number(tl[1]);
        else return null;
      }
      const action: Action =
        count >= 2
          ? { type: "double_click", x: v[0], y: v[1] }
          : button === "right"
            ? { type: "right_click", x: v[0], y: v[1] }
            : { type: "click", x: v[0], y: v[1], button };
      if (/^(box|rect|bounds)$/i.test(parts[0] ?? "")) {
        const b = nums(parts.slice(1), 4);
        if (b) action.box = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
      }
      return { kind: "action", action, raw };
    }
    case "drag": {
      const v = nums(rest.split(/[\s,]+/).filter(Boolean), 4);
      if (!v || !inGrid(v[0], v[1]) || !inGrid(v[2], v[3])) return null;
      return { kind: "action", action: { type: "drag", from_x: v[0], from_y: v[1], to_x: v[2], to_y: v[3] }, raw };
    }
    case "scroll": {
      const parts = rest.split(/[\s,]+/).filter(Boolean).map((t) => t.toLowerCase());
      if (parts.length >= 1 && /^(up|down|left|right)$/.test(parts[0])) {
        const restText = parts.slice(1).join(" ");
        const numMatch = parts.slice(1).find((t) => /^\d+$/.test(t));
        let ticks = numMatch ? Number(numMatch) : /a?\s*little|bit|slightly/.test(restText) ? 3 : /more|page/.test(restText) ? 10 : 5;
        ticks = Math.max(1, Math.min(25, ticks));
        const dir = parts[0];
        return {
          kind: "action",
          action: {
            type: "scroll",
            dx: dir === "left" ? -ticks : dir === "right" ? ticks : 0,
            dy: dir === "down" ? ticks : dir === "up" ? -ticks : 0,
          },
          raw,
        };
      }
      const v = nums(parts, 4);
      if (!v || !inGrid(v[0], v[1])) return null;
      return { kind: "action", action: { type: "scroll", x: v[0], y: v[1], dx: v[2], dy: v[3] }, raw };
    }
    case "type":
    case "write": {
      const text = quoted ? unquote(rest) : rest;
      if (!text) return null;
      return { kind: "action", action: { type: "type", text }, raw };
    }
    case "press":
    case "key": {
      const keys = rest
        .split(/\s+/)
        .join("")
        .split("+")
        .map((k) => k.trim())
        .filter(Boolean);
      if (!keys.length) return null;
      return { kind: "action", action: { type: "key", keys }, raw };
    }
    case "open":
    case "launch": {
      const target = unquote(rest);
      if (!target) return null;
      return { kind: "action", action: { type: "launch", target }, raw };
    }
    case "annotate":
    case "label": {
      const coords = /^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s+([\s\S]+)$/.exec(rest);
      let x = 500;
      let y = 400;
      let text = unquote(rest);
      if (coords) {
        const nx = Math.round(Number(coords[1]));
        const ny = Math.round(Number(coords[2]));
        if (!inGrid(nx, ny)) return null;
        x = nx;
        y = ny;
        text = unquote(coords[3]);
      }
      if (!text) return null;
      return {
        kind: "action",
        action: { type: "annotate", text: text.slice(0, 200), x, y, color: "#c8ff4d" },
        raw,
      };
    }
    case "wait":
    case "sleep": {
      const v = nums(rest.split(/[\s,]+/).filter(Boolean), 1);
      if (!v) return null;
      return { kind: "wait", ms: Math.min(10_000, Math.max(0, v[0])), raw };
    }
    case "say":
      return { kind: "say", text: unquote(rest), raw };
    case "done":
    case "finish":
      return { kind: "done", summary: unquote(rest) || "Done", raw };
    case "note":
      return { kind: "note", text: unquote(rest), raw };
    default:
      return null;
  }
}

export function parseLiveLines(lines: unknown): { commands: LiveLine[]; rejected: string[] } {
  const commands: LiveLine[] = [];
  const rejected: string[] = [];
  let source: unknown[] | null = null;
  if (Array.isArray(lines)) source = lines;
  else if (typeof lines === "string") {
    // Tolerate providers that send the array as a JSON string instead of a list.
    const text = lines.trim();
    if (text.startsWith("[")) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) source = parsed;
      } catch {
        /* fall through to newline splitting */
      }
    }
    if (!source) {
      source = text
        .split(/\r?\n/)
        .map((part) => part.trim())
        .filter(Boolean);
    }
  }
  if (!source) return { commands, rejected: ["lines must be an array"] };
  for (const line of source) {
    if (typeof line !== "string") {
      rejected.push(String(line));
      continue;
    }
    const parsed = parseLiveLine(line);
    if (parsed) commands.push(parsed);
    else if (line.trim()) rejected.push(line);
  }
  return { commands, rejected };
}
