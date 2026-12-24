import { test } from "node:test";
import assert from "node:assert/strict";
import { nativeLaunchCommand } from "../src/platform/native";

test("Windows program names are launched, not opened as web addresses", () => {
  for (const name of ["notepad.exe", "mspaint.EXE", "services.msc", "setup.msi"]) {
    assert.deepEqual(nativeLaunchCommand("win32", name), { bin: "cmd", args: ["/c", "start", "", name] });
  }
  assert.equal(nativeLaunchCommand("win32", "example.com").bin, "rundll32");
  assert.equal(nativeLaunchCommand("win32", "example.com/setup.exe").bin, "rundll32");
});
