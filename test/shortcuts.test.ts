import { test } from "node:test";
import assert from "node:assert/strict";
import { shortcutLabels, stopAccelerator } from "../src/core/shortcuts";

test("emergency stop avoids the Task Manager chord on Windows only", () => {
  assert.equal(shortcutLabels("win32").stop, "Ctrl+Alt+Escape");
  assert.equal(stopAccelerator("win32"), "CommandOrControl+Alt+Escape");
  for (const platform of ["linux", "darwin"] as const) {
    assert.equal(shortcutLabels(platform).stop, "Ctrl+Shift+Escape");
    assert.equal(stopAccelerator(platform), "CommandOrControl+Shift+Escape");
  }
});
