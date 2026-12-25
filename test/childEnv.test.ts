import { test } from "node:test";
import assert from "node:assert/strict";
import { minimalChildEnv } from "../src/core/scrub";

const source = { Path: "p", SystemRoot: "r", windir: "w", ComSpec: "c", My_Api_Key: "secret", random: "x" };

test("Windows child env matches names case-insensitively", () => {
  assert.deepEqual(minimalChildEnv(source, {}, "win32"), { Path: "p", SystemRoot: "r", windir: "w", ComSpec: "c" });
  assert.deepEqual(minimalChildEnv(source, {}, "linux"), {});
});
