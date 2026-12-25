import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { findRepoRoot } from "../src/config";

test("the static bar markup names no platform-specific stop shortcut", () => {
  const html = fs.readFileSync(path.join(findRepoRoot(), "src", "electron", "renderer", "bar.html"), "utf8");
  assert.doesNotMatch(html, /Ctrl\+Shift\+Esc/i);
});
