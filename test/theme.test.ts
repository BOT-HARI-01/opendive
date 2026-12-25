import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  ACCENT_PRESETS,
  DEFAULT_THEME,
  contrastRatio,
  normalizeAccent,
  normalizeCursorSize,
  normalizeCursorStyle,
  parseThemePatch,
  resolveTheme,
  themeFromEnv,
  themeVars,
  tintIcon,
} from "../src/core/theme";
import { findRepoRoot } from "../src/config";

const rendererDir = path.join(findRepoRoot(), "src", "electron", "renderer");

test("accent accepts preset ids and hex colors only", () => {
  assert.equal(normalizeAccent(" Sky "), "sky");
  assert.equal(normalizeAccent("#AABBCC"), "#aabbcc");
  assert.equal(normalizeAccent("#f0a"), "#ff00aa");
  for (const bad of ["red", "#12", "#1234567", "#ggg", "#fff;}body{display:none", "url(x)", "var(--x)", 5, null, undefined, {}]) {
    assert.equal(normalizeAccent(bad), null, String(bad));
  }
});

test("cursor style and size are bounded", () => {
  assert.equal(normalizeCursorStyle("DOT"), "dot");
  assert.equal(normalizeCursorStyle("banana"), null);
  assert.equal(normalizeCursorSize("150"), 150);
  assert.equal(normalizeCursorSize(9999), 200);
  assert.equal(normalizeCursorSize(1), 50);
  assert.equal(normalizeCursorSize(""), null);
  assert.equal(normalizeCursorSize("big"), null);
});

test("default theme keeps the original lime values", () => {
  assert.equal(DEFAULT_THEME.accent, "lime");
  assert.deepEqual(themeVars(DEFAULT_THEME), {
    "--accent": "#c8ff4d",
    "--accent-rgb": "200, 255, 77",
    "--accent-hover": "#d6ff75",
    "--accent-ink": "#0a0a0a",
    "--accent-text": "#c8ff4d",
    "--cursor-scale": "1",
  });
});

test("any accent gets readable ink and readable text on dark surfaces", () => {
  const steps = ["00", "33", "66", "99", "cc", "ff"];
  const colors = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
  for (const color of [...colors, "#777777", ...ACCENT_PRESETS.map((p) => p.color)]) {
    const vars = themeVars({ ...DEFAULT_THEME, accent: color });
    assert.ok(contrastRatio(color, vars["--accent-ink"]) >= 4.5, `ink on ${color}`);
    assert.ok(contrastRatio(vars["--accent-text"], "#151515") >= 4.5, `text for ${color}`);
    assert.ok(contrastRatio(vars["--accent-hover"], vars["--accent-ink"]) >= 4.5, `ink on hover ${color}`);
  }
});

test("stored settings override the base theme and ignore invalid values", () => {
  const base = { accent: "sky", cursorStyle: "arrow", cursorSize: 120 } as const;
  assert.deepEqual(resolveTheme({}, base), base);
  assert.deepEqual(resolveTheme({ accent: "#102030", cursorStyle: "nope", cursorSize: null }, base), { ...base, accent: "#102030" });
  const saved = JSON.parse(JSON.stringify({ controlMode: "drive", ...base }));
  assert.deepEqual(resolveTheme(saved, DEFAULT_THEME), base);
});

test("renderer patches are validated as a whole", () => {
  assert.deepEqual(parseThemePatch({ accent: "#ABCDEF", cursorSize: 75, apiKey: "x" }), {
    ok: true,
    patch: { accent: "#abcdef", cursorSize: 75 },
  });
  assert.equal(parseThemePatch({ accent: "javascript:1", cursorSize: 75 }).ok, false);
  assert.equal(parseThemePatch({ cursorStyle: "x" }).ok, false);
  assert.equal(parseThemePatch(null).ok, false);
});

test("environment variables set the theme", () => {
  assert.deepEqual(themeFromEnv({}), DEFAULT_THEME);
  assert.deepEqual(themeFromEnv({ OPENDIVE_ACCENT: "violet", OPENDIVE_CURSOR_STYLE: "dot", OPENDIVE_CURSOR_SIZE: "150" }), {
    accent: "violet",
    cursorStyle: "dot",
    cursorSize: 150,
  });
  assert.deepEqual(themeFromEnv({ OPENDIVE_ACCENT: "nope" }), DEFAULT_THEME);
});

test("renderer CSS takes the accent from theme.css only", () => {
  const defaults = fs.readFileSync(path.join(rendererDir, "theme.css"), "utf8");
  for (const [name, value] of Object.entries(themeVars(DEFAULT_THEME))) {
    assert.ok(defaults.includes(`${name}: ${value};`), name);
  }
  for (const file of fs.readdirSync(rendererDir)) {
    const source = fs.readFileSync(path.join(rendererDir, file), "utf8");
    if (file !== "theme.css") assert.doesNotMatch(source, /#c8ff4d|#d6ff75|200,\s*255,\s*77/i, file);
    if (file.endsWith(".html")) assert.match(source, /href="theme\.css"/, file);
  }
});

test("tray icon tint recolors the lime pixels and leaves neutrals alone", () => {
  // BGRA: lime, dark background, half-way antialiased edge.
  const lime = [0x4d, 0xff, 0xc8, 0xff];
  const dark = [0x0b, 0x0b, 0x0b, 0xff];
  const edge = [0x2c, 0x85, 0x6a, 0xff];
  const source = Buffer.from([...lime, ...dark, ...edge]);
  const tinted = tintIcon(source, "#ff0000");
  assert.deepEqual([...tinted.subarray(0, 4)], [0, 0, 255, 255]);
  assert.deepEqual([...tinted.subarray(4, 8)], dark);
  assert.deepEqual([...tinted.subarray(8, 12)], [6, 6, 133, 255]);
  assert.deepEqual([...source.subarray(0, 4)], lime, "input is not mutated");
  assert.deepEqual(tintIcon(source, "#c8ff4d"), source);
});
