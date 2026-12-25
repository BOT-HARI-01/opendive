import { test } from "node:test";
import assert from "node:assert/strict";
import { createPlatformSystemBackend } from "../src/platform/systemTools";

const skip = process.platform !== "win32" && "Win32 window APIs";

test("Windows lists open windows without wmctrl", { skip }, async () => {
  const windows = await createPlatformSystemBackend().listWindows();
  for (const w of windows) {
    assert.match(w.id, /^\d+$/);
    assert.ok(w.title.length > 0);
  }
});

test("Windows focus and close reject anything but a window handle", { skip }, async () => {
  const backend = createPlatformSystemBackend();
  await assert.rejects(backend.focusWindow("1; Stop-Computer"), /window id/);
  await assert.rejects(backend.closeWindow("$(calc)"), /window id/);
  // Handle 1 never names a window, so nothing is touched.
  await assert.rejects(backend.focusWindow("1"), /no open window/);
  await assert.rejects(backend.closeWindow("1"), /no open window/);
});
