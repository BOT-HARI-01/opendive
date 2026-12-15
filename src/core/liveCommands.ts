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
      const v = nums(parts, 2);
      if (!v || !inGrid(v[0], v[1])) return null;
      let button: MouseButton = verb === "click" ? "left" : "right";
      let count = 1;
      for (const t of parts.slice(2)) {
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
      return { kind: "action", action, raw };
    }
    case "drag": {
      const v = nums(rest.split(/[\s,]+/).filter(Boolean), 4);
      if (!v || !inGrid(v[0], v[1]) || !inGrid(v[2], v[3])) return null;
      return { kind: "action", action: { type: "drag", from_x: v[0], from_y: v[1], to_x: v[2], to_y: v[3] }, raw };
    }
    case "scroll": {
      const parts = rest.split(/[\s,]+/).filter(Boolean).map((t) => t.toLowerCase());
      if (parts.length === 1 && /^(up|down)$/.test(parts[0])) {
        return { kind: "action", action: { type: "scroll", dx: 0, dy: parts[0] === "down" ? 5 : -5 }, raw };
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
  if (!Array.isArray(lines)) return { commands, rejected: ["lines must be an array"] };
  for (const line of lines) {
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
